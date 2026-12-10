-- Requires 171. Shares the Vendor master with NPD: NPD and NPDManager may read and maintain vendors
-- (docs/vendor-master-npd.md). Other packaging masters keep their access. No data is changed. Rerunnable.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
IF EXISTS(SELECT 1 FROM sys.computed_columns WHERE object_id=OBJECT_ID('dbo.NPDRecipeSheet') AND name='SheetNumber' AND definition LIKE '%RecipeCode%')
 OR COL_LENGTH('dbo.NPDRecipeSheet','SheetNumber') IS NULL
 THROW 53172,'Apply migration 171 first.',1;
GO
CREATE OR ALTER PROCEDURE dbo.usp_Packaging_Authorize
    @Username NVARCHAR(100), @Action VARCHAR(20), @ActorID INT OUTPUT
AS
BEGIN
    SET NOCOUNT ON;
    SET @ActorID=NULL;
    SELECT @ActorID=ID FROM dbo.Users WHERE UserName=@Username AND IsActive=1;
    IF @ActorID IS NULL THROW 51101,'Username is incorrect.',1;
    IF @Action IN('Maintain','Review','Request','Read','MasterRead','Access','VendorMaintain','VendorRead')
       AND EXISTS(SELECT 1 FROM dbo.UserAccess WHERE UserID=@ActorID AND Scope=N'Admin')
        RETURN;
    IF NOT EXISTS(
        SELECT 1 FROM dbo.UserAccess WHERE UserID=@ActorID AND (
            (@Action='Maintain' AND Scope=N'Packaging') OR
            (@Action='Review' AND Scope=N'PackagingManager' AND dbo.fn_PackagingManagerAccess(@ActorID)=1) OR
            (@Action='Request' AND Scope IN(N'Opportunity',N'Admin')) OR
            (@Action='Read' AND Scope IN(N'Packaging',N'PackagingManager',N'Opportunity',N'Admin')) OR
            (@Action='MasterRead' AND Scope IN(N'Packaging',N'PackagingManager',N'Admin')) OR
            (@Action='Access' AND Scope=N'Admin') OR
            -- Vendors are shared with NPD, which maintains the vendors of ingredients (migration 172).
            (@Action='VendorMaintain' AND Scope IN(N'Packaging',N'NPD',N'NPDManager')) OR
            (@Action='VendorRead' AND Scope IN(N'Packaging',N'PackagingManager',N'NPD',N'NPDManager'))))
    BEGIN
        DECLARE @Message NVARCHAR(200)=CASE @Action
            WHEN 'Maintain' THEN N'Packaging access is required for this action.'
            WHEN 'Review' THEN N'PackagingManager access is required for this action.'
            WHEN 'Request' THEN N'Opportunity access is required for this action.'
            WHEN 'Access' THEN N'Admin access is required for this action.'
            WHEN 'VendorMaintain' THEN N'Packaging or NPD access is required to maintain vendors.'
            WHEN 'VendorRead' THEN N'Packaging or NPD access is required to read vendors.'
            ELSE N'Packaging read access is required for this action.' END;
        THROW 51102,@Message,1;
    END;
END;
GO
CREATE OR ALTER PROCEDURE dbo.usp_Vendor_BatchV2 @Rows dbo.VendorBatchTypeV2 READONLY,@Username NVARCHAR(100)
AS
BEGIN
 SET NOCOUNT ON; SET XACT_ABORT OFF;
 DECLARE @Actor INT; EXEC dbo.usp_Packaging_Authorize @Username,'VendorMaintain',@Actor OUTPUT;
 IF (SELECT COUNT(*) FROM @Rows)>500 THROW 51105,'Maximum 500 rows per batch.',1;
 IF EXISTS(SELECT ID FROM @Rows WHERE ID IS NOT NULL GROUP BY ID HAVING COUNT(*)>1) THROW 51106,'Duplicate record IDs.',1;
 DECLARE @Result TABLE(RowNum INT,Status VARCHAR(10),Message NVARCHAR(2048),NewID INT,NewRowVersion VARBINARY(8));
 DECLARE @Row INT,@Cmd CHAR(1),@ID INT,@Name NVARCHAR(200),@Address NVARCHAR(500),@Status VARCHAR(10),@RV VARBINARY(8),@Own BIT,@Currency INT;
 DECLARE c CURSOR LOCAL FAST_FORWARD FOR SELECT RowNum,UPPER(Command),ID,NULLIF(LTRIM(RTRIM(VendorName)),''),NULLIF(LTRIM(RTRIM(Address)),''),Status,RowVersionB64,CurrencyID FROM @Rows ORDER BY RowNum;
 OPEN c;FETCH NEXT FROM c INTO @Row,@Cmd,@ID,@Name,@Address,@Status,@RV,@Currency;
 WHILE @@FETCH_STATUS=0
 BEGIN
  SET @Own=0;
  BEGIN TRY
   IF @@TRANCOUNT=0 BEGIN BEGIN TRANSACTION;SET @Own=1;END ELSE SAVE TRANSACTION VendorRow;
   IF @Cmd NOT IN('C','U','D') THROW 51107,'Use C, U or D.',1;
   IF @Cmd IN('U','D') AND NOT EXISTS(SELECT 1 FROM dbo.Vendor WITH(UPDLOCK,HOLDLOCK) WHERE ID=@ID AND RowVersion=@RV)
    THROW 51108,'Concurrency conflict or row not found. Refresh first.',1;
   IF @Cmd<>'D' AND @Name IS NULL THROW 51110,'Vendor name is required.',1;
   IF @Status IS NOT NULL AND @Status NOT IN('Active','Block') THROW 51109,'Status must be Active or Block.',1;
   IF @Currency IS NOT NULL AND NOT EXISTS(SELECT 1 FROM dbo.Currency WHERE ID=@Currency) THROW 51111,'Invalid Currency.',1;
   IF @Cmd='C'
    INSERT dbo.Vendor(VendorName,Address,Status,CreatedBy,CurrencyID)
    OUTPUT @Row,'OK','Created',inserted.ID,inserted.RowVersion INTO @Result VALUES(@Name,@Address,COALESCE(@Status,'Active'),@Actor,@Currency);
   ELSE IF @Cmd='D'
    UPDATE dbo.Vendor SET Status='Block',UpdatedBy=@Actor,UpdatedAt=SYSUTCDATETIME()
    OUTPUT @Row,'OK','Blocked',inserted.ID,inserted.RowVersion INTO @Result WHERE ID=@ID AND RowVersion=@RV;
   ELSE
    UPDATE dbo.Vendor SET CurrencyID=@Currency,VendorName=@Name,Address=@Address,Status=COALESCE(@Status,Status),UpdatedBy=@Actor,UpdatedAt=SYSUTCDATETIME()
    OUTPUT @Row,'OK','Updated',inserted.ID,inserted.RowVersion INTO @Result WHERE ID=@ID AND RowVersion=@RV;
   IF @Own=1 COMMIT;
  END TRY
  BEGIN CATCH
   IF @Own=1 AND XACT_STATE()<>0 ROLLBACK;
   ELSE IF XACT_STATE()=1 ROLLBACK TRANSACTION VendorRow;
   ELSE IF XACT_STATE()=-1 THROW;
   DELETE @Result WHERE RowNum=@Row;
   INSERT @Result VALUES(@Row,'ERROR',ERROR_MESSAGE(),@ID,NULL);
  END CATCH;
  FETCH NEXT FROM c INTO @Row,@Cmd,@ID,@Name,@Address,@Status,@RV,@Currency;
 END
 CLOSE c;DEALLOCATE c;SELECT * FROM @Result ORDER BY RowNum;
END
GO
