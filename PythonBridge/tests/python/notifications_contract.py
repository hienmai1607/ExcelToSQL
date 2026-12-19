"""Power Automate endpoints and email messages, against a local stand-in for the flow. Settings tests roll back."""
import json,sys,threading,unittest
from http.server import BaseHTTPRequestHandler,HTTPServer
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
import notifications as n
import webhook_endpoints as w

class Flow(BaseHTTPRequestHandler):
 status=202;received=[]
 def do_POST(self):
  Flow.received.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
  self.send_response(Flow.status)
  if Flow.status==302:self.send_header('Location','/elsewhere')
  self.end_headers()
 def log_message(self,*a):pass

class Contracts(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  cls.server=HTTPServer(('127.0.0.1',0),Flow);threading.Thread(target=cls.server.serve_forever,daemon=True).start()
  cls.url=f'http://127.0.0.1:{cls.server.server_port}/flow?sig=secret'
 @classmethod
 def tearDownClass(cls):cls.server.shutdown();cls.server.server_close()
 def setUp(self):
  Flow.status=202;Flow.received=[]
  p=patch.object(w,'url_error',return_value=None);p.start();self.addCleanup(p.stop)
 def test_addresses(self):
  self.assertEqual(n.addresses(['b.user','a@other.com','bad name','x;y'],'example.com'),['a@other.com','b.user@example.com'])
  self.assertEqual(n.addresses(['b.user'],None),[])
 def test_user_text_is_escaped_and_test_mode_redirects(self):
  m=n.message('E',['a@example.com'],'New\r\nrequest','Hi',{'Notes':'<script>','Empty':None},'http://x/"')
  self.assertEqual((m['to'],m['subject']),('a@example.com','New request'))
  self.assertIn('&lt;script&gt;',m['bodyHtml']);self.assertNotIn('Empty',m['bodyHtml']);self.assertIn('&quot;',m['bodyHtml'])
  m=n.message('E',['a@example.com'],'S','Hi',{},test_to='me@example.com')
  self.assertEqual((m['to'],m['subject']),('me@example.com','[TEST] S'));self.assertIn('a@example.com',m['bodyHtml'])
 def test_bcc_and_subject_mark(self):
  m=n.message('E',['a@example.com'],'S','Hi',{},bcc='admin@example.com; A@example.com',mark='[TEST]')
  self.assertEqual((m['to'],m['bcc'],m['subject']),('a@example.com','admin@example.com','[TEST] S'))
  m=n.message('E',['a@example.com'],'S','Hi',{},test_to='me@example.com',bcc='admin@example.com',mark='[TEST]')
  self.assertEqual((m['to'],m['bcc'],m['subject']),('me@example.com','','[TEST] S'))
  self.assertEqual(n.message('E',['a@example.com'],'S','Hi',{})['bcc'],'')
  for ok in ('a@x.com','a@x.com; b@x.com'):self.assertEqual(w.EmailSettings(EmailDomain='x.com',Bcc=ok).Bcc,ok)
  for bad in ('admin','a@x.com,b@x.com','a@x.com;'):
   with self.assertRaises(ValueError):w.EmailSettings(EmailDomain='x.com',Bcc=bad)
 def test_post_failures_never_show_the_address(self):
  self.assertEqual(w.post(self.url,{'a':1}),202);self.assertEqual(Flow.received,[{'a':1}])
  for status in (401,500,302):
   Flow.status=status
   with self.assertRaises(Exception) as e:w.post(self.url,{})
   self.assertEqual(w.reason(e.exception),f'the flow answered {status}')

class Queue(unittest.TestCase):
 """Real records, one transaction for each test, rolled back. The flow is always replaced."""
 def setUp(self):
  import db
  from contextlib import contextmanager
  opened=db.get_raw_cursor();self.cur=opened.__enter__();self.addCleanup(opened.__exit__,None,None,None)
  if not n.installed(self.cur):self.skipTest('Apply sql/184.')
  self.cur.execute('SET XACT_ABORT ON; BEGIN TRANSACTION');self.addCleanup(self.cur.execute,'IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
  @contextmanager
  def same():
   # After a refused statement the transaction is gone and an INSERT would be kept and really sent.
   if not self.cur.execute('SELECT @@TRANCOUNT').fetchval():raise RuntimeError('The test transaction has ended.')
   yield self.cur
  self.target=w.Endpoint('https://flow',w.EmailSettings(EmailDomain='example.com'))
  self.posted=[]
  for p in (patch.object(db,'get_raw_cursor',same),patch.object(n,'endpoint',side_effect=lambda *_:self.target),patch.object(n,'post',side_effect=lambda url,m:self.posted.append(m))):p.start();self.addCleanup(p.stop)
  self.cur.execute('DELETE dbo.EmailQueue')
 def one(self,sql,*a):return self.cur.execute(sql,*a).fetchone()
 def rows(self):return self.cur.execute('SELECT * FROM dbo.EmailQueue ORDER BY ID').fetchall()
 def queue(self,event,record,actor='nobody.here',comment=None):
  self.cur.execute('DELETE dbo.EmailQueue')
  with self.assertNoLogs('bridge.notifications','WARNING'):n.queue(event,actor,record,comment,'http://app:8000')
  return [(r,json.loads(r.Recipients),json.loads(r.ContentJSON)) for r in self.rows()]
 def waiting(self,count=1):
  for i in range(count):self.cur.execute("INSERT dbo.EmailQueue(Event,Recipients,Subject,ContentJSON) VALUES('PackagingSubmitted',?,?,?)",'["b.user"]',f'S{i}',json.dumps(dict(intro='Hi',facts={'A':'<b>'},link='http://app/x',link_text='Open')))
 def later(self):self.cur.execute("UPDATE dbo.EmailQueue SET NextAttemptAt=DATEADD(MINUTE,-1,SYSUTCDATETIME())")

 def test_packaging_emails(self):
  item=self.one("""SELECT TOP(1) i.ID,i.PICUserID,h.ID RequestID,h.RequestNumber,h.RequestedBy,h.OpportunityNumber FROM dbo.PackagingConfigurationRequestItem i
   JOIN dbo.PackagingConfigurationRequest h ON h.ID=i.RequestID JOIN dbo.Users a ON a.ID=i.PICUserID AND a.IsActive=1 JOIN dbo.Users b ON b.ID=h.RequestedBy AND b.IsActive=1 ORDER BY i.ID DESC""")
  if not item:self.skipTest('No assigned packaging item.')
  pic,sales=n.user_names(self.cur,item.PICUserID),n.user_names(self.cur,item.RequestedBy);boss=n.packaging_managers(self.cur);self.assertTrue(boss)
  [(row,to,content)]=self.queue('PackagingRequestCreated',item.RequestID);self.assertEqual(set(to),set(boss))
  self.assertEqual(content['link'],'http://app:8000/workbench/requests/'+item.RequestNumber)
  for event,expected in {'PackagingAssigned':pic,'PackagingSubmitted':boss,'PackagingReturned':pic,'PackagingApproved':sales,'PackagingSalesReturned':pic+boss}.items():
   with self.subTest(event):
    [(row,to,content)]=self.queue(event,[item.ID],comment='Too thick');self.assertEqual(set(to),set(expected));self.assertIn(item.RequestNumber,row.Subject)
    self.assertEqual(content['facts']['Reason' if 'Returned' in event else 'Comment'],'Too thick')
    self.assertIn('/opportunities/'+item.OpportunityNumber if event=='PackagingApproved' else '/requests/',content['link'])
  # Nobody is told about their own action.
  self.assertEqual(self.queue('PackagingAssigned',[item.ID],actor=pic[0].upper()),[])
 def test_recipe_emails(self):
  item=self.one("""SELECT TOP(1) s.ID,s.SheetNumber,i.ID ItemID,i.PICUserID,h.ID RequestID,h.RequestNumber,h.RequestedBy FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID
   JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID WHERE i.PICUserID IS NOT NULL ORDER BY s.ID DESC""")
  if not item:self.skipTest('No Recipe Sheet.')
  pic,sales=n.user_names(self.cur,item.PICUserID),n.user_names(self.cur,item.RequestedBy);boss=n.npd_managers(self.cur);self.assertTrue(boss)
  cases={'RecipeRequestCreated':(item.RequestID,boss,item.RequestNumber),'RecipeAssigned':(item.ItemID,pic,item.RequestNumber),'RecipeSubmitted':(item.ID,boss,item.SheetNumber),
   'RecipeReturned':(item.ID,pic,item.SheetNumber),'RecipeApproved':(item.ID,sales,'/opportunities/'),'RecipeSalesReturned':(item.ID,pic+boss,item.SheetNumber)}
  for event,(record,expected,link) in cases.items():
   with self.subTest(event):
    [(row,to,content)]=self.queue(event,record);self.assertEqual(set(to),set(expected));self.assertIn(link,content['link'])
 def test_requests_follow_the_item(self):
  pkg=self.one("""SELECT TOP(1) i.ID,h.RequestNumber,i.PICUserID FROM dbo.PackagingConfigurationRequestItem i JOIN dbo.PackagingConfigurationRequest h ON h.ID=i.RequestID
   JOIN dbo.Users a ON a.ID=i.PICUserID AND a.IsActive=1 ORDER BY i.ID DESC""")
  rcp=self.one("""SELECT TOP(1) i.ID,h.RequestNumber,i.PICUserID FROM dbo.NPDRecipeRequestItem i JOIN dbo.NPDRecipeRequest h ON h.ID=i.RequestID
   JOIN dbo.Users a ON a.ID=i.PICUserID AND a.IsActive=1 ORDER BY i.ID DESC""")
  if not pkg or not rcp:self.skipTest('Needs an assigned packaging and recipe request item.')
  for event,word in {'RequestsOnHold':'on hold','RequestsResumed':'resumed','RequestsCanceled':'canceled'}.items():
   with self.subTest(event):
    sent=self.queue(event,{'packaging':[pkg.ID],'recipe':[rcp.ID]},comment='Customer paused')
    self.assertEqual(len(sent),2)
    (p,pto,pc),(r,rto,rc)=sorted(sent,key=lambda x:not x[0].Subject.startswith('Packaging'))
    self.assertIn(f'Packaging Request {pkg.RequestNumber}: {word} by Sales',p.Subject);self.assertIn(f'Recipe Request {rcp.RequestNumber}: {word} by Sales',r.Subject)
    self.assertEqual(set(pto),set(n.user_names(self.cur,pkg.PICUserID)+n.packaging_managers(self.cur)))
    self.assertEqual(set(rto),set(n.user_names(self.cur,rcp.PICUserID)+n.npd_managers(self.cur)))
    self.assertEqual(pc['facts']['Reason'],'Customer paused');self.assertIn('/requests/'+pkg.RequestNumber,pc['link']);self.assertIn('/recipe-requests/'+rcp.RequestNumber,rc['link'])
  self.assertEqual(self.queue('RequestsOnHold',{'packaging':[],'recipe':[]}),[])
 def test_recipe_codes_of_one_action_share_one_email(self):
  ids=[r[0] for r in self.cur.execute('SELECT TOP(2) ID FROM dbo.NPDRecipeSheet WHERE RecipeCode IS NOT NULL ORDER BY ID').fetchall()]
  users=[r[0] for r in self.cur.execute('SELECT TOP(2) ID FROM dbo.Users WHERE IsActive=1 ORDER BY ID').fetchall()]
  if len(ids)<2 or len(users)<2:self.skipTest('Needs two Recipe Codes and two users.')
  mark=lambda status,by:self.cur.execute('UPDATE dbo.NPDRecipeSheet SET CodeStatus=?,CodeSubmittedBy=? WHERE ID=?',status,by[1],by[0])
  for pair in zip(ids,users):mark('Pending',pair)
  [(row,to,content)]=self.queue('RecipeCodeSubmitted',ids);self.assertIn('2 Recipe Codes',row.Subject);self.assertTrue(content['link'].endswith('/recipe-codes'))
  for pair in zip(ids,users):mark('Approved',pair)
  self.assertEqual(self.queue('RecipeCodeSubmitted',ids),[])  # approved at once: nothing to review
  self.assertEqual([to for _,to,_ in self.queue('RecipeCodeReviewed',ids)],[n.user_names(self.cur,u) for u in users])
  mark('Returned',(ids[0],users[0]));[(row,to,content)]=self.queue('RecipeCodeReviewed',ids[:1],comment='Salt')
  self.assertIn('returned',row.Subject);self.assertEqual(content['facts']['Reason'],'Salt')
 def test_nothing_is_queued_when_off(self):
  request=self.one('SELECT TOP(1) ID FROM dbo.PackagingConfigurationRequest ORDER BY ID DESC')
  if not request:self.skipTest('No Packaging Request.')
  self.target=w.Endpoint('https://flow',w.EmailSettings(EmailDomain='example.com',Off=['PackagingRequestCreated']));self.assertEqual(self.queue('PackagingRequestCreated',request.ID),[])
  self.target=None;self.assertEqual(self.queue('PackagingRequestCreated',request.ID),[])
 def test_sent_once_with_the_settings_of_that_moment(self):
  self.waiting(2);self.assertEqual(n.send_waiting(),2);self.assertEqual(n.send_waiting(),0)
  self.assertEqual([(m['to'],m['subject']) for m in self.posted],[('b.user@example.com','S0'),('b.user@example.com','S1')]);self.assertIn('&lt;b&gt;',self.posted[0]['bodyHtml'])
  self.assertEqual({(r.Status,r.SentTo,r.Attempts) for r in self.rows()},{('Sent','b.user@example.com',1)});self.assertFalse(n.send_again(self.cur,self.rows()[0].ID))
  self.assertEqual(self.posted[0]['id'].lower(),str(self.rows()[0].MessageID).lower())
  self.waiting();self.target.settings.TestTo='me@example.com';n.send_waiting();self.assertEqual((self.posted[2]['to'],self.posted[2]['subject']),('me@example.com','[TEST] S0'))
 def test_bcc_is_sent_and_listed(self):
  self.target.settings.Bcc='admin@example.com';self.target.settings.SubjectMark='[UAT]'
  self.waiting();n.send_waiting()
  self.assertEqual((self.posted[0]['bcc'],self.posted[0]['subject']),('admin@example.com','[UAT] S0'))
  self.assertTrue(self.rows()[0].SentTo.endswith(';BCC admin@example.com'))
 def test_retries_then_fails_until_sent_again(self):
  self.waiting(2)
  with patch.object(n,'post',side_effect=TimeoutError('https://flow?sig=secret')) as post,self.assertLogs('bridge.notifications','WARNING') as log:
   n.send_waiting();self.assertEqual(post.call_count,1)  # the other email waits for the next round
   first=self.rows()[0];self.assertEqual((first.Status,first.Attempts,first.LastError),('Pending',1,'TimeoutError'));self.assertGreater(first.NextAttemptAt,first.CreatedAt)
   self.cur.execute('DELETE dbo.EmailQueue WHERE ID<>?',first.ID)
   for _ in n.RETRY_MINUTES:self.later();n.send_waiting()
   self.later();n.send_waiting()
  self.assertNotIn('secret',str(log.output));row=self.rows()[0];self.assertEqual((row.Status,row.Attempts),('Failed',len(n.RETRY_MINUTES)+1));self.assertEqual(post.call_count,row.Attempts)
  self.assertTrue(n.send_again(self.cur,row.ID));self.assertEqual(n.send_waiting(),1)
 def test_lost_old_and_unknown_addresses(self):
  self.waiting();self.cur.execute("UPDATE dbo.EmailQueue SET Status='Sending',ClaimedAt=SYSUTCDATETIME()");self.assertEqual(n.send_waiting(),0)
  self.cur.execute("UPDATE dbo.EmailQueue SET ClaimedAt=DATEADD(MINUTE,-6,SYSUTCDATETIME())");self.assertEqual(n.send_waiting(),1)
  self.waiting();self.cur.execute("UPDATE dbo.EmailQueue SET QueuedAt=DATEADD(DAY,-3,SYSUTCDATETIME()) WHERE Status='Pending'");self.assertEqual(n.send_waiting(),0)
  self.assertEqual(self.rows()[-1].LastError,'not sent in time')
  self.waiting();self.target.settings.EmailDomain=None
  with self.assertLogs('bridge.notifications','WARNING'):self.assertEqual(n.send_waiting(),0)
  self.assertEqual(self.rows()[-1].Status,'Failed');self.assertEqual(len(self.posted),1)

class RecipeActions(unittest.TestCase):
 """The real save functions on existing recipes, in one transaction that is rolled back."""
 def setUp(self):
  import npd_api as api,sales_response_review as sales
  from contextlib import contextmanager
  from db import get_raw_cursor
  self.api,self.sales=api,sales
  opened=get_raw_cursor();self.cur=opened.__enter__();self.addCleanup(opened.__exit__,None,None,None)
  self.cur.execute('SET XACT_ABORT ON; BEGIN TRANSACTION');self.addCleanup(self.cur.execute,'IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
  @contextmanager
  def same(*_):
   if not self.cur.execute('SELECT @@TRANCOUNT').fetchval():raise RuntimeError('The test transaction has ended.')
   yield self.cur
  self.told=[]
  for module in (api,sales):
   for name,value in (('transaction',same),('get_raw_cursor',same),('notify',lambda *a:self.told.append(a))):
    p=patch.object(module,name,value);p.start();self.addCleanup(p.stop)
  user=self.cur.execute("SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess x ON x.UserID=u.ID WHERE x.Scope='Admin' AND u.IsActive=1").fetchone()
  self.ctx=SimpleNamespace(user_id=user.ID,username=user.UserName,is_admin=True,scopes={'Admin'},permissions=None);self.user=user.UserName
  row=self.cur.execute('SELECT TOP(1) s.ID,s.RequestItemID FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID WHERE i.PICUserID IS NOT NULL ORDER BY s.ID DESC').fetchone()
  if not row:self.skipTest('No Recipe Sheet.')
  self.sheet,self.item=row
 def set(self,table,identity,**values):self.cur.execute(f"UPDATE dbo.{table} SET {','.join(k+'=?' for k in values)} WHERE ID=?",*values.values(),identity)
 def version(self):return self.api.sheet_row(self.cur,self.sheet)['RowVersion']
 def test_manager_returns_a_sheet(self):
  self.set('NPDRecipeSheet',self.sheet,ApprovalStatus='Pending')
  self.api.sheet_review(self.sheet,self.api.Review(RowVersion=self.version(),Action='Return',Comment='Salt'),self.ctx)
  self.assertEqual(self.told,[('RecipeReturned',self.user,self.sheet,'Salt')])
 def test_sales_returns_a_recipe(self):
  self.set('NPDRecipeRequestItem',self.item,IsLinked=1);self.set('NPDRecipeSheet',self.sheet,ApprovalStatus='Approved',SalesReviewStatus='Pending')
  self.sales.decide('recipe',self.sheet,self.sales.Decision(Action='Return',RowVersion=self.version(),Comment='Price'),self.ctx)
  self.assertEqual(self.told,[('RecipeSalesReturned',self.user,self.sheet,'Price')])
 def test_code_review_alone_and_in_bulk(self):
  import recipe_code_excel as bulk
  self.sheet=self.cur.execute('SELECT TOP(1) ID FROM dbo.NPDRecipeSheet WHERE ReusedSheetID IS NULL AND RecipeCode IS NOT NULL ORDER BY ID DESC').fetchval()
  if not self.sheet:self.skipTest('No Recipe Code.')
  with patch.object(bulk,'notify',self.api.notify):
   self.set('NPDRecipeSheet',self.sheet,CodeStatus='Pending')
   self.api.code_review(self.sheet,self.api.CodeReview(RowVersion=self.version(),Action='Return',Comment='Salt'),self.ctx)
   self.assertEqual(self.told,[('RecipeCodeReviewed',self.user,[self.sheet],'Salt')]);self.told.clear()
   self.set('NPDRecipeSheet',self.sheet,CodeStatus='Pending')
   with patch.object(self.api,'official_duplicate'):reply=bulk.bulk_review(bulk.BulkReview(Action='Approve',Items=[dict(ID=self.sheet,RowVersion=self.version())]),self.ctx)
   self.assertIsNone(reply['rows'][0]['Error']);self.assertEqual(self.told,[('RecipeCodeReviewed',self.user,[self.sheet])]);self.told.clear()
   bulk.bulk_review(bulk.BulkReview(Action='Approve',Items=[dict(ID=self.sheet,RowVersion=self.version())]),self.ctx);self.assertEqual(self.told,[])  # refused
 def test_assign_tells_only_a_new_pic(self):
  self.set('NPDRecipeRequestItem',self.item,IsOpen=1,IsLinked=1);self.cur.execute("UPDATE dbo.NPDRecipeSheet SET ApprovalStatus='Draft',SalesReviewStatus='Not submitted' WHERE RequestItemID=?",self.item)
  now=self.cur.execute('SELECT PICUserID FROM dbo.NPDRecipeRequestItem WHERE ID=?',self.item).fetchval()
  other=next(m['ID'] for m in self.api.eligible_members(self.cur) if m['ID']!=now)
  for _ in range(2):
   version=self.api.one(self.cur,'SELECT RowVersion FROM dbo.NPDRecipeRequestItem WHERE ID=?',self.item)['RowVersion']
   self.api.assign(self.item,self.api.Assignment(RowVersion=version,PICUserID=other),self.ctx)
  self.assertEqual(self.told,[('RecipeAssigned',self.user,self.item)])

class Hooks(unittest.TestCase):
 def test_only_web_requests_send_email(self):
  from contextvars import copy_context
  with patch.object(n._writer,'submit') as submit:
   n.notify('PackagingAssigned','a',[1]);submit.assert_not_called()
   copy_context().run(lambda:(n.remember_address('http://app:8000/'),n.notify('PackagingAssigned','a',[1],'c')))
   submit.assert_called_once_with(n.queue,'PackagingAssigned','a',[1],'c','http://app:8000')
 def test_address_reaches_the_save_function_through_the_app(self):
  import asyncio,main,request_groups as g
  from auth import AccessContext,get_access_context
  ctx=AccessContext(username='x',user_id=1,scopes=frozenset({'Admin'}))
  body=json.dumps(dict(ExpectedRowVersion='AAAAAAAAAAE=',PICUserID=3)).encode();status=[]
  async def receive():return dict(type='http.request',body=body,more_body=False)
  async def send(m):status.append(m.get('status'))
  scope=dict(type='http',asgi={'version':'3.0'},http_version='1.1',method='POST',path='/api/packaging/items/1/assign',raw_path=b'/api/packaging/items/1/assign',query_string=b'',root_path='',scheme='http',
   headers=[(b'host',b'app:8000'),(b'content-type',b'application/json')],client=('127.0.0.1',1),server=('app',8000))
  main.app.dependency_overrides[get_access_context]=lambda:ctx;self.addCleanup(main.app.dependency_overrides.clear)
  with patch('auth.get_access_context',return_value=ctx),patch.object(g,'perform_group',return_value=dict(GroupItemIDs=[1],Changed=True)),patch.object(n._writer,'submit') as submit:asyncio.run(main.app(scope,receive,send))
  self.assertEqual(status[0],200);submit.assert_called_once_with(n.queue,'PackagingAssigned','x',[1],None,'http://app:8000')
 def test_packaging_actions(self):
  import packaging_api as p,request_groups as g
  ctx=SimpleNamespace(username='x',is_admin=True,permissions=None,can_manage_packaging=True,scopes={'Admin'});told=[]
  with patch.object(n,'notify',side_effect=lambda *a:told.append(a)),patch.object(p,'require'):
   for stage,event in {'Working':None,'Pending Review':'PackagingSubmitted','Approved':'PackagingApproved','Returned':'PackagingReturned','Canceled':None}.items():
    for changed in (True,False):
     told.clear()
     with patch.object(g,'perform_group',return_value=dict(GroupItemIDs=[1,2],Changed=changed)):reply=p.transition(1,p.Transition(ExpectedRowVersion='AAAAAAAAAAE=',TargetStage=stage,Comment='c'),ctx)
     self.assertNotIn('Changed',reply);self.assertEqual(told,[(event,'x',[1,2],'c')] if event and changed else [],stage)
   told.clear()
   with patch.object(g,'perform_group',return_value=dict(GroupItemIDs=[1],Changed=True)):p.assign(1,p.Assignment(ExpectedRowVersion='AAAAAAAAAAE=',PICUserID=3),ctx)
   self.assertEqual(told,[('PackagingAssigned','x',[1])])
 def test_only_new_packaging_requests(self):
  import packaging_api as p
  from uuid import uuid4
  payload=p.ManualRequest(OpportunityID=1,ExpectedRowVersion='AAAAAAAAAAE=',CreationKey=uuid4(),ResponseDue='2026-12-30',items=[dict(OpportunityItemID=2,ExpectedRowVersion='AAAAAAAAAAE=')])
  header={'ID':7,'OpportunityID':1,'ResponseDue':payload.ResponseDue,'RequestNotes':None}
  new,replay=[[],[]],[[header],[{'OpportunityItemID':2,'PackagingRequirement':None}]]
  for first,count in ((new,1),(replay,0)):
   with patch.object(p,'require'),patch.object(p,'execute',side_effect=[first,[[header],[]]]),patch.object(n,'notify') as told:p.manual_create(payload,SimpleNamespace(username='x'))
   self.assertEqual(told.call_count,count)

class Address(unittest.TestCase):
 def test_only_power_automate_over_https(self):
  for url in ('https://prod-12.southeastasia.logic.azure.com:443/workflows/a/triggers/manual/paths/invoke?sig=x',
    'https://default1.2f.environment.api.powerplatform.com/powerautomate/automations/direct/workflows/a?sig=x'):self.assertIsNone(w.url_error(url))
  for url in ('http://prod-1.logic.azure.com/x','https://logic.azure.com.evil.com/x','https://evillogic.azure.com/x','https://127.0.0.1/x',
    'https://a@x.logic.azure.com/x','https://x.logic.azure.com:8443/x','https://x.logic.azure.com/a b','text','https://[x'):self.assertTrue(w.url_error(url),url)

class Settings(unittest.TestCase):
 URL='https://prod-1.logic.azure.com/workflows/a?sig=topsecret'
 def setUp(self):
  import webhook_endpoints_api as a
  from contextlib import contextmanager
  from db import get_raw_cursor
  self.a=a
  with get_raw_cursor() as cur:
   if not cur.execute("SELECT OBJECT_ID('dbo.WebhookEndpoint','U')").fetchval():self.skipTest('Apply sql/182.')
   user=cur.execute("SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess x ON x.UserID=u.ID WHERE x.Scope='Admin' AND u.IsActive=1").fetchone()
  self.ctx=SimpleNamespace(user_id=user.ID,username=user.UserName,is_admin=True)
  # One transaction for the whole test, rolled back at the end.
  opened=get_raw_cursor();self.cur=opened.__enter__();self.cur.execute('SET XACT_ABORT ON; BEGIN TRANSACTION')
  self.addCleanup(opened.__exit__,None,None,None);self.addCleanup(self.cur.execute,'IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
  @contextmanager
  def same(*_):yield self.cur
  self.cur.execute('DELETE dbo.WebhookEndpoint')
  for name in ('transaction','get_raw_cursor'):
   p=patch.object(a,name,same);p.start();self.addCleanup(p.stop)
 def shown(self,key='email'):return next(r for r in self.a.read(self.ctx)['rows'] if r['Purpose']==key)
 def body(self,enabled=True,url=None,key='email',**settings):
  return self.a.EndpointSave(RowVersion=self.shown(key)['RowVersion'],IsEnabled=enabled,WebhookURL=url,Settings=settings)
 def refused(self,status,body,key='email'):
  with self.assertRaises(self.a.HTTPException) as e:self.a.save(key,body,self.ctx)
  self.assertEqual(e.exception.status_code,status,e.exception.detail);self.assertNotIn('topsecret',e.exception.detail)
 def test_save_keep_remove_and_never_return_the_url(self):
  a=self.a;first=self.body(url=self.URL,EmailDomain='example.com',TestTo='me@example.com')
  a.save('email',first,self.ctx);self.refused(409,first)
  again=self.body(EmailDomain='example.com');a.save('email',again,self.ctx);self.refused(409,again)
  self.assertTrue(self.shown()['HasWebhook']);self.assertNotIn('topsecret',str(a.read(self.ctx)))
  target=w.endpoint(self.cur,'email');self.assertEqual((target.url,target.settings.EmailDomain,target.settings.TestTo),(self.URL,'example.com',None))
  rows=self.cur.execute('SELECT TOP(2) WebhookChanged FROM dbo.WebhookEndpointAudit ORDER BY ID DESC').fetchall()
  self.assertEqual([r[0] for r in rows],[False,True])
  for body in (self.body(url='',EmailDomain='example.com'),self.body(url='https://example.com/topsecret',EmailDomain='example.com'),self.body(),
    self.body(EmailDomain='not a domain'),self.body(EmailDomain='example.com',Other=1)):self.refused(422,body)
  a.save('email',self.body(False,'',EmailDomain='example.com'),self.ctx)
  self.assertFalse(self.shown()['HasWebhook']);self.assertIsNone(w.endpoint(self.cur,'email'))
 def test_endpoints_are_separate_and_can_be_tested_while_off(self):
  a=self.a;a.save('attachments',self.body(False,self.URL,'attachments'),self.ctx)
  self.assertFalse(self.shown()['HasWebhook']);self.assertTrue(self.shown('attachments')['HasWebhook'])
  with patch.object(w,'post',return_value=202) as post:self.assertEqual(a.test('attachments',a.EndpointTest(),self.ctx),{'status':202})
  self.assertEqual((post.call_args[0][0],post.call_args[0][1]['folder']),(self.URL,'_Test'))
  with self.assertRaises(a.HTTPException) as e:a.test('email',a.EndpointTest(To='me@example.com'),self.ctx)
  self.assertEqual(e.exception.status_code,422)
  with patch.object(w,'post',side_effect=TimeoutError),self.assertRaises(a.HTTPException) as e:a.test('attachments',a.EndpointTest(),self.ctx)
  self.assertEqual(e.exception.status_code,502);self.assertNotIn('topsecret',e.exception.detail)
 def test_email_switches_and_list(self):
  a=self.a
  if not n.installed(self.cur):self.skipTest('Apply sql/184.')
  a.save('email',self.body(url=self.URL,EmailDomain='example.com',Off=['RecipeAssigned']),self.ctx);self.refused(422,self.body(EmailDomain='example.com',Off=['Other']))
  shown=self.shown();self.assertEqual(shown['Settings']['Off'],['RecipeAssigned']);self.assertEqual(len(shown['Events']),17);self.assertIsNone(shown['Missing'])
  self.cur.execute('DELETE dbo.EmailQueue')
  self.cur.execute("INSERT dbo.EmailQueue(Event,Recipients,Subject,ContentJSON,Status,Attempts,LastError) VALUES('RecipeAssigned','[\"a\",\"b\"]','S','{}','Failed',8,'x')")
  [row]=a.messages('Failed',1,25,self.ctx)['rows'];self.assertEqual((row['Event'],row['To'],row['Error']),('Recipe PIC assigned','a, b','x'));self.assertEqual(a.messages('Sent',1,25,self.ctx)['total'],0)
  with patch.object(n,'wake'):a.send_again(row['ID'],self.ctx)
  self.assertEqual(a.messages('Waiting',1,25,self.ctx)['total'],1)
  with self.assertRaises(a.HTTPException) as e:a.send_again(999999999,self.ctx)
  self.assertEqual(e.exception.status_code,409)

if __name__=='__main__':unittest.main()
