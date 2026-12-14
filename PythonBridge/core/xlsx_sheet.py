"""Small .xlsx reader and writer on the standard library, for macro-free upload templates.

Reading treats the file as untrusted: size, row and document-type limits, and only cell values are read (never formulas).
"""

import io
import re
import zipfile
import zlib
from decimal import Decimal, InvalidOperation
from xml.etree import ElementTree as ET
from xml.sax.saxutils import escape, quoteattr

from excel_dropdowns import col

MAX_PART_BYTES = 40 * 1024 * 1024
MAIN = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
DOCREL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships"
OFFICE = "application/vnd.openxmlformats-officedocument.spreadsheetml."
XLSX = OFFICE + "sheet"
HIDDEN, SELECTED = ' state="hidden"', ' tabSelected="1"'


class CellError:
    """An Excel error value such as #N/A, or a formula that was never calculated."""

    def __init__(self, text):
        self.text = text


def read_rows(blob, sheet_name, max_rows):
    """{Excel row number: {column number: text, Decimal or CellError}} of one worksheet. Blank cells are left out."""
    try:
        with zipfile.ZipFile(io.BytesIO(blob)) as book:

            def part(name):
                if name not in book.namelist():
                    return None
                with book.open(name) as stream:
                    data = stream.read(MAX_PART_BYTES + 1)
                if len(data) > MAX_PART_BYTES:
                    raise ValueError("The Excel file is too large. Upload it in smaller parts.")
                if b"<!DOCTYPE" in data or b"<!ENTITY" in data:
                    raise ValueError("The Excel file is not valid.")
                return ET.fromstring(data)

            workbook, links = part("xl/workbook.xml"), part("xl/_rels/workbook.xml.rels")
            if workbook is None or links is None:
                raise ValueError("Choose an Excel workbook (.xlsx).")
            relation = next(
                (next((v for k, v in s.attrib.items() if k.endswith("}id")), None) for s in workbook.findall(".//{*}sheet") if s.get("name", "").strip().casefold() == sheet_name.casefold()),
                None,
            )
            target = next((r.get("Target", "") for r in links if relation and r.get("Id") == relation), None)
            sheet = part(target.lstrip("/") if target.startswith("/") else "xl/" + target) if target else None
            if sheet is None:
                raise ValueError(f"The workbook has no sheet named {sheet_name}. Use the downloaded template.")
            strings, styles = part("xl/sharedStrings.xml"), part("xl/styles.xml")
    except (zipfile.BadZipFile, ET.ParseError, EOFError, KeyError, RuntimeError, NotImplementedError, zlib.error):
        raise ValueError("The file cannot be read. Save it as an Excel workbook (.xlsx) without a password.") from None
    shared = [_text(item) for item in strings.findall("{*}si")] if strings is not None else []
    percent = _percent_styles(styles)
    rows, position = {}, 0
    for row in sheet.iterfind("{*}sheetData/{*}row"):
        position = _index(row.get("r")) or position + 1
        values, column = {}, 0
        for cell in row.iterfind("{*}c"):
            letters = re.match(r"[A-Z]+", cell.get("r", ""))
            column = _column(letters.group()) if letters else column + 1
            value = _value(cell, shared, percent)
            if value is not None:
                values[column] = value
        if values:
            rows[position] = values
            if len(rows) > max_rows:
                raise ValueError(f"Upload at most {max_rows - 1:,} rows at a time.")
    return rows


def _index(text):
    return int(text) if text and text.isdigit() else 0


def _column(letters):
    number = 0
    for letter in letters:
        number = number * 26 + ord(letter) - 64
    return number


def _text(node):
    """Text of a shared or inline string: plain or rich text, without phonetic guides."""
    return "".join(t.text or "" for part in node if part.tag.endswith(("}t", "}r")) for t in ([part] if part.tag.endswith("}t") else part.findall("{*}t")))


def _percent_styles(styles):
    """Style numbers that show a percentage: 5% is stored as 0.05."""
    if styles is None:
        return set()
    custom = {f.get("numFmtId") for f in styles.iterfind("{*}numFmts/{*}numFmt") if "%" in re.sub(r'"[^"]*"|\\.', "", f.get("formatCode", ""))}
    return {str(i) for i, style in enumerate(styles.iterfind("{*}cellXfs/{*}xf")) if style.get("numFmtId") in {"9", "10"} | custom}


def _value(cell, shared, percent):
    kind, raw = cell.get("t", "n"), cell.findtext("{*}v")
    if kind == "inlineStr":
        node = cell.find("{*}is")
        raw = _text(node) if node is not None else None
    elif raw is None:
        return CellError("formula without a value") if cell.find("{*}f") is not None else None
    elif kind == "s":
        index = _index(raw)
        raw = shared[index] if index < len(shared) else None
    elif kind == "e":
        return CellError(raw)
    elif kind == "n":
        try:
            number = Decimal(raw)
        except InvalidOperation:
            return CellError(raw)
        if not number.is_finite():
            return CellError(raw)
        return number * 100 if cell.get("s") in percent else number
    raw = " ".join((raw or "").split())
    return raw or None


def write_book(sheets, styles):
    """sheets: dicts with name, rows (lists of value or (value, style)), widths, validations (XML), frozen and hidden."""
    output = io.BytesIO()
    numbers = range(1, len(sheets) + 1)
    head = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
    with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as book:
        book.writestr(
            "[Content_Types].xml",
            head
            + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
            + f'<Override PartName="/xl/workbook.xml" ContentType="{OFFICE}sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="{OFFICE}styles+xml"/>'
            + "".join(f'<Override PartName="/xl/worksheets/sheet{n}.xml" ContentType="{OFFICE}worksheet+xml"/>' for n in numbers)
            + "</Types>",
        )
        book.writestr("_rels/.rels", head + f'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="{DOCREL}/officeDocument" Target="xl/workbook.xml"/></Relationships>')
        book.writestr(
            "xl/workbook.xml",
            head
            + f'<workbook xmlns="{MAIN}" xmlns:r="{DOCREL}"><sheets>'
            + "".join(f'<sheet name={quoteattr(s["name"])} sheetId="{n}"{HIDDEN if s.get("hidden") else ""} r:id="rId{n}"/>' for n, s in zip(numbers, sheets))
            + "</sheets></workbook>",
        )
        book.writestr(
            "xl/_rels/workbook.xml.rels",
            head
            + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
            + "".join(f'<Relationship Id="rId{n}" Type="{DOCREL}/worksheet" Target="worksheets/sheet{n}.xml"/>' for n in numbers)
            + f'<Relationship Id="rId{len(sheets) + 1}" Type="{DOCREL}/styles" Target="styles.xml"/></Relationships>',
        )
        book.writestr("xl/styles.xml", head + styles)
        for number, sheet in zip(numbers, sheets):
            book.writestr(f"xl/worksheets/sheet{number}.xml", head + _sheet(sheet, number == 1))
    return output.getvalue()


def _sheet(sheet, selected):
    frozen = '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' if sheet.get("frozen") else ""
    body = []
    for number, values in enumerate(sheet["rows"], 1):
        cells = []
        for column, value in enumerate(values, 1):
            value, style = value if isinstance(value, tuple) else (value, 0)
            mark = f' s="{style}"' if style else ""
            if value is None:
                if style:
                    cells.append(f'<c r="{col(column)}{number}"{mark}/>')
            elif isinstance(value, (int, Decimal)):
                cells.append(f'<c r="{col(column)}{number}"{mark}><v>{value}</v></c>')
            else:
                # Inline strings, never formulas: =, +, -, @ remain literal text in Excel.
                text = escape(re.sub(r"[\x00-\x08\x0b\x0c\x0e-\x1f]", "", str(value)))
                cells.append(f'<c r="{col(column)}{number}"{mark} t="inlineStr"><is><t xml:space="preserve">{text}</t></is></c>')
        body.append(f'<row r="{number}">{"".join(cells)}</row>')
    return (
        f'<worksheet xmlns="{MAIN}"><sheetViews><sheetView{SELECTED if selected else ""} workbookViewId="0">{frozen}</sheetView></sheetViews><cols>'
        + "".join(f'<col min="{n}" max="{n}" width="{width}" customWidth="1"/>' for n, width in enumerate(sheet["widths"], 1))
        + f"</cols><sheetData>{''.join(body)}</sheetData>{sheet.get('validations', '')}</worksheet>"
    )
