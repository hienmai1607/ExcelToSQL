-- Requires 173. A Recipe Code has its own approval (docs/recipe-codes.md): NPD submits the recipe, the NPD
-- manager approves it, and only then can a Recipe Sheet that uses it be submitted with its prices. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.SampleTrackingItem') IS NULL THROW 53174,'Apply migration 173 first.',1;
GO
IF COL_LENGTH('dbo.NPDRecipeSheet','CodeStatus') IS NULL
BEGIN
 BEGIN TRANSACTION;
 ALTER TABLE dbo.NPDRecipeSheet ADD
  CodeStatus VARCHAR(20) NOT NULL CONSTRAINT DF_NPDRecipeSheet_CodeStatus DEFAULT('Draft')
   CONSTRAINT CK_NPDRecipeSheet_CodeStatus CHECK(CodeStatus IN('Draft','Pending','Approved','Returned')),
  CodeSubmittedBy INT NULL CONSTRAINT FK_NPDRecipeSheet_CodeSubmittedBy REFERENCES dbo.Users(ID),
  CodeSubmittedAt DATETIME2 NULL,
  CodeApprovedBy INT NULL CONSTRAINT FK_NPDRecipeSheet_CodeApprovedBy REFERENCES dbo.Users(ID),
  CodeApprovedAt DATETIME2 NULL,
  CodeComment NVARCHAR(2000) NULL;
 -- Recipes approved until now were approved with their Recipe Sheet. A sheet that is waiting for approval
 -- gets its recipe submitted with it, so the manager approves the recipe first.
 EXEC sys.sp_executesql N'UPDATE dbo.NPDRecipeSheet SET CodeStatus=''Approved'',CodeApprovedBy=ApprovedBy,CodeApprovedAt=ApprovedAt WHERE ApprovalStatus=''Approved'';
  UPDATE s SET CodeStatus=''Approved'',CodeApprovedBy=o.ApprovedBy,CodeApprovedAt=o.ApprovedAt FROM dbo.NPDRecipeSheet s
   CROSS APPLY(SELECT TOP(1) a.ApprovedBy,a.ApprovedAt FROM dbo.NPDRecipeSheet a WHERE a.RecipeCode=s.RecipeCode AND a.RecipeSignature=s.RecipeSignature AND a.ApprovalStatus=''Approved'' ORDER BY a.ID) o
   WHERE s.CodeStatus<>''Approved'' AND s.RequestItemID IS NOT NULL;
  UPDATE dbo.NPDRecipeSheet SET CodeStatus=''Pending'',CodeSubmittedBy=SubmittedBy,CodeSubmittedAt=SubmittedAt WHERE ApprovalStatus=''Pending'' AND CodeStatus=''Draft'';
  -- A code without a request takes the status of the sheets that selected it, and they take the same.
  UPDATE dbo.NPDRecipeSheet SET ApprovalStatus=CodeStatus WHERE RequestItemID IS NULL AND ApprovalStatus<>CodeStatus;
  UPDATE s SET CodeStatus=c.CodeStatus,CodeSubmittedBy=c.CodeSubmittedBy,CodeSubmittedAt=c.CodeSubmittedAt FROM dbo.NPDRecipeSheet s JOIN dbo.NPDRecipeSheet c ON c.ID=s.ReusedSheetID
   WHERE c.RequestItemID IS NULL AND c.CodeStatus<>''Approved'' AND s.CodeStatus<>c.CodeStatus;';
 COMMIT TRANSACTION;
END;
GO
