-- Requires 168. Recipe Codes and ingredient numbering (docs/recipe-codes.md).
--  * dbo.RecipeCategory: the Category of a recipe and the code its Recipe Codes start with.
--  * dbo.NPDRecipe: one recipe per Category and NPD Description, with its 3-digit number.
--  * dbo.NPDRecipeSheet: RecipeCode = category code + number + 2-digit version. Sheets with the same official
--    recipe share a code. SheetNumber shows the Recipe Code, or RCP-<ID> until one is saved.
--  * Every ingredient has a No (highest + 1) and a unique Description.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.NPDIngredientDocument','U') IS NULL OR COL_LENGTH('dbo.NPDIngredientProfile','IngredientNo') IS NULL
  THROW 53169,'Apply migrations 167 and 168 first.',1;

 DECLARE @Duplicate NVARCHAR(300)=(SELECT TOP(1) Description FROM dbo.NPDIngredient GROUP BY Description HAVING COUNT(*)>1 ORDER BY Description),@Message NVARCHAR(500);
 IF @Duplicate IS NOT NULL
 BEGIN
  SET @Message=N'Ingredient descriptions must be unique. Rename the duplicates of: '+@Duplicate;
  THROW 53169,@Message,1;
 END;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDIngredient') AND name='UX_NPDIngredient_Description')
  CREATE UNIQUE INDEX UX_NPDIngredient_Description ON dbo.NPDIngredient(Description);

 -- In the profile, not in NPDIngredient: changing that table's RowVersion would mark open recipes as changed.
 INSERT dbo.NPDIngredientProfile(IngredientID,UpdatedBy)
 SELECT i.ID,i.CreatedBy FROM dbo.NPDIngredient i WHERE NOT EXISTS(SELECT 1 FROM dbo.NPDIngredientProfile p WHERE p.IngredientID=i.ID);
 DECLARE @Last INT=(SELECT COALESCE(MAX(IngredientNo),0) FROM dbo.NPDIngredientProfile);
 WITH Missing AS (SELECT IngredientNo,ROW_NUMBER() OVER(ORDER BY IngredientID) n FROM dbo.NPDIngredientProfile WHERE IngredientNo IS NULL)
 UPDATE Missing SET IngredientNo=@Last+n;

 IF OBJECT_ID('dbo.RecipeCategory','U') IS NULL
 CREATE TABLE dbo.RecipeCategory(
  ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_RecipeCategory PRIMARY KEY,
  CategoryCode VARCHAR(3) NOT NULL CONSTRAINT UQ_RecipeCategory_Code UNIQUE,
  CategoryName NVARCHAR(100) NOT NULL CONSTRAINT UQ_RecipeCategory_Name UNIQUE,
  Status VARCHAR(10) NOT NULL CONSTRAINT DF_RecipeCategory_Status DEFAULT 'Active' CONSTRAINT CK_RecipeCategory_Status CHECK(Status IN('Active','Block')));
 INSERT dbo.RecipeCategory(CategoryCode,CategoryName)
 SELECT n.Code,n.Name FROM(VALUES('1',N'Flavored nuts'),('5',N'Coated nuts'),('6',N'Mash-up'))n(Code,Name)
 WHERE NOT EXISTS(SELECT 1 FROM dbo.RecipeCategory c WHERE c.CategoryCode=n.Code);

 IF OBJECT_ID('dbo.NPDRecipe','U') IS NULL
 CREATE TABLE dbo.NPDRecipe(
  ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_NPDRecipe PRIMARY KEY,
  CategoryID INT NOT NULL CONSTRAINT FK_NPDRecipe_Category REFERENCES dbo.RecipeCategory(ID),
  RecipeNo INT NOT NULL CONSTRAINT CK_NPDRecipe_No CHECK(RecipeNo BETWEEN 1 AND 999),
  Description NVARCHAR(300) NOT NULL CONSTRAINT CK_NPDRecipe_Description CHECK(LEN(Description)>0),
  CreatedBy INT NOT NULL CONSTRAINT FK_NPDRecipe_User REFERENCES dbo.Users(ID),
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_NPDRecipe_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_NPDRecipe_No UNIQUE(CategoryID,RecipeNo),
  CONSTRAINT UQ_NPDRecipe_Description UNIQUE(CategoryID,Description));

 IF COL_LENGTH('dbo.NPDRecipeSheet','RecipeCode') IS NULL
 BEGIN
  ALTER TABLE dbo.NPDRecipeSheet ADD
   RecipeID INT NULL CONSTRAINT FK_NPDRecipeSheet_Recipe REFERENCES dbo.NPDRecipe(ID),
   RecipeVersion INT NULL CONSTRAINT CK_NPDRecipeSheet_RecipeVersion CHECK(RecipeVersion BETWEEN 1 AND 99),
   RecipeCode VARCHAR(8) NULL,
   -- SHA-256 of the ingredients, ratios and losses (core/recipe_codes.py).
   RecipeSignature CHAR(64) NULL;
  ALTER TABLE dbo.NPDRecipeSheet DROP COLUMN SheetNumber;
  EXEC('ALTER TABLE dbo.NPDRecipeSheet ADD SheetNumber AS COALESCE(RecipeCode,''RCP-''+RIGHT(''0000000000''+CONVERT(VARCHAR(10),ID),10))');
 END;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND name='IX_NPDRecipeSheet_Recipe')
  EXEC('CREATE INDEX IX_NPDRecipeSheet_Recipe ON dbo.NPDRecipeSheet(RecipeID,RecipeVersion)');
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND name='IX_NPDRecipeSheet_Signature')
  EXEC('CREATE INDEX IX_NPDRecipeSheet_Signature ON dbo.NPDRecipeSheet(RecipeSignature)');
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
