-- Requires 166. Ingredient Master phase 1 (docs/ingredient-profile.md).
--  * dbo.NPDIngredientProfile: one row per ingredient with supplier, No, SAP code, composition and
--    specification. Kept apart from dbo.NPDIngredient because Recipe Sheets capture that table's RowVersion:
--    editing an allergen or a specification must not mark open sheets as changed.
--  * dbo.IngredientAllergenType / dbo.NPDIngredientAllergen: allergen list and the ones an ingredient contains.
--    AllergenStatus separates "None" (checked) from "Not reviewed" (unknown).
--  * dbo.NPDIngredientFactorySAP: SAP name and code per factory.
--  * Internal code is not stored: it is RM.<group>-<No>-<supplier code>, as in NPD's workbook.
--  * dbo.IngredientSupplier: supplier code of a Vendor (not unique: one group may trade through several vendors).
--  * Process Types keep only the Seasoning mapping. Salt and Oil are ingredients costed inside Seasoning;
--    their mappings have had no effect on cost since Recipe Info became Seasoning only.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.PackagingConfigUsage','U') IS NULL OR COL_LENGTH('dbo.NPDIngredient','GradeNature') IS NULL
  THROW 53167,'Apply migration 166 first.',1;

 IF OBJECT_ID('dbo.NPDIngredientProfile','U') IS NULL
 CREATE TABLE dbo.NPDIngredientProfile(
  IngredientID INT NOT NULL CONSTRAINT PK_NPDIngredientProfile PRIMARY KEY CONSTRAINT FK_NPDIngredientProfile_Ingredient REFERENCES dbo.NPDIngredient(ID),
  GroupCode CHAR(3) NULL CONSTRAINT CK_NPDIngredientProfile_Group CHECK(GroupCode IN('ADD','EXT','CLR','FLV','CMD','DRF','SSN','NSC')),
  IngredientNo INT NULL CONSTRAINT CK_NPDIngredientProfile_No CHECK(IngredientNo>0),
  SAPCode VARCHAR(30) NULL,
  SupplierID INT NULL CONSTRAINT FK_NPDIngredientProfile_Supplier REFERENCES dbo.Vendor(ID),
  Manufacturer NVARCHAR(300) NULL,
  InternalSpec NVARCHAR(100) NULL,
  Qualification VARCHAR(10) NULL CONSTRAINT CK_NPDIngredientProfile_Qualification CHECK(Qualification IN('Official','Reserve','Obsolete','Testing')),
  Composition NVARCHAR(4000) NULL,
  Additives NVARCHAR(2000) NULL,
  FlavouringSubstances NVARCHAR(4000) NULL,
  PalmOil CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_Palm CHECK(PalmOil IN('Y','N')),
  Hydrogenation VARCHAR(20) NULL CONSTRAINT CK_NPDIngredientProfile_Hydrogenation CHECK(Hydrogenation IN('Not applicable','Non','Partly','Fully')),
  AllergenStatus VARCHAR(12) NOT NULL CONSTRAINT DF_NPDIngredientProfile_Allergen DEFAULT 'Not reviewed'
   CONSTRAINT CK_NPDIngredientProfile_Allergen CHECK(AllergenStatus IN('Not reviewed','None','Contains')),
  GMO CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_GMO CHECK(GMO IN('Y','N')),
  Irradiation CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_Irradiation CHECK(Irradiation IN('Y','N')),
  ETO CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_ETO CHECK(ETO IN('Y','N')),
  Vegan CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_Vegan CHECK(Vegan IN('Y','N')),
  Vegetarian CHAR(1) NULL CONSTRAINT CK_NPDIngredientProfile_Vegetarian CHECK(Vegetarian IN('Y','N')),
  CountryOfOrigin NVARCHAR(1000) NULL,
  ShelfLifeMonths INT NULL CONSTRAINT CK_NPDIngredientProfile_ShelfLife CHECK(ShelfLifeMonths BETWEEN 1 AND 240),
  ShelfLifeNote NVARCHAR(1000) NULL,
  StorageCondition NVARCHAR(2000) NULL,
  Packing NVARCHAR(2000) NULL,
  MoistureMaxPct DECIMAL(6,3) NULL CONSTRAINT CK_NPDIngredientProfile_Moisture CHECK(MoistureMaxPct BETWEEN 0 AND 100),
  MoistureMethod NVARCHAR(300) NULL,
  Form NVARCHAR(100) NULL,
  Microbiological NVARCHAR(4000) NULL,
  HeavyMetals NVARCHAR(4000) NULL,
  Mycotoxin NVARCHAR(4000) NULL,
  Pesticide NVARCHAR(4000) NULL,
  ApplicationNote NVARCHAR(MAX) NULL,
  UpdatedBy INT NOT NULL CONSTRAINT FK_NPDIngredientProfile_User REFERENCES dbo.Users(ID),
  UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_NPDIngredientProfile_UpdatedAt DEFAULT SYSUTCDATETIME(),
  RowVersion ROWVERSION);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDIngredientProfile') AND name='UX_NPDIngredientProfile_SAP')
  CREATE UNIQUE INDEX UX_NPDIngredientProfile_SAP ON dbo.NPDIngredientProfile(SAPCode) WHERE SAPCode IS NOT NULL;
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDIngredientProfile') AND name='UX_NPDIngredientProfile_No')
  CREATE UNIQUE INDEX UX_NPDIngredientProfile_No ON dbo.NPDIngredientProfile(IngredientNo) WHERE IngredientNo IS NOT NULL;

 IF OBJECT_ID('dbo.IngredientAllergenType','U') IS NULL
 CREATE TABLE dbo.IngredientAllergenType(
  AllergenKey VARCHAR(20) NOT NULL CONSTRAINT PK_IngredientAllergenType PRIMARY KEY,
  AllergenName NVARCHAR(60) NOT NULL CONSTRAINT UQ_IngredientAllergenType_Name UNIQUE,
  MarketNote NVARCHAR(200) NULL,SortOrder INT NOT NULL);
 INSERT dbo.IngredientAllergenType(AllergenKey,AllergenName,MarketNote,SortOrder)
 SELECT n.AllergenKey,n.AllergenName,n.MarketNote,n.SortOrder FROM(VALUES
  ('Wheat',N'Wheat',NULL,10),('Milk',N'Milk',NULL,20),('Soybean',N'Soybean',NULL,30),('Egg',N'Egg',NULL,40),
  ('Peanut',N'Peanut',NULL,50),('TreeNut',N'Tree nut',NULL,60),('Crustacean',N'Crustaceans',NULL,70),('Fish',N'Fish',NULL,80),
  ('Mustard',N'Mustard',NULL,90),('Sesame',N'Sesame',NULL,100),('Celery',N'Celery',N'EU, KSA, UAE',110),('SO2',N'SO2 > 10ppm',NULL,120),
  ('Coconut',N'Coconut',N'KSA, UAE, Qatar, Taiwan, Malaysia',130),('Beef',N'Beef',N'Korea',140),('Tomato',N'Tomato',N'Korea',150),('Mango',N'Mango',N'Taiwan',160)
 )n(AllergenKey,AllergenName,MarketNote,SortOrder)
 WHERE NOT EXISTS(SELECT 1 FROM dbo.IngredientAllergenType t WHERE t.AllergenKey=n.AllergenKey);

 IF OBJECT_ID('dbo.NPDIngredientAllergen','U') IS NULL
 CREATE TABLE dbo.NPDIngredientAllergen(
  IngredientID INT NOT NULL CONSTRAINT FK_NPDIngredientAllergen_Profile REFERENCES dbo.NPDIngredientProfile(IngredientID),
  AllergenKey VARCHAR(20) NOT NULL CONSTRAINT FK_NPDIngredientAllergen_Type REFERENCES dbo.IngredientAllergenType(AllergenKey),
  Detail NVARCHAR(100) NULL,
  CONSTRAINT PK_NPDIngredientAllergen PRIMARY KEY(IngredientID,AllergenKey));

 IF OBJECT_ID('dbo.NPDIngredientFactorySAP','U') IS NULL
 CREATE TABLE dbo.NPDIngredientFactorySAP(
  IngredientID INT NOT NULL CONSTRAINT FK_NPDIngredientFactorySAP_Profile REFERENCES dbo.NPDIngredientProfile(IngredientID),
  Factory VARCHAR(20) NOT NULL CONSTRAINT CK_NPDIngredientFactorySAP_Factory CHECK(Factory IN('CPC','Ninja','Anaconda','Ducati')),
  SAPName NVARCHAR(300) NULL,SAPCode VARCHAR(30) NULL,
  CONSTRAINT PK_NPDIngredientFactorySAP PRIMARY KEY(IngredientID,Factory));

 IF OBJECT_ID('dbo.IngredientSupplier','U') IS NULL
 CREATE TABLE dbo.IngredientSupplier(
  VendorID INT NOT NULL CONSTRAINT PK_IngredientSupplier PRIMARY KEY CONSTRAINT FK_IngredientSupplier_Vendor REFERENCES dbo.Vendor(ID),
  SupplierCode VARCHAR(10) NOT NULL);

 DELETE m FROM dbo.ProcessRecipeComponent m JOIN dbo.RecipeComponent c ON c.ID=m.ComponentID WHERE c.SystemKey IN('Salt','Oil');
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
