-- Requires 161. Calculator lines for the Logistics, Co-Man and Others costs, kept as Duty % keeps its tax lines:
--  ShipmentCostInfo.CostBreakdown   = {"FreightUSDPerContainer":[{"Name":"Ocean freight","Amount":"1500.00"}],...}
--  ShipmentCostInfo.OthersBreakdown = the same for Initial Design and Other fixed costs, which each Mix child owns.
-- Only the validator changes. Existing values stay valid without lines.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET XACT_ABORT ON;
BEGIN TRY
 BEGIN TRANSACTION;
 DECLARE @D NVARCHAR(MAX)=OBJECT_DEFINITION(OBJECT_ID('dbo.usp_OpportunityShipment_Validate'));
 IF @D IS NULL OR CHARINDEX(N'-- Duty precision and payment term (161)',@D)=0
  THROW 52996,'Apply migration 161 first.',1;
 IF CHARINDEX(N'-- Cost breakdowns (180)',@D)=0
 BEGIN
  DECLARE @Others NVARCHAR(400)=N'(''PackingUSDPerLb'',''InitialDesignUSD'',''InitialDesignCustomer'',''OtherFixedCostsUSD'',''InterestPct'',',
          @Allowed NVARCHAR(100)=N'[key] NOT IN(''PaymentTerm'',',
          @Port NVARCHAR(100)=N' DECLARE @Port INT=';
  -- Twice: what a Mix child may keep, and what its parent may not.
  IF (LEN(@D)-LEN(REPLACE(@D,@Others,N'')))/LEN(@Others)<>2 OR CHARINDEX(@Allowed,@D)=0
   OR CHARINDEX(@Port,@D)=0 OR CHARINDEX(@Port,@D,CHARINDEX(@Port,@D)+1)>0
   THROW 52996,'Unexpected shipment validator definition; migration 180 was not applied.',1;
  SET @D=REPLACE(@D,@Others,N'(''OthersBreakdown'','+STUFF(@Others,1,1,N''));
  SET @D=REPLACE(@D,@Allowed,N'[key] NOT IN(''CostBreakdown'',''OthersBreakdown'',''PaymentTerm'',');
  SET @D=STUFF(@D,CHARINDEX(@Port,@D),0,N' -- Cost breakdowns (180)
 IF EXISTS(SELECT 1 FROM OPENJSON(@Value) WHERE [key] IN(''CostBreakdown'',''OthersBreakdown'') AND [type] NOT IN(0,5))
  THROW 52996,''Cost breakdowns must be JSON objects.'',1;
 DECLARE @Costs TABLE(Field NVARCHAR(100) COLLATE Latin1_General_BIN2,Lines NVARCHAR(MAX),Kind INT);
 DECLARE @CostLines TABLE(Field NVARCHAR(100) COLLATE Latin1_General_BIN2,Line NVARCHAR(20) COLLATE Latin1_General_BIN2,Entry NVARCHAR(MAX),Kind INT);
 DECLARE @CostParts TABLE(Field NVARCHAR(100) COLLATE Latin1_General_BIN2,Line NVARCHAR(20) COLLATE Latin1_General_BIN2,Part NVARCHAR(100) COLLATE Latin1_General_BIN2,Entry NVARCHAR(MAX),Kind INT);
 INSERT @Costs SELECT LEFT([key],100),[value],[type] FROM OPENJSON(COALESCE(JSON_QUERY(@Value,''$.CostBreakdown''),N''{}''))
  UNION ALL SELECT LEFT([key],100),[value],[type] FROM OPENJSON(COALESCE(JSON_QUERY(@Value,''$.OthersBreakdown''),N''{}''));
 IF EXISTS(SELECT 1 FROM @Costs)
 BEGIN
  IF EXISTS(SELECT 1 FROM OPENJSON(COALESCE(JSON_QUERY(@Value,''$.CostBreakdown''),N''{}'')) WHERE [key] NOT IN(''FobbingUSDPerContainer'',''FreightUSDPerContainer'',''ImportClearanceCustomerPerContainer'',''PortToWHCustomerPerContainer'',''OverageShortageDamagePct'',''WHToCoManWHUSDPerPallet'',''CoManOverheadUSDPerPallet'',''FreightToCustomerUSDPerPallet'',''SpoilageAllowancePct'',''PaymentTermPct'',''CoManFeePct'',''BrokerFeePct''))
   OR EXISTS(SELECT 1 FROM OPENJSON(COALESCE(JSON_QUERY(@Value,''$.OthersBreakdown''),N''{}'')) WHERE [key] NOT IN(''InitialDesignUSD'',''InitialDesignCustomer'',''OtherFixedCostsUSD''))
   OR EXISTS(SELECT Field FROM @Costs GROUP BY Field HAVING COUNT(*)>1)
   THROW 52996,''Unknown or duplicate cost breakdown.'',1;
  IF EXISTS(SELECT 1 FROM @Costs WHERE Kind<>4) THROW 52996,''Each cost breakdown must be a list of lines.'',1;
  INSERT @CostLines SELECT c.Field,l.[key],l.[value],l.[type] FROM @Costs c CROSS APPLY OPENJSON(c.Lines) l;
  IF EXISTS(SELECT 1 FROM @Costs c WHERE (SELECT COUNT(*) FROM @CostLines l WHERE l.Field=c.Field) NOT BETWEEN 1 AND 50)
   OR EXISTS(SELECT 1 FROM @CostLines WHERE Kind<>5)
   THROW 52996,''Each cost breakdown needs 1 to 50 cost lines.'',1;
  INSERT @CostParts SELECT l.Field,l.Line,LEFT(p.[key],100),p.[value],p.[type] FROM @CostLines l CROSS APPLY OPENJSON(l.Entry) p;
  IF EXISTS(SELECT 1 FROM @CostParts WHERE Part NOT IN(''Name'',''Amount''))
   OR EXISTS(SELECT 1 FROM @CostParts GROUP BY Field,Line,Part HAVING COUNT(*)>1)
   THROW 52996,''Unknown or duplicate cost line field.'',1;
  IF EXISTS(SELECT 1 FROM @CostLines l WHERE
     NOT EXISTS(SELECT 1 FROM @CostParts p WHERE p.Field=l.Field AND p.Line=l.Line AND p.Part=''Name'' AND p.Kind=1 AND LEN(LTRIM(RTRIM(p.Entry))) BETWEEN 1 AND 100)
     OR NOT EXISTS(SELECT 1 FROM @CostParts p WHERE p.Field=l.Field AND p.Line=l.Line AND p.Part=''Amount'' AND p.Kind IN(1,2)
       AND TRY_CONVERT(DECIMAL(19,2),NULLIF(p.Entry,''''))>=0 AND p.Entry NOT LIKE ''%[eE]%''
       AND (CHARINDEX(''.'',p.Entry)=0 OR LEN(SUBSTRING(p.Entry,CHARINDEX(''.'',p.Entry)+1,100))<=2)))
   THROW 52996,''Each cost line needs a name (up to 100 characters) and a nonnegative amount with up to two decimals.'',1;
  IF EXISTS(SELECT 1 FROM @Costs c WHERE NOT EXISTS(SELECT 1 FROM OPENJSON(@Value) v WHERE v.[key]=c.Field AND v.[type]<>0
    AND TRY_CONVERT(DECIMAL(19,2),v.[value])=(SELECT SUM(TRY_CONVERT(DECIMAL(19,2),p.Entry)) FROM @CostParts p WHERE p.Field=c.Field AND p.Part=''Amount'')))
   THROW 52996,''A cost must match the sum of its calculator lines.'',1;
 END;
');
  SET @D=STUFF(@D,1,CHARINDEX(N'PROCEDURE',UPPER(@D))+LEN(N'PROCEDURE')-1,N'ALTER PROCEDURE');
  EXEC sys.sp_executesql @D;
 END;
 COMMIT;
END TRY
BEGIN CATCH
 IF XACT_STATE()<>0 ROLLBACK;
 THROW;
END CATCH;
