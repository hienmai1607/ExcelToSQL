-- Requires 186. Free-text comments about the allergens of an ingredient, next to the allergen status
-- (docs/ingredient-profile.md, "Allergen comments"). Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.tr_NPDRecipeSheet_OnHold','TR') IS NULL
 THROW 53190,'Apply migration 186 first.',1;
IF OBJECT_ID('dbo.NPDIngredientProfile','U') IS NULL
 THROW 53190,'dbo.NPDIngredientProfile is missing.',1;
GO
IF COL_LENGTH('dbo.NPDIngredientProfile','AllergenComments') IS NULL
 ALTER TABLE dbo.NPDIngredientProfile ADD AllergenComments NVARCHAR(2000) NULL;
GO
PRINT '187 applied: Allergen comments.';
