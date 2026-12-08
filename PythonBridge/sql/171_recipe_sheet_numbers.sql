-- Requires 170. A Recipe Sheet links a Recipe Request item to a Recipe Code, so SheetNumber is RCP-<ID> again;
-- RecipeCode holds the code of the recipe it uses (docs/recipe-codes.md). No data is changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COL_LENGTH('dbo.NPDRecipeSheet','ReusedSheetID') IS NULL THROW 53171,'Apply migration 170 first.',1;
 IF EXISTS(SELECT 1 FROM sys.computed_columns WHERE object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND name='SheetNumber' AND definition LIKE '%RecipeCode%')
 BEGIN
  ALTER TABLE dbo.NPDRecipeSheet DROP COLUMN SheetNumber;
  EXEC('ALTER TABLE dbo.NPDRecipeSheet ADD SheetNumber AS (''RCP-''+RIGHT(''0000000000''+CONVERT(VARCHAR(10),ID),10)) PERSISTED');
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
