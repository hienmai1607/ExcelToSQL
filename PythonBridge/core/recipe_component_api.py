from typing import Literal
from fastapi import APIRouter,Depends,Query
from auth import AccessContext,get_access_context
from db import get_raw_cursor
from npd_api import query
from shared_master_views import order_by

# Recipe Components are a fixed system catalog (Salt, Oil, Seasoning) used by TCB and Process Type mappings.
# The master page was removed; only this read-only list remains, for the Process Types editor.
router=APIRouter(prefix='/api/recipe-components',tags=['Recipe Components'])
@router.get('')
def read(page:int=Query(1,ge=1),page_size:int=Query(25,ge=1,le=500),search:str=Query('',max_length=200),status:Literal['','Active','Block']='',sort:str='[]',ctx:AccessContext=Depends(get_access_context)):
    with get_raw_cursor() as cur:
        where=" WHERE ComponentName LIKE ? AND (?='' OR Status=?)";params=[search+'%',status,status]
        return dict(rows=query(cur,'SELECT * FROM dbo.RecipeComponent'+where+' ORDER BY '+order_by('recipe-components',sort)+' OFFSET ? ROWS FETCH NEXT ? ROWS ONLY',*params,(page-1)*page_size,page_size),total=cur.execute('SELECT COUNT(*) FROM dbo.RecipeComponent'+where,*params).fetchval(),page=page)
