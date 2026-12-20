import unittest

from materials import build_catalog


class ImportTest(unittest.TestCase):
    def setUp(self) -> None:
        self.product = [
            "A-16",
            "品牌",
            "轻行 16G",
            "",
            "笔记本",
            "办公",
            3000,
            4000,
            "U5",
            "核显",
            16,
            512,
            "14 英寸",
            1.3,
            "HDMI",
            "板载",
            "不适合重度剪辑",
            "手册V1",
            "2026-12-01",
        ]
        self.faq = ["质保", "怎么报修", "报修办法##维修入口", "能退吗", "先核实型号。", "TRUE", "FALSE", "TRUE"]

    def test_duplicates_and_missing_or_private_data(self) -> None:
        for index, value in [
            (0, "../1"),
            (0, "DEMO-1"),
            (7, 2900),
            (10, ""),
            (16, "电话13800138000"),
            (16, "现价3000元"),
            (16, "限时只要 4999 元"),
            (16, "还剩十台"),
            (18, "2026-02-30"),
        ]:
            with self.subTest(index=index, value=value), self.assertRaises(ValueError):
                row = self.product.copy()
                row[index] = value
                build_catalog([row], [self.faq])
        with self.assertRaises(ValueError):
            build_catalog([self.product, self.product], [self.faq])
        for field, value in [(4, "包退包换"), (4, "该机型售价仅 999"), (1, "发票##开票")]:
            row = self.faq.copy()
            row[field] = value
            with self.subTest(field=field, value=value), self.assertRaises(ValueError):
                build_catalog([self.product], [row])

    def test_disabled_faq_and_nonpublic_budget(self) -> None:
        disabled = ["开票", "发票", "", "", "测试旧政策", "TRUE", "TRUE", "TRUE"]
        data = build_catalog([self.product], [self.faq, disabled])
        self.assertEqual(len(data["faq"]), 1)
        self.assertNotIn("3000", data["products"][0]["card"])
        self.assertEqual(len(data["faq"][0]["questions"]), 3)
