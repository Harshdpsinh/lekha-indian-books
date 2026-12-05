"""Regression tests for the bugs listed in REPO_REVIEW.md."""
import importlib
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from lekha import accounting as a
from lekha import reconciliation as rec
from lekha.extract import extract
from lekha.extract.bank import parse_bank
from lekha.gaps import find_gaps


class Tmp(unittest.TestCase):
    def setUp(self):
        t = tempfile.TemporaryDirectory()
        self.addCleanup(t.cleanup)
        self.dir = Path(t.name)


class LegacyLedgerTests(Tmp):
    def setUp(self):
        super().setUp()
        import lekha.db as db
        self.db = db
        patcher = mock.patch.object(db, "DB", self.dir / "books.sqlite")
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_b1_invoices_do_not_collide(self):
        a1 = extract("Tax Invoice GSTIN 24ABCDE1234F1Z5 Invoice No: A1 Date: 05/06/2026 Taxable: 1,000.00 CGST: 90.00 SGST: 90.00 Grand Total: 1,180.00", "a.pdf", "", hint="purchase")["rows"]
        b1 = extract("Tax Invoice GSTIN 27PQRST9876K1Z2 Invoice No: B9 Date: 07/06/2026 Taxable: 5,000.00 IGST: 900.00 Grand Total: 5,900.00", "b.pdf", "", hint="purchase")["rows"]
        self.assertEqual(self.db.upsert_rows(a1), (1, 0))
        self.assertEqual(self.db.upsert_rows(b1), (1, 0))
        self.assertEqual(a1[0]["date"], "2026-06-05")
        self.assertEqual(a1[0]["amount"], 1180.0)

    def test_b2_identical_same_day_rows_kept_and_reupload_skipped(self):
        text = "05/06/2026 UPI SWIGGY 250.00\n05/06/2026 UPI SWIGGY 250.00\n"
        rows = extract(text, "s.pdf", "", hint="bank")["rows"]
        self.assertEqual(self.db.upsert_rows(rows), (2, 0))
        self.assertEqual(self.db.upsert_rows(rows), (0, 2))

    def test_b3_fy_filter_in_sql(self):
        self.db.upsert_rows([{"date": "2026-03-31", "description": "x", "amount": 1, "direction": "debit"},
                             {"date": "2026-04-01", "description": "y", "amount": 1, "direction": "debit"}])
        self.assertEqual([r["date"] for r in self.db.load_rows(fy="2026-27")], ["2026-04-01"])


class ParserTests(unittest.TestCase):
    def test_l10_balance_column_not_used_as_amount_and_direction_from_balance(self):
        text = "Opening Balance 10,000.00\n01/06/2026 SOME TRANSFER 500.00 10,500.00\n02/06/2026 SHOP 200.00 10,300.00\nClosing Balance 10,300.00"
        rows = parse_bank(text)
        self.assertEqual([(r["amount"], r["direction"]) for r in rows], [(500.0, "credit"), (200.0, "debit")])

    def test_l11_tds_word_does_not_mark_whole_payment_as_tds(self):
        rows = extract("01/06/2026 PAYMENT TO VENDOR LESS TDS 10,000.00", "x.pdf", "", hint="bank")["rows"]
        self.assertEqual(rows[0]["category"], "Tax")
        self.assertIsNone(rows[0].get("tds"))
        rows = extract("01/06/2026 STANDS ROAD 100.00", "x.pdf", "", hint="bank")["rows"]
        self.assertNotEqual(rows[0]["category"], "Tax")

    def test_l12_gstin_gap_uses_invoice_total(self):
        gaps = find_gaps([{"register": "purchase", "gstin": None, "total": 15000, "description": "bill"}])
        self.assertEqual(gaps[0]["severity"], "high")


class AccountingFixTests(Tmp):
    def setUp(self):
        super().setUp()
        self.db = self.dir / "b.sqlite"
        a.create_book("biz", "Biz", "business", path=self.db)
        a.create_account("bank", "biz", "Bank", "asset", self.db)
        a.create_account("card", "biz", "Card", "liability", self.db)
        a.create_account("sales", "biz", "Sales", "income", self.db)

    def test_l1_connections_are_closed(self):
        con = a._connect(self.db)
        with con:
            con.execute("SELECT 1")
        with self.assertRaises(Exception):
            con.execute("SELECT 1")

    def test_l3_no_double_reversal(self):
        a.post_journal("j1", "biz", "2026-06-01", "sale", [("bank", "100", 0), ("sales", 0, "100")], path=self.db)
        a.reverse_journal("j1", "r1", "2026-06-02", "error", path=self.db)
        with self.assertRaises(ValueError):
            a.reverse_journal("j1", "r2", "2026-06-02", "again", path=self.db)
        with self.assertRaises(ValueError):
            a.reverse_journal("r1", "r3", "2026-06-02", "reverse the reversal", path=self.db)

    def test_l4_bad_amounts_and_same_account(self):
        with self.assertRaises(ValueError):
            a.post_journal("j", "biz", "2026-06-01", "m", [("bank", None, 0), ("sales", 0, "1")], path=self.db)
        with self.assertRaises(ValueError):
            a.post_journal("j", "biz", "2026-06-01", "m", [("bank", "-5", "5"), ("sales", 0, "5")], path=self.db)
        with self.assertRaises(ValueError):
            a.post_journal("j", "biz", "2026-06-01", "m", [("bank", "5", 0), ("bank", 0, "5")], path=self.db)
        self.assertEqual(a.paise("1.500"), 150)

    def test_l5_invoice_number_normalisation_and_duplicates(self):
        a.add_invoice("p1", "biz", "purchase", "24AAAAA0000A1Z5", "INV-1", "2026-06-01", "100", "9", "9", path=self.db)
        a.add_invoice("g1", "biz", "gstr2b", "24AAAAA0000A1Z5", "INV/1", "2026-06-01", "100", "9", "9", path=self.db)
        self.assertEqual(a.reconcile_gstr2b("biz", path=self.db)[0]["status"], "matched")
        a.add_invoice("p2", "biz", "purchase", "24AAAAA0000A1Z5", "inv 1", "2026-06-01", "100", "9", "9", path=self.db)
        self.assertEqual(a.reconcile_gstr2b("biz", path=self.db)[0]["status"], "duplicate_records")

    def test_l7_card_balance_check_sign(self):
        rows = [{"date": "2026-06-03", "description": "Shop", "amount": "1000", "direction": "debit"},
                {"date": "2026-06-10", "description": "Payment", "amount": "500", "direction": "credit"}]
        a.stage_statement("biz", "card", "card.csv", b"card", rows, path=self.db)
        import sqlite3
        con = sqlite3.connect(self.db)
        import_id = con.execute("SELECT import_id FROM statement_imports").fetchone()[0]
        con.close()
        # Owed 2,000 -> +1,000 purchase -500 payment = 2,500 owed.
        self.assertTrue(rec.balance_check(import_id, 200000, 250000, path=self.db)["balanced"])

    def test_l9_closed_month_blocks_invoices_and_statements(self):
        a.close_period("biz", "2026-06", path=self.db)
        with self.assertRaises(ValueError):
            a.add_invoice("x", "biz", "sale", "24AAAAA0000A1Z5", "S1", "2026-06-05", "100", path=self.db)
        with self.assertRaises(ValueError):
            a.stage_statement("biz", "bank", "b.csv", b"x", [{"date": "2026-06-05", "description": "d", "amount": "1", "direction": "credit"}], path=self.db)
        a.reopen_period("biz", "2026-06", "correction", path=self.db)
        a.add_invoice("x", "biz", "sale", "24AAAAA0000A1Z5", "S1", "2026-06-05", "100", path=self.db)


class VaultTests(Tmp):
    def setUp(self):
        super().setUp()
        import lekha.vault as v
        self.v = v
        for name, val in (("HOME", self.dir), ("VAULT", self.dir / "vault.json"), ("LEGACY_VAULT", self.dir / "vault.bin"), ("LEGACY_SALT", self.dir / "salt")):
            p = mock.patch.object(v, name, val)
            p.start()
            self.addCleanup(p.stop)

    def test_s2_wrong_passphrase_is_distinct_from_missing_vault(self):
        with self.assertRaises(FileNotFoundError):
            self.v.load("x")
        self.v.save("right", {"a": "1"})
        self.assertEqual(self.v.load("right"), {"a": "1"})
        with self.assertRaises(self.v.WrongPassphrase):
            self.v.load("wrong")

    def test_s3_single_file_atomic_and_legacy_upgrade(self):
        import base64, json, os
        from cryptography.fernet import Fernet
        salt = os.urandom(16)
        (self.dir / "salt").write_bytes(salt)
        (self.dir / "vault.bin").write_bytes(self.v._fernet("p", salt, 120_000).encrypt(json.dumps({"k": "v"}).encode()))
        self.assertEqual(self.v.load("p"), {"k": "v"})
        self.v.save("p", {"k": "v"})
        self.assertFalse((self.dir / "salt").exists())
        self.assertEqual(self.v.load("p"), {"k": "v"})


if __name__ == "__main__":
    unittest.main()
