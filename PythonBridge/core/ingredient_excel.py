"""Ingredient profile columns of the Ingredients Master Local Update workbook.

The workbook keeps one version per row, so it carries "<ingredient>:<profile>" RowVersions together.
Only changed cells arrive; everything else is taken from the recorded profile.
"""

import json
import re
from datetime import date, timedelta

import npd_api
from ingredient_profile import (
    CERTIFICATE_STATUSES,
    CERTIFICATES,
    COLUMNS,
    DETAILED_CERTIFICATES,
    DOCUMENT_ANSWERS,
    DOCUMENTS,
    FACTORIES,
    HYDROGENATION,
    INTERNAL_CODE,
    QUALIFICATIONS,
    Profile,
    groups,
)

FACTORY_COLUMNS = {f"{f}{part}": (f, part) for f in FACTORIES for part in ("SAPName", "SAPCode")}
# Every certificate has an expiry and a note; Halal and Kosher also have their details, as in NPD's own workbook.
CERTIFICATE_PARTS = {"ExpiryDate": "expiry (YYYY-MM-DD)", "CertStatus": "status", "Agency": "agency", "CertName": "name on certificate", "Note": "note"}
CERTIFICATE_COLUMNS = {
    f"{c}{part}": (c, part) for c in CERTIFICATES for part in (CERTIFICATE_PARTS if c in DETAILED_CERTIFICATES else ("ExpiryDate", "Note"))
}
DOCUMENT_COLUMNS = {f"Doc{k}{suffix}": (k, part) for k in DOCUMENTS for suffix, part in (("", "Received"), ("Comments", "Comments"))}
# Cell groups stored as rows: profile list, its key, and the columns.
ROW_GROUPS = (
    ("Factories", "Factory", FACTORY_COLUMNS),
    ("Certificates", "CertType", CERTIFICATE_COLUMNS),
    ("Documents", "DocKey", DOCUMENT_COLUMNS),
)
YES_NO = ("PalmOil", "GMO", "Irradiation", "ETO", "Vegan", "Vegetarian")
# Columns added to the web list columns (shared_master_views.LABELS), in the order of the ingredient form.
LABELS = {
    "IngredientNo": "No (blank = next number)",
    "Allergens": "Allergens (None, Not reviewed, or names: Milk, Egg)",
    "NewSupplierName": "New vendor name (adds to Vendors)",
    "SupplierCode": "NPD Code (vendor; shared by its ingredients)",
    "Manufacturer": "Manufacturer",
    "InternalSpec": "Internal SPEC",
    **{k: f"{f} SAP {'name' if part == 'SAPName' else 'code'}" for k, (f, part) in FACTORY_COLUMNS.items()},
    **{k: DOCUMENTS[d] + (" comments" if part == "Comments" else "") for k, (d, part) in DOCUMENT_COLUMNS.items()},
    "OtherStatements": "Other statements",
    "Composition": "Composition",
    "Additives": "Additives",
    "FlavouringSubstances": "Flavouring substances",
    "PalmOil": "Palm oil",
    "Hydrogenation": "Hydrogenation",
    "GMO": "GMO",
    "Irradiation": "Irradiation",
    "ETO": "ETO",
    "Vegan": "Vegan",
    "Vegetarian": "Vegetarian",
    "CountryOfOrigin": "Country of origin",
    "ShelfLife": "Shelf-life",
    "MoistureMaxPct": "Moisture max (%)",
    "MoistureMethod": "Moisture method",
    "Form": "Form",
    "StorageCondition": "Storage condition",
    "Packing": "Packing",
    "Microbiological": "Microbiological",
    "HeavyMetals": "Heavy metals",
    "Mycotoxin": "Mycotoxin",
    "Pesticide": "Pesticide",
    "ApplicationNote": "Application",
    **{k: f"{CERTIFICATES[c]} " + CERTIFICATE_PARTS[part] for k, (c, part) in CERTIFICATE_COLUMNS.items()},
    "OtherCertificates": "Other certificates",
    "MarketComply": "Complies with markets",
    "MarketNotComply": "Does not comply with markets",
    "Dosage": "Dosage",
    "LabelName": "Declaring name (on label)",
}
# Other spellings accepted in the Allergens cell.
ALLERGEN_WORDS = {
    "Wheat": r"wheat|gluten",
    "Milk": r"milk|dairy|lactose",
    "Soybean": r"soy(?:a|bean)?s?(?: ?beans?)?",
    "Egg": r"eggs?",
    "Peanut": r"peanuts?|groundnuts?",
    "TreeNut": r"tree ?nuts?",
    "Crustacean": r"crustaceans?",
    "Fish": r"fish",
    "Mustard": r"mustard",
    "Sesame": r"sesame",
    "Celery": r"celery",
    "SO2": r"so2|sulphites?|sulfites?|sulphur dioxide|sulfur dioxide",
    "Coconut": r"coconuts?",
    "Beef": r"beef",
    "Tomato": r"tomato(?:es)?",
    "Mango": r"mango(?:es)?",
}
EDITABLE = {*LABELS, "GroupName", "SupplierName", "Allergens", "Qualification"}
# Cells that map one to one to a profile field.
DIRECT = {k for k in EDITABLE if k in COLUMNS}
# Two unwrapped lines on the Controls sheet, so each stays short.
HELP = {
    "A14": "Action: C create, U update; blank unchanged. Use Status to block. Refresh after saving to see Internal codes and new vendors.",
    "A15": "Allergens: None, Not reviewed, or names such as Milk, SO2 (Max 30 ppm). Active needs a Vendor with NPD Code. New vendor: type New vendor name.",
}
# Excel holds 32,767 characters in a cell, and the hidden _Original cell holds the whole row as escaped JSON.
ROW_LIMIT = 32000
TOO_LONG = "[Too long for Excel. Edit in the workbench.]"


def clean(value):
    """Text as an Excel cell returns it; otherwise an untouched cell would look edited."""
    return re.sub(r"[\x00-\x08\x0b-\x1f]", "", value.replace("\r\n", "\n").replace("\r", "\n")) if isinstance(value, str) else value


def size(row):
    return len(json.dumps({k: v for k, v in row.items() if not k.startswith("_")}, default=str))


def attach(cur, rows):
    """Add the profile cells and the combined RowVersion to list rows. Returns the recorded profile per ingredient ID."""
    ids = json.dumps([r["ID"] for r in rows])
    chosen = " IN (SELECT CAST(value AS INT) FROM OPENJSON(?))"
    profiles = {
        p["IngredientID"]: {**p, "Allergens": [], "Factories": [], "Certificates": [], "Documents": []}
        for p in npd_api.query(
            cur,
            f"""SELECT p.*,{INTERNAL_CODE} InternalCode,x.SupplierCode FROM dbo.NPDIngredientProfile p
             LEFT JOIN dbo.IngredientSupplier x ON x.VendorID=p.SupplierID WHERE p.IngredientID"""
            + chosen,
            ids,
        )
    }
    for table, name, columns in (
        ("Allergen", "Allergens", "AllergenKey,Detail"),
        ("FactorySAP", "Factories", "Factory,SAPName,SAPCode"),
        ("Certificate", "Certificates", "CertType,CertStatus,ExpiryDate,Agency,CertName,Note"),
        ("Document", "Documents", "DocKey,Received,Comments"),
    ):
        for r in npd_api.query(cur, f"SELECT IngredientID,{columns} FROM dbo.NPDIngredient{table} WHERE IngredientID" + chosen, ids):
            owner = profiles.get(r.pop("IngredientID"))
            if owner:
                owner[name].append(r)
    for row in rows:
        profile = profiles.get(row["ID"])
        row["RowVersion"] = npd_api.serial(row["RowVersion"]) + ":" + (profile["RowVersion"] if profile else "")
        if not profile:
            continue
        cells = {k: profile.get(k) for k in LABELS if k in profile and k != "Allergens"}
        if cells["MoistureMaxPct"] is not None:
            cells["MoistureMaxPct"] = f"{float(cells['MoistureMaxPct']):g}"
        for group, key, columns in ROW_GROUPS:
            found = {r[key]: r for r in profile[group]}
            cells.update({k: found[name][part] for k, (name, part) in columns.items() if name in found})
        row.update({k: clean(v) for k, v in cells.items()}, Allergens=clean(row["Allergens"]))
        while size(row) > ROW_LIMIT:
            row[max(LABELS, key=lambda k: len(json.dumps(row.get(k), default=str)))] = TOO_LONG
    return profiles


def dropdowns(cur):
    return dict(
        GroupName=[g["Name"] for g in groups(cur) if g["Status"] == "Active"],
        SupplierName=[r[0] for r in cur.execute("SELECT VendorName FROM dbo.Vendor WHERE Status='Active' ORDER BY VendorName").fetchall()],
        Qualification=list(QUALIFICATIONS),
        Hydrogenation=list(HYDROGENATION),
        **{f"{c}CertStatus": list(CERTIFICATE_STATUSES) for c in DETAILED_CERTIFICATES},
        **{f"Doc{k}": list(DOCUMENT_ANSWERS) for k in DOCUMENTS},
        **{k: ["Y", "N"] for k in YES_NO},
    )


def older_workbook(edit, version):
    """Workbooks downloaded before the profile columns send only the ingredient version and only ingredient fields."""
    return ":" not in edit.version and version.split(":")[0] == edit.version and not set(edit.changes) & EDITABLE


def read_allergens(cur, text):
    """(status, allergens) from the Allergens cell. An unknown name is an error: it must never be dropped."""
    if text is None:
        raise ValueError("Allergens: type None, Not reviewed or the allergen names. Blank is not accepted.")
    for status in ("None", "Not reviewed"):
        if text.casefold() == status.casefold():
            return status, []
    types = cur.execute("SELECT AllergenKey,AllergenName FROM dbo.IngredientAllergenType ORDER BY SortOrder").fetchall()
    names = {str(n).casefold(): r[0] for r in types for n in (r[0], r[1])}
    found, depth, token = [], 0, ""
    for char in text + ",":
        depth += (char == "(") - (char == ")")
        if char not in ",;\n" or depth > 0:
            token += char
            continue
        token, part = "", token.strip()
        if not part:
            continue
        name, _, detail = part.partition("(")
        name = name.strip().casefold()
        key = names.get(part.casefold()) or names.get(name) or next((k for k, words in ALLERGEN_WORDS.items() if re.fullmatch(words, name)), None)
        if not key or detail and not detail.endswith(")"):
            raise ValueError(f"Allergens: '{part}' is not recognised. Use None, Not reviewed or: " + ", ".join(r[1] for r in types) + ".")
        found.append(dict(AllergenKey=key, Detail=detail[:-1].strip() or None))
    if depth > 0 or not found:
        raise ValueError("Allergens: check the commas and brackets, e.g. Milk, SO2 (Max 30 ppm).")
    return "Contains", found


def read_date(label, text):
    """ISO text, or the serial number of a real date pasted from another workbook."""
    try:
        if text and re.fullmatch(r"\d{5}", text):
            return date(1899, 12, 30) + timedelta(days=int(text))
        return date.fromisoformat(text) if text else None
    except ValueError:
        raise ValueError(f"{label}: enter the date as YYYY-MM-DD, e.g. 2026-12-31.") from None


def merge(cur, changes, source, recorded):
    """The profile to save, or None when no profile cell changed (the profile then stays as it is)."""
    if size({**source, **changes}) > ROW_LIMIT:
        raise ValueError("This row has too much text for Excel. Edit it in the workbench.")
    changed = {}
    for key in set(changes) & EDITABLE:
        if source.get(key) == TOO_LONG:
            raise ValueError(LABELS[key] + " is too long for Excel. Edit it in the workbench.")
        value = changes[key]
        # Number cells arrive as 12.0 or 12; codes must stay plain digits.
        value = str(int(value)) if isinstance(value, float) and value.is_integer() else "" if value is None else str(value)
        changed[key] = value.strip() or None
    if not changed:
        return None
    recorded = recorded or {}
    values = {k: recorded[k] for k in (*COLUMNS, "RowVersion", "Allergens", *(g for g, _, _ in ROW_GROUPS)) if k in recorded}
    values.update({k: v for k, v in changed.items() if k in DIRECT})
    if values.get("PalmOil") == "N" and changed.get("Hydrogenation") not in (None, "Not applicable"):
        raise ValueError("Hydrogenation: Palm oil is N, so this is Not applicable. Set Palm oil to Y first.")
    if changed.get("MoistureMaxPct"):
        values["MoistureMaxPct"] = changed["MoistureMaxPct"].removesuffix("%").strip()
    if "GroupName" in changed:
        name = changed["GroupName"]
        active = [g for g in groups(cur) if g["Status"] == "Active"]
        values["GroupCode"] = name and next((g["Code"] for g in active if name.casefold() in (g["Name"].casefold(), g["Code"].casefold())), None)
        if name and not values["GroupCode"]:
            raise ValueError(f"Group '{name}' was not found. Choose from: " + ", ".join(g["Name"] for g in active) + ".")
    if "Allergens" in changed:
        values["AllergenStatus"], values["Allergens"] = read_allergens(cur, changed["Allergens"])
    if changed.get("SupplierName"):
        found = cur.execute("SELECT ID FROM dbo.Vendor WHERE VendorName=? AND Status='Active'", changed["SupplierName"]).fetchall()
        if len(found) != 1:
            raise ValueError(f"Active vendor '{changed['SupplierName']}' was not found. To add it, use New vendor name.")
        values["SupplierID"] = found[0][0]
    elif "SupplierName" in changed or changed.get("NewSupplierName"):
        values["SupplierID"] = None
    values["NewSupplierName"] = changed.get("NewSupplierName")
    if "SupplierCode" in changed:
        if not changed["SupplierCode"] and not {"SupplierName", "NewSupplierName"} & set(changed):
            raise ValueError("An NPD Code can be changed but not cleared.")
        values["SupplierCode"] = changed["SupplierCode"]
    for group, name, columns in ROW_GROUPS:
        records = {r[name]: dict(r) for r in values.get(group, [])}
        for key in set(changed) & set(columns):
            record, part = columns[key]
            value = read_date(LABELS[key], changed[key]) if part == "ExpiryDate" else changed[key]
            records.setdefault(record, {name: record})[part] = value
        values[group] = list(records.values())
    return Profile(**values)


def use_added_supplier(profile, added):
    """Several rows of one save may name the same new supplier: the first adds it, the others use it."""
    if profile and profile.NewSupplierName and profile.NewSupplierName.casefold() in added:
        profile.SupplierID = added[profile.NewSupplierName.casefold()]
        profile.NewSupplierName = None


def saved_version(edit, payload, saved, source, added):
    """Combined version for the row, and the Internal code when this save changed it."""
    version, profile = saved["row"]["RowVersion"] + ":", saved["profile"]
    if not profile:
        # Keep the profile version this workbook read, so a later profile edit still detects other people's changes.
        read = edit.version if edit.version and ":" in edit.version else (source or {}).get("RowVersion", ":")
        return version + read.split(":")[1], ""
    if payload.Profile.NewSupplierName:
        added[payload.Profile.NewSupplierName.casefold()] = profile["SupplierID"]
    code = profile["InternalCode"]
    return version + profile["RowVersion"], f". Internal code {code}" if code and code != (source or {}).get("InternalCode") else ""
