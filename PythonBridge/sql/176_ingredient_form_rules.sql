-- Requires 175. Ingredients Master form rules (docs/ingredient-profile.md):
--  * Hydrogenation: "Not recorded" becomes an answer, because Contains palm oil/fat = Yes requires one.
--  * Certificates: "Not required" is renamed "Asking suppliers". Only Halal and Kosher keep Status, Agency and Name on
--    certificate; what the others had there is moved to their Note.
--  * Documents: Yes, Not applicable or Asking suppliers, with comments. "Y" becomes Yes, "SPEC" becomes Yes with the
--    comment SPEC, and any other text moves to the comments.
--  * ShelfLife replaces ShelfLifeMonths and ShelfLifeNote as text, e.g. "12 months; note".
-- Nothing is deleted: SAPCode, ShelfLifeMonths and ShelfLifeNote keep their values but are no longer used.
-- Qualifications Reserve and Testing stay on the records that have them; the application no longer offers them.
-- Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 IF COL_LENGTH('dbo.SampleTrackingItem','CompleteDate') IS NULL OR OBJECT_ID('dbo.NPDIngredientDocument','U') IS NULL
  THROW 53176,'Apply migration 175 first.',1;

 -- Shelf life. Converted once, when the column is added: a value cleared later must not come back.
 IF COL_LENGTH('dbo.NPDIngredientProfile','ShelfLife') IS NULL
 BEGIN
  ALTER TABLE dbo.NPDIngredientProfile ADD ShelfLife NVARCHAR(1100) NULL;
  EXEC(N'UPDATE dbo.NPDIngredientProfile SET ShelfLife=NULLIF(CONCAT_WS(N''; '',
    CASE WHEN ShelfLifeMonths=1 THEN N''1 month'' WHEN ShelfLifeMonths>1 THEN CONCAT(ShelfLifeMonths,N'' months'') END,
    NULLIF(LTRIM(RTRIM(ShelfLifeNote)),N'''')),N'''')
   WHERE ShelfLifeMonths IS NOT NULL OR ShelfLifeNote IS NOT NULL;');
 END;

 -- Palm oil and hydrogenation.
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_NPDIngredientProfile_Hydrogenation' AND definition LIKE '%Not recorded%')
 BEGIN
  IF OBJECT_ID('dbo.CK_NPDIngredientProfile_Hydrogenation','C') IS NOT NULL
   ALTER TABLE dbo.NPDIngredientProfile DROP CONSTRAINT CK_NPDIngredientProfile_Hydrogenation;
  ALTER TABLE dbo.NPDIngredientProfile ADD CONSTRAINT CK_NPDIngredientProfile_Hydrogenation
   CHECK(Hydrogenation IN('Not applicable','Non','Partly','Fully','Not recorded'));
 END;
 UPDATE dbo.NPDIngredientProfile SET Hydrogenation='Not applicable' WHERE PalmOil='N' AND Hydrogenation IS NULL;

 -- Certificates. "Asking suppliers" has 16 characters and the moved details need a longer note.
 IF NOT EXISTS(SELECT 1 FROM sys.check_constraints WHERE name='CK_NPDIngredientCertificate_Status' AND definition LIKE '%Asking suppliers%')
 BEGIN
  IF OBJECT_ID('dbo.CK_NPDIngredientCertificate_Status','C') IS NOT NULL
   ALTER TABLE dbo.NPDIngredientCertificate DROP CONSTRAINT CK_NPDIngredientCertificate_Status;
  ALTER TABLE dbo.NPDIngredientCertificate ALTER COLUMN CertStatus VARCHAR(20) NULL;
  ALTER TABLE dbo.NPDIngredientCertificate ALTER COLUMN Note NVARCHAR(2000) NULL;
  UPDATE dbo.NPDIngredientCertificate SET
    Note=CONCAT_WS(N'; ',NULLIF(Note,N''),N'Status: '+NULLIF(CertStatus,''),N'Agency and type: '+NULLIF(Agency,N''),N'Name on certificate: '+NULLIF(CertName,N'')),
    CertStatus=NULL,Agency=NULL,CertName=NULL
   WHERE CertType NOT IN('Halal','Kosher') AND (CertStatus IS NOT NULL OR Agency IS NOT NULL OR CertName IS NOT NULL);
  UPDATE dbo.NPDIngredientCertificate SET CertStatus='Asking suppliers' WHERE CertStatus='Not required';
  ALTER TABLE dbo.NPDIngredientCertificate ADD CONSTRAINT CK_NPDIngredientCertificate_Status
   CHECK(CertStatus IN('Certified','Suitable','Not certified','Asking suppliers','Out of scope'));
 END;

 -- Documents.
 IF COL_LENGTH('dbo.NPDIngredientDocument','Comments') IS NULL
 BEGIN
  ALTER TABLE dbo.NPDIngredientDocument ALTER COLUMN Received NVARCHAR(200) NULL;
  ALTER TABLE dbo.NPDIngredientDocument ADD Comments NVARCHAR(1000) NULL;
  EXEC(N'UPDATE d SET Received=n.Received,Comments=CASE WHEN n.Received IS NULL OR v.Text=N''SPEC'' THEN NULLIF(LTRIM(RTRIM(d.Received)),N'''') END
   FROM dbo.NPDIngredientDocument d CROSS APPLY(SELECT UPPER(LTRIM(RTRIM(d.Received))) Text) v
   CROSS APPLY(SELECT CASE WHEN v.Text IN(N''Y'',N''YES'',N''SPEC'') THEN N''Yes'' WHEN v.Text IN(N''NOT APPLICABLE'',N''N/A'') THEN N''Not applicable''
    WHEN v.Text IN(N''ASKING SUPPLIER'',N''ASKING SUPPLIERS'') THEN N''Asking suppliers'' END Received) n;
   DELETE dbo.NPDIngredientDocument WHERE Received IS NULL AND Comments IS NULL;
   ALTER TABLE dbo.NPDIngredientDocument ADD CONSTRAINT CK_NPDIngredientDocument_Received CHECK(Received IN(N''Yes'',N''Not applicable'',N''Asking suppliers''));');
 END;
 COMMIT TRANSACTION;
END TRY
BEGIN CATCH
 IF @@TRANCOUNT>0 ROLLBACK TRANSACTION;
 THROW;
END CATCH;
