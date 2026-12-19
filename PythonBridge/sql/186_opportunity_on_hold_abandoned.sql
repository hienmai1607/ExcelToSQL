-- Requires 185. On hold and Abandoned for Opportunity items and whole Opportunities (docs/opportunity-on-hold-abandoned.md).
-- Item: Draft/In progress/Revising/Proposed -> On hold -> back to the stage it came from (the API reads it from the history);
-- any open stage or On hold -> Abandoned, which is final like Lost. Opportunity: Draft -> On hold -> Draft, and Abandoned (final)
-- when its items are all Abandoned or Canceled. While the Opportunity is on hold its items can only be held, abandoned or canceled;
-- editing already needs Draft. Requests of an item on hold cannot be changed except to cancel them (53187). Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF COALESCE(OBJECT_DEFINITION(OBJECT_ID('dbo.tr_OpportunityItem_ProcessingLock')),'') NOT LIKE '%-- Only the grades are locked.%'
 THROW 53186,'Apply migration 185 first.',1;
IF OBJECT_ID('dbo.usp_Opportunity_ItemStage_Transition_AuditImplementation','P') IS NULL OR OBJECT_ID('dbo.usp_Opportunity_HeaderStage_Transition_AuditImplementation','P') IS NULL
 THROW 53186,'The stage procedures are missing.',1;
GO
BEGIN TRY
 BEGIN TRANSACTION;
 IF EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_Opportunity_Stage' AND definition NOT LIKE '%On hold%')
  ALTER TABLE dbo.Opportunity DROP CONSTRAINT CK_Opportunity_Stage;
 IF OBJECT_ID('dbo.CK_Opportunity_Stage','C') IS NULL
  ALTER TABLE dbo.Opportunity WITH CHECK ADD CONSTRAINT CK_Opportunity_Stage
   CHECK(Stage IN('Draft','In progress','On hold','Closed','Canceled','Abandoned'));
 IF EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_OpportunityItem_Stage' AND definition NOT LIKE '%On hold%')
  ALTER TABLE dbo.OpportunityItem DROP CONSTRAINT CK_OpportunityItem_Stage;
 IF OBJECT_ID('dbo.CK_OpportunityItem_Stage','C') IS NULL
  ALTER TABLE dbo.OpportunityItem WITH CHECK ADD CONSTRAINT CK_OpportunityItem_Stage
   CHECK(Stage IN('Draft','In progress','Revising','Proposed','On hold','Awarded','Lost','Canceled','Abandoned'));
 MERGE dbo.TransactionStageTransition t
 USING(VALUES
  ('Item','Draft','On hold'),('Item','In progress','On hold'),('Item','Revising','On hold'),('Item','Proposed','On hold'),
  ('Item','On hold','Draft'),('Item','On hold','In progress'),('Item','On hold','Revising'),('Item','On hold','Proposed'),
  ('Item','Draft','Abandoned'),('Item','In progress','Abandoned'),('Item','Revising','Abandoned'),('Item','Proposed','Abandoned'),
  ('Item','On hold','Abandoned'),('Item','On hold','Canceled'),
  ('Header','Draft','On hold'),('Header','In progress','On hold'),('Header','On hold','Draft'),
  ('Header','Draft','Abandoned'),('Header','In progress','Abandoned'),('Header','On hold','Abandoned'),
  ('Header','On hold','Closed'),('Header','On hold','Canceled')
 ) s(EntityLevel,FromStage,ToStage)
 ON t.TransactionType='Opportunity' AND t.EntityLevel=s.EntityLevel AND t.FromStage=s.FromStage AND t.ToStage=s.ToStage
 WHEN MATCHED AND t.IsActive=0 THEN UPDATE SET IsActive=1
 WHEN NOT MATCHED THEN INSERT(TransactionType,EntityLevel,FromStage,ToStage,RequiredScope,IsActive)
  VALUES('Opportunity',s.EntityLevel,s.FromStage,s.ToStage,'Opportunity',1);
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
GO
CREATE OR ALTER PROCEDURE dbo.usp_Opportunity_ItemStage_Transition_AuditImplementation
    @OpportunityItemID INT,
    @TargetStage VARCHAR(20),
    @ExpectedRowVersion VARBINARY(8),
    @Reason NVARCHAR(500),
    @RequestID UNIQUEIDENTIFIER,
    @Username NVARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT OFF;
    DECLARE @UserID INT,@OpportunityID INT,@FromStage VARCHAR(20),@HeaderStage VARCHAR(20),@NewRV VARBINARY(8),@HeaderRV VARBINARY(8);
    DECLARE @OwnTransaction BIT=0;
    SELECT @UserID=u.ID FROM dbo.Users u JOIN dbo.UserAccess ua ON ua.UserID=u.ID
    WHERE u.UserName=@Username AND u.IsActive=1 AND ua.Scope IN(N'Admin',N'Opportunity');
    IF @UserID IS NULL THROW 52730,'Opportunity access is required for this action.',1;

    IF EXISTS(SELECT 1 FROM dbo.OpportunityItemStageHistory WHERE RequestID=@RequestID)
    BEGIN
        SELECT 'OK' Status,'Already applied' Message,OpportunityItemID ID,ToStage Stage,
               AppliedRowVersion NewRowVersion,AppliedHeaderRowVersion HeaderRowVersion
        FROM dbo.OpportunityItemStageHistory WHERE RequestID=@RequestID;
        RETURN;
    END

    IF @@TRANCOUNT=0 BEGIN BEGIN TRANSACTION; SET @OwnTransaction=1; END
    ELSE SAVE TRANSACTION OpportunityItemStageSave;
    BEGIN TRY
        SELECT @OpportunityID=oi.OpportunityID,@FromStage=oi.Stage,@HeaderStage=o.Stage
        FROM dbo.OpportunityItem oi WITH(UPDLOCK,HOLDLOCK)
        JOIN dbo.Opportunity o WITH(UPDLOCK,HOLDLOCK) ON o.ID=oi.OpportunityID
        WHERE oi.ID=@OpportunityItemID AND oi.RowVersion=@ExpectedRowVersion;
        IF @OpportunityID IS NULL BEGIN THROW 52731,'Concurrency conflict or opportunity item not found.',1; END
        IF @HeaderStage IN('Closed','Canceled','Abandoned') BEGIN THROW 52732,'Items cannot transition after the opportunity is terminal.',1; END
        -- On hold and Abandoned (186): while the Opportunity is on hold, its items can only be held, abandoned or canceled.
        IF @HeaderStage='On hold' AND @TargetStage NOT IN('On hold','Abandoned','Canceled') BEGIN THROW 52734,'The Opportunity is on hold. Resume it first.',1; END
        IF NOT EXISTS(SELECT 1 FROM dbo.TransactionStageTransition
                      WHERE TransactionType='Opportunity' AND EntityLevel='Item'
                      AND FromStage=@FromStage AND ToStage=@TargetStage AND IsActive=1)
        BEGIN
            THROW 52733,'Invalid opportunity item stage transition.',1;
        END

        UPDATE dbo.OpportunityItem SET Stage=@TargetStage,UpdatedAt=SYSUTCDATETIME(),UpdatedBy=@UserID WHERE ID=@OpportunityItemID;
        SELECT @NewRV=RowVersion FROM dbo.OpportunityItem WHERE ID=@OpportunityItemID;
        UPDATE dbo.Opportunity SET UpdatedAt=SYSUTCDATETIME(),UpdatedBy=@UserID WHERE ID=@OpportunityID;
        SELECT @HeaderRV=RowVersion FROM dbo.Opportunity WHERE ID=@OpportunityID;
        INSERT dbo.OpportunityItemStageHistory(OpportunityItemID,OpportunityID,FromStage,ToStage,Reason,ChangedBy,RequestID,AppliedRowVersion,AppliedHeaderRowVersion)
        VALUES(@OpportunityItemID,@OpportunityID,@FromStage,@TargetStage,NULLIF(LTRIM(RTRIM(@Reason)),''),@UserID,@RequestID,@NewRV,@HeaderRV);
        IF @OwnTransaction=1 COMMIT;
        SELECT 'OK' Status,'Stage updated' Message,@OpportunityItemID ID,@TargetStage Stage,@NewRV NewRowVersion,@HeaderRV HeaderRowVersion;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0
        BEGIN
            IF @OwnTransaction=1 ROLLBACK TRANSACTION;
            ELSE IF XACT_STATE()=1 ROLLBACK TRANSACTION OpportunityItemStageSave;
        END
        ;THROW;
    END CATCH
END
GO
CREATE OR ALTER PROCEDURE dbo.usp_Opportunity_HeaderStage_Transition_AuditImplementation
    @OpportunityID INT,
    @TargetStage VARCHAR(20),
    @ExpectedRowVersion VARBINARY(8),
    @Reason NVARCHAR(500),
    @RequestID UNIQUEIDENTIFIER,
    @Username NVARCHAR(100)
AS
BEGIN
    SET NOCOUNT ON; SET XACT_ABORT OFF;
    DECLARE @UserID INT,@FromStage VARCHAR(20),@NewRV VARBINARY(8);
    DECLARE @OwnTransaction BIT=0;
    SELECT @UserID=u.ID FROM dbo.Users u JOIN dbo.UserAccess ua ON ua.UserID=u.ID
    WHERE u.UserName=@Username AND u.IsActive=1 AND ua.Scope IN(N'Admin',N'Opportunity');
    IF @UserID IS NULL THROW 52720,'Opportunity access is required for this action.',1;

    IF EXISTS(SELECT 1 FROM dbo.OpportunityStageHistory WHERE RequestID=@RequestID)
    BEGIN
        SELECT 'OK' Status,'Already applied' Message,OpportunityID ID,ToStage Stage,AppliedRowVersion NewRowVersion
        FROM dbo.OpportunityStageHistory WHERE RequestID=@RequestID;
        RETURN;
    END

    IF @@TRANCOUNT=0 BEGIN BEGIN TRANSACTION; SET @OwnTransaction=1; END
    ELSE SAVE TRANSACTION OpportunityHeaderStageSave;
    BEGIN TRY
        SELECT @FromStage=Stage FROM dbo.Opportunity WITH(UPDLOCK,HOLDLOCK)
        WHERE ID=@OpportunityID AND RowVersion=@ExpectedRowVersion;
        IF @FromStage IS NULL BEGIN THROW 52721,'Concurrency conflict or opportunity not found.',1; END
        IF NOT EXISTS(SELECT 1 FROM dbo.TransactionStageTransition
                      WHERE TransactionType='Opportunity' AND EntityLevel='Header'
                      AND FromStage=@FromStage AND ToStage=@TargetStage AND IsActive=1)
        BEGIN
            THROW 52722,'Invalid opportunity header stage transition.',1;
        END
        -- On hold and Abandoned (186): Abandoned is terminal like Closed and Canceled.
        IF @TargetStage IN('Closed','Canceled','Abandoned') AND
           (NOT EXISTS(SELECT 1 FROM dbo.OpportunityItem WHERE OpportunityID=@OpportunityID)
            OR EXISTS(SELECT 1 FROM dbo.OpportunityItem WHERE OpportunityID=@OpportunityID AND Stage NOT IN('Awarded','Lost','Canceled','Abandoned')))
        BEGIN
            THROW 52723,'All items must be terminal before closing or canceling the opportunity.',1;
        END
        IF @TargetStage='On hold' AND NOT EXISTS(SELECT 1 FROM dbo.OpportunityItem WHERE OpportunityID=@OpportunityID AND Stage='On hold')
        BEGIN
            THROW 52724,'Put the open items on hold first.',1;
        END

        UPDATE dbo.Opportunity SET Stage=@TargetStage,UpdatedAt=SYSUTCDATETIME(),UpdatedBy=@UserID WHERE ID=@OpportunityID;
        SELECT @NewRV=RowVersion FROM dbo.Opportunity WHERE ID=@OpportunityID;
        INSERT dbo.OpportunityStageHistory(OpportunityID,FromStage,ToStage,Reason,ChangedBy,RequestID,AppliedRowVersion)
        VALUES(@OpportunityID,@FromStage,@TargetStage,NULLIF(LTRIM(RTRIM(@Reason)),''),@UserID,@RequestID,@NewRV);
        IF @OwnTransaction=1 COMMIT;
        SELECT 'OK' Status,'Stage updated' Message,@OpportunityID ID,@TargetStage Stage,@NewRV NewRowVersion;
    END TRY
    BEGIN CATCH
        IF XACT_STATE()<>0
        BEGIN
            IF @OwnTransaction=1 ROLLBACK TRANSACTION;
            ELSE IF XACT_STATE()=1 ROLLBACK TRANSACTION OpportunityHeaderStageSave;
        END
        ;THROW;
    END CATCH
END
GO
-- While Sales has the Opportunity item on hold, nobody works on its requests: no response, PIC, review, recipe or
-- Sales decision is saved (53187). Canceling stays possible. Sales' Cancel or Abandon cancels them (core/request_hold.py).
CREATE OR ALTER TRIGGER dbo.tr_PackagingConfigurationRequestItem_OnHold
ON dbo.PackagingConfigurationRequestItem AFTER INSERT,UPDATE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID WHERE o.Stage='On hold' AND i.Stage<>'Canceled')
  THROW 53187,'Sales put this Opportunity item on hold. Its requests wait until Sales resumes it.',1;
END;
GO
CREATE OR ALTER TRIGGER dbo.tr_NPDRecipeRequestItem_OnHold
ON dbo.NPDRecipeRequestItem AFTER INSERT,UPDATE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted i JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID WHERE o.Stage='On hold' AND i.IsOpen=1)
  THROW 53187,'Sales put this Opportunity item on hold. Its requests wait until Sales resumes it.',1;
END;
GO
-- Only the team's work on the sheet is blocked. A shared Recipe Code that the NPD Manager approves or renames is
-- copied into every sheet that reuses it (recipe_codes.follow); that copy must not fail because one of those
-- sheets belongs to an item on hold.
CREATE OR ALTER TRIGGER dbo.tr_NPDRecipeSheet_OnHold
ON dbo.NPDRecipeSheet AFTER INSERT,UPDATE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(SELECT 1 FROM inserted s JOIN dbo.NPDRecipeRequestItem i ON i.ID=s.RequestItemID
   JOIN dbo.OpportunityItem o ON o.ID=i.OpportunityItemID WHERE o.Stage='On hold'
   AND NOT EXISTS(SELECT 1 FROM deleted d WHERE d.ID=s.ID AND EXISTS(
     SELECT d.RequestItemID,d.Status,d.ApprovalStatus,d.SalesReviewStatus,d.LinesJSON,d.CalculationJSON,d.SeasoningLossPct
     INTERSECT SELECT s.RequestItemID,s.Status,s.ApprovalStatus,s.SalesReviewStatus,s.LinesJSON,s.CalculationJSON,s.SeasoningLossPct)))
  THROW 53187,'Sales put this Opportunity item on hold. Its requests wait until Sales resumes it.',1;
END;
GO
