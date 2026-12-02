-- Requires 164. Packaging Configs (PKC-…): one reusable record per accepted packaging response of a
-- Single product or a Mix product (the parent and its children together). Sales acceptance captures it
-- in the same transaction that publishes the family (core/sales_response_review.py); SnapshotJSON holds
-- the accepted request header and item rows exactly as the request editor reads them.
-- Responses accepted before this migration get a header row now (SnapshotOrigin='Migration'); their
-- snapshot is captured from the locked, already-approved rows the first time the config is opened.
-- Existing business data is not changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.ProcessDefaultRecipe','U') IS NULL OR COL_LENGTH('dbo.ProcessDefaultRecipe','RawGradeID') IS NULL
  THROW 53165,'Apply migration 164 first.',1;
 IF COL_LENGTH('dbo.PackagingConfigurationRequestItem','SalesReviewedAt') IS NULL
  THROW 53165,'Apply migration 159 first.',1;

 IF OBJECT_ID('dbo.PackagingConfig','U') IS NULL
 CREATE TABLE dbo.PackagingConfig(
  ID INT IDENTITY PRIMARY KEY,
  ConfigNumber AS ('PKC-'+RIGHT('0000000000'+CONVERT(VARCHAR(10),ID),10)) PERSISTED,
  -- The single product's or Mix parent's response item; its children belong to the same config.
  RequestItemID INT NOT NULL REFERENCES dbo.PackagingConfigurationRequestItem(ID),
  RequestID INT NOT NULL REFERENCES dbo.PackagingConfigurationRequest(ID),
  OpportunityItemID INT NOT NULL REFERENCES dbo.OpportunityItem(ID),
  ProductID INT NOT NULL REFERENCES dbo.Product(ID),
  ProductCode VARCHAR(20) NOT NULL,
  ProductName VARCHAR(200) NOT NULL,
  ConfigType VARCHAR(10) NOT NULL CONSTRAINT CK_PackagingConfig_Type CHECK(ConfigType IN('Single','Mix')),
  ChildCount INT NOT NULL CONSTRAINT DF_PackagingConfig_ChildCount DEFAULT 0 CONSTRAINT CK_PackagingConfig_ChildCount CHECK(ChildCount>=0),
  SnapshotJSON NVARCHAR(MAX) NULL CONSTRAINT CK_PackagingConfig_Snapshot CHECK(SnapshotJSON IS NULL OR ISJSON(SnapshotJSON)=1),
  SnapshotOrigin VARCHAR(20) NOT NULL CONSTRAINT CK_PackagingConfig_Origin CHECK(SnapshotOrigin IN('Acceptance','Migration')),
  SnapshotCapturedAt DATETIME2 NULL,
  AcceptedBy INT NULL REFERENCES dbo.Users(ID),
  AcceptedAt DATETIME2 NOT NULL,
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_PackagingConfig_CreatedAt DEFAULT SYSUTCDATETIME(),
  RowVersion ROWVERSION,
  CONSTRAINT UQ_PackagingConfig_RequestItem UNIQUE(RequestItemID),
  CONSTRAINT UQ_PackagingConfig_Number UNIQUE(ConfigNumber));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PackagingConfig') AND name='IX_PackagingConfig_OpportunityItem')
  CREATE INDEX IX_PackagingConfig_OpportunityItem ON dbo.PackagingConfig(OpportunityItemID,ID);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PackagingConfig') AND name='IX_PackagingConfig_Product')
  CREATE INDEX IX_PackagingConfig_Product ON dbo.PackagingConfig(ProductID,ID);

 -- Already-accepted responses, oldest first so numbers follow acceptance order.
 INSERT dbo.PackagingConfig(RequestItemID,RequestID,OpportunityItemID,ProductID,ProductCode,ProductName,ConfigType,ChildCount,SnapshotOrigin,AcceptedBy,AcceptedAt)
 SELECT i.ID,i.RequestID,i.OpportunityItemID,i.ProductID,i.ProductCode,i.ProductName,
  CASE WHEN children.N>0 OR EXISTS(SELECT 1 FROM dbo.OpportunityMixSnapshot ms WHERE ms.ParentItemID=o.ID) THEN 'Mix' ELSE 'Single' END,
  children.N,'Migration',COALESCE(i.SalesReviewedBy,i.ReviewedBy),COALESCE(i.SalesReviewedAt,i.ReviewedAt,i.UpdatedAt,i.CreatedAt)
 FROM dbo.PackagingConfigurationRequestItem i JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID
 CROSS APPLY(SELECT COUNT(*) N FROM dbo.PackagingConfigurationRequestItem c JOIN dbo.OpportunityItem co ON co.ID=c.OpportunityItemID
  WHERE c.RequestID=i.RequestID AND co.ParentItemID=o.ID) children
 WHERE i.Stage='Approved'
  AND NOT EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem p WHERE p.RequestID=i.RequestID AND p.OpportunityItemID=o.ParentItemID)
  AND NOT EXISTS(SELECT 1 FROM dbo.PackagingConfig pc WHERE pc.RequestItemID=i.ID)
 ORDER BY COALESCE(i.SalesReviewedAt,i.ReviewedAt,i.UpdatedAt,i.CreatedAt),i.ID;

 -- Everyone who can see Packaging Requests or Opportunities can read Packaging Configs.
 INSERT dbo.WorkspaceRolePermission(RoleID,PageKey,AccessLevel)
 SELECT DISTINCT p.RoleID,'packaging-configs','display' FROM dbo.WorkspaceRolePermission p
 WHERE p.PageKey IN('requests','opportunities') AND p.AccessLevel<>'none'
  AND NOT EXISTS(SELECT 1 FROM dbo.WorkspaceRolePermission old WHERE old.RoleID=p.RoleID AND old.PageKey='packaging-configs');
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
GO

-- Called inside the Sales acceptance transaction after the family is marked Approved.
CREATE OR ALTER PROCEDURE dbo.usp_PackagingConfig_Capture
 @RequestItemID INT,@ActorID INT,@SnapshotJSON NVARCHAR(MAX)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF @SnapshotJSON IS NULL OR ISJSON(@SnapshotJSON)<>1 THROW 53165,'The Packaging Config snapshot must be JSON.',1;
 DECLARE @RequestID INT,@OpportunityItemID INT,@ParentItemID INT,@Stage VARCHAR(20);
 SELECT @RequestID=i.RequestID,@OpportunityItemID=i.OpportunityItemID,@ParentItemID=o.ParentItemID,@Stage=i.Stage
 FROM dbo.PackagingConfigurationRequestItem i WITH(UPDLOCK,HOLDLOCK) JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID
 WHERE i.ID=@RequestItemID;
 IF @RequestID IS NULL THROW 53165,'The packaging response was not found.',1;
 IF EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem p WHERE p.RequestID=@RequestID AND p.OpportunityItemID=@ParentItemID)
  THROW 53165,'A Packaging Config belongs to the Mix parent, not to a Mix child.',1;
 IF @Stage<>'Approved' THROW 53165,'Only an accepted packaging response can become a Packaging Config.',1;
 IF NOT EXISTS(SELECT 1 FROM dbo.PackagingConfig WITH(UPDLOCK,HOLDLOCK) WHERE RequestItemID=@RequestItemID)
  INSERT dbo.PackagingConfig(RequestItemID,RequestID,OpportunityItemID,ProductID,ProductCode,ProductName,ConfigType,ChildCount,
   SnapshotJSON,SnapshotOrigin,SnapshotCapturedAt,AcceptedBy,AcceptedAt)
  SELECT i.ID,i.RequestID,i.OpportunityItemID,i.ProductID,i.ProductCode,i.ProductName,
   CASE WHEN children.N>0 OR EXISTS(SELECT 1 FROM dbo.OpportunityMixSnapshot ms WHERE ms.ParentItemID=i.OpportunityItemID) THEN 'Mix' ELSE 'Single' END,
   children.N,@SnapshotJSON,'Acceptance',SYSUTCDATETIME(),@ActorID,SYSUTCDATETIME()
  FROM dbo.PackagingConfigurationRequestItem i
  CROSS APPLY(SELECT COUNT(*) N FROM dbo.PackagingConfigurationRequestItem c JOIN dbo.OpportunityItem co ON co.ID=c.OpportunityItemID
   WHERE c.RequestID=i.RequestID AND co.ParentItemID=i.OpportunityItemID) children
  WHERE i.ID=@RequestItemID;
 SELECT ID,ConfigNumber FROM dbo.PackagingConfig WHERE RequestItemID=@RequestItemID;
END;
GO

-- Fills the snapshot of a config created by the migration, once, from its approved (locked) rows.
CREATE OR ALTER PROCEDURE dbo.usp_PackagingConfig_SetSnapshot
 @ConfigID INT,@SnapshotJSON NVARCHAR(MAX)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF @SnapshotJSON IS NULL OR ISJSON(@SnapshotJSON)<>1 THROW 53165,'The Packaging Config snapshot must be JSON.',1;
 UPDATE c SET SnapshotJSON=@SnapshotJSON,SnapshotCapturedAt=SYSUTCDATETIME()
 FROM dbo.PackagingConfig c JOIN dbo.PackagingConfigurationRequestItem i ON i.ID=c.RequestItemID
 WHERE c.ID=@ConfigID AND c.SnapshotJSON IS NULL AND i.Stage='Approved';
 SELECT SnapshotJSON FROM dbo.PackagingConfig WHERE ID=@ConfigID;
END;
GO
PRINT 'Migration 165 applied: Packaging Configs.';
