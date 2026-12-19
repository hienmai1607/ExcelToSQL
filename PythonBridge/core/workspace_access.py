"""Page permissions supplement, never replace, SQL workflow/ownership checks."""
from fastapi import HTTPException
LEVELS = {"none": 0, "display": 1, "edit": 2}
PAGES = {
 "grade-densities":"Grade Density Master","opportunities":"Opportunities","customers":"Customers","products":"Products",
 "requests":"Packaging Requests","packaging-configs":"Packaging Configs","materials":"Packaging Material","prices":"Packaging Pricing",
 "packaging-types":"Packaging Types","packaging-dimensions":"Packaging Dimensions","pallets":"Pallet Master","containers":"Container Type Master",
 "raw-materials":"Raw Material","raw-prices":"Raw Pricing","raw-grades":"Raw Grade Master",
 "categories":"Category Master","loss-processes":"Process Types","loss-defaults":"Loss Process Master","ports":"Ports of Entry",
 "vendors":"Vendors","conversions":"Unit Conversions","uoms":"Units of Measure",
 "ingredients":"Ingredients Master","ingredient-prices":"Ingredient Pricing","recipe-requests":"Recipe Requests","recipe-sheets":"Recipe Sheets","npd-categories":"NPD Category","ingredient-groups":"Ingredient Group","sample-tracking":"Sample Tracking","overview":"Overview"}
ADMIN_EDIT_ONLY = {"containers"}
SCOPES = {"Admin","Customer","Product","Opportunity","Packaging","PackagingManager","RawMaterial","NPD","NPDManager"}
DEFAULTS = {
 "Customer":{"customers":"edit","ports":"display"},
 "Product":{"products":"edit","categories":"display","loss-processes":"display","loss-defaults":"display"},
 "Opportunity":{"opportunities":"edit","overview":"display","requests":"display","packaging-configs":"display","recipe-requests":"display","recipe-sheets":"display","sample-tracking":"display","ports":"display","loss-processes":"display","loss-defaults":"display"},
 "NPD":{**{k:"edit" for k in ("ingredients","ingredient-prices","recipe-sheets","npd-categories","ingredient-groups")},"recipe-requests":"display","vendors":"edit","uoms":"display","sample-tracking":"edit"},
 "NPDManager":{**{k:"edit" for k in ("ingredients","ingredient-prices","recipe-sheets","recipe-requests","npd-categories","ingredient-groups")},"vendors":"edit","uoms":"display","sample-tracking":"edit"},
 "Packaging":{**{k:"edit" for k in ("grade-densities","requests","materials","prices","packaging-types","packaging-dimensions","pallets","containers","vendors","conversions")},"packaging-configs":"display","sample-tracking":"display"},
 "PackagingManager":{**{k:"display" for k in ("packaging-configs","grade-densities","materials","prices","packaging-types","packaging-dimensions","pallets","containers","vendors","conversions")},"requests":"edit","sample-tracking":"display"},
 "RawMaterial":{k:"edit" for k in ("raw-materials","raw-prices","raw-grades","conversions")}}
def merge_permissions(direct_scopes, role_permissions):
 result={key:"none" for key in PAGES}
 if "Admin" in direct_scopes:return {key:"edit" for key in PAGES}
 for permissions in [*(DEFAULTS.get(scope,{}) for scope in direct_scopes),*role_permissions]:
  for key,level in permissions.items():
   if key in result and key not in ADMIN_EDIT_ONLY and LEVELS.get(level,-1)>LEVELS[result[key]]:result[key]=level
 return result
def permission_scopes(permissions):
 result=set()
 for page,level in permissions.items():
  if level=="none":continue
  if page in ("packaging-configs","sample-tracking","overview"):continue # grants no workflow scope
  if page=="opportunities":result.add("Opportunity")
  elif page in ("customers","ports"):result.add("Customer")
  elif page in ("products","categories"):result.add("Product")
  elif page in ("loss-processes","loss-defaults"):result.add("Opportunity")
  elif page.startswith("raw-"):result.add("RawMaterial")
  elif page in ('ingredients','ingredient-prices','recipe-sheets','recipe-requests','npd-categories','ingredient-groups'):
   if level=='edit':result.add('NPDManager' if page=='recipe-requests' else 'NPD')
  else:result.add("Packaging" if level=="edit" else "PackagingManager")
  if page=="requests" and level=="edit":result.add("PackagingManager")
  if page=="conversions" and level=="edit":result.add("RawMaterial")
 return result
def can_edit(ctx,page):
 return ctx.is_admin or page not in ADMIN_EDIT_ONLY and (ctx.permissions is None or ctx.permissions.get(page)=="edit")

def route_pages(path):
 if path.startswith('/api/npd/'):
  part=path.strip('/').split('/')[2]
  if part=='lookups':return ('ingredients','ingredient-prices','recipe-requests','recipe-sheets')
  if part=='opportunity-items':return ('opportunities',)
  if part=='requests':return ('recipe-requests','opportunities')
  if part=='request-items':return ('recipe-requests',) if path.endswith(('/assign','/close')) else ('recipe-sheets',)
  return ({'ingredients':'ingredients','ingredient-prices':'ingredient-prices','sheets':'recipe-sheets','process-types':'recipe-sheets','npd-categories':'npd-categories','ingredient-groups':'ingredient-groups'}.get(part,''),)
 if path.startswith('/api/inline-masters/'):
  parts=path.strip('/').split('/')
  return (parts[2],) if len(parts)>2 and parts[2] in {'prices','customers','products','categories','materials','raw-materials','raw-prices','raw-grades','vendors','packaging-types','packaging-dimensions','pallets','ports'} else ()
 parts=path.strip("/").split("/")
 if len(parts)<2:return ()
 # Lookup data needed by another permitted editor is not independent page access.
 if path in ("/api/ai/status","/api/ai/preview","/api/ai/chat/preview","/api/ai/conversations") or path.startswith("/api/ai/conversations/"):return tuple(PAGES)
 if path=="/api/customer/lookups":return ("customers","opportunities","products","ports")
 if path=="/api/opportunity/lookups":return ("opportunities",)
 if path.startswith("/api/workbench/masters/lookups"):return tuple(PAGES)
 if path=="/api/packaging/manual":return ("opportunities",)
 if "/attachments" in path:return ("opportunities","requests")
 if path.startswith("/api/packaging/lookups"):return ("requests","opportunities","materials","prices","packaging-types","packaging-dimensions","pallets")
 if path.startswith("/api/workbench/products/grade-copy/"):return ("products","opportunities")
 if "/raw-grade-lookups" in path or path.endswith("/raw-pricing"):return ("products","opportunities","raw-grades")
 if path.startswith("/api/workbench/master-excel/") or path.startswith("/api/workbench/masters/"):
  return (parts[3],) if len(parts)>3 and parts[3] in PAGES else ()
 if path.startswith("/api/workbench/opportunity-excel"):return ("opportunities",)
 if path.startswith("/api/workbench/packaging-excel"):return ("requests",)
 if path.startswith("/api/workbench/product-excel"):return ("products",)
 if path.startswith("/api/workbench/requests") or path.startswith("/api/workbench/pics"):return ("requests","opportunities")
 if path=="/api/pallet-pricing/pallets":return ("requests","opportunities")
 if path.startswith("/api/pallet-pricing/items/"):return ("requests",)
 if path.startswith("/api/load-planning/items/"):return ("requests","opportunities")
 if path=="/api/load-planning/pallet-prices":return ("requests","opportunities","prices")
 if path=="/api/load-planning/containers":return ("containers","requests","opportunities") if len(parts)==3 else ()
 if path.startswith("/api/business-records/"):
  key=parts[2] if len(parts)>2 else ""
  return ({"opportunity-items":"opportunities","request-items":"requests"}.get(key,key),) if key in PAGES or key in ("opportunity-items","request-items") else ()
 resource=parts[1]
 if resource=="raw-material" and len(parts)>2:return ({"material":"raw-materials","price":"raw-prices","grade":"raw-grades"}.get(parts[2],"raw-materials"),)
 simple={"grade-densities":"grade-densities","customer":"customers","product":"products","opportunity":"opportunities","raw-material":"raw-materials",
 # The Recipe Components page was removed; its read-only list serves the Process Types editor.
 "recipe-components":"loss-processes",
 "raw-materials":"raw-materials","raw-prices":"raw-prices","raw-grades":"raw-grades","unit-conversions":"conversions",
 "pallets":"pallets","packaging-types":"packaging-types","packaging-dimensions":"packaging-dimensions",
 "categories":"categories","loss-defaults":"loss-defaults","loss-processes":"loss-processes","ports":"ports",
 "packaging-configs":"packaging-configs","sample-tracking":"sample-tracking","overview":"overview"}
 if resource in simple:return (simple[resource],)
 if resource=="raw" and len(parts)>2:return ({"material":"raw-materials","price":"raw-prices","grade":"raw-grades"}.get(parts[2],""),)
 if resource=="packaging":
  if len(parts)>2 and parts[2] in ("material","price","vendor","uom"):
   return ({"material":"materials","price":"prices","vendor":"vendors","uom":"uoms"}[parts[2]],)
  return ("requests",)
 # Item-level TCB entries belong to the Opportunity editor, not the request editor.
 if resource in ("opportunity-items", "opportunity-item"):return ("opportunities",)
 return ()

def enforce_route(ctx,path,method):
 if ctx.is_admin:return
 if path.startswith(("/api/administrator","/api/user","/api/market","/api/currency")):
  raise HTTPException(403,"Administrator access is required.")
 if ctx.permissions is None:return # Older databases retain the existing SQL policy.
 if path=="/api/workbench/session" or path.startswith("/api/workbench/preferences"):return
 pages=route_pages(path)
 if not pages:raise HTTPException(403,"No page access is assigned for this API.")
 read=method in ("GET","HEAD","OPTIONS") or path.endswith(("/export","/page","/download","/preview","/preview-formula","/preview-volume","/readonly","/eligibility"))
 # Private chat history is not business editing; endpoint ownership checks apply.
 if path=="/api/ai/conversations" or path.startswith("/api/ai/conversations/"):read=True
 needed=1 if read else 2
 if not any(LEVELS.get(ctx.permissions.get(page,"none"),0)>=needed for page in pages):
  raise HTTPException(403,"Display-only or missing page access; editing is not permitted." if not read else "No access to this page.")

def require_page_edit(ctx,page):
 if not ctx.is_admin and (ctx.permissions is None or ctx.permissions.get(page)!="edit"):
  raise HTTPException(403,"Edit access is required for this page.")
