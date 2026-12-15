-- Requires 174. Sample details (docs/sample-tracking.md): the note and date of a sample Sales requires, the quantity
-- and details Packaging enters when a sample is ready (per item of a Mix), and the complete date of every sample in a
-- Sample Tracking record. No existing data is changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF COL_LENGTH('dbo.NPDRecipeSheet','CodeStatus') IS NULL OR OBJECT_ID('dbo.SampleTrackingItem') IS NULL
 THROW 53175,'Apply migrations 173 and 174 first.',1;
GO
IF COL_LENGTH('dbo.OpportunityItem','RecipeSampleNote') IS NULL
 ALTER TABLE dbo.OpportunityItem ADD RecipeSampleNote NVARCHAR(1000) NULL,RecipeSampleDate DATE NULL,
  PackagingSampleNote NVARCHAR(1000) NULL,PackagingSampleDate DATE NULL;
GO
-- What Packaging prepared, per request item: the Single product, or the Mix parent and each of its children.
IF OBJECT_ID('dbo.PackagingSampleDetail') IS NULL
 CREATE TABLE dbo.PackagingSampleDetail(
  RequestItemID INT NOT NULL CONSTRAINT PK_PackagingSampleDetail PRIMARY KEY
   CONSTRAINT FK_PackagingSampleDetail_Item REFERENCES dbo.PackagingConfigurationRequestItem(ID),
  Quantity INT NULL CONSTRAINT CK_PackagingSampleDetail_Quantity CHECK(Quantity>0),
  DetailsNote NVARCHAR(1000) NULL,
  UpdatedBy INT NOT NULL CONSTRAINT FK_PackagingSampleDetail_UpdatedBy REFERENCES dbo.Users(ID),
  UpdatedAt DATETIME2 NOT NULL CONSTRAINT DF_PackagingSampleDetail_UpdatedAt DEFAULT(SYSUTCDATETIME()));
-- The version of the Sample ready answer and its details, so that two people do not overwrite each other.
IF COL_LENGTH('dbo.PackagingConfigUsage','RowVersion') IS NULL ALTER TABLE dbo.PackagingConfigUsage ADD RowVersion ROWVERSION NOT NULL;
-- ChildrenJSON keeps the children of a Mix packaging sample as they were when it was added.
IF COL_LENGTH('dbo.SampleTrackingItem','CompleteDate') IS NULL
 ALTER TABLE dbo.SampleTrackingItem ADD CompleteDate DATE NULL,
  ChildrenJSON NVARCHAR(MAX) NULL CONSTRAINT CK_SampleTrackingItem_Children CHECK(ChildrenJSON IS NULL OR ISJSON(ChildrenJSON)=1);
GO
DECLARE @D NVARCHAR(MAX)=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityItem_Fields_Save')),@K NVARCHAR(20)=N'Recipe',@Set NVARCHAR(MAX),@Old NVARCHAR(400);
IF @D IS NULL THROW 53175,'Opportunity fields procedure is missing.',1;
IF CHARINDEX('RecipeSampleNote',@D)=0
BEGIN
 IF CHARINDEX('WHERE [key] NOT IN(',@D)=0 OR CHARINDEX('IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key] IN(''RecipeSampleRequired''',@D)=0
  THROW 53175,'Unexpected Opportunity fields procedure. Review migration 175.',1;
 SET @D=REPLACE(@D,N'WHERE [key] NOT IN(',N'WHERE [key] NOT IN(''RecipeSampleNote'',''RecipeSampleDate'',''PackagingSampleNote'',''PackagingSampleDate'',');
 SET @D=REPLACE(@D,N'IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key] IN(''RecipeSampleRequired''',N'IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [type]<>0 AND ([key] IN(''RecipeSampleNote'',''PackagingSampleNote'') AND ([type]<>1 OR LEN([value])>1000)
  OR [key] IN(''RecipeSampleDate'',''PackagingSampleDate'') AND ([type]<>1 OR TRY_CONVERT(DATE,[value],23) IS NULL))) THROW 52996,''Enter a valid Sample Date, and a Sample Note of up to 1000 characters.'',1;
 IF EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key] IN(''RecipeSampleRequired''');
 -- The note and date belong to the tick: they are removed with it.
 WHILE @K IS NOT NULL
 BEGIN
  SET @Old=REPLACE(N'#SampleRequired=COALESCE(CONVERT(BIT,JSON_VALUE(@Fields,''$.#SampleRequired'')),t.#SampleRequired),',N'#',@K);
  IF CHARINDEX(@Old,@D)=0 THROW 53175,'Unexpected Opportunity fields procedure. Review migration 175.',1;
  SET @Set=REPLACE(N'#SampleNote=CASE WHEN COALESCE(CONVERT(BIT,JSON_VALUE(@Fields,''$.#SampleRequired'')),t.#SampleRequired)=0 THEN NULL WHEN EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key]=''#SampleNote'') THEN NULLIF(LTRIM(RTRIM(JSON_VALUE(@Fields,''$.#SampleNote''))),N'''') ELSE t.#SampleNote END,
   #SampleDate=CASE WHEN COALESCE(CONVERT(BIT,JSON_VALUE(@Fields,''$.#SampleRequired'')),t.#SampleRequired)=0 THEN NULL WHEN EXISTS(SELECT 1 FROM OPENJSON(@Fields) WHERE [key]=''#SampleDate'') THEN CONVERT(DATE,JSON_VALUE(@Fields,''$.#SampleDate''),23) ELSE t.#SampleDate END,',N'#',@K);
  SET @D=REPLACE(@D,@Old,@Old+@Set);
  SET @K=CASE WHEN @K=N'Recipe' THEN N'Packaging' END;
 END;
 SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
 EXEC sys.sp_executesql @D;
END;
SET @D=OBJECT_DEFINITION(OBJECT_ID('dbo.tr_OpportunityItem_ChangeLog'));
IF @D IS NULL THROW 53175,'Opportunity item change log trigger is missing.',1;
IF CHARINDEX('RecipeSampleNote',@D)=0
BEGIN
 IF CHARINDEX('CROSS APPLY(VALUES(',@D)=0 THROW 53175,'Unexpected Opportunity item change log trigger. Review migration 175.',1;
 SET @D=REPLACE(@D,N'CROSS APPLY(VALUES(',N'CROSS APPLY(VALUES(''RecipeSampleNote'',CONVERT(NVARCHAR(MAX),d.RecipeSampleNote),CONVERT(NVARCHAR(MAX),i.RecipeSampleNote)),(''RecipeSampleDate'',CONVERT(NVARCHAR(MAX),d.RecipeSampleDate,23),CONVERT(NVARCHAR(MAX),i.RecipeSampleDate,23)),(''PackagingSampleNote'',CONVERT(NVARCHAR(MAX),d.PackagingSampleNote),CONVERT(NVARCHAR(MAX),i.PackagingSampleNote)),(''PackagingSampleDate'',CONVERT(NVARCHAR(MAX),d.PackagingSampleDate,23),CONVERT(NVARCHAR(MAX),i.PackagingSampleDate,23)),(');
 SET @D=STUFF(@D,1,CHARINDEX(N'TRIGGER',UPPER(@D))+LEN(N'TRIGGER')-1,N'ALTER TRIGGER');
 EXEC sys.sp_executesql @D;
END;
GO
