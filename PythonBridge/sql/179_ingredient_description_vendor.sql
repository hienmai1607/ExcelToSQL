-- Requires 178. An ingredient is unique by Description + Vendor (docs/ingredient-profile.md): the same material can be
-- recorded once for each vendor. Before this, the description alone was unique (169). The vendor is in the profile, so the
-- rule is a unique index on a view over both tables. One ingredient without a vendor per description. No data is changed.
-- Rerunnable.
SET ANSI_NULLS,ANSI_PADDING,ANSI_WARNINGS,ARITHABORT,CONCAT_NULL_YIELDS_NULL,QUOTED_IDENTIFIER ON;
SET NUMERIC_ROUNDABORT OFF;
SET XACT_ABORT ON;
IF COL_LENGTH('dbo.PackagingSampleDetail','SampleReady') IS NULL OR COL_LENGTH('dbo.NPDIngredientProfile','SupplierID') IS NULL
 THROW 53179,'Apply migration 178 first.',1;
GO
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.v_IngredientDescriptionVendor','V') IS NULL
  EXEC(N'CREATE VIEW dbo.v_IngredientDescriptionVendor WITH SCHEMABINDING AS
 SELECT i.ID IngredientID,i.Description,p.SupplierID FROM dbo.NPDIngredient i JOIN dbo.NPDIngredientProfile p ON p.IngredientID=i.ID;');
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.v_IngredientDescriptionVendor') AND name='UX_IngredientDescriptionVendor')
  CREATE UNIQUE CLUSTERED INDEX UX_IngredientDescriptionVendor ON dbo.v_IngredientDescriptionVendor(Description,SupplierID);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDIngredient') AND name='IX_NPDIngredient_Description')
  CREATE INDEX IX_NPDIngredient_Description ON dbo.NPDIngredient(Description);
 IF EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.NPDIngredient') AND name='UX_NPDIngredient_Description')
  DROP INDEX UX_NPDIngredient_Description ON dbo.NPDIngredient;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
GO
