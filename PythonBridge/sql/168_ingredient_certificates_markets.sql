-- Requires 167. Ingredient certificates, document checklist and market information (docs/ingredient-profile.md).
--  * dbo.NPDIngredientCertificate: one row per certificate type. Expired / Expiring soon is worked out when read.
--  * dbo.NPDIngredientDocument: what was received for each document (Y, SPEC, not applicable...).
--  * Profile text columns: markets, dosage, label names, other certificates and statements.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.NPDIngredientProfile','U') IS NULL OR OBJECT_ID('dbo.IngredientSupplier','U') IS NULL
  THROW 53168,'Apply migration 167 first.',1;

 IF COL_LENGTH('dbo.NPDIngredientProfile','MarketComply') IS NULL
  ALTER TABLE dbo.NPDIngredientProfile ADD OtherCertificates NVARCHAR(2000) NULL,OtherStatements NVARCHAR(2000) NULL,
   MarketComply NVARCHAR(4000) NULL,MarketNotComply NVARCHAR(4000) NULL,Dosage NVARCHAR(4000) NULL,LabelName NVARCHAR(4000) NULL;

 IF OBJECT_ID('dbo.NPDIngredientCertificate','U') IS NULL
 CREATE TABLE dbo.NPDIngredientCertificate(
  IngredientID INT NOT NULL CONSTRAINT FK_NPDIngredientCertificate_Profile REFERENCES dbo.NPDIngredientProfile(IngredientID),
  CertType VARCHAR(12) NOT NULL CONSTRAINT CK_NPDIngredientCertificate_Type
   CHECK(CertType IN('HACCP','SQF','ISO9001','ISO22000','FSSC22000','BRC','Halal','Kosher','OrganicEU','OrganicNOP','OrganicJAS','RSPO')),
  CertStatus VARCHAR(15) NULL CONSTRAINT CK_NPDIngredientCertificate_Status CHECK(CertStatus IN('Certified','Suitable','Not certified','Not required','Out of scope')),
  ExpiryDate DATE NULL,Agency NVARCHAR(300) NULL,CertName NVARCHAR(300) NULL,Note NVARCHAR(1000) NULL,
  CONSTRAINT PK_NPDIngredientCertificate PRIMARY KEY(IngredientID,CertType));

 IF OBJECT_ID('dbo.NPDIngredientDocument','U') IS NULL
 CREATE TABLE dbo.NPDIngredientDocument(
  IngredientID INT NOT NULL CONSTRAINT FK_NPDIngredientDocument_Profile REFERENCES dbo.NPDIngredientProfile(IngredientID),
  DocKey VARCHAR(20) NOT NULL,Received NVARCHAR(200) NOT NULL,
  CONSTRAINT PK_NPDIngredientDocument PRIMARY KEY(IngredientID,DocKey));
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
