"""将两份审核过的内部工作簿转换成同一批次的公开客服资料，仅用 Python 标准库。"""

import argparse
import csv
import json
import re
import unicodedata
from datetime import date, timedelta
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import BadZipFile, ZipFile

PRODUCT = "SKU 品牌 完整型号 常用别名 品类 推荐用途 预算下限(元) 预算上限(元) 处理器 显卡 内存(GB) 固态硬盘(GB) 屏幕 重量(kg) 接口 扩展能力 适用条件与限制 公开资料版本 复核日期".split()
FAQ = "分类 问题 相似问题 反例问题 机器人回答 是否全部回复 是否停用 是否禁止被推荐".split()
RISK = re.compile(
    r"1[3-9]\d{9}|[\w.+-]+@[\w.-]+\.\w+|成本价|进货价|内部专用|https?://|(?:现价|售价|成交价|库存)\s*[:：]?\s*\d|(?:¥|￥)\s*\d|sk-[a-zA-Z0-9]{16,}"
)
COMMITMENT = re.compile(
    r"(?:只需|只要|现价|售价|单价|报价|价格|成交价|库存)(?:为|是|仅|[:：])?[\d一二三四五六七八九十百千万两]"
    r"|[\d一二三四五六七八九十百千万两]+(?:\.\d+)?(?:元|块钱|人民币|rmb|折)"
    r"|(?:还剩|剩余|还有|库存)[\d一二三四五六七八九十百千万两]+台|包退|无条件退|保证退|一定能退",
    re.I,
)


def _read_sheet(path: Path, width: int, *, approved_hidden_row: str = "") -> list[list[str]]:
    """按表格宽度读取原始值，隐藏行仅可由已审核批次按行号单独放行。"""
    with ZipFile(path) as book:
        if sum(part.file_size for part in book.infolist()) > 32 * 1024 * 1024:
            raise ValueError("工作簿解压后超过 32 MiB，请分批整理")
        sheets = [p for p in book.namelist() if re.fullmatch(r"xl/worksheets/sheet\d+\.xml", p)]
        if len(sheets) != 1:
            raise ValueError("请只保留一张对外数据表")
        shared = []
        if "xl/sharedStrings.xml" in book.namelist():
            table = ET.fromstring(book.read("xl/sharedStrings.xml"))
            shared = ["".join(e.text or "" for e in row.iterfind(".//{*}t")) for row in table]
        workbook = ET.fromstring(book.read("xl/workbook.xml"))
        if any(s.get("state", "visible") != "visible" for s in workbook.findall(".//{*}sheet")):
            raise ValueError("存在隐藏工作表")
        if any(s.get("date1904") in {"1", "true"} for s in workbook.findall(".//{*}workbookPr")):
            raise ValueError("请使用 Excel 1900 日期系统")
        sheet = ET.fromstring(book.read(sheets[0]))
    hidden = [e for e in sheet.iter() if e.get("hidden") in {"1", "true"}]
    if sheet.find(".//{*}mergeCell") is not None or any(
        not approved_hidden_row or not e.tag.endswith("}row") or e.get("r") != approved_hidden_row
        for e in hidden
    ):
        raise ValueError("请移除合并单元格和隐藏行列，筛选隐藏的数据也可能被导入")
    rows = []
    for row in sheet.iterfind(".//{*}sheetData/{*}row"):
        fields = [""] * width
        for cell in row.findall("{*}c"):
            ref = cell.attrib["r"]
            kind = cell.get("t")
            if cell.find("{*}f") is not None or kind == "e":
                raise ValueError(f"{ref} 含公式或错误，请粘贴为值")
            value = cell.findtext("{*}v", "")
            if kind == "inlineStr":
                value = "".join(t.text or "" for t in cell.iterfind(".//{*}t"))
            elif kind == "s":
                value = shared[int(value)]
            elif kind == "b":
                value = "TRUE" if value == "1" else "FALSE"
            if not value.strip():
                continue
            if not re.fullmatch(r"[A-S]\d+", ref) or ord(ref[0]) - 65 >= width:
                raise ValueError(f"{ref} 超出模板范围")
            fields[ord(ref[0]) - 65] = value.strip()
        if any(fields):
            rows.append(fields)
    return rows


def read_rows(path: Path, header: list[str]) -> list[list[str]]:
    """仅接受本公司单页平铺模板。拒绝隐藏内容与公式，避免发布旧值、草稿或额外列。"""
    rows = _read_sheet(path, len(header))
    if not rows or rows[0] != header:
        raise ValueError("第一行字段或顺序不匹配，请使用原始模板")
    return rows[1:]


def clean(row: list, label: str, demo: bool) -> list[str]:
    values = [str(x).strip() for x in row]
    for v in values:
        canonical = re.sub(r"\s+", "", unicodedata.normalize("NFKC", v))
        if (
            RISK.search(canonical)
            or COMMITMENT.search(canonical)
            or v.startswith(("=", "+", "-", "@"))
            or "\n" in v
            or "\r" in v
        ):
            raise ValueError(f"{label} 含非公开信息、交易承诺、外链、公式前缀或换行")
        if not demo and re.search("DEMO-|虚构示例|仅供测试|示例|待填写", v, re.I):
            raise ValueError(f"{label} 仍是样例，试读请使用 --demo")
    return values


def key(value: str) -> str:
    return re.sub(r"[\s?!。,、·\u200b-\u200d\ufeff]", "", unicodedata.normalize("NFKC", value)).lower()


def build_catalog(products: list[list], faqs: list[list], demo: bool = False) -> dict:
    items, answers = [], []
    codes, questions = set(), set()
    for number, row in enumerate(products, 2):
        label = f"产品表第 {number} 行"
        r = clean(row, label, demo)
        if not all(r[i] for i in (0, 1, 2, 4, 5, 8, 9, 10, 11, 17, 18)):
            raise ValueError(f"{label} 缺少标识、配置、用途或复核信息")
        sku = r[0].upper()
        if not re.fullmatch(r"[A-Z0-9][A-Z0-9_-]{0,63}", sku) or sku in codes:
            raise ValueError(f"{label} SKU 重复或不是英数字、下划线、短横线组成的文本")
        codes.add(sku)
        try:
            low, high, ram, disk = (int(r[i]) for i in (6, 7, 10, 11))
            if not 0 < low <= high or min(ram, disk) <= 0:
                raise ValueError
            reviewed = (
                date(1899, 12, 30) + timedelta(days=int(r[18])) if r[18].isdigit() else date.fromisoformat(r[18][:10])
            )
            if not 2000 <= reviewed.year <= 2100:
                raise ValueError
        except (ValueError, OverflowError) as error:
            raise ValueError(f"{label} 预算、内存、硬盘或复核日期无效") from error
        lines = [f"{r[1]} {r[2]}（{sku}）", f"{r[8]} / {r[9]} / {ram} GB 内存 / {disk} GB 固态硬盘"]
        lines.extend(f"{PRODUCT[i]}  {r[i]}" for i in [12, 13, 14, 15, 5, 16] if r[i])
        card = "\n".join(lines)
        if len(card) > 500:
            raise ValueError(f"{label} 产品资料过长，请精简到 500 字符以内")
        items.append(
            dict(
                sku=sku,
                model=r[2],
                alias=r[3],
                category=r[4],
                use=r[5],
                low=low,
                high=high,
                card=card,
                specs={
                    "处理器": r[8],
                    "显卡": r[9],
                    "内存": f"{ram} GB",
                    "固态硬盘": f"{disk} GB",
                    "屏幕": r[12],
                    "重量": f"{r[13]} kg" if r[13] else "",
                    "接口": r[14],
                    "扩展": r[15],
                    "用途": r[5],
                    "限制": r[16],
                },
                version=r[17],
                reviewed=reviewed.isoformat(),
            )
        )
    for number, row in enumerate(faqs, 2):
        label = f"FAQ 第 {number} 行"
        r = clean(row, label, demo)
        if not all(x.upper() in {"TRUE", "FALSE"} for x in r[5:]):
            raise ValueError(f"{label} 开关须填写 TRUE 或 FALSE")
        if r[6].upper() == "TRUE":
            continue
        if not r[0] or not r[1] or not r[4] or "##" in r[4] or "##" in r[1]:
            raise ValueError(f"{label} 需分类、标准问和唯一审定答案")
        positive = [r[1], *[s.strip() for s in r[2].split("##") if s.strip()]]
        negative = {key(s) for s in r[3].split("##")}
        for q in positive:
            if not key(q) or key(q) in questions | negative:
                raise ValueError(f"{label} 问题重复或与反例冲突")
            questions.add(key(q))
        answers.append(dict(questions=positive, answer=r[4]))
    if not items or not answers:
        raise ValueError("产品表及启用的 FAQ 均不能为空")
    return dict(demo=demo, products=items, faq=answers)


def export(products: Path, faq: Path, target: Path, demo: bool) -> None:
    faqs = read_rows(faq, FAQ)
    data = build_catalog(read_rows(products, PRODUCT), faqs, demo)
    target.mkdir(parents=True, exist_ok=False)
    docs = target / "products"
    docs.mkdir()
    for item in data["products"]:
        text = (
            f"{item['card']}\n品类  {item['category']}\n别名  {item['alias']}\n"
            f"资料版本  {item['version']}\n复核日期  {item['reviewed']}\n"
        )
        (docs / (item["sku"] + ".txt")).write_text(text, encoding="utf-8")
    with (target / "faq.csv").open("w", encoding="utf-8-sig", newline="") as output:
        writer = csv.writer(output)
        writer.writerow(FAQ)
        writer.writerows(r for r in faqs if r[6].upper() == "FALSE")
    (target / "catalog.json").write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")


if __name__ == "__main__":
    args = argparse.ArgumentParser(description=__doc__)
    args.add_argument("products", type=Path)
    args.add_argument("faq", type=Path)
    args.add_argument("target", type=Path, help="新建批次目录，已存在时拒绝覆盖")
    args.add_argument("--demo", action="store_true", help="仅用于离线示例，正式模式拒绝加载")
    opt = args.parse_args()
    try:
        export(opt.products, opt.faq, opt.target, opt.demo)
    except (ValueError, OSError, BadZipFile, ET.ParseError, KeyError, IndexError) as exc:
        args.error(str(exc))
