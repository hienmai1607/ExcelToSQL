-- Requires 176. Dates people plan for cannot be entered in the past (Vietnam time): Sample Date and Estimate Delivery
-- Date here, Response due of a Packaging Request in its create procedure (it compared with the UTC day). A recorded date
-- that has passed stays valid: only a new or changed one is checked. No data is changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF COL_LENGTH('dbo.NPDIngredientDocument','Comments') IS NULL OR COL_LENGTH('dbo.OpportunityItem','RecipeSampleDate') IS NULL
 THROW 53177,'Apply migrations 175 and 176 first.',1;
GO
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @D NVARCHAR(MAX),@Anchor NVARCHAR(200),@New NVARCHAR(MAX);

 SET @D=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_Opportunity_Fields_Save'));
 IF @D IS NULL THROW 53177,'Opportunity header fields procedure is missing.',1;
 IF CHARINDEX('Estimate Delivery Date cannot be in the past',@D)=0
 BEGIN
  SET @Anchor=N'DECLARE @CustomerCurrencyID INT;';
  IF LEN(@D)-LEN(REPLACE(@D,@Anchor,N''))<>LEN(@Anchor) THROW 53177,'Unexpected Opportunity header fields procedure. Review migration 177.',1;
  SET @New=N'IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) f JOIN dbo.Opportunity o ON o.ID=@ID WHERE f.[key]=''EstimateDeliveryDate'' AND f.[type]=1
   AND TRY_CONVERT(DATE,f.value,23)<CONVERT(DATE,DATEADD(HOUR,7,SYSUTCDATETIME())) AND (o.EstimateDeliveryDate IS NULL OR o.EstimateDeliveryDate<>TRY_CONVERT(DATE,f.value,23)))
  THROW 52996,''Estimate Delivery Date cannot be in the past.'',1;
 ';
  SET @D=REPLACE(@D,@Anchor,@New+@Anchor);
  SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
  EXEC sys.sp_executesql @D;
 END;

 SET @D=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityItem_Fields_Save'));
 IF @D IS NULL THROW 53177,'Opportunity item fields procedure is missing.',1;
 IF CHARINDEX('Sample Date cannot be in the past',@D)=0
 BEGIN
  SET @Anchor=N'DECLARE @Layers INT;';
  IF LEN(@D)-LEN(REPLACE(@D,@Anchor,N''))<>LEN(@Anchor) THROW 53177,'Unexpected Opportunity item fields procedure. Review migration 177.',1;
  SET @New=N'IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) f JOIN dbo.OpportunityItem i ON i.ID=@ID
   CROSS APPLY(SELECT TRY_CONVERT(DATE,f.value,23) Entered,CASE f.[key] WHEN ''RecipeSampleDate'' THEN i.RecipeSampleDate ELSE i.PackagingSampleDate END Saved) d
   WHERE f.[key] IN(''RecipeSampleDate'',''PackagingSampleDate'') AND f.[type]=1
    AND d.Entered<CONVERT(DATE,DATEADD(HOUR,7,SYSUTCDATETIME())) AND (d.Saved IS NULL OR d.Saved<>d.Entered))
  THROW 52996,''Sample Date cannot be in the past.'',1;
 ';
  SET @D=REPLACE(@D,@Anchor,@New+@Anchor);
  SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
  EXEC sys.sp_executesql @D;
 END;

 SET @D=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_PackagingRequest_Create_AuditImplementation'));
 SET @Anchor=N'@ResponseDue<CONVERT(DATE,SYSUTCDATETIME())';
 SET @New=N'@ResponseDue<CONVERT(DATE,DATEADD(HOUR,7,SYSUTCDATETIME()))';
 IF @D IS NULL OR CHARINDEX(@Anchor,@D)=0 AND CHARINDEX(@New,@D)=0 THROW 53177,'Unexpected Packaging Request procedure. Review migration 177.',1;
 IF CHARINDEX(@Anchor,@D)>0
 BEGIN
  SET @D=REPLACE(@D,@Anchor,@New);
  SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
  EXEC sys.sp_executesql @D;
 END;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
