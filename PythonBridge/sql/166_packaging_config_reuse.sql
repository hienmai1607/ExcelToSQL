-- Requires 165. Packaging Configs are unique per product and configuration: a response accepted with the
-- same configuration (same fingerprint, core/packaging_config_fingerprint.py) as an existing config of
-- the same product is linked to that config instead of creating a duplicate.
--  * dbo.PackagingConfigUsage: one row per accepted response (Single product or Mix parent) and the
--    config it uses, with that response's own snapshot (its prices). Each response item has exactly one.
--  * dbo.PackagingConfig.Fingerprint: SHA-256 of the configuration. Unique per product among canonical
--    configs. Configs accepted before 166 that turn out to be identical keep their numbers and are marked
--    DuplicateOfConfigID (the oldest stays canonical); they are not merged.
-- Fingerprints of existing configs are filled by the API (from their snapshots) the first time their
-- product is matched, or all at once by scripts/packaging_config_fingerprints.py. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.PackagingConfig','U') IS NULL OR OBJECT_ID('dbo.usp_PackagingConfig_SetSnapshot','P') IS NULL
  THROW 53166,'Apply migration 165 first.',1;

 IF COL_LENGTH('dbo.PackagingConfig','Fingerprint') IS NULL
  ALTER TABLE dbo.PackagingConfig ADD Fingerprint CHAR(64) NULL;
 IF COL_LENGTH('dbo.PackagingConfig','DuplicateOfConfigID') IS NULL
  ALTER TABLE dbo.PackagingConfig ADD DuplicateOfConfigID INT NULL CONSTRAINT FK_PackagingConfig_DuplicateOf REFERENCES dbo.PackagingConfig(ID);

 IF OBJECT_ID('dbo.PackagingConfigUsage','U') IS NULL
 CREATE TABLE dbo.PackagingConfigUsage(
  ID INT IDENTITY PRIMARY KEY,
  ConfigID INT NOT NULL REFERENCES dbo.PackagingConfig(ID),
  RequestItemID INT NOT NULL REFERENCES dbo.PackagingConfigurationRequestItem(ID),
  RequestID INT NOT NULL REFERENCES dbo.PackagingConfigurationRequest(ID),
  OpportunityItemID INT NOT NULL REFERENCES dbo.OpportunityItem(ID),
  SnapshotJSON NVARCHAR(MAX) NULL CONSTRAINT CK_PackagingConfigUsage_Snapshot CHECK(SnapshotJSON IS NULL OR ISJSON(SnapshotJSON)=1),
  AcceptedBy INT NULL REFERENCES dbo.Users(ID),
  AcceptedAt DATETIME2 NOT NULL,
  CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_PackagingConfigUsage_CreatedAt DEFAULT SYSUTCDATETIME(),
  CONSTRAINT UQ_PackagingConfigUsage_RequestItem UNIQUE(RequestItemID));
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PackagingConfigUsage') AND name='IX_PackagingConfigUsage_Config')
  CREATE INDEX IX_PackagingConfigUsage_Config ON dbo.PackagingConfigUsage(ConfigID,AcceptedAt);

 -- Every config so far was created by exactly one acceptance: its own usage.
 INSERT dbo.PackagingConfigUsage(ConfigID,RequestItemID,RequestID,OpportunityItemID,SnapshotJSON,AcceptedBy,AcceptedAt)
 SELECT c.ID,c.RequestItemID,c.RequestID,c.OpportunityItemID,c.SnapshotJSON,c.AcceptedBy,c.AcceptedAt
 FROM dbo.PackagingConfig c
 WHERE NOT EXISTS(SELECT 1 FROM dbo.PackagingConfigUsage u WHERE u.RequestItemID=c.RequestItemID);
 COMMIT;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
GO
IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.PackagingConfig') AND name='UX_PackagingConfig_ProductFingerprint')
 CREATE UNIQUE INDEX UX_PackagingConfig_ProductFingerprint ON dbo.PackagingConfig(ProductID,Fingerprint)
  WHERE Fingerprint IS NOT NULL AND DuplicateOfConfigID IS NULL;
GO

-- Called inside the Sales acceptance transaction after the family is marked Approved. Links the response
-- to the product's config with the same fingerprint, or creates a new config. Returns the config and
-- whether it was reused.
CREATE OR ALTER PROCEDURE dbo.usp_PackagingConfig_Capture
 @RequestItemID INT,@ActorID INT,@SnapshotJSON NVARCHAR(MAX),@Fingerprint CHAR(64)=NULL
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF @SnapshotJSON IS NULL OR ISJSON(@SnapshotJSON)<>1 THROW 53165,'The Packaging Config snapshot must be JSON.',1;
 IF @Fingerprint IS NULL OR @Fingerprint LIKE '%[^0-9a-f]%' OR LEN(@Fingerprint)<>64
  THROW 53165,'The Packaging Config fingerprint is missing or invalid.',1;
 DECLARE @RequestID INT,@OpportunityItemID INT,@ParentItemID INT,@Stage VARCHAR(20),@ProductID INT;
 SELECT @RequestID=i.RequestID,@OpportunityItemID=i.OpportunityItemID,@ParentItemID=o.ParentItemID,@Stage=i.Stage,@ProductID=i.ProductID
 FROM dbo.PackagingConfigurationRequestItem i WITH(UPDLOCK,HOLDLOCK) JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID
 WHERE i.ID=@RequestItemID;
 IF @RequestID IS NULL THROW 53165,'The packaging response was not found.',1;
 IF EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem p WHERE p.RequestID=@RequestID AND p.OpportunityItemID=@ParentItemID)
  THROW 53165,'A Packaging Config belongs to the Mix parent, not to a Mix child.',1;
 IF @Stage<>'Approved' THROW 53165,'Only an accepted packaging response can become a Packaging Config.',1;

 DECLARE @ConfigID INT=(SELECT ConfigID FROM dbo.PackagingConfigUsage WITH(UPDLOCK,HOLDLOCK) WHERE RequestItemID=@RequestItemID),@Reused BIT=0;
 IF @ConfigID IS NULL
 BEGIN
  -- HOLDLOCK on the (Product, Fingerprint) seek serializes concurrent acceptances of the same configuration.
  SELECT @ConfigID=ID FROM dbo.PackagingConfig WITH(UPDLOCK,HOLDLOCK)
  WHERE ProductID=@ProductID AND Fingerprint=@Fingerprint AND DuplicateOfConfigID IS NULL;
  IF @ConfigID IS NOT NULL SET @Reused=1;
  ELSE
  BEGIN
   INSERT dbo.PackagingConfig(RequestItemID,RequestID,OpportunityItemID,ProductID,ProductCode,ProductName,ConfigType,ChildCount,
    SnapshotJSON,SnapshotOrigin,SnapshotCapturedAt,AcceptedBy,AcceptedAt,Fingerprint)
   SELECT i.ID,i.RequestID,i.OpportunityItemID,i.ProductID,i.ProductCode,i.ProductName,
    CASE WHEN children.N>0 OR EXISTS(SELECT 1 FROM dbo.OpportunityMixSnapshot ms WHERE ms.ParentItemID=i.OpportunityItemID) THEN 'Mix' ELSE 'Single' END,
    children.N,@SnapshotJSON,'Acceptance',SYSUTCDATETIME(),@ActorID,SYSUTCDATETIME(),@Fingerprint
   FROM dbo.PackagingConfigurationRequestItem i
   CROSS APPLY(SELECT COUNT(*) N FROM dbo.PackagingConfigurationRequestItem c JOIN dbo.OpportunityItem co ON co.ID=c.OpportunityItemID
    WHERE c.RequestID=i.RequestID AND co.ParentItemID=i.OpportunityItemID) children
   WHERE i.ID=@RequestItemID;
   SET @ConfigID=SCOPE_IDENTITY();
  END;
  INSERT dbo.PackagingConfigUsage(ConfigID,RequestItemID,RequestID,OpportunityItemID,SnapshotJSON,AcceptedBy,AcceptedAt)
  VALUES(@ConfigID,@RequestItemID,@RequestID,@OpportunityItemID,@SnapshotJSON,@ActorID,SYSUTCDATETIME());
 END;
 SELECT ID,ConfigNumber,@Reused Reused FROM dbo.PackagingConfig WHERE ID=@ConfigID;
END;
GO

-- Fills a config's snapshot once (configs created by migration 165) and its usage's, from Approved rows.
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
 UPDATE u SET SnapshotJSON=c.SnapshotJSON
 FROM dbo.PackagingConfigUsage u JOIN dbo.PackagingConfig c ON c.ID=u.ConfigID AND c.RequestItemID=u.RequestItemID
 WHERE c.ID=@ConfigID AND u.SnapshotJSON IS NULL;
 SELECT SnapshotJSON FROM dbo.PackagingConfig WHERE ID=@ConfigID;
END;
GO

-- Sets the fingerprint of a config accepted before 166. An identical older canonical config of the same
-- product makes this one a duplicate (kept, flagged, never merged). Processing in ID order keeps the
-- oldest canonical.
CREATE OR ALTER PROCEDURE dbo.usp_PackagingConfig_SetFingerprint
 @ConfigID INT,@Fingerprint CHAR(64)
AS
BEGIN
 SET NOCOUNT ON;
 SET XACT_ABORT ON;
 IF @Fingerprint IS NULL OR @Fingerprint LIKE '%[^0-9a-f]%' OR LEN(@Fingerprint)<>64
  THROW 53165,'The Packaging Config fingerprint is missing or invalid.',1;
 BEGIN TRANSACTION;
 DECLARE @ProductID INT=(SELECT ProductID FROM dbo.PackagingConfig WITH(UPDLOCK,HOLDLOCK) WHERE ID=@ConfigID AND Fingerprint IS NULL);
 IF @ProductID IS NOT NULL
 BEGIN
  DECLARE @Canonical INT=(SELECT MIN(ID) FROM dbo.PackagingConfig WITH(UPDLOCK,HOLDLOCK)
   WHERE ProductID=@ProductID AND Fingerprint=@Fingerprint AND DuplicateOfConfigID IS NULL AND ID<>@ConfigID);
  UPDATE dbo.PackagingConfig SET Fingerprint=@Fingerprint,DuplicateOfConfigID=@Canonical WHERE ID=@ConfigID;
 END;
 COMMIT;
 SELECT c.Fingerprint,c.DuplicateOfConfigID,d.ConfigNumber DuplicateOf
 FROM dbo.PackagingConfig c LEFT JOIN dbo.PackagingConfig d ON d.ID=c.DuplicateOfConfigID WHERE c.ID=@ConfigID;
END;
GO
PRINT 'Migration 166 applied: Packaging Config reuse.';
