-- Requires 184. While a Packaging Request is open, Sales can still change "Requires Recipe confirmation" and the Recipe
-- requirements of the item. Its grades and packaging requirements stay locked. A linked Recipe Request locks both
-- (tr_OpportunityItem_RecipeLock, unchanged). See docs/recipe-after-packaging-request.md. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.EmailQueue','U') IS NULL THROW 53185,'Apply migration 184 first.',1;
IF OBJECT_ID('dbo.tr_OpportunityItem_ProcessingLock','TR') IS NULL THROW 53185,'The Packaging Request lock is missing.',1;
GO
CREATE OR ALTER TRIGGER dbo.tr_OpportunityItem_ProcessingLock
ON dbo.OpportunityItem AFTER UPDATE,DELETE AS
BEGIN
 SET NOCOUNT ON;
 IF EXISTS(
  SELECT 1 FROM deleted d LEFT JOIN inserted i ON i.ID=d.ID
  WHERE EXISTS(SELECT 1 FROM dbo.PackagingConfigurationRequestItem r WITH(UPDLOCK,HOLDLOCK)
   WHERE r.OpportunityItemID=d.ID AND r.IsOpen=1)
  AND (i.ID IS NULL OR EXISTS(
   SELECT i.OpportunityID,i.ProductID,CONVERT(VARBINARY(MAX),i.ItemDescription),i.AnnualUnit,i.EstPctAwarded,i.ShelfPrice,CONVERT(VARBINARY(MAX),i.PalletSize),CONVERT(VARBINARY(MAX),i.PalletStacking),i.MaxPalletHeightM,CONVERT(VARBINARY(MAX),i.ContainerRequest),CONVERT(VARBINARY(MAX),i.ConfigurationRequest),CONVERT(VARBINARY(MAX),i.PackagingType),CONVERT(VARBINARY(MAX),i.RecyclableRequirement),CONVERT(VARBINARY(MAX),i.RecycledContent),CONVERT(VARBINARY(MAX),i.Transparency),CONVERT(VARBINARY(MAX),i.MetalizedAluminum),CONVERT(VARBINARY(MAX),i.BarrierRequirement),i.ShelfLifeDays,CONVERT(VARBINARY(MAX),i.SpecialComments),i.PrimaryTypeID,i.SecondaryTypeID,CONVERT(VARBINARY(MAX),i.SecondaryTransparency),i.NumberOfPrimary,i.PackagingLayerCount,i.TertiaryTypeID,CONVERT(VARBINARY(MAX),i.TertiaryTransparency),i.NumberOfSecondary,i.MaxPalletHeightMM,CONVERT(VARBINARY(MAX),i.SecondaryRecyclableRequirement),CONVERT(VARBINARY(MAX),i.SecondaryRecycledContent),CONVERT(VARBINARY(MAX),i.SecondaryMetalizedAluminum),CONVERT(VARBINARY(MAX),i.SecondarySpecialComments),CONVERT(VARBINARY(MAX),i.TertiaryRecyclableRequirement),CONVERT(VARBINARY(MAX),i.TertiaryRecycledContent),CONVERT(VARBINARY(MAX),i.TertiaryMetalizedAluminum),CONVERT(VARBINARY(MAX),i.TertiarySpecialComments),CONVERT(VARBINARY(MAX),i.PalletSpecialComments)
   EXCEPT
   SELECT d.OpportunityID,d.ProductID,CONVERT(VARBINARY(MAX),d.ItemDescription),d.AnnualUnit,d.EstPctAwarded,d.ShelfPrice,CONVERT(VARBINARY(MAX),d.PalletSize),CONVERT(VARBINARY(MAX),d.PalletStacking),d.MaxPalletHeightM,CONVERT(VARBINARY(MAX),d.ContainerRequest),CONVERT(VARBINARY(MAX),d.ConfigurationRequest),CONVERT(VARBINARY(MAX),d.PackagingType),CONVERT(VARBINARY(MAX),d.RecyclableRequirement),CONVERT(VARBINARY(MAX),d.RecycledContent),CONVERT(VARBINARY(MAX),d.Transparency),CONVERT(VARBINARY(MAX),d.MetalizedAluminum),CONVERT(VARBINARY(MAX),d.BarrierRequirement),d.ShelfLifeDays,CONVERT(VARBINARY(MAX),d.SpecialComments),d.PrimaryTypeID,d.SecondaryTypeID,CONVERT(VARBINARY(MAX),d.SecondaryTransparency),d.NumberOfPrimary,d.PackagingLayerCount,d.TertiaryTypeID,CONVERT(VARBINARY(MAX),d.TertiaryTransparency),d.NumberOfSecondary,d.MaxPalletHeightMM,CONVERT(VARBINARY(MAX),d.SecondaryRecyclableRequirement),CONVERT(VARBINARY(MAX),d.SecondaryRecycledContent),CONVERT(VARBINARY(MAX),d.SecondaryMetalizedAluminum),CONVERT(VARBINARY(MAX),d.SecondarySpecialComments),CONVERT(VARBINARY(MAX),d.TertiaryRecyclableRequirement),CONVERT(VARBINARY(MAX),d.TertiaryRecycledContent),CONVERT(VARBINARY(MAX),d.TertiaryMetalizedAluminum),CONVERT(VARBINARY(MAX),d.TertiarySpecialComments),CONVERT(VARBINARY(MAX),d.PalletSpecialComments)
   )
   -- Only the grades are locked. Recipe confirmation and Recipe requirements do not concern Packaging.
   OR EXISTS(SELECT ParentID,ID,RawGradeID,RawMaterialID,Grade,RatioPct,Process FROM OPENJSON(i.ProductGradeSnapshot,'$.items') WITH(ParentID VARCHAR(80),ID INT,RawGradeID INT,RawMaterialID INT,Grade NVARCHAR(100),RatioPct DECIMAL(9,6),Process BIT)
    EXCEPT SELECT ParentID,ID,RawGradeID,RawMaterialID,Grade,RatioPct,Process FROM OPENJSON(d.ProductGradeSnapshot,'$.items') WITH(ParentID VARCHAR(80),ID INT,RawGradeID INT,RawMaterialID INT,Grade NVARCHAR(100),RatioPct DECIMAL(9,6),Process BIT))
   OR EXISTS(SELECT ParentID,ID,RawGradeID,RawMaterialID,Grade,RatioPct,Process FROM OPENJSON(d.ProductGradeSnapshot,'$.items') WITH(ParentID VARCHAR(80),ID INT,RawGradeID INT,RawMaterialID INT,Grade NVARCHAR(100),RatioPct DECIMAL(9,6),Process BIT)
    EXCEPT SELECT ParentID,ID,RawGradeID,RawMaterialID,Grade,RatioPct,Process FROM OPENJSON(i.ProductGradeSnapshot,'$.items') WITH(ParentID VARCHAR(80),ID INT,RawGradeID INT,RawMaterialID INT,Grade NVARCHAR(100),RatioPct DECIMAL(9,6),Process BIT))))
 THROW 52952,'Opportunity item is locked while a Packaging Request is processing.',1;
END;
GO
