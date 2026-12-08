-- Requires 169. NPD masters and Recipe Codes without a Recipe Request (docs/recipe-codes.md).
--  * dbo.RecipeCategory (NPD Category) and dbo.IngredientGroup are maintained in the workbench.
--  * RecipeCode = category code + 4-digit number + '.' + 2-digit version, e.g. 10001.01. Saved codes are converted.
--  * dbo.NPDRecipeSheet.RequestItemID is NULL for a recipe created without a request. Its nuts are in ManualGrades.
--  * ReusedSheetID: the approved recipe a request item reuses; its ingredients, ratios and losses are then locked.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.RecipeCategory','U') IS NULL OR COL_LENGTH('dbo.NPDRecipeSheet','RecipeCode') IS NULL
  THROW 53170,'Apply migration 169 first.',1;

 IF COL_LENGTH('dbo.RecipeCategory','RowVersion') IS NULL ALTER TABLE dbo.RecipeCategory ADD RowVersion ROWVERSION NOT NULL;

 IF OBJECT_ID('dbo.IngredientGroup','U') IS NULL
 BEGIN
  CREATE TABLE dbo.IngredientGroup(
   ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_IngredientGroup PRIMARY KEY,
   GroupCode CHAR(3) NOT NULL CONSTRAINT UQ_IngredientGroup_Code UNIQUE,
   GroupName NVARCHAR(100) NOT NULL CONSTRAINT UQ_IngredientGroup_Name UNIQUE,
   Status VARCHAR(10) NOT NULL CONSTRAINT DF_IngredientGroup_Status DEFAULT 'Active' CONSTRAINT CK_IngredientGroup_Status CHECK(Status IN('Active','Block')),
   RowVersion ROWVERSION NOT NULL);
  INSERT dbo.IngredientGroup(GroupCode,GroupName) VALUES('ADD',N'Additives'),('EXT',N'Extract'),('CLR',N'Coloring'),('FLV',N'Flavoring'),
   ('CMD',N'Commodities'),('DRF',N'Dried fruit'),('SSN',N'Seasoning'),('NSC',N'Nuts-Seeds-Cereals');
 END;
 IF OBJECT_ID('dbo.CK_NPDIngredientProfile_Group','C') IS NOT NULL ALTER TABLE dbo.NPDIngredientProfile DROP CONSTRAINT CK_NPDIngredientProfile_Group;
 IF OBJECT_ID('dbo.FK_NPDIngredientProfile_Group','F') IS NULL
  ALTER TABLE dbo.NPDIngredientProfile ADD CONSTRAINT FK_NPDIngredientProfile_Group FOREIGN KEY(GroupCode) REFERENCES dbo.IngredientGroup(GroupCode);

 -- Roles that maintain ingredients or recipes get the same access to the matching master.
 INSERT dbo.WorkspaceRolePermission(RoleID,PageKey,AccessLevel)
 SELECT p.RoleID,n.NewPage,p.AccessLevel FROM dbo.WorkspaceRolePermission p
 JOIN(VALUES('ingredients','ingredient-groups'),('recipe-sheets','npd-categories'))n(OldPage,NewPage) ON n.OldPage=p.PageKey
 WHERE p.AccessLevel='edit' AND NOT EXISTS(SELECT 1 FROM dbo.WorkspaceRolePermission x WHERE x.RoleID=p.RoleID AND x.PageKey=n.NewPage);

 IF COL_LENGTH('dbo.NPDRecipeSheet','ReusedSheetID') IS NULL
 BEGIN
  ALTER TABLE dbo.NPDRecipe DROP CONSTRAINT CK_NPDRecipe_No;
  ALTER TABLE dbo.NPDRecipe ADD CONSTRAINT CK_NPDRecipe_No CHECK(RecipeNo BETWEEN 1 AND 9999);
  ALTER TABLE dbo.NPDRecipeSheet DROP COLUMN SheetNumber;
  ALTER TABLE dbo.NPDRecipeSheet ALTER COLUMN RecipeCode VARCHAR(12) NULL;
  EXEC('UPDATE s SET RecipeCode=c.CategoryCode+RIGHT(''000''+CONVERT(VARCHAR(4),r.RecipeNo),4)+''.''+RIGHT(''0''+CONVERT(VARCHAR(2),s.RecipeVersion),2)
   FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipe r ON r.ID=s.RecipeID JOIN dbo.RecipeCategory c ON c.ID=r.CategoryID');
  EXEC('ALTER TABLE dbo.NPDRecipeSheet ADD SheetNumber AS COALESCE(RecipeCode,''RCP-''+RIGHT(''0000000000''+CONVERT(VARCHAR(10),ID),10))');

  -- The unique (RequestItemID, Revision) constraint treats NULLs as equal, so it becomes a filtered index.
  DECLARE @Unique SYSNAME=(SELECT k.name FROM sys.key_constraints k WHERE k.parent_object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND k.type='UQ'
   AND EXISTS(SELECT 1 FROM sys.index_columns c WHERE c.object_id=k.parent_object_id AND c.index_id=k.unique_index_id AND COL_NAME(c.object_id,c.column_id)='RequestItemID')),@Statement NVARCHAR(400);
  IF @Unique IS NOT NULL
  BEGIN
   SET @Statement=N'ALTER TABLE dbo.NPDRecipeSheet DROP CONSTRAINT '+QUOTENAME(@Unique);
   EXEC(@Statement);
  END;
  ALTER TABLE dbo.NPDRecipeSheet ALTER COLUMN RequestItemID INT NULL;
  ALTER TABLE dbo.NPDRecipeSheet ADD
   ManualGrades NVARCHAR(MAX) NULL CONSTRAINT CK_NPDRecipeSheet_ManualGrades CHECK(ManualGrades IS NULL OR ISJSON(ManualGrades)=1),
   ReusedSheetID INT NULL CONSTRAINT FK_NPDRecipeSheet_Reused REFERENCES dbo.NPDRecipeSheet(ID);
  EXEC('ALTER TABLE dbo.NPDRecipeSheet ADD CONSTRAINT CK_NPDRecipeSheet_Source CHECK(RequestItemID IS NOT NULL AND ManualGrades IS NULL OR RequestItemID IS NULL AND ManualGrades IS NOT NULL AND ReusedSheetID IS NULL);
   CREATE UNIQUE INDEX UX_NPDRecipeSheet_Revision ON dbo.NPDRecipeSheet(RequestItemID,Revision) WHERE RequestItemID IS NOT NULL;');
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
