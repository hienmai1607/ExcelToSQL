-- Requires 177. Sample ready (docs/sample-tracking.md) can be ticked once the Packaging Manager approved the response,
-- also while it awaits Sales. The answer moves from dbo.PackagingConfigUsage, which exists only after Sales accepts, to
-- dbo.PackagingSampleDetail (per request item); answers already given are kept. A parcel names the Packaging Request
-- item it sends, because a Packaging Config exists only after Sales accepts. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.PackagingSampleDetail') IS NULL OR OBJECT_ID('dbo.PackagingConfigUsage') IS NULL
 OR CHARINDEX('Sample Date cannot be in the past',COALESCE(OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityItem_Fields_Save')),''))=0
 THROW 53178,'Apply migration 177 first.',1;
GO
IF COL_LENGTH('dbo.PackagingSampleDetail','SampleReady') IS NULL
 ALTER TABLE dbo.PackagingSampleDetail ADD
  SampleReady BIT NOT NULL CONSTRAINT DF_PackagingSampleDetail_SampleReady DEFAULT(0),
  SampleReadyBy INT NULL CONSTRAINT FK_PackagingSampleDetail_SampleReadyBy REFERENCES dbo.Users(ID),
  SampleReadyAt DATETIME2 NULL,
  RowVersion ROWVERSION NOT NULL;
-- AddedAt: a Packaging Config accepted later is shown on a parcel only when it is the response that was sent.
IF COL_LENGTH('dbo.SampleTrackingItem','PackagingRequestItemID') IS NULL
 ALTER TABLE dbo.SampleTrackingItem ADD
  PackagingRequestItemID INT NULL CONSTRAINT FK_SampleTrackingItem_PackagingRequestItem REFERENCES dbo.PackagingConfigurationRequestItem(ID),
  AddedAt DATETIME2 NULL CONSTRAINT DF_SampleTrackingItem_AddedAt DEFAULT(SYSUTCDATETIME());
GO
-- Dynamic, because the columns are gone when this runs again.
IF COL_LENGTH('dbo.PackagingConfigUsage','SampleReady') IS NOT NULL
BEGIN
 BEGIN TRANSACTION;
 EXEC(N'UPDATE d SET SampleReady=1,SampleReadyBy=u.SampleReadyBy,SampleReadyAt=u.SampleReadyAt
  FROM dbo.PackagingSampleDetail d JOIN dbo.PackagingConfigUsage u ON u.RequestItemID=d.RequestItemID WHERE u.SampleReady=1 AND d.SampleReady=0;
 INSERT dbo.PackagingSampleDetail(RequestItemID,UpdatedBy,UpdatedAt,SampleReady,SampleReadyBy,SampleReadyAt)
  SELECT u.RequestItemID,COALESCE(u.SampleReadyBy,u.AcceptedBy,q.CreatedBy),COALESCE(u.SampleReadyAt,u.AcceptedAt),1,u.SampleReadyBy,u.SampleReadyAt
  FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfigurationRequestItem q ON q.ID=u.RequestItemID
  WHERE u.SampleReady=1 AND NOT EXISTS(SELECT 1 FROM dbo.PackagingSampleDetail d WHERE d.RequestItemID=u.RequestItemID);');
 ALTER TABLE dbo.PackagingConfigUsage DROP CONSTRAINT DF_PackagingConfigUsage_SampleReady,FK_PackagingConfigUsage_SampleReadyBy;
 ALTER TABLE dbo.PackagingConfigUsage DROP COLUMN SampleReady,SampleReadyBy,SampleReadyAt;
 COMMIT;
END;
IF COL_LENGTH('dbo.PackagingConfigUsage','RowVersion') IS NOT NULL ALTER TABLE dbo.PackagingConfigUsage DROP COLUMN RowVersion;
GO
UPDATE x SET PackagingRequestItemID=source.RequestItemID
FROM dbo.SampleTrackingItem x CROSS APPLY(SELECT TOP(1) u.RequestItemID FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig k ON k.ID=u.ConfigID
 WHERE u.OpportunityItemID=x.OpportunityItemID AND x.PackagingConfigID IN(k.ID,k.DuplicateOfConfigID) ORDER BY u.ID DESC) source
WHERE x.SampleType=N'Packaging' AND x.PackagingRequestItemID IS NULL;
IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE parent_object_id=OBJECT_ID('dbo.SampleTrackingItem') AND name='CK_SampleTrackingItem_Source'
 AND definition LIKE '%PackagingRequestItemID%')
BEGIN
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.CK_SampleTrackingItem_Source','C') IS NOT NULL ALTER TABLE dbo.SampleTrackingItem DROP CONSTRAINT CK_SampleTrackingItem_Source;
 ALTER TABLE dbo.SampleTrackingItem WITH CHECK ADD CONSTRAINT CK_SampleTrackingItem_Source CHECK(
  SampleType=N'Recipe' AND RecipeSheetID IS NOT NULL AND UnitQty IS NOT NULL AND WeightPerUnitG IS NOT NULL
   AND PackagingConfigID IS NULL AND PackagingRequestItemID IS NULL AND MockupQty IS NULL
  OR SampleType=N'Packaging' AND (PackagingConfigID IS NOT NULL OR PackagingRequestItemID IS NOT NULL) AND MockupQty IS NOT NULL
   AND RecipeSheetID IS NULL AND UnitQty IS NULL AND WeightPerUnitG IS NULL);
 COMMIT;
END;
GO
