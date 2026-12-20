import unittest

from public_prices import COMPUTERS, MONITORS, price_rows


class PublicPriceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.pc = ["AIO", "F0K20050CD", "小新Pro 27-IWC", "集成显卡", "7199", "是"]
        self.monitor = ["", "67CEKCCNCC", "联想23.8英寸显示器", "600", "L2435", ""]
        self.rows = [COMPUTERS, self.pc, MONITORS, self.monitor]

    def test_separate_headers_and_price_types(self) -> None:
        pc, display = price_rows(self.rows)
        self.assertEqual((pc["kind"], pc["yuan"], pc["featured"]), ("retail", 7199, True))
        self.assertEqual((display["kind"], display["yuan"], display["alias"]), ("agent", 600, "L2435"))
        self.assertNotIn("集成显卡", pc.values())

    def test_invalid_input(self) -> None:
        for rows in [self.rows[:2], [*self.rows, self.monitor], [*self.rows, MONITORS]]:
            with self.assertRaises(ValueError):
                price_rows(rows)
        for index, column, value in [(1, 4, ""), (1, 4, "0"), (1, 4, "=A1"), (3, 3, "500-600"),
                                     (3, 4, "123.45"), (3, 1, "F0K20050CD"), (3, 2, "未知产品")]:
            rows = [r.copy() for r in self.rows]
            rows[index][column] = value
            with self.subTest(value=value), self.assertRaises(ValueError):
                price_rows(rows)
