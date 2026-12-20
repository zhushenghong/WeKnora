"""把已获对外授权的联想双表头清单转换为客服可读取的参考价目录。"""

from __future__ import annotations

import argparse
import hashlib
import json
import re
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import BadZipFile

from materials import _read_sheet, key

COMPUTERS = ["尺寸", "编码", "描述", "产品描述", "价格", "是否价值机型"]
MONITORS = ["", "商品编号", "商品名称", "代理价", "备注", ""]
APPROVED_BATCH = "af6b0a3dff24ba3f802a267ed1dbb6e64a797bd8800b4ed67b6f64467d823bb2"


def price_rows(rows: list[list[str]]) -> list[dict[str, str | int | bool]]:
    """分别按两个表头解释金额。显示器的代理价始终带独立类型，空白标记不推断为否。"""
    if not rows or rows[0] != COMPUTERS or rows.count(MONITORS) != 1:
        raise ValueError("电脑或显示器表头不匹配")
    split = rows.index(MONITORS)
    if split < 2 or split == len(rows) - 1:
        raise ValueError("电脑和显示器均须有数据")
    result = []
    skus, models = set(), set()
    for kind, section in (("retail", rows[1:split]), ("agent", rows[split + 1:])):
        for category, sku, title, description, amount, flag in section:
            model = " ".join(title.split())
            alias = ""
            if kind == "agent":
                if category or flag or "显示器" not in model or not re.fullmatch(r"[A-Z0-9-]+", amount):
                    raise ValueError(f"{sku} 显示器字段不匹配")
                alias, amount = amount, description
            elif not category or not description or flag not in {"", "是"}:
                raise ValueError(f"{sku} 电脑字段不匹配")
            if not re.fullmatch(r"[A-Z0-9]{10}", sku) or sku in skus:
                raise ValueError("编码格式错误或重复")
            if not re.fullmatch(r"[\u4e00-\u9fffA-Za-z0-9 .-]{2,100}", model) or key(model) in models:
                raise ValueError(f"{sku} 型号格式错误或重复")
            if not re.fullmatch(r"[1-9][0-9]{0,6}", amount):
                raise ValueError(f"{sku} 需要正整数元，不能含公式或价格区间")
            skus.add(sku)
            models.add(key(model))
            result.append(dict(sku=sku, model=model, kind=kind, yuan=int(amount), alias=alias, featured=flag == "是"))
    return result


def export_prices(source: Path, destination: Path) -> None:
    """只导出查价所需字段。已审核的原始批次明确包含隐藏的第 91 行显示器。"""
    digest = hashlib.sha256(source.read_bytes()).hexdigest()
    rows = _read_sheet(source, 6, approved_hidden_row="91" if digest == APPROVED_BATCH else "")
    items = price_rows(rows)
    if digest == APPROVED_BATCH and (len(items) != 87 or items[84]["sku"] != "65DDACCNCC"):
        raise ValueError("本批次的商品数量或隐藏行与审核记录不符")
    data = {"visibility": "对外公开", "sourceSha256": digest, "items": items}
    destination.parent.mkdir(parents=True, exist_ok=True)
    with destination.open("x", encoding="utf-8") as output:
        json.dump(data, output, ensure_ascii=False, indent=2)
        output.write("\n")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("destination", type=Path, help="新的 JSON 文件，拒绝覆盖")
    args = parser.parse_args()
    try:
        export_prices(args.source, args.destination)
    except (ValueError, OSError, BadZipFile, ET.ParseError, KeyError, IndexError) as exc:
        parser.error(str(exc))
