-- Requires 183. Every notification email is kept here until Power Automate accepts it (docs/email-notifications.md).
-- ContentJSON holds the text of the email, the addresses are made from Recipients (login names) when it is sent.
-- Status: Pending (waiting or retrying) -> Sending -> Sent, or Failed after the last retry. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF OBJECT_ID('dbo.PackagingAttachmentCopy','U') IS NULL
  THROW 53184,'Apply migration 183 first.',1;
 IF OBJECT_ID('dbo.EmailQueue','U') IS NULL
  CREATE TABLE dbo.EmailQueue(
   ID BIGINT IDENTITY(1,1) NOT NULL CONSTRAINT PK_EmailQueue PRIMARY KEY,
   MessageID UNIQUEIDENTIFIER NOT NULL CONSTRAINT DF_EmailQueue_MessageID DEFAULT NEWID(),
   Event VARCHAR(50) NOT NULL,
   Recipients NVARCHAR(MAX) NOT NULL CONSTRAINT CK_EmailQueue_Recipients CHECK(ISJSON(Recipients)=1),
   Subject NVARCHAR(400) NOT NULL,
   ContentJSON NVARCHAR(MAX) NOT NULL CONSTRAINT CK_EmailQueue_Content CHECK(ISJSON(ContentJSON)=1),
   Status VARCHAR(10) NOT NULL CONSTRAINT DF_EmailQueue_Status DEFAULT 'Pending'
    CONSTRAINT CK_EmailQueue_Status CHECK(Status IN('Pending','Sending','Sent','Failed')),
   Attempts INT NOT NULL CONSTRAINT DF_EmailQueue_Attempts DEFAULT 0,
   CreatedAt DATETIME2 NOT NULL CONSTRAINT DF_EmailQueue_CreatedAt DEFAULT SYSUTCDATETIME(),
   -- When it was last put in the queue: creation, or "Send again" by an Administrator.
   QueuedAt DATETIME2 NOT NULL CONSTRAINT DF_EmailQueue_QueuedAt DEFAULT SYSUTCDATETIME(),
   NextAttemptAt DATETIME2 NOT NULL CONSTRAINT DF_EmailQueue_NextAttemptAt DEFAULT SYSUTCDATETIME(),
   ClaimedAt DATETIME2 NULL,
   SentAt DATETIME2 NULL,
   SentTo NVARCHAR(MAX) NULL,
   LastError NVARCHAR(400) NULL);
 IF NOT EXISTS(SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.EmailQueue') AND name='IX_EmailQueue_Waiting')
  EXEC(N'CREATE INDEX IX_EmailQueue_Waiting ON dbo.EmailQueue(NextAttemptAt,ID) INCLUDE(Status,ClaimedAt) WHERE Status IN(''Pending'',''Sending'')');
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
