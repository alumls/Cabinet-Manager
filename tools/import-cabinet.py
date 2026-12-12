"""将原始 Excel 中的抽屉标签拆成可独立登记的规格。"""
import json
import re
import sys
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
NS = {"m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
PART = re.compile(r"(螺母|杯头|沉头|元杯|平头)|((?:HM|CM|M)\d+(?:\.\d+)?(?:[xX×]\d+(?:\.\d+)?)?)")


def text_nodes(element):
    return "".join(node.text or "" for node in element.findall(".//m:t", NS))


def make_drawer(cell_id, label):
    kind = None
    parts = []
    for token in PART.finditer(label):
        kind_token, spec = token.groups()
        if kind_token:
            kind = kind_token
        elif kind:
            spec = re.sub(r"[X×]", "x", spec)
            parts.append({"id": f"{cell_id}:{kind}:{spec}", "kind": kind, "spec": spec})
        else:
            raise ValueError(f"{cell_id} 未注明类型")
    if (not parts or PART.sub("", label).strip()
            or len({part["id"] for part in parts}) != len(parts)):
        raise ValueError(f"{cell_id} 无法完整解析：{label}")
    return {"id": cell_id, "label": label, "parts": parts}


def main():
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else ROOT / "螺丝柜安排.xlsx"
    with ZipFile(source) as book:
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            shared = [text_nodes(item) for item in ET.fromstring(book.read("xl/sharedStrings.xml"))]
        sheet = ET.fromstring(book.read("xl/worksheets/sheet1.xml"))
    drawers = {}
    for cell in sheet.findall(".//m:sheetData/m:row/m:c", NS):
        cell_id = cell.attrib["r"]
        if not re.fullmatch(r"[A-E](?:[1-9]|1[0-5])", cell_id):
            continue
        value = cell.findtext("m:v", "", NS)
        cell_type = cell.get("t")
        label = shared[int(value)] if cell_type == "s" else text_nodes(cell) if cell_type == "inlineStr" else value
        if label.strip():
            drawers[cell_id] = make_drawer(cell_id, " ".join(label.split()))

    layout = []
    for row in range(1, 16):
        for column in "ABCDE":
            cell_id = f"{column}{row}"
            layout.append(drawers.get(cell_id, {"id": cell_id, "label": "", "parts": []}))
    out = ROOT / "server" / "cabinet.json"
    out.parent.mkdir(exist_ok=True)
    out.write_text(json.dumps(layout, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(layout)} drawers, {len(drawers)} labeled, {sum(len(d['parts']) for d in layout)} items")


if __name__ == "__main__":
    main()

