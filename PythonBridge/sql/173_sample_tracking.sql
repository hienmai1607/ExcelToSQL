-- Requires 172. Sample Tracking (docs/sample-tracking.md): one record per parcel of samples sent to a customer
-- (SMP-…), its Recipe and Packaging samples, "Sample required" on Opportunity items and "Sample ready" on
-- accepted Packaging Requests. Replaces the Sample Request prototype, which was never released. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF OBJECT_DEFINITION(OBJECT_ID('dbo.usp_Packaging_Authorize')) NOT LIKE '%VendorMaintain%'
 THROW 53173,'Apply migration 172 first.',1;
IF OBJECT_ID('dbo.PackagingConfigUsage') IS NULL THROW 53173,'Apply migrations 165 and 166 first.',1;
GO
-- The prototype's tables exist only on test databases. They are dropped only when empty.
IF OBJECT_ID('dbo.SampleRequest') IS NOT NULL
BEGIN
 DECLARE @Rows INT;
 EXEC sys.sp_executesql N'SELECT @n=COUNT(*) FROM dbo.SampleRequest',N'@n INT OUTPUT',@Rows OUTPUT;
 IF @Rows>0 THROW 53173,'dbo.SampleRequest still has samples of the old process. Export or delete them, then run 173 again.',1;
 IF OBJECT_ID('dbo.SampleRequestLine') IS NOT NULL DROP TABLE dbo.SampleRequestLine;
 DROP TABLE dbo.SampleRequest;
 IF OBJECT_ID('dbo.SampleShipment') IS NOT NULL DROP TABLE dbo.SampleShipment;
END;
DELETE dbo.WorkspaceRolePermission WHERE PageKey='samples';
-- Roles that edit recipes maintain Sample Tracking; roles that read Opportunities or Packaging Requests can read it.
INSERT dbo.WorkspaceRolePermission(RoleID,PageKey,AccessLevel)
SELECT p.RoleID,'sample-tracking',CASE WHEN MAX(CASE WHEN p.PageKey='recipe-sheets' AND p.AccessLevel='edit' THEN 1 ELSE 0 END)=1 THEN 'edit' ELSE 'display' END
FROM dbo.WorkspaceRolePermission p WHERE p.PageKey IN('recipe-sheets','opportunities','requests') AND p.AccessLevel<>'none'
 AND NOT EXISTS(SELECT 1 FROM dbo.WorkspaceRolePermission x WHERE x.RoleID=p.RoleID AND x.PageKey='sample-tracking') GROUP BY p.RoleID;
GO
IF OBJECT_ID('dbo.SampleTracking') IS NULL
BEGIN
 CREATE TABLE dbo.SampleTracking(
  ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SampleTracking PRIMARY KEY,
  SampleNumber AS ('SMP-'+RIGHT('0000000000'+CONVERT(VARCHAR(10),ID),10)) PERSISTED,
  CreationKey UNIQUEIDENTIFIER NOT NULL CONSTRAINT UQ_SampleTracking_CreationKey UNIQUE,
  CustomerID INT NOT NULL CONSTRAINT FK_SampleTracking_Customer REFERENCES dbo.Customer(ID),
  MarketRegion NVARCHAR(200) NULL,
  Destination NVARCHAR(1000) NULL,
  DispatchDate DATE NULL,
  Courier NVARCHAR(100) NULL,
  AWBNo NVARCHAR(100) NULL,
  CreatedBy INT NOT NULL CONSTRAINT FK_SampleTracking_CreatedBy REFERENCES dbo.Users(ID),
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_SampleTracking_CreatedAt DEFAULT(SYSUTCDATETIME()),
  UpdatedBy INT NULL CONSTRAINT FK_SampleTracking_UpdatedBy REFERENCES dbo.Users(ID),
  UpdatedAt DATETIME2 NULL,
  RowVersion ROWVERSION NOT NULL,
  CONSTRAINT CK_SampleTracking_Dispatch CHECK(DispatchDate IS NULL OR Courier IS NOT NULL));
 CREATE INDEX IX_SampleTracking_Customer ON dbo.SampleTracking(CustomerID);
 CREATE INDEX IX_SampleTracking_DispatchDate ON dbo.SampleTracking(DispatchDate);
END;
GO
IF OBJECT_ID('dbo.SampleTrackingItem') IS NULL
BEGIN
 CREATE TABLE dbo.SampleTrackingItem(
  ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_SampleTrackingItem PRIMARY KEY,
  TrackingID INT NOT NULL CONSTRAINT FK_SampleTrackingItem_Tracking REFERENCES dbo.SampleTracking(ID),
  SampleType NVARCHAR(20) NOT NULL CONSTRAINT CK_SampleTrackingItem_Type CHECK(SampleType IN(N'Recipe',N'Packaging')),
  OpportunityItemID INT NOT NULL CONSTRAINT FK_SampleTrackingItem_Item REFERENCES dbo.OpportunityItem(ID),
  RequestedBy INT NOT NULL CONSTRAINT FK_SampleTrackingItem_RequestedBy REFERENCES dbo.Users(ID),
  PICUserID INT NULL CONSTRAINT FK_SampleTrackingItem_PIC REFERENCES dbo.Users(ID),
  -- Recipe sample: the approved Recipe Sheet, with its code and description as they were sent.
  RecipeSheetID INT NULL CONSTRAINT FK_SampleTrackingItem_Sheet REFERENCES dbo.NPDRecipeSheet(ID),
  RecipeCode NVARCHAR(30) NULL,
  NPDDescription NVARCHAR(300) NULL,
  Requirement NVARCHAR(1000) NULL,
  UnitQty INT NULL CONSTRAINT CK_SampleTrackingItem_UnitQty CHECK(UnitQty>0),
  WeightPerUnitG DECIMAL(18,3) NULL CONSTRAINT CK_SampleTrackingItem_Weight CHECK(WeightPerUnitG>0),
  -- Packaging sample: the Packaging Config of an accepted request that was confirmed Sample ready.
  PackagingConfigID INT NULL CONSTRAINT FK_SampleTrackingItem_Config REFERENCES dbo.PackagingConfig(ID),
  MockupQty INT NULL CONSTRAINT CK_SampleTrackingItem_MockupQty CHECK(MockupQty>0),
  Remarks NVARCHAR(1000) NULL,
  CONSTRAINT CK_SampleTrackingItem_Source CHECK(
   SampleType=N'Recipe' AND RecipeSheetID IS NOT NULL AND UnitQty IS NOT NULL AND WeightPerUnitG IS NOT NULL AND PackagingConfigID IS NULL AND MockupQty IS NULL
   OR SampleType=N'Packaging' AND PackagingConfigID IS NOT NULL AND MockupQty IS NOT NULL AND RecipeSheetID IS NULL AND UnitQty IS NULL AND WeightPerUnitG IS NULL));
 CREATE INDEX IX_SampleTrackingItem_Tracking ON dbo.SampleTrackingItem(TrackingID);
 CREATE INDEX IX_SampleTrackingItem_Item ON dbo.SampleTrackingItem(OpportunityItemID);
END;
GO
-- Packaging confirms in the Packaging Request that the mock-up of an accepted item can be sent. The usage row is
-- that acceptance, one per request item. (An unreleased version of 173 kept the mark on the config.)
IF COL_LENGTH('dbo.PackagingConfig','SampleReady') IS NOT NULL
BEGIN
 ALTER TABLE dbo.PackagingConfig DROP CONSTRAINT DF_PackagingConfig_SampleReady,FK_PackagingConfig_SampleReadyBy;
 ALTER TABLE dbo.PackagingConfig DROP COLUMN SampleReady,SampleReadyBy,SampleReadyAt;
END;
IF COL_LENGTH('dbo.PackagingConfigUsage','SampleReady') IS NULL
 ALTER TABLE dbo.PackagingConfigUsage ADD
  SampleReady BIT NOT NULL CONSTRAINT DF_PackagingConfigUsage_SampleReady DEFAULT(0),
  SampleReadyBy INT NULL CONSTRAINT FK_PackagingConfigUsage_SampleReadyBy REFERENCES dbo.Users(ID),
  SampleReadyAt DATETIME2 NULL;
GO
-- Sales ticks "Sample required" per item. It is not part of what a Packaging or Recipe Request locks.
IF COL_LENGTH('dbo.OpportunityItem','RecipeSampleRequired') IS NULL
 ALTER TABLE dbo.OpportunityItem ADD
  RecipeSampleRequired BIT NOT NULL CONSTRAINT DF_OpportunityItem_RecipeSample DEFAULT(0),
  PackagingSampleRequired BIT NOT NULL CONSTRAINT DF_OpportunityItem_PackagingSample DEFAULT(0);
GO
DECLARE @D NVARCHAR(MAX)=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityItem_Fields_Save'));
IF @D IS NULL THROW 53173,'Opportunity fields procedure is missing.',1;
IF CHARINDEX('RecipeSampleRequired',@D)=0
BEGIN
 IF CHARINDEX('WHERE [key] NOT IN(',@D)=0 OR CHARINDEX('UpdatedBy=@Actor,UpdatedAt=SYSUTCDATETIME()',@D)=0 OR CHARINDEX('DECLARE @OldUser SQL_VARIANT',@D)=0
  THROW 53173,'Unexpected Opportunity fields procedure. Review migration 173.',1;
 SET @D=REPLACE(@D,N'WHERE [key] NOT IN(',N'WHERE [key] NOT IN(''RecipeSampleRequired'',''PackagingSampleRequired'',');
 SET @D=REPLACE(@D,N'UpdatedBy=@Actor,UpdatedAt=SYSUTCDATETIME()',N'RecipeSampleRequired=COALESCE(CONVERT(BIT,JSON_VALUE(@Fields,''$.RecipeSampleRequired'')),t.RecipeSampleRequired),PackagingSampleRequired=COALESCE(CONVERT(BIT,JSON_VALUE(@Fields,''$.PackagingSampleRequired'')),t.PackagingSampleRequired),UpdatedBy=@Actor,UpdatedAt=SYSUTCDATETIME()');
 SET @D=REPLACE(@D,N'DECLARE @OldUser SQL_VARIANT',N'IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key] IN(''RecipeSampleRequired'',''PackagingSampleRequired'') AND [type]<>3) THROW 52996,''Sample required must be yes or no.'',1;
 IF JSON_VALUE(@Fields,''$.PackagingSampleRequired'')=''true'' AND EXISTS(SELECT 1 FROM dbo.OpportunityItem WHERE ID=@ID AND ParentItemID IS NOT NULL) THROW 52996,''Request the packaging sample on the Mix parent.'',1;
 DECLARE @OldUser SQL_VARIANT');
 SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
 EXEC sys.sp_executesql @D;
END;
SET @D=OBJECT_DEFINITION(OBJECT_ID('dbo.tr_OpportunityItem_ChangeLog'));
IF @D IS NULL THROW 53173,'Opportunity item change log trigger is missing.',1;
IF CHARINDEX('RecipeSampleRequired',@D)=0
BEGIN
 IF CHARINDEX('CROSS APPLY(VALUES(',@D)=0 THROW 53173,'Unexpected Opportunity item change log trigger. Review migration 173.',1;
 SET @D=REPLACE(@D,N'CROSS APPLY(VALUES(',N'CROSS APPLY(VALUES(''RecipeSampleRequired'',CONVERT(NVARCHAR(MAX),d.RecipeSampleRequired),CONVERT(NVARCHAR(MAX),i.RecipeSampleRequired)),(''PackagingSampleRequired'',CONVERT(NVARCHAR(MAX),d.PackagingSampleRequired),CONVERT(NVARCHAR(MAX),i.PackagingSampleRequired)),(');
 SET @D=STUFF(@D,1,CHARINDEX(N'TRIGGER',UPPER(@D))+LEN(N'TRIGGER')-1,N'ALTER TRIGGER');
 EXEC sys.sp_executesql @D;
END;
GO
