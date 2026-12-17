-- Requires 180. Moisture % of an ingredient becomes text, e.g. "max 10" or "4 - 6" (docs/ingredient-profile.md).
-- Saved numbers keep their value without trailing zeros: 10.000 becomes 10. The column name does not change. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COALESCE(CHARINDEX(N'-- Cost breakdowns (180)',OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityShipment_Validate'))),0)=0
  OR COL_LENGTH('dbo.NPDIngredientProfile','MoistureMaxPct') IS NULL
  THROW 53181,'Apply migration 180 first.',1;
 IF EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.NPDIngredientProfile') AND name='MoistureMaxPct' AND system_type_id=TYPE_ID('decimal'))
 BEGIN
  IF OBJECT_ID('dbo.CK_NPDIngredientProfile_Moisture','C') IS NOT NULL
   ALTER TABLE dbo.NPDIngredientProfile DROP CONSTRAINT CK_NPDIngredientProfile_Moisture;
  ALTER TABLE dbo.NPDIngredientProfile ALTER COLUMN MoistureMaxPct NVARCHAR(300) NULL;
  EXEC(N'UPDATE dbo.NPDIngredientProfile SET MoistureMaxPct=FORMAT(CONVERT(DECIMAL(6,3),MoistureMaxPct),N''0.###'',N''en-US'') WHERE MoistureMaxPct IS NOT NULL;');
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
