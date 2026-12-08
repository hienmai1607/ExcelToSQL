"""Allow-listed packaging master layouts shared by profile and read endpoints."""
from typing import Literal, Annotated
from pallet_fields import PALLET_CAPACITY_LABELS
from supplier_geometry import SUPPLIER_FIELDS
from pydantic import BaseModel, ConfigDict, Field, model_validator
Entity=Literal["materials","prices","raw-materials","raw-prices","raw-grades","products","vendors","uoms","pallets","packaging-types"]
AUDIT={"CreatedAt":"Created at","CreatedByName":"Created by","UpdatedAt":"Updated at","UpdatedByName":"Updated by"}
COLUMNS={
 "packaging-types":{"ParentType":"Parent Types","PackagingOrder":"Order","PackagingType":"Packaging Type","Shipping":"Shipping","FinalComponent":"Single","CopyDim":"Copy Dim.","Status":"Status",**AUDIT},
 "pallets":{"PalletPriceUSDPerEA":"Pallet price ($/EA)","UnitOfMeasure":"UoM","Width":"Width","Length":"Length","PalletAreaMM2":"Pallet area (mm²)","PalletSize":"Pallet size",**PALLET_CAPACITY_LABELS,"ConversionStatus":"Conversion status","Status":"Status",**AUDIT},
 "uoms":{"UoMCode":"UoM code","UoMName":"UoM name","Category":"Category","BaseFactor":"Factor to category base unit","Status":"Status",**AUDIT},
 "vendors":{"VendorName":"Vendor name","NPDCode":"NPD Code","Address":"Address","CurrencyCode":"Currency","Status":"Status",**AUDIT},
 "products":{"IsMix":"Product Mix","CustomerName":"Customer","Category":"Category","ProductCode":"Product code","ProductName":"Product name","WeightGrams":"Weight (g)","WeightOz":"Weight (oz)","ShelfLifeDays":"Shelf life (days)","Status":"Status",**AUDIT},
 "materials":{"MaterialCode":"Material code","MaterialName":"Material name","Description":"Description","UnitOfMeasure":"Base UoM","Status":"Status",**AUDIT},
 "prices":{"VendorName":"Vendor","MaterialCode":"Material","MaterialName":"Material name","CurrencyCode":"Vendor currency","ExchangeRateToUSD":"Exchange rate (Vendor currency per USD)","UnitUSDPrice":"Unit USD price","BaseUoM":"Price UoM","QuantityFrom":"Quantity from","QuantityTo":"Quantity to","UnitPrice":"Unit price (Vendor currency)","EffectiveFrom":"Effective from","EffectiveTo":"Effective to","Status":"Status",**AUDIT},
}
FILTERS={"uoms":{"search","status","created_by"},"vendors":{"search","status","created_by"},"products":{"search","status","created_by"},"materials":{"search","status","created_by"},"prices":{"search","status","material_id","currency_id","as_of","created_by"}}
PRODUCT_REQUIRED_COLUMNS=("CustomerName","ProductName","Category","WeightGrams")
MASTER_REQUIRED_COLUMNS={"uoms":("UoMCode","Category","BaseFactor"),"vendors":("VendorName",),
 "products":PRODUCT_REQUIRED_COLUMNS,
 "materials":("MaterialName","UnitOfMeasure"),
 "prices":("MaterialCode","CurrencyCode","BaseUoM","QuantityFrom","UnitPrice","EffectiveFrom")}
COLUMNS["prices"].update(MaterialBaseUoM="Material Base UoM",ConversionFactor="Conversion factor",
 BaseUnitPrice="Base unit price (Vendor currency)",BaseUnitUSDPrice="Base unit USD price",ConversionStatus="Conversion status")
for raw, original in (("raw-materials","materials"),("raw-prices","prices")):
 COLUMNS[raw]=dict(COLUMNS[original])
 FILTERS[raw]=set(FILTERS[original])
 MASTER_REQUIRED_COLUMNS[raw]=MASTER_REQUIRED_COLUMNS[original]
COLUMNS["materials"].update(MaterialDimensionID="Material dimension ID",MaterialD1="Material D1",MaterialD2="Material D2",MaterialD3="Material D3",MaterialDimensionsNeedsReview="Dimensions need review")

COLUMNS["raw-materials"].pop("Description",None)
COLUMNS["raw-materials"]["Origin"]="Origin"
COLUMNS["raw-materials"]["GradeName"]="Grade"
COLUMNS["materials"]["PackagingType"]="Packaging Type"
COLUMNS["materials"].pop("Description",None)
COLUMNS["materials"].update(TareWeight="Tare weight",TareWeightBasis="Tare basis",MaxPayloadKG="Max gross payload (kg)")
COLUMNS["raw-grades"]={"ParentGradeName":"Parent grade","GradeName":"Grade name","FinalGrade":"Final grade","Status":"Status",**AUDIT}
FILTERS["raw-grades"]={"search","status","created_by"}
MASTER_REQUIRED_COLUMNS["raw-grades"]=("GradeName","FinalGrade")
FILTERS["pallets"]={"search","status","created_by"}
MASTER_REQUIRED_COLUMNS["pallets"]=("UnitOfMeasure","Width","Length")
FILTERS["packaging-types"]={"search","status","created_by"}
MASTER_REQUIRED_COLUMNS["packaging-types"]=("PackagingType","FinalComponent","Shipping")
from packaging_orders import TYPE_FLAGS
COLUMNS["packaging-types"]={k:v for k,v in COLUMNS["packaging-types"].items() if k not in ("PackagingOrder","CopyDim")}
COLUMNS["packaging-types"].update({key:("Palletization" if key=="Palletization" else order) for key,order in TYPE_FLAGS.items()})

class MasterSort(BaseModel):
 model_config=ConfigDict(extra="forbid")
 column:str=Field(max_length=40)
 direction:Literal["asc","desc"]="asc"
ColumnWidth = Annotated[int, Field(ge=80, le=800, strict=True)]
class MasterLayout(BaseModel):
 column_widths: dict[str, ColumnWidth] = Field(default_factory=dict,max_length=64)
 model_config=ConfigDict(extra="forbid")
 columns:list[str]=Field(min_length=1,max_length=32)
 filters:list[str]=Field(max_length=6)
 values:dict[str,str]=Field(default_factory=dict,max_length=6)
 sort:list[MasterSort]=Field(default_factory=list,max_length=8)
 page_size:int=Field(25,ge=1,le=500)
def check_layout(entity,layout):
 if entity in ("materials","raw-materials"):
  layout.columns=[c for c in layout.columns if c!="Description"]
  layout.sort=[s for s in layout.sort if s.column!="Description"]
  layout.column_widths={k:v for k,v in layout.column_widths.items() if k!="Description"}
 # Upgrade saved profiles and existing download layouts when fields are retired.
 if entity=="packaging-types":
  layout.columns=list(dict.fromkeys([*layout.columns,*TYPE_FLAGS]))
  layout.columns=[c for c in layout.columns if c not in ("TareWeight","PriceBasis","CopyDim","PackagingOrder","PrimaryMix","SecondaryMix","TertiaryMix")]
  layout.sort=[s for s in layout.sort if s.column not in ("TareWeight","PriceBasis","CopyDim","PackagingOrder","PrimaryMix","SecondaryMix","TertiaryMix")]
  layout.column_widths={k:v for k,v in layout.column_widths.items() if k not in ("TareWeight","PriceBasis","CopyDim","PackagingOrder","PrimaryMix","SecondaryMix","TertiaryMix")}
 if entity=="products":
  layout.columns=[c for c in layout.columns if c not in ("Grade","MixRatioPct")]
  layout.sort=[s for s in layout.sort if s.column not in ("Grade","MixRatioPct")]
 if entity=="raw-grades":
  retired={"MaterialAssign","ParentMaterialCode","MaterialCode","MaterialName"}
  layout.columns=[c for c in layout.columns if c not in retired]
  layout.sort=[s for s in layout.sort if s.column not in retired]
  layout.column_widths={k:v for k,v in layout.column_widths.items() if k not in retired}
 if entity in ("prices","raw-prices"):
  layout.columns=list(dict.fromkeys("BaseUoM" if c=="PriceBasis" else c for c in layout.columns))
  for rule in layout.sort:
   if rule.column=="PriceBasis":rule.column="BaseUoM"
 if entity=="prices":
  retired=set(SUPPLIER_FIELDS)|{"SupplierAreaPerPriceUnit"}
  layout.columns=[c for c in layout.columns if c not in retired]
  layout.sort=[r for r in layout.sort if r.column not in retired]
  layout.column_widths={k:v for k,v in layout.column_widths.items() if k not in retired}
 allowed=COLUMNS[entity]
 if any(k not in allowed and k!="_Actions" for k in layout.column_widths):raise ValueError("Invalid column width key.")
 for keys in (layout.columns,[s.column for s in layout.sort]):
  if len(keys)!=len(set(keys)) or any(k not in allowed for k in keys):
   raise ValueError("Invalid or duplicate master column.")
 if len(layout.filters)!=len(set(layout.filters)) or any(k not in FILTERS[entity] for k in [*layout.filters,*layout.values]):
  raise ValueError("Invalid master filter.")
 if any(len(v)>200 for v in layout.values.values()):
  raise ValueError("Filter value is too long.")
 layout.columns=[*layout.columns,*[c for c in MASTER_REQUIRED_COLUMNS[entity] if c not in layout.columns]]
 return layout
