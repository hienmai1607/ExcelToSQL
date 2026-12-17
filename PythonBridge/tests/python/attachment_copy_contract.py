"""SharePoint copies of attachments: names, message and status. Database changes roll back; nothing is sent."""
import base64,os,sys,tempfile,unittest
from contextlib import contextmanager
from datetime import datetime,timedelta
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
from uuid import uuid4
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
import attachment_copy as c, webhook_endpoints as w

class Names(unittest.TestCase):
 def test_safe_names(self):
  for raw,name in (('Northstar','Northstar'),(' A/B: "C"? ','A_B_ _C_'),('Co. Ltd.','Co. Ltd'),('..','Unknown'),(None,'Unknown'),('CON','CON_'),('~$x','$x'),('Công ty','Công ty')):
   self.assertEqual(c.safe_name(raw),name)
 def test_same_names_stay_apart_and_stable(self):
  def f(i,name,req='PCR-1'):return SimpleNamespace(ID=i,OriginalName=name,RequestNumber=req)
  rows=[f(1,'spec.pdf'),f(2,'SPEC.pdf'),f(3,'spec (2).pdf'),f(4,'spec.pdf','PCR-2')]
  names=c.file_names(rows)
  self.assertEqual(len({n.casefold() for n in names.values()}),4)
  self.assertEqual((names['1'],names['2'],names['4']),('PCR-1 spec.pdf','PCR-1 SPEC (2).pdf','PCR-2 spec.pdf'))
  for n in range(1,4):self.assertEqual(c.file_names(rows[:n]),{k:v for k,v in names.items() if int(k)<=n})
 def test_base_folder_rules(self):
  self.assertEqual(w.AttachmentSettings(BaseFolder='Presales/Files').BaseFolder,'Presales/Files')
  for bad in ('a:b','a\\b','a?'):
   with self.assertRaises(ValueError):w.AttachmentSettings(BaseFolder=bad)

class Copies(unittest.TestCase):
 def setUp(self):
  import db
  self.temp=tempfile.TemporaryDirectory(prefix='bridge-copies-');self.addCleanup(self.temp.cleanup)
  p=patch.dict(os.environ,{'ATTACHMENT_ROOT':self.temp.name});p.start();self.addCleanup(p.stop)
  opened=db.get_raw_cursor();self.cur=opened.__enter__();self.cur.execute('SET XACT_ABORT ON; BEGIN TRANSACTION')
  self.addCleanup(opened.__exit__,None,None,None);self.addCleanup(self.cur.execute,'IF @@TRANCOUNT>0 ROLLBACK TRANSACTION')
  if not c.installed(self.cur):self.skipTest('Apply sql/183.')
  self.item=self.cur.execute("""SELECT TOP(1) i.ID,r.RequestNumber,r.OpportunityNumber,k.CustomerName FROM dbo.PackagingConfigurationRequestItem i
   JOIN dbo.PackagingConfigurationRequest r ON r.ID=i.RequestID JOIN dbo.Customer k ON k.ID=r.CustomerID ORDER BY i.ID DESC""").fetchone()
  if not self.item:self.skipTest('No Packaging Request available.')
  self.cur.execute('DELETE dbo.PackagingAttachmentCopy; DELETE dbo.PackagingItemAttachment')
  @contextmanager
  def same():yield self.cur
  p=patch.object(db,'get_raw_cursor',same);p.start();self.addCleanup(p.stop)
  self.target=w.Endpoint('https://x.logic.azure.com/a',w.AttachmentSettings(BaseFolder='Presales'))
  p=patch.object(c,'endpoint',side_effect=lambda *_:self.target);p.start();self.addCleanup(p.stop)
 def attach(self,name='spec.pdf',body=b'%PDF-1',minutes=0):
  key,identity=str(uuid4()),str(uuid4())
  if body is not None:(Path(self.temp.name)/key).write_bytes(body)
  self.cur.execute("""INSERT dbo.PackagingItemAttachment(ID,ItemID,OriginalName,StorageProvider,StorageKey,ContentType,SizeBytes,SHA256,UploadedBy,UploadedAt)
   VALUES(?,?,?,'local',?,'application/pdf',6,?,(SELECT TOP(1) ID FROM dbo.Users),?)""",identity,self.item.ID,name,key,'a'*64,datetime(2026,1,1)+timedelta(minutes=minutes))
  return identity
 def status(self,identity):return self.cur.execute('SELECT Status,Attempts,LastError,TargetPath FROM dbo.PackagingAttachmentCopy WHERE AttachmentID=?',identity).fetchone()
 def test_copy_fail_retry_and_skip(self):
  one=self.attach()
  with patch.object(c,'post',side_effect=TimeoutError):self.assertEqual(c.copy(one),(False,'TimeoutError',True))
  self.assertEqual(tuple(self.status(one))[:3],('Failed',1,'TimeoutError'));self.assertEqual(c.counts(self.cur),{'Pending':1,'Failed':1})
  with patch.object(c,'post',return_value=200) as post:
   self.assertEqual(c.copy(one),(True,None,False));self.assertEqual(c.copy(one),(False,None,False))
  self.assertEqual(post.call_count,1);sent=post.call_args[0][1]
  folder='/'.join(['Presales',c.safe_name(self.item.CustomerName),self.item.OpportunityNumber])
  self.assertEqual((sent['folder'],sent['fileName'],base64.b64decode(sent['contentBase64'])),(folder,self.item.RequestNumber+' spec.pdf',b'%PDF-1'))
  self.assertEqual(tuple(self.status(one)),('Copied',2,None,folder+'/'+sent['fileName']))
  two=self.attach(minutes=1)
  with patch.object(c,'post',return_value=202) as post:c.copy(two)
  self.assertEqual((self.status(two).Status,post.call_args[0][1]['fileName']),('Accepted',self.item.RequestNumber+' spec (2).pdf'))
 def test_off_sends_nothing_and_missing_file_does_not_block_others(self):
  import webhook_endpoints_api as api
  lost,good=self.attach(body=None),self.attach('b.pdf',minutes=1)
  self.target=None
  with patch.object(c,'post') as post:c.copy_uploaded(good)
  post.assert_not_called();self.target=w.Endpoint('https://x.logic.azure.com/a',w.AttachmentSettings())
  with patch.object(c,'post',return_value=200),patch.object(api,'get_raw_cursor',__import__('db').get_raw_cursor),patch.object(w,'endpoint',return_value=self.target):
   result=api.copy_missing(SimpleNamespace(is_admin=True))
  self.assertEqual(result,{'copied':1,'error':'the file is missing on the server','Pending':1,'Failed':1})
  self.assertEqual((self.status(lost).Status,self.status(good).Status),('Failed','Copied'))

if __name__=='__main__':unittest.main()
