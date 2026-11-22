"""NPD write locking: different recipe items save in parallel; one item, and master edits, still serialize.

Desktop `test` DB only. The transactions write nothing (they only take application locks).
 python tests/python/npd_lock_contract.py
"""
import sys,threading,time,unittest
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
from db import get_raw_cursor
from auth import AccessContext
import npd_api as api

HOLD=1.5

def admin():
 with get_raw_cursor() as cur:
  assert cur.execute('SELECT DB_NAME()').fetchval()=='test'
  row=cur.execute("SELECT TOP(1) u.ID,u.UserName FROM dbo.Users u JOIN dbo.UserAccess a ON a.UserID=u.ID WHERE a.Scope='Admin' AND u.IsActive=1 ORDER BY u.ID").fetchone()
  other=cur.execute("SELECT TOP(1) ID,UserName FROM dbo.Users WHERE IsActive=1 AND ID<>? ORDER BY ID",row[0]).fetchone()
 return AccessContext(row[0],row[1],frozenset({'Admin'})),AccessContext(other[0],other[1],frozenset({'Admin'}))

def wait_while_held(first,second):
 """Seconds the second transaction waits while the first holds its locks for HOLD seconds."""
 held=threading.Event()
 def hold():
  with api.transaction(*first):
   held.set();time.sleep(HOLD)
 worker=threading.Thread(target=hold);worker.start();held.wait(10)
 start=time.perf_counter()
 with api.transaction(*second):waited=time.perf_counter()-start
 worker.join();return waited

class Locking(unittest.TestCase):
 @classmethod
 def setUpClass(cls):cls.a,cls.b=admin()
 def test_different_items_do_not_wait(self):
  self.assertLess(wait_while_held((self.a,1001),(self.b,1002)),0.5)
 def test_same_item_waits(self):
  self.assertGreater(wait_while_held((self.a,1001),(self.b,1001)),HOLD*0.8)
 def test_master_edit_waits_for_sheet_work(self):
  self.assertGreater(wait_while_held((self.a,1001),(self.b,None)),HOLD*0.8)
 def test_sheet_work_waits_for_master_edit(self):
  self.assertGreater(wait_while_held((self.a,None),(self.b,1001)),HOLD*0.8)

if __name__=='__main__':
 if '--measure' in sys.argv:
  a,b=admin()
  print({'different_items_wait_s':round(wait_while_held((a,1001),(b,1002)),2),'same_item_wait_s':round(wait_while_held((a,1001),(b,1001)),2),
         'old_global_lock_wait_s':round(wait_while_held((a,None),(b,None)),2)})
 else:unittest.main()
