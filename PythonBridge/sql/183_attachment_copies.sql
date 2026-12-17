-- Requires 182. Which attachments were copied to SharePoint (docs/attachments-sharepoint.md). An attachment without a
-- row, or with a Failed one, is still to be copied. No foreign key: deleting an attachment must not depend on this log.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.WebhookEndpoint','U') IS NULL THROW 53183,'Apply migration 182 first.',1;
 IF OBJECT_ID('dbo.PackagingAttachmentCopy','U') IS NULL
  CREATE TABLE dbo.PackagingAttachmentCopy(
   AttachmentID UNIQUEIDENTIFIER NOT NULL CONSTRAINT PK_PackagingAttachmentCopy PRIMARY KEY,
   -- Copied: the flow finished. Accepted: the flow started, without saying whether it finished.
   Status VARCHAR(10) NOT NULL CONSTRAINT CK_PackagingAttachmentCopy_Status CHECK(Status IN('Copied','Accepted','Failed')),
   TargetPath NVARCHAR(600) NOT NULL,
   Attempts INT NOT NULL CONSTRAINT DF_PackagingAttachmentCopy_Attempts DEFAULT 1,
   LastError NVARCHAR(200) NULL,
   UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_PackagingAttachmentCopy_At DEFAULT SYSUTCDATETIME());
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
