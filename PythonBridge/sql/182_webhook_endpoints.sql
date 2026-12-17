-- Requires 181. Power Automate endpoints that an Administrator maintains in the app (docs/webhook-endpoints.md).
-- One row per purpose, created when it is first saved; the application holds the list of purposes, so a new one needs
-- no migration. WebhookURL works like a password: the API never returns it and the history only says that it changed.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF NOT EXISTS(SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.NPDIngredientProfile') AND name='MoistureMaxPct' AND system_type_id=TYPE_ID('nvarchar'))
  THROW 53182,'Apply migration 181 first.',1;
 IF OBJECT_ID('dbo.WebhookEndpoint','U') IS NULL
  CREATE TABLE dbo.WebhookEndpoint(
   Purpose VARCHAR(50) NOT NULL CONSTRAINT PK_WebhookEndpoint PRIMARY KEY,
   IsEnabled BIT NOT NULL,
   WebhookURL NVARCHAR(2000) NULL,
   SettingsJSON NVARCHAR(4000) NOT NULL CONSTRAINT CK_WebhookEndpoint_Settings CHECK(ISJSON(SettingsJSON)=1),
   UpdatedBy INT NOT NULL CONSTRAINT FK_WebhookEndpoint_User REFERENCES dbo.Users(ID),
   UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_WebhookEndpoint_UpdatedAt DEFAULT SYSUTCDATETIME(),
   RowVersion ROWVERSION,
   CONSTRAINT CK_WebhookEndpoint_URL CHECK(IsEnabled=0 OR WebhookURL IS NOT NULL));
 IF OBJECT_ID('dbo.WebhookEndpointAudit','U') IS NULL
  CREATE TABLE dbo.WebhookEndpointAudit(
   ID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_WebhookEndpointAudit PRIMARY KEY,
   Purpose VARCHAR(50) NOT NULL,
   ChangedBy NVARCHAR(100) NOT NULL,
   ChangedAt DATETIME2 NOT NULL CONSTRAINT DF_WebhookEndpointAudit_At DEFAULT SYSUTCDATETIME(),
   IsEnabled BIT NOT NULL,
   WebhookChanged BIT NOT NULL,
   SettingsJSON NVARCHAR(4000) NOT NULL);
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
