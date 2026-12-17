"""Ingredients Master / Ingredient Pricing Excel Local Update contracts. No database writes."""
import io,json,sys,unittest,zipfile
from pathlib import Path
from datetime import date,datetime
from decimal import Decimal
from unittest.mock import patch
from xml.etree import ElementTree as E
sys.path.insert(0,str(Path(__file__).resolve().parents[2]/"core"))
import npd_master_excel as m
import packaging_master_excel_api as shared
from auth import AccessContext
from fastapi import HTTPException

NS={"s":"http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
class FakeCursor:
 """Resolves code lookups in order; each lookup returns one ID."""
 def __init__(self,*ids):self.ids=list(ids)
 def execute(self,sql,*params):self.last=(sql,params);return self
 def fetchall(self):return [(self.ids.pop(0),)] if self.ids else []

def layout(entity,columns):
 return shared.View(layout=dict(columns=columns,filters=["search","status"],values={"search":"Sa"},sort=[{"column":"Description","direction":"asc"}]))

class Contracts(unittest.TestCase):
 def setUp(self):
  self.admin=AccessContext(1,"Admin",frozenset({"Admin"}))
  self.ingredient=m.normalize_row("ingredients",dict(ID=7,RowVersion=b"\0"*7+b"\1",IngredientCode="ING-0000000007",Description="Salt",
   GradeNature="Fine",Origin="Vietnam",BaseUoM="KG",Status="Active",CreatedAt=datetime(2026,11,1,1,0),CreatedByName="admin",UpdatedAt=None,UpdatedByName=None))
  self.price=m.normalize_row("ingredient-prices",dict(ID=3,IngredientID=7,RowVersion=b"\0"*7+b"\2",IngredientCode="ING-0000000007",Description="Salt",BaseUoM="KG",
   VendorName="Vendor A",UnitPrice=Decimal("12.500000"),CurrencyCode="VND",PriceUnit="KG",QuantityFrom=Decimal("0.000000"),QuantityTo=None,
   EffectiveFrom=date(2026,11,1),EffectiveTo=None,ExchangeRateToUSD=None,Status="Active",CreatedAt=None,CreatedByName=None,UpdatedAt=None,UpdatedByName=None))
 def edit(self,source,**kw):
  return shared.Edit(**{**dict(row=3,command="U",id=source["_ID"],version=source["RowVersion"],changes={}),**kw})

 def test_workbook_layout_required_and_hidden(self):
  for entity,columns in (("ingredients",["Description","Status"]),("ingredient-prices",["Status"])):
   data=dict(rows=[self.ingredient if entity=="ingredients" else self.price],total=1,dropdowns={"Command":["C","U"],"Status":["Active","Block"],"BaseUoM":["KG"],"PriceUnit":["KG"]})
   blob=m.build(entity,layout(entity,columns),data,"http://localhost:8000")
   with zipfile.ZipFile(io.BytesIO(blob)) as z,zipfile.ZipFile(shared.TEMPLATE) as original:
    self.assertEqual(z.read("xl/vbaProject.bin"),original.read("xl/vbaProject.bin"))
    sheet=E.fromstring(z.read("xl/worksheets/sheet1.xml"))
    rows=sheet.findall("s:sheetData/s:row",NS)
    keys=[c.find("s:is/s:t",NS).text for c in rows[1]]
    headers=[c.find("s:is/s:t",NS).text for c in rows[0]]
    cols=sheet.findall("s:cols/s:col",NS)
    for key in m.REQUIRED[entity]:
     self.assertNotEqual(cols[keys.index(key)].get("hidden"),"1",key);self.assertTrue(headers[keys.index(key)].endswith(" *"))
    for key in ("_ID","_RowVersion","_Original"):self.assertEqual(cols[keys.index(key)].get("hidden"),"1")
    self.assertTrue(headers[keys.index("CreatedByName")].endswith("[display]"))
    config=z.read("xl/worksheets/sheet3.xml").decode()
    self.assertIn(">"+entity+"<",config);self.assertIn(">master-6<",config)
    controls=z.read("xl/worksheets/sheet2.xml").decode()
    self.assertIn(m.CONFIG[entity]["title"]+" Excel Local Update",controls);self.assertIn("Ingredient (Pricing only)",controls)
   if entity=="ingredients":self.assertEqual(keys[1],"InternalCode");self.assertNotIn("IngredientCode",keys);self.assertTrue(headers[1].endswith("[display]"))
   else:self.assertNotIn("Description",keys);self.assertEqual((headers[keys.index("IngredientCode")],headers[keys.index("InternalCode")]),("Ingredient *","Internal code [display]"))

 def test_invalid_layout_rejected(self):
  shared_layout=layout("ingredients",["IngredientCode","Description"]).layout;m.check_shared_layout("ingredients",shared_layout)
  self.assertIn("[IngredientCode]",m.order_by("ingredients",'[{"column":"IngredientCode","direction":"asc"}]'))
  with self.assertRaises(ValueError):m.build("ingredients",layout("ingredients",["MaterialCode"]),dict(rows=[],total=0,dropdowns={}),"http://localhost")

 def test_decimal_and_date_snapshot_match_cells(self):
  original=json.loads(self.price["_Original"])
  self.assertEqual((self.price["UnitPrice"],self.price["QuantityFrom"]),("12.5","0"))
  self.assertEqual(original["UnitPrice"],self.price["UnitPrice"]);self.assertEqual(self.price["EffectiveFrom"],"2026-11-01")
  self.assertEqual(self.ingredient["CreatedAt"],"2026-11-01 08:00 AM")

 def test_ingredient_partial_update_preserves_values(self):
  body=m.prepare("ingredients",self.edit(self.ingredient,changes={"Origin":"Thailand"}),self.ingredient,FakeCursor(5))
  self.assertEqual((body.ID,body.Description,body.Origin,body.GradeNature,body.BaseUoMID,body.Status),(7,"Salt","Thailand","Fine",5,"Active"))
  self.assertEqual(body.RowVersion,self.ingredient["RowVersion"])
  cleared=m.prepare("ingredients",self.edit(self.ingredient,changes={"GradeNature":None,"Status":None}),self.ingredient,FakeCursor(5))
  self.assertEqual((cleared.GradeNature,cleared.Status),("","Active"))

 def test_create_defaults_and_required(self):
  body=m.prepare("ingredients",shared.Edit(row=4,command="C",changes={"Description":"Pepper"}),{},FakeCursor(5))
  self.assertIsNone(body.ID);self.assertEqual((body.Status,body.Origin),("Active",""))
  with self.assertRaisesRegex(ValueError,"Description is required"):m.prepare("ingredients",shared.Edit(row=4,command="C",changes={"BaseUoM":"KG"}),{},FakeCursor())
  with self.assertRaisesRegex(ValueError,"not found"):m.prepare("ingredients",shared.Edit(row=4,command="C",changes={"Description":"Pepper","BaseUoM":"XX"}),{},FakeCursor())

 def test_price_resolves_codes_exact_decimals_and_dates(self):
  body=m.prepare("ingredient-prices",self.edit(self.price,changes={"UnitPrice":"12345.123456","EffectiveTo":"2026-12-31"}),self.price,FakeCursor(8,9,10))
  self.assertEqual((body.IngredientID,body.VendorID,body.CurrencyID,body.PriceUoMID),(7,8,9,10))
  self.assertEqual(body.UnitPrice,Decimal("12345.123456"));cur=FakeCursor(7);cur.execute=lambda sql,*p:(self.assertEqual(p,("Salt, fine",)) if "NPDIngredient" in sql else None) or cur;cur.fetchall=lambda:[(7,)];m.prepare("ingredient-prices",self.edit(self.price,changes={"IngredientCode":" Salt, fine "}),self.price,cur);self.assertEqual(body.EffectiveTo,date(2026,12,31));self.assertIsNone(body.QuantityTo)

 def test_price_rejects_serial_dates_ranges_and_text_numbers(self):
  for changes,error in (({"EffectiveFrom":"46327"},"date"),({"UnitPrice":"abc"},"numeric"),({"QuantityTo":"0"},"")):
   with self.assertRaisesRegex(ValueError,error):m.prepare("ingredient-prices",self.edit(self.price,changes=changes),self.price,FakeCursor(8,9,10))

 def test_readonly_unknown_and_stale_rejected(self):
  for edit,source in ((self.edit(self.price,changes={"Description":"x"}),self.price),(self.edit(self.ingredient,changes={"IngredientCode":"ING-1"}),self.ingredient),
                      (self.edit(self.ingredient,version="old",changes={"Origin":"x"}),self.ingredient),(self.edit(self.ingredient,changes={"Origin":"x"}),{})):
   with self.assertRaises(ValueError):m.prepare("ingredients" if source is not self.price else "ingredient-prices",edit,source,FakeCursor(1,2,3,4))

 def test_save_requires_edit_permission(self):
  viewer=AccessContext(2,"Viewer",frozenset(),permissions={"ingredients":"display","ingredient-prices":"display"})
  with self.assertRaises(HTTPException) as caught:m.save("ingredients",shared.Batch(template_version="master-6",rows=[self.edit(self.ingredient,changes={"Origin":"x"})]),viewer)
  self.assertEqual(caught.exception.status_code,403)
  m.require_read(viewer,"ingredients")

 def test_ingredient_profile_cells(self):
  import ingredient_excel as x
  self.enterContext(patch.object(x,"groups",lambda cur:[dict(Code="FLV",Name="Flavoring",Status="Active"),dict(Code="SSN",Name="Seasoning",Status="Active"),dict(Code="EXT",Name="Extract",Status="Block")]))
  class Types(FakeCursor):
   def fetchall(self):return [("Milk","Milk"),("Soybean","Soybean"),("SO2","SO2 > 10ppm"),("TreeNut","Tree nut")]
  for text,expected in (("none",("None",[])),("Milk, soya; tree nut",("Contains",[("Milk",None),("Soybean",None),("TreeNut",None)])),
                        ("SO2 > 10ppm (Max 30 ppm, dry (powder)), Milk",("Contains",[("SO2","Max 30 ppm, dry (powder)"),("Milk",None)]))):
   status,found=x.read_allergens(Types(),text);self.assertEqual((status,[(a["AllergenKey"],a["Detail"]) for a in found]),expected)
  for text in (None,"Lupin","may contain milk","Milk (trace","no milk",",","None, Milk"):
   with self.assertRaises(ValueError,msg=text):x.read_allergens(Types(),text)
  recorded=dict(RowVersion="P1",GroupCode="FLV",SupplierID=4,InternalSpec="2001",AllergenStatus="Contains",Allergens=[dict(AllergenKey="Milk",Detail=None)],
   Factories=[dict(Factory="CPC",SAPName="A",SAPCode="1")])
  source={**self.ingredient,"RowVersion":self.ingredient["RowVersion"]+":P1"}
  send=lambda **changes:m.prepare("ingredients",self.edit(source,changes=changes),source,FakeCursor(5,9),recorded)
  self.assertIsNone(send(Origin="Thailand").Profile)
  body=send(InternalSpec=200000014764.0,MoistureMaxPct="max 10%",CPCSAPCode=2,NinjaSAPName="B",GroupName="Seasoning")
  self.assertEqual(body.RowVersion,self.ingredient["RowVersion"])
  p=body.Profile;self.assertEqual((p.RowVersion,p.InternalSpec,p.MoistureMaxPct,p.GroupCode,p.SupplierID,p.Allergens[0].AllergenKey,p.SupplierCode),("P1","200000014764","max 10%","SSN",4,"Milk",None))
  self.assertEqual([(f.Factory,f.SAPName,f.SAPCode) for f in p.Factories],[("CPC","A","2"),("Ninja","B",None)])
  p=send(HalalExpiryDate=46387.0,BRCExpiryDate="2027-01-31",HalalCertStatus="Certified",DocSpec="Yes",DocCoAComments="by mail",MarketNotComply="ID").Profile
  self.assertEqual({c.CertType:str(c.ExpiryDate) for c in p.Certificates},{"Halal":"2026-12-31","BRC":"2027-01-31"})
  self.assertEqual((sorted((d.DocKey,d.Received,d.Comments) for d in p.Documents),p.MarketNotComply),([("CoA",None,"by mail"),("Spec","Yes",None)],"ID"))
  for bad in ("31/12/2026","No need","12026"):
   with self.assertRaises(ValueError,msg=bad):send(KosherExpiryDate=bad)
  self.assertEqual((send(NewSupplierName="New").Profile.SupplierID,send(SupplierName=None).Profile.SupplierID),(None,None))
  for bad in (dict(GroupName="Other"),dict(GroupName="Extract"),dict(SupplierCode=None),dict(IngredientNo="x"),dict(InternalCode="RM.FLV-0001-AAA"),dict(GMO="maybe"),dict(Missing="x"),dict(ApplicationNote="\u1ea1"*6000)):
   with self.assertRaises(ValueError,msg=str(bad)[:60]):send(**bad)
  # A workbook downloaded before these columns existed may still save ingredient fields, never profile fields.
  old=lambda **changes:m.prepare("ingredients",self.edit(self.ingredient,changes=changes),source,FakeCursor(5),recorded)
  self.assertIsNone(old(Origin="x").Profile)
  with self.assertRaisesRegex(ValueError,"conflict"):old(GMO="Y")

 def test_profile_rules(self):
  from ingredient_profile import Profile
  self.assertIsNone(Profile(InternalSpec=" ",GroupCode="").GroupCode)
  for bad in (dict(AllergenStatus="Contains"),dict(Allergens=[{"AllergenKey":"Milk"}]),dict(IngredientNo=0),dict(SupplierID=1,NewSupplierName="x"),dict(SAPCode="1"),dict(PalmOil="Y"),dict(PalmOil="Y",Hydrogenation="Not applicable"),
   dict(Certificates=[dict(CertType="BRC",Agency="x")]),dict(Documents=[dict(DocKey="Spec",Received="SPEC")])):
   with self.assertRaises(ValueError):Profile(**bad)

 def test_validation_messages_are_readable(self):
  from pydantic import ValidationError
  try:m.Price(IngredientID=1,VendorID=1,CurrencyID=1,UnitPrice="1",PriceUoMID=1,QuantityFrom="5",QuantityTo="2",EffectiveFrom=date(2026,1,1))
  except ValidationError as exc:self.assertEqual(m.message(exc),"Quantity to is exclusive and must exceed quantity from.")

 def test_shared_router_dispatches_npd_entities(self):
  with patch("npd_master_excel.save",return_value={"results":[]}) as save:
   shared.save("ingredients",shared.Batch(template_version="master-6",rows=[self.edit(self.ingredient,changes={"Origin":"x"})]),self.admin)
  save.assert_called_once()
if __name__=="__main__":unittest.main()
