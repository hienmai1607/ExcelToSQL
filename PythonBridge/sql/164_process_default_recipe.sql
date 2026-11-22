-- Requires 163. One Default Recipe per Process Type and Grade (RawGradeID NULL = All grades), the
-- same key as Loss Process Master: ingredient lines and their ratios, applied to a Recipe Details level
-- when that Process Type is chosen (the nut's exact grade first, then All grades).
-- Saved by NPD Managers/Admin through the NPD API transaction (RowVersion-checked, NPDAudit).
-- Existing data is not changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF CHARINDEX(N'-- Initial TCB version (163)',COALESCE(OBJECT_DEFINITION(OBJECT_ID('dbo.tr_OpportunityItem_MixDelete')),N''))=0
  THROW 52996,'Apply migration 163 first.',1;
 IF OBJECT_ID('dbo.LossProcessMaster','U') IS NULL OR OBJECT_ID('dbo.NPDIngredient','U') IS NULL
  THROW 52996,'Loss Process Master and NPD ingredients are required (migrations 154-157).',1;
 IF OBJECT_ID('dbo.ProcessDefaultRecipe','U') IS NOT NULL AND COL_LENGTH('dbo.ProcessDefaultRecipe','RawGradeID') IS NULL
  THROW 52996,'dbo.ProcessDefaultRecipe exists without RawGradeID (an early draft of 164). Drop the empty draft tables, then rerun.',1;

 IF OBJECT_ID('dbo.ProcessDefaultRecipe','U') IS NULL
  CREATE TABLE dbo.ProcessDefaultRecipe(
   ID INT IDENTITY(1,1) NOT NULL CONSTRAINT PK_ProcessDefaultRecipe PRIMARY KEY,
   ProcessTypeID INT NOT NULL CONSTRAINT FK_ProcessDefaultRecipe_ProcessType REFERENCES dbo.LossProcessMaster(ID),
   RawGradeID INT NULL CONSTRAINT FK_ProcessDefaultRecipe_RawGrade REFERENCES dbo.RawGrade(ID),
   CreatedBy INT NOT NULL CONSTRAINT FK_ProcessDefaultRecipe_CreatedBy REFERENCES dbo.Users(ID),
   CreatedAt DATETIME2(3) NOT NULL CONSTRAINT DF_ProcessDefaultRecipe_CreatedAt DEFAULT SYSUTCDATETIME(),
   UpdatedBy INT NULL CONSTRAINT FK_ProcessDefaultRecipe_UpdatedBy REFERENCES dbo.Users(ID),
   UpdatedAt DATETIME2(3) NULL,
   RowVersion ROWVERSION NOT NULL,
   -- One default per Process Type and Grade; a UNIQUE constraint allows a single NULL (All grades) per Process Type.
   CONSTRAINT UQ_ProcessDefaultRecipe_ProcessTypeGrade UNIQUE(ProcessTypeID,RawGradeID));

 IF OBJECT_ID('dbo.ProcessDefaultRecipeItem','U') IS NULL
  CREATE TABLE dbo.ProcessDefaultRecipeItem(
   RecipeID INT NOT NULL CONSTRAINT FK_ProcessDefaultRecipeItem_Recipe REFERENCES dbo.ProcessDefaultRecipe(ID) ON DELETE CASCADE,
   LineNumber INT NOT NULL CONSTRAINT CK_ProcessDefaultRecipeItem_Line CHECK(LineNumber BETWEEN 1 AND 100),
   IngredientID INT NOT NULL CONSTRAINT FK_ProcessDefaultRecipeItem_Ingredient REFERENCES dbo.NPDIngredient(ID),
   RatioPct DECIMAL(9,6) NOT NULL CONSTRAINT CK_ProcessDefaultRecipeItem_Ratio CHECK(RatioPct>0 AND RatioPct<100),
   CONSTRAINT PK_ProcessDefaultRecipeItem PRIMARY KEY(RecipeID,LineNumber),
   CONSTRAINT UQ_ProcessDefaultRecipeItem_Ingredient UNIQUE(RecipeID,IngredientID));

 -- Ingredient ratios of one default leave a positive share for the nut / previous output line.
 EXEC sys.sp_executesql N'CREATE OR ALTER TRIGGER dbo.tr_ProcessDefaultRecipeItem_Total
 ON dbo.ProcessDefaultRecipeItem AFTER INSERT,UPDATE AS
 BEGIN
  SET NOCOUNT ON;
  IF EXISTS(SELECT 1 FROM dbo.ProcessDefaultRecipeItem i
   WHERE i.RecipeID IN(SELECT RecipeID FROM inserted) GROUP BY i.RecipeID HAVING SUM(i.RatioPct)>=100)
   THROW 52997,''Default recipe ingredient ratios must total less than 100%.'',1;
 END;';
 -- Every Default Recipe is listed in Loss Process Master: add a missing Grade + Process Type row with the
 -- Loss % that already applied (the All grades row, otherwise the Process Type's own Loss %). Rerunnable.
 INSERT dbo.GradeProcessLossMaster(RawGradeID,ProcessTypeID,LossPct,Status,CreatedBy)
 SELECT r.RawGradeID,r.ProcessTypeID,
  COALESCE((SELECT a.LossPct FROM dbo.GradeProcessLossMaster a WHERE a.ProcessTypeID=r.ProcessTypeID AND a.RawGradeID IS NULL AND a.Status='Active'),t.LossPct,0),
  'Active',r.CreatedBy
 FROM dbo.ProcessDefaultRecipe r JOIN dbo.LossProcessMaster t ON t.ID=r.ProcessTypeID
 WHERE NOT EXISTS(SELECT 1 FROM dbo.GradeProcessLossMaster g WHERE g.ProcessTypeID=r.ProcessTypeID AND EXISTS(SELECT g.RawGradeID INTERSECT SELECT r.RawGradeID));
 COMMIT;
 PRINT 'Migration 164 applied: Process Type Default Recipes.';
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK;
 THROW;
END CATCH;
