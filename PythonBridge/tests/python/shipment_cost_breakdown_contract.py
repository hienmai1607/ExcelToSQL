"""Calculator lines of the Logistics, Co-Man and Others costs (migration 180). The SQL checks only read data."""
import json,sys,unittest
from decimal import Decimal as D
from pathlib import Path
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/'core'))
from pydantic import ValidationError
from shipment_fields import BREAKDOWNS, ShipmentCostInfo
from shipment_ownership import effective_shipment, validate_child_others

F='FreightUSDPerContainer'
LINES=[{'Name':'Ocean freight','Amount':'1500.10'},{'Name':'BAF','Amount':'50.2'}]
def cost(lines,key=F,total=None,owner='CostBreakdown'):
 return {owner:{key:lines},**({key:total} if total is not None else {})}

class Model(unittest.TestCase):
 def test_cost_is_the_sum_of_its_lines(self):
  self.assertEqual(ShipmentCostInfo(**cost(LINES)).FreightUSDPerContainer,D('1550.30'))
  self.assertEqual(ShipmentCostInfo(**cost(LINES,total='1550.3')).FreightUSDPerContainer,D('1550.30'))
  self.assertEqual(ShipmentCostInfo(FreightUSDPerContainer='12').FreightUSDPerContainer,D(12))
 def test_every_listed_cost_exists(self):
  for owner,keys in BREAKDOWNS.items():
   for key in keys:self.assertEqual(getattr(ShipmentCostInfo(**cost([{'Name':'A','Amount':'1.5'}],key,owner=owner)),key),D('1.5'),key)
 def test_bad_lines_are_rejected(self):
  for value in (cost(LINES,total='1'),cost([]),cost([{'Name':' ','Amount':'1'}]),cost([{'Name':'A','Amount':'1.234'}]),
    cost([{'Name':'A','Amount':'-1'}]),cost([{'Name':'A','Amount':'1','Extra':1}]),cost(LINES,'DutyPct'),cost(LINES,'InitialDesignUSD'),
    cost([{'Name':'A','Amount':'60'},{'Name':'B','Amount':'41'}],'BrokerFeePct'),
    {'OthersBreakdown':{'InitialDesignUSD':[{'Name':'A','Amount':'1'}],'InitialDesignCustomer':[{'Name':'A','Amount':'1'}]}}):
   with self.subTest(value),self.assertRaises(ValidationError):ShipmentCostInfo(**value)
 def test_mix_child_owns_only_its_others_lines(self):
  others=cost(LINES,'OtherFixedCostsUSD','1550.30','OthersBreakdown')
  validate_child_others(others)
  with self.assertRaises(ValueError):validate_child_others(cost(LINES))
  shared={**cost(LINES,total='1550.30'),'OthersBreakdown':{'InitialDesignUSD':[{'Name':'Parent','Amount':'1'}]}}
  child=effective_shipment({'ParentItemID':1,'ShipmentCostInfo':shared,'OwnShipmentCostInfo':others})
  self.assertEqual((child['CostBreakdown'],child['OthersBreakdown']),(shared['CostBreakdown'],others['OthersBreakdown']))
  self.assertNotIn('OthersBreakdown',effective_shipment({'IsMixParent':True,'ShipmentCostInfo':shared}))

class Excel(unittest.TestCase):
 def test_typed_or_cleared_cost_drops_its_lines_only(self):
  from opportunity_excel_api import merge_shipment
  broker={'BrokerFeePct':[{'Name':'A','Amount':'2'}]}
  saved={F:'1550.30','BrokerFeePct':'2','CostBreakdown':{F:LINES,**broker}}
  for typed in ('900',None):
   merged=merge_shipment(None,{'ShipmentCostInfo':json.dumps(saved)},{F:typed},{})
   self.assertEqual(list(merged['CostBreakdown']),['BrokerFeePct'],typed)
  self.assertEqual(sorted(merge_shipment(None,{'ShipmentCostInfo':json.dumps(saved)},{'InterestDays':'30'},{})['CostBreakdown']),['BrokerFeePct',F])

class SqlValidator(unittest.TestCase):
 @classmethod
 def setUpClass(cls):
  from db import get_raw_cursor
  cls.cursor=staticmethod(get_raw_cursor)
  with get_raw_cursor() as cur:
   if '-- Cost breakdowns (180)' not in (cur.execute("SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityShipment_Validate'))").fetchval() or ''):
    raise unittest.SkipTest('Apply sql/180 to run the SQL checks.')
   row=cur.execute("""SELECT TOP(1) i.ID FROM dbo.OpportunityItem i WHERE i.ParentItemID IS NULL
     AND NOT EXISTS(SELECT 1 FROM dbo.OpportunityMixSnapshot m WHERE m.ParentItemID=i.ID) ORDER BY i.ID""").fetchone()
   if not row:raise unittest.SkipTest('No root Opportunity item available.')
   cls.item=row[0]
 def check(self,value):
  with self.cursor() as cur:cur.execute('EXEC dbo.usp_OpportunityShipment_Validate ?,?',self.item,json.dumps(value))
 def test_what_the_api_sends_passes(self):
  for value in (cost(LINES),cost([{'Name':'Fee','Amount':'2'}],'BrokerFeePct'),cost(LINES,'OtherFixedCostsUSD',owner='OthersBreakdown')):
   self.check(ShipmentCostInfo(**value).model_dump(mode='json',exclude_none=True))
  self.check({F:'12','CostBreakdown':None})
 def test_invalid_lines_are_rejected(self):
  cases={'match the sum':[cost(LINES,total='4'),cost(LINES)],'1 to 50':[cost([],total='1')],
   'needs a name':[cost([{'Name':' ','Amount':'1'}],total='1'),cost([{'Name':'A','Amount':'1.234'}],total='1.23'),cost([{'Amount':'1'}],total='1')],
   'Unknown or duplicate cost breakdown':[cost(LINES,'DutyPct','1'),cost(LINES,F,'1550.30','OthersBreakdown')],
   'Unknown or duplicate cost line':[cost([{'Name':'A','Amount':'1','Extra':'x'}],total='1')],
   'JSON objects':[{'CostBreakdown':[1]}],'list of lines':[{'CostBreakdown':{F:'x'},F:'1'}]}
  for message,values in cases.items():
   for value in values:
    with self.subTest(message,value=value),self.assertRaisesRegex(Exception,message):self.check(value)

if __name__=='__main__':unittest.main()
