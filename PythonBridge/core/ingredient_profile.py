"""Ingredient profile (migrations 167-168 and 176): supplier, codes, composition, allergens, specification, certificates and markets.

The profile has its own RowVersion. Recipe Sheets capture dbo.NPDIngredient.RowVersion, so a profile edit
never marks an open sheet as changed.
"""

import re
from datetime import date
from typing import Literal

from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field, model_validator

FACTORIES = ("CPC", "Ninja", "Anaconda", "Ducati")
QUALIFICATIONS = ("Official", "Obsolete")
# With palm oil one of these is required; without it the answer is always "Not applicable".
PALM_HYDROGENATION = ("Non", "Partly", "Fully", "Not recorded")
HYDROGENATION = ("Not applicable", *PALM_HYDROGENATION)
CERTIFICATES = {
    "HACCP": "HACCP",
    "SQF": "SQF",
    "ISO9001": "ISO 9001",
    "ISO22000": "ISO 22000",
    "FSSC22000": "FSSC 22000",
    "BRC": "BRC",
    "Halal": "Halal",
    "Kosher": "Kosher",
    "OrganicEU": "Organic (EU)",
    "OrganicNOP": "Organic (NOP)",
    "OrganicJAS": "Organic (JAS)",
    "RSPO": "RSPO",
}
# The certificates with a status, agency and name. The others have an expiry date and a note.
DETAILED_CERTIFICATES = ("Halal", "Kosher")
CERTIFICATE_STATUSES = ("Certified", "Suitable", "Not certified", "Asking suppliers", "Out of scope")
# A certificate shows Expiring soon from this many days before its expiry date.
EXPIRY_WARNING_DAYS = 60
DOCUMENTS = {
    "Spec": "SPEC",
    "CoA": "CoA",
    "TDS": "TDS/ PDS",
    "Breakdown": "Ingredient breakdown",
    "Proclamation": "Proclamation/ HSCB",
    "FoodSafetyReport": "Food safety test report",
    "PesticideReport": "Pesticide report",
    "Allergen": "Allergen statement",
    "Vegan": "Vegan/ vegetarian statement",
    "GMO": "GMO statement",
    "Irradiation": "Irradiation statement",
    "ETO": "ETO statement",
    "Prop65": "Prop 65 statement",
    "GlutenFree": "Gluten free statement",
    "FoodSafety": "Food safety statement",
    "Nutrition": "Nutrition information",
}
DOCUMENT_ANSWERS = ("Yes", "Not applicable", "Asking suppliers")
# NPD's workbook formula: "RM." & group code & "-" & TEXT(No,"0000") & "-" & supplier code. Blank until all three are known.
INTERNAL_CODE = """CASE WHEN p.GroupCode IS NOT NULL AND p.IngredientNo IS NOT NULL AND x.SupplierCode IS NOT NULL
   THEN CONCAT('RM.',p.GroupCode,'-',REPLICATE('0',4-LEN(p.IngredientNo)),p.IngredientNo,'-',x.SupplierCode) END"""
# The same for queries over dbo.NPDIngredient i.
INGREDIENT_INTERNAL_CODE = f"""(SELECT {INTERNAL_CODE} FROM dbo.NPDIngredientProfile p LEFT JOIN dbo.IngredientSupplier x ON x.VendorID=p.SupplierID WHERE p.IngredientID=i.ID)"""
# The vendor recorded in Ingredients Master, for queries over dbo.NPDIngredient i.
INGREDIENT_VENDOR = "(SELECT p.SupplierID FROM dbo.NPDIngredientProfile p WHERE p.IngredientID=i.ID)"
# Its name where one is chosen: the description, with the vendor when several ingredients share that description.
INGREDIENT_LABEL = f"""(CASE WHEN EXISTS(SELECT 1 FROM dbo.NPDIngredient same WHERE same.Description=i.Description AND same.ID<>i.ID)
   THEN CONCAT(i.Description,N' (',COALESCE((SELECT v.VendorName FROM dbo.Vendor v WHERE v.ID={INGREDIENT_VENDOR}),N'no vendor'),N')') ELSE i.Description END)"""
YesNo = Literal["Y", "N"]


class Allergen(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    AllergenKey: str = Field(min_length=1, max_length=20)
    Detail: str | None = Field(None, max_length=100)


class FactorySAP(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    Factory: Literal["CPC", "Ninja", "Anaconda", "Ducati"]
    SAPName: str | None = Field(None, max_length=300)
    SAPCode: str | None = Field(None, max_length=30)


class Certificate(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    CertType: Literal["HACCP", "SQF", "ISO9001", "ISO22000", "FSSC22000", "BRC", "Halal", "Kosher", "OrganicEU", "OrganicNOP", "OrganicJAS", "RSPO"]
    CertStatus: Literal["Certified", "Suitable", "Not certified", "Asking suppliers", "Out of scope"] | None = None
    ExpiryDate: date | None = Field(None, ge=date(2000, 1, 1), le=date(2100, 1, 1))
    Agency: str | None = Field(None, max_length=300)
    CertName: str | None = Field(None, max_length=300)
    Note: str | None = Field(None, max_length=2000)

    @model_validator(mode="after")
    def detailed(self):
        if self.CertType not in DETAILED_CERTIFICATES and (self.CertStatus or self.Agency or self.CertName):
            raise ValueError(f"{CERTIFICATES[self.CertType]} has only an expiry date and a note.")
        return self


class Document(BaseModel):
    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    DocKey: str = Field(max_length=20)
    Received: Literal["Yes", "Not applicable", "Asking suppliers"] | None = None
    Comments: str | None = Field(None, max_length=1000)


class ProfileFields(BaseModel):
    """Columns of dbo.NPDIngredientProfile that users maintain."""

    model_config = ConfigDict(extra="forbid", str_strip_whitespace=True)
    # Ingredient Group master (dbo.IngredientGroup).
    GroupCode: str | None = Field(None, pattern=r"^[A-Z0-9]{3}$")
    # Number in the Internal code. Blank keeps the recorded one; a new ingredient gets the highest + 1.
    IngredientNo: int | None = Field(None, ge=1, le=999999)
    SupplierID: int | None = Field(None, ge=1)
    Manufacturer: str | None = Field(None, max_length=300)
    InternalSpec: str | None = Field(None, max_length=100)
    # Reserve and Testing are no longer offered; save_profile only keeps them where they are recorded.
    Qualification: Literal["Official", "Reserve", "Obsolete", "Testing"] | None = None
    Composition: str | None = Field(None, max_length=4000)
    Additives: str | None = Field(None, max_length=2000)
    FlavouringSubstances: str | None = Field(None, max_length=4000)
    PalmOil: YesNo | None = None
    Hydrogenation: Literal["Not applicable", "Non", "Partly", "Fully", "Not recorded"] | None = None
    AllergenStatus: Literal["Not reviewed", "None", "Contains"] = "Not reviewed"
    AllergenComments: str | None = Field(None, max_length=2000)
    GMO: YesNo | None = None
    Irradiation: YesNo | None = None
    ETO: YesNo | None = None
    Vegan: YesNo | None = None
    Vegetarian: YesNo | None = None
    CountryOfOrigin: str | None = Field(None, max_length=1000)
    ShelfLife: str | None = Field(None, max_length=1100)
    StorageCondition: str | None = Field(None, max_length=2000)
    Packing: str | None = Field(None, max_length=2000)
    MoistureMaxPct: str | None = Field(None, max_length=300)
    MoistureMethod: str | None = Field(None, max_length=300)
    Form: str | None = Field(None, max_length=100)
    Microbiological: str | None = Field(None, max_length=4000)
    HeavyMetals: str | None = Field(None, max_length=4000)
    Mycotoxin: str | None = Field(None, max_length=4000)
    Pesticide: str | None = Field(None, max_length=4000)
    ApplicationNote: str | None = Field(None, max_length=20000)
    OtherCertificates: str | None = Field(None, max_length=2000)
    OtherStatements: str | None = Field(None, max_length=2000)
    MarketComply: str | None = Field(None, max_length=4000)
    MarketNotComply: str | None = Field(None, max_length=4000)
    Dosage: str | None = Field(None, max_length=4000)
    LabelName: str | None = Field(None, max_length=4000)

    @model_validator(mode="before")
    @classmethod
    def blanks(cls, data):
        return {k: None if isinstance(v, str) and not v.strip() else v for k, v in data.items()} if isinstance(data, dict) else data


class Profile(ProfileFields):
    # Null only while the ingredient has no profile yet; otherwise the RowVersion that was read.
    RowVersion: str | None = None
    Allergens: list[Allergen] = Field(default_factory=list, max_length=50)
    Factories: list[FactorySAP] = Field(default_factory=list, max_length=4)
    Certificates: list[Certificate] = Field(default_factory=list, max_length=12)
    Documents: list[Document] = Field(default_factory=list, max_length=16)
    # Changes the code of the chosen supplier (shared by all of its ingredients). Null leaves it as it is.
    SupplierCode: str | None = Field(None, max_length=10, pattern=r"^[A-Za-z0-9]{2,10}$")
    # Adds this supplier to Vendors and uses it. Ingredient editors may add suppliers; editing Vendors needs its own access.
    NewSupplierName: str | None = Field(None, max_length=200)

    @model_validator(mode="after")
    def consistent(self):
        keys = [a.AllergenKey for a in self.Allergens]
        if len(set(keys)) != len(keys) or len({f.Factory for f in self.Factories}) != len(self.Factories):
            raise ValueError("Use each allergen and factory once.")
        certificates, documents = [c.CertType for c in self.Certificates], [d.DocKey for d in self.Documents]
        if len(set(certificates)) != len(certificates) or len(set(documents)) != len(documents) or set(documents) - set(DOCUMENTS):
            raise ValueError("Use each certificate and listed document once.")
        if (self.AllergenStatus == "Contains") != bool(keys):
            raise ValueError("Tick the allergens this ingredient contains, or choose None or Not reviewed.")
        if self.PalmOil == "N":
            self.Hydrogenation = "Not applicable"
        elif self.PalmOil == "Y" and self.Hydrogenation not in PALM_HYDROGENATION:
            raise ValueError("Contains palm oil/fat is Yes: choose Hydrogenation (Non, Partly, Fully or Not recorded).")
        if self.NewSupplierName and self.SupplierID:
            raise ValueError("Choose a vendor or add a new one, not both.")
        return self


COLUMNS = tuple(ProfileFields.model_fields)

ALLERGENS = """CASE WHEN p.AllergenStatus='Contains' THEN (SELECT STRING_AGG(t.AllergenName+COALESCE(N' ('+a.Detail+N')',N''),N', ')
   WITHIN GROUP(ORDER BY t.SortOrder) FROM dbo.NPDIngredientAllergen a JOIN dbo.IngredientAllergenType t ON t.AllergenKey=a.AllergenKey
   WHERE a.IngredientID=i.ID) ELSE COALESCE(p.AllergenStatus,'Not reviewed') END"""
GROUP_NAME = "(SELECT g.GroupName FROM dbo.IngredientGroup g WHERE g.GroupCode=p.GroupCode)"
TODAY = "CAST(DATEADD(HOUR,7,SYSUTCDATETIME()) AS DATE)"
# Suitable, Asking suppliers and similar answers have no expiry to watch.
DATED = "COALESCE(c.CertStatus,'Certified')='Certified'"
CERTIFICATE_STATES = {
    "Expired": f"{DATED} AND c.ExpiryDate<{TODAY}",
    "Expiring soon": f"{DATED} AND c.ExpiryDate BETWEEN {TODAY} AND DATEADD(DAY,{EXPIRY_WARNING_DAYS},{TODAY})",
    "Valid": f"{DATED} AND c.ExpiryDate>DATEADD(DAY,{EXPIRY_WARNING_DAYS},{TODAY})",
}
CERTIFICATE_NAME = "CASE c.CertType " + " ".join(f"WHEN '{k}' THEN '{v}'" for k, v in CERTIFICATES.items()) + " END"
CERTIFICATE_SUMMARY = (
    "(SELECT CONCAT_WS('; ',"
    + ",".join(f"'{state}: '+STRING_AGG(CASE WHEN {rule} THEN {CERTIFICATE_NAME} END,', ')" for state, rule in CERTIFICATE_STATES.items())
    + ") FROM dbo.NPDIngredientCertificate c WHERE c.IngredientID=i.ID)"
)
CERTIFICATE_FILTER = " ".join(
    f"WHEN '{state}' THEN CASE WHEN EXISTS(SELECT 1 FROM dbo.NPDIngredientCertificate c WHERE c.IngredientID=i.ID AND {rule}) THEN 1 END"
    for state, rule in CERTIFICATE_STATES.items()
)
# One row per ingredient for the list, the static export and the Local Update workbook.
LIST_SELECT = f"""SELECT i.ID,i.RowVersion,i.IngredientCode,i.Description,i.GradeNature,i.Origin,i.BaseUoMID,u.UoMCode BaseUoM,i.Status,
   {INTERNAL_CODE} InternalCode,p.SAPCode,{GROUP_NAME} GroupName,s.VendorName SupplierName,{ALLERGENS} Allergens,p.Qualification,{CERTIFICATE_SUMMARY} Certificates,
   CONCAT_WS(', ',CASE WHEN p.GroupCode IS NULL THEN 'Group' END,
    CASE WHEN p.SupplierID IS NULL THEN 'Vendor' WHEN x.SupplierCode IS NULL THEN 'NPD Code' END,
    CASE WHEN p.Manufacturer IS NULL THEN 'Manufacturer' END,
    CASE WHEN i.Origin='' THEN 'Origin' END,CASE WHEN p.Composition IS NULL THEN 'Composition' END,
    CASE WHEN COALESCE(p.AllergenStatus,'Not reviewed')='Not reviewed' THEN 'Allergens' END) Missing,
   i.CreatedAt,cb.UserName CreatedByName,CASE WHEN p.UpdatedAt>COALESCE(i.UpdatedAt,'19000101') THEN p.UpdatedAt ELSE i.UpdatedAt END UpdatedAt,ub.UserName UpdatedByName
  FROM dbo.NPDIngredient i JOIN dbo.UoM u ON u.ID=i.BaseUoMID
  LEFT JOIN dbo.NPDIngredientProfile p ON p.IngredientID=i.ID LEFT JOIN dbo.Vendor s ON s.ID=p.SupplierID
  LEFT JOIN dbo.IngredientSupplier x ON x.VendorID=p.SupplierID
  LEFT JOIN dbo.Users cb ON cb.ID=i.CreatedBy LEFT JOIN dbo.Users ub ON ub.ID=CASE WHEN p.UpdatedAt>COALESCE(i.UpdatedAt,'19000101') THEN p.UpdatedBy ELSE i.UpdatedBy END"""
LIST_FILTER = f"""(i.Description LIKE ? OR i.IngredientCode LIKE ? OR i.Origin LIKE ? OR {INTERNAL_CODE} LIKE ? OR s.VendorName LIKE ?
  OR EXISTS(SELECT 1 FROM dbo.NPDIngredientFactorySAP f WHERE f.IngredientID=i.ID AND f.SAPCode LIKE ?))
  AND (?='' OR i.Status=?) AND (?='' OR p.GroupCode=?) AND (?='' OR p.Qualification=?)
  AND (?='' OR COALESCE(p.AllergenStatus,'Not reviewed')=? OR EXISTS(SELECT 1 FROM dbo.NPDIngredientAllergen a WHERE a.IngredientID=i.ID AND a.AllergenKey=?))
  AND 1=CASE ? WHEN '' THEN 1 {CERTIFICATE_FILTER}
   WHEN 'None' THEN CASE WHEN NOT EXISTS(SELECT 1 FROM dbo.NPDIngredientCertificate c WHERE c.IngredientID=i.ID AND c.ExpiryDate IS NOT NULL) THEN 1 END END"""


def list_params(search="", status="", group="", qualification="", allergen="", certificate=""):
    """Parameters of LIST_FILTER. Search matches anywhere: product names often start with a supplier's item number."""
    pattern = "%" + re.sub(r"([\[%_])", r"[\1]", search.strip()) + "%"
    return [pattern] * 6 + [status, status, group, group, qualification, qualification, allergen, allergen, allergen, certificate]


def require_profile(cur):
    if not cur.execute(
        "SELECT 1 FROM sys.columns WHERE object_id=OBJECT_ID('dbo.NPDIngredientProfile') AND name='MoistureMaxPct' AND system_type_id=TYPE_ID('nvarchar')"
    ).fetchval():
        raise HTTPException(503, "Install SQL migration 181 before using Ingredients Master.")
    if cur.execute("SELECT COL_LENGTH('dbo.NPDIngredientProfile','AllergenComments')").fetchval() is None:
        raise HTTPException(503, "Install SQL migration 187 before using Ingredients Master.")


def read_profile(cur, identity):
    """The profile as the editor uses it, or None when nothing has been recorded."""
    from npd_api import query

    rows = query(
        cur,
        f"""SELECT p.*,{INTERNAL_CODE} InternalCode,s.VendorName SupplierName,x.SupplierCode,u.UserName UpdatedByName FROM dbo.NPDIngredientProfile p
         LEFT JOIN dbo.Vendor s ON s.ID=p.SupplierID LEFT JOIN dbo.IngredientSupplier x ON x.VendorID=p.SupplierID
         JOIN dbo.Users u ON u.ID=p.UpdatedBy WHERE p.IngredientID=?""",
        identity,
    )
    if not rows:
        return None
    profile = rows[0]
    profile["Allergens"] = query(
        cur, "SELECT AllergenKey,Detail FROM dbo.NPDIngredientAllergen WHERE IngredientID=? ORDER BY AllergenKey", identity
    )
    profile["Factories"] = query(
        cur, "SELECT Factory,SAPName,SAPCode FROM dbo.NPDIngredientFactorySAP WHERE IngredientID=? ORDER BY Factory", identity
    )
    profile["Certificates"] = query(
        cur, "SELECT CertType,CertStatus,ExpiryDate,Agency,CertName,Note FROM dbo.NPDIngredientCertificate WHERE IngredientID=? ORDER BY CertType", identity
    )
    profile["Documents"] = query(cur, "SELECT DocKey,Received,Comments FROM dbo.NPDIngredientDocument WHERE IngredientID=? ORDER BY DocKey", identity)
    return profile


def groups(cur):
    from npd_api import query

    return query(cur, "SELECT GroupCode Code,GroupName Name,Status FROM dbo.IngredientGroup ORDER BY GroupName")


def options(cur):
    from npd_api import query

    return dict(
        groups=groups(cur),
        factories=list(FACTORIES),
        qualifications=list(QUALIFICATIONS),
        certificates=[dict(Code=k, Name=v) for k, v in CERTIFICATES.items()],
        certificateStatuses=list(CERTIFICATE_STATUSES),
        detailedCertificates=list(DETAILED_CERTIFICATES),
        expiryWarningDays=EXPIRY_WARNING_DAYS,
        documents=[dict(Code=k, Name=v) for k, v in DOCUMENTS.items()],
        documentAnswers=list(DOCUMENT_ANSWERS),
        allergens=query(cur, "SELECT AllergenKey,AllergenName,MarketNote FROM dbo.IngredientAllergenType ORDER BY SortOrder"),
        suppliers=query(
            cur,
            """SELECT v.ID,v.VendorName,v.Status,s.SupplierCode FROM dbo.Vendor v
             LEFT JOIN dbo.IngredientSupplier s ON s.VendorID=v.ID ORDER BY v.VendorName""",
        ),
    )


def supplier_code(cur, vendor_id, code, ctx):
    """Set a supplier's code. The Internal codes of all its ingredients follow."""
    from npd_api import audit

    old = cur.execute("SELECT SupplierCode FROM dbo.IngredientSupplier WHERE VendorID=?", vendor_id).fetchval()
    if not code or old == code:
        return old
    if old:
        cur.execute("UPDATE dbo.IngredientSupplier SET SupplierCode=? WHERE VendorID=?", code, vendor_id)
    else:
        cur.execute("INSERT dbo.IngredientSupplier(VendorID,SupplierCode) VALUES(?,?)", vendor_id, code)
    # The vendor is the RecordID: a VendorID in the snapshot would count as a reference and block deleting it.
    audit(cur, "IngredientSupplier", vendor_id, "Save", {"SupplierCode": code, "Previous": old}, ctx)
    return code


def vendor_code(cur, vendor_id, code, ctx):
    """NPD Code entered in Vendors. Active ingredients need it, so it can be changed but not cleared while one uses it."""
    from npd_api import audit

    if code:
        return supplier_code(cur, vendor_id, code.upper(), ctx)
    old = cur.execute("SELECT SupplierCode FROM dbo.IngredientSupplier WHERE VendorID=?", vendor_id).fetchval()
    if not old:
        return None
    used = cur.execute(
        "SELECT TOP(1) i.Description FROM dbo.NPDIngredientProfile p JOIN dbo.NPDIngredient i ON i.ID=p.IngredientID WHERE p.SupplierID=? AND i.Status='Active'",
        vendor_id,
    ).fetchval()
    if used:
        raise HTTPException(422, f"NPD Code {old} is used by active ingredient {used}. Change it instead of clearing it.")
    cur.execute("DELETE dbo.IngredientSupplier WHERE VendorID=?", vendor_id)
    audit(cur, "IngredientSupplier", vendor_id, "Clear", {"Previous": old}, ctx)


def taken(cur, identity, description, vendor_id):
    """Another ingredient with this description and vendor (both may be without one), as a message. An ingredient is unique by the two."""
    row = cur.execute(
        f"""SELECT v.VendorName,{INGREDIENT_INTERNAL_CODE},i.Status FROM dbo.NPDIngredient i JOIN dbo.NPDIngredientProfile o ON o.IngredientID=i.ID
         LEFT JOIN dbo.Vendor v ON v.ID=o.SupplierID WHERE i.Description=? AND i.ID<>? AND (o.SupplierID=? OR o.SupplierID IS NULL AND ? IS NULL)""",
        description,
        identity or 0,
        vendor_id,
        vendor_id,
    ).fetchone()
    if not row:
        return None
    details = ", ".join(filter(None, (row[1], "blocked" if row[2] == "Block" else None)))
    return f"{description} " + (f"from vendor {row[0]}" if row[0] else "without a vendor") + " already exists" + (f" ({details})." if details else ".")


def require_vendor(cur, identity):
    """An active ingredient has a vendor with an NPD Code."""
    row = cur.execute(
        """SELECT s.VendorName,x.SupplierCode FROM dbo.NPDIngredientProfile p JOIN dbo.Vendor s ON s.ID=p.SupplierID
         LEFT JOIN dbo.IngredientSupplier x ON x.VendorID=s.ID WHERE p.IngredientID=?""",
        identity,
    ).fetchone()
    if not row:
        raise ValueError("Vendor is required for an active ingredient.")
    if not row[1]:
        raise ValueError(f"Enter the NPD Code of vendor {row[0]}. Active ingredients need it.")


def price_vendor(cur, ingredient_id, vendor_id, recorded, blocking):
    """Vendor of an ingredient price. The one in Ingredients Master is used and cannot be replaced.

    A price recorded for an earlier vendor takes the current one on its next save; blocking it keeps its history."""
    master = cur.execute(
        "SELECT s.ID,s.VendorName FROM dbo.NPDIngredientProfile p JOIN dbo.Vendor s ON s.ID=p.SupplierID WHERE p.IngredientID=?", ingredient_id
    ).fetchone()
    if not master:
        if not vendor_id:
            raise ValueError("Vendor is required.")
        return vendor_id
    if vendor_id not in (None, master[0], recorded):
        raise ValueError(f"The vendor of this ingredient is {master[1]} in Ingredients Master. Change it there.")
    return recorded if recorded and blocking else master[0]


def create_supplier(cur, name, ctx):
    """Add a supplier to the shared Vendors list. Callers have already checked Ingredients edit access."""
    from npd_api import audit

    status = cur.execute("SELECT Status FROM dbo.Vendor WITH(UPDLOCK,HOLDLOCK) WHERE VendorName=?", name).fetchval()
    if status:
        raise ValueError(f"Vendor {name} already exists" + (". Choose it from the list." if status == "Active" else " but is blocked."))
    identity = cur.execute("INSERT dbo.Vendor(VendorName,Status,CreatedBy) OUTPUT INSERTED.ID VALUES(?,'Active',?)", name, ctx.user_id).fetchval()
    audit(cur, "Vendor", identity, "Create", {"VendorName": name, "Source": "Ingredients Master"}, ctx)
    return identity


def save_profile(cur, identity, body: Profile, ctx):
    """Write the profile inside the caller's NPD transaction (which holds the NPDWorkspace lock exclusively)."""
    old = cur.execute("SELECT RowVersion,SupplierID,IngredientNo,GroupCode,Qualification FROM dbo.NPDIngredientProfile WITH(UPDLOCK,HOLDLOCK) WHERE IngredientID=?", identity).fetchone()
    from npd_api import serial

    if (serial(old[0]) if old else None) != body.RowVersion:
        raise HTTPException(409, "This record changed. Refresh before saving.")
    if body.GroupCode and not any(g["Code"] == body.GroupCode and (g["Status"] == "Active" or old and old[3] == body.GroupCode) for g in groups(cur)):
        raise ValueError("Choose an active Ingredient Group.")
    if body.Qualification and body.Qualification not in QUALIFICATIONS and not (old and old[4] == body.Qualification):
        raise ValueError("Choose Qualification Official or Obsolete.")
    if body.NewSupplierName:
        body.SupplierID = create_supplier(cur, body.NewSupplierName, ctx)
    if body.SupplierID and not cur.execute(
        "SELECT 1 FROM dbo.Vendor WHERE ID=? AND (Status='Active' OR ID=?)", body.SupplierID, old[1] if old else None
    ).fetchone():
        raise ValueError("Choose an active vendor.")
    known = {r[0] for r in cur.execute("SELECT AllergenKey FROM dbo.IngredientAllergenType").fetchall()}
    if any(a.AllergenKey not in known for a in body.Allergens):
        raise ValueError("Choose allergens from the list.")
    if body.SupplierCode and not body.SupplierID:
        raise ValueError("Choose the vendor this NPD Code belongs to.")
    if body.SupplierID:
        before = cur.execute("SELECT SupplierCode FROM dbo.IngredientSupplier WHERE VendorID=?", body.SupplierID).fetchval()
        if supplier_code(cur, body.SupplierID, (body.SupplierCode or "").upper(), ctx) != before:
            # New RowVersion: a Vendors form opened earlier must not put the old code back.
            cur.execute("UPDATE dbo.Vendor SET UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE ID=?", ctx.user_id, body.SupplierID)
    values = {k: getattr(body, k) for k in COLUMNS}
    values["IngredientNo"] = (
        body.IngredientNo or (old and old[2]) or cur.execute("SELECT COALESCE(MAX(IngredientNo),0)+1 FROM dbo.NPDIngredientProfile").fetchval()
    )
    used = cur.execute(
        """SELECT i.Description FROM dbo.NPDIngredientProfile p JOIN dbo.NPDIngredient i ON i.ID=p.IngredientID
         WHERE p.IngredientNo=? AND p.IngredientID<>?""",
        values["IngredientNo"],
        identity,
    ).fetchval()
    if used:
        raise ValueError(f"No {values['IngredientNo']} is already used by {used}.")
    if old:
        cur.execute(
            "UPDATE dbo.NPDIngredientProfile SET "
            + ",".join(k + "=?" for k in COLUMNS)
            + ",UpdatedBy=?,UpdatedAt=SYSUTCDATETIME() WHERE IngredientID=?",
            *values.values(),
            ctx.user_id,
            identity,
        )
        for table in ("Allergen", "FactorySAP", "Certificate", "Document"):
            cur.execute(f"DELETE dbo.NPDIngredient{table} WHERE IngredientID=?", identity)
    else:
        cur.execute(
            "INSERT dbo.NPDIngredientProfile(" + ",".join(COLUMNS) + ",UpdatedBy,IngredientID) VALUES(" + ",".join("?" * (len(COLUMNS) + 2)) + ")",
            *values.values(),
            ctx.user_id,
            identity,
        )
    for a in body.Allergens:
        cur.execute("INSERT dbo.NPDIngredientAllergen(IngredientID,AllergenKey,Detail) VALUES(?,?,?)", identity, a.AllergenKey, a.Detail or None)
    for f in body.Factories:
        if f.SAPName or f.SAPCode:
            cur.execute(
                "INSERT dbo.NPDIngredientFactorySAP(IngredientID,Factory,SAPName,SAPCode) VALUES(?,?,?,?)",
                identity,
                f.Factory,
                f.SAPName or None,
                f.SAPCode or None,
            )
    for c in body.Certificates:
        details = (c.CertStatus, c.ExpiryDate, c.Agency or None, c.CertName or None, c.Note or None)
        if any(details):
            cur.execute(
                "INSERT dbo.NPDIngredientCertificate(IngredientID,CertType,CertStatus,ExpiryDate,Agency,CertName,Note) VALUES(?,?,?,?,?,?,?)",
                identity,
                c.CertType,
                *details,
            )
    for d in body.Documents:
        if d.Received or d.Comments:
            cur.execute(
                "INSERT dbo.NPDIngredientDocument(IngredientID,DocKey,Received,Comments) VALUES(?,?,?,?)", identity, d.DocKey, d.Received, d.Comments or None
            )
