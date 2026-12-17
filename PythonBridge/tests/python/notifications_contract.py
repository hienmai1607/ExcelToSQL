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
 def target(self):
  return w.Endpoint(self.url,w.EmailSettings(EmailDomain='example.com'))
 def test_addresses(self):
  self.assertEqual(n.addresses(['b.user','a@other.com','bad name','x;y'],'example.com'),['a@other.com','b.user@example.com'])
  self.assertEqual(n.addresses(['b.user'],None),[])
 def test_user_text_is_escaped_and_test_mode_redirects(self):
  m=n.message('E',['a@example.com'],'New\r\nrequest','Hi',{'Notes':'<script>','Empty':None},'http://x/"')
  self.assertEqual((m['to'],m['subject']),('a@example.com','New request'))
  self.assertIn('&lt;script&gt;',m['bodyHtml']);self.assertNotIn('Empty',m['bodyHtml']);self.assertIn('&quot;',m['bodyHtml'])
  m=n.message('E',['a@example.com'],'S','Hi',{},test_to='me@example.com')
  self.assertEqual((m['to'],m['subject']),('me@example.com','[TEST] S'));self.assertIn('a@example.com',m['bodyHtml'])
 def test_post_failures_never_show_the_address(self):
  self.assertEqual(w.post(self.url,{'a':1}),202);self.assertEqual(Flow.received,[{'a':1}])
  for status in (401,500,302):
   Flow.status=status
   with self.assertRaises(Exception) as e:w.post(self.url,{})
   self.assertEqual(w.reason(e.exception),f'the flow answered {status}')
 def test_new_request_message_from_the_database(self):
  from db import get_raw_cursor
  with get_raw_cursor() as cur:row=cur.execute('SELECT TOP(1) ID,RequestNumber FROM dbo.PackagingConfigurationRequest ORDER BY ID DESC').fetchone()
  if not row:self.skipTest('No Packaging Request available.')
  with patch.object(n,'endpoint',return_value=self.target()):n.packaging_request_created(row.ID,'http://app:8000/')
  m=Flow.received[0];self.assertIn('http://app:8000/workbench/requests/'+row.RequestNumber,m['bodyHtml'])
  self.assertTrue(m['to'].endswith('@example.com'));self.assertIn(row.RequestNumber,m['subject'])
  Flow.status=500
  with self.assertLogs('bridge.notifications','WARNING') as log,patch.object(n,'endpoint',return_value=self.target()):n.packaging_request_created(row.ID,'http://app/')
  self.assertNotIn('secret',str(log.output));Flow.received=[]
  with patch.object(n,'endpoint',return_value=None):n.packaging_request_created(row.ID,'http://app/')
  self.assertEqual(Flow.received,[])
 def test_endpoint_schedules_only_new_requests(self):
  import packaging_api as p
  from uuid import uuid4
  from fastapi import BackgroundTasks
  payload=p.ManualRequest(OpportunityID=1,ExpectedRowVersion='AAAAAAAAAAE=',CreationKey=uuid4(),ResponseDue='2026-12-30',items=[dict(OpportunityItemID=2,ExpectedRowVersion='AAAAAAAAAAE=')])
  ctx,req=SimpleNamespace(username='x'),SimpleNamespace(base_url='http://app/')
  header={'ID':7,'OpportunityID':1,'ResponseDue':payload.ResponseDue,'RequestNotes':None}
  new,replay=[[],[]],[[header],[{'OpportunityItemID':2,'PackagingRequirement':None}]]
  for first,count in ((new,1),(replay,0)):
   tasks=BackgroundTasks()
   with patch.object(p,'require'),patch.object(p,'execute',side_effect=[first,[[header],[]]]):p.manual_create(payload,ctx,req,tasks)
   self.assertEqual(len(tasks.tasks),count)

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

if __name__=='__main__':unittest.main()
