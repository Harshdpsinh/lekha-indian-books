import test from "node:test";
import assert from "node:assert/strict";
import { extractInvoice, taxTable } from "../lib/auto-invoice";

const OWNER = { gstin: "24AAAAA0000A1Z5", business_name: "Gohil Investments" };

// Layout reported for CAMS: unlabelled AMC name before its GSTIN, one
// "CGST SGST IGST" header and the amounts on a row several lines below.
const cams = [
  "TAX INVOICE",
  "Gohil Investments",
  "GSTIN: 24AAAAA0000A1Z5",
  "Invoice No: BM/26-27/E/7 Invoice Date: 04-12-2026",
  "Aditya Birla Sun Life AMC Limited",
  "GSTIN 27BBBBB1111B1Z6",
  "Sr SAC Taxable Value CGST SGST IGST",
  "Rate Amount Rate Amount Rate Amount",
  "1 997152 1019.75 0 0 0 0 18 183.56",
  "Total Invoice Value 1,203.31",
].join("\n");

test("CAMS invoice: tax columns read by position, AMC taken as party", () => {
  const r = extractInvoice(cams, OWNER)!;
  assert.equal(r.kind, "sale");
  assert.equal(r.invoice_no, "BM/26-27/E/7");
  assert.equal(r.invoice_date, "2026-12-04");
  assert.equal(r.party, "Aditya Birla Sun Life AMC Limited");
  assert.equal(r.gstin, "27BBBBB1111B1Z6");
  assert.equal(r.taxable_paise, 101975);
  assert.equal(r.igst_paise, 18356);
  assert.equal(r.cgst_paise, 0);
  assert.equal(r.total_paise, 120331);
  assert.equal(r.needs_review, false);
});

test("tax table row is ignored when amounts do not match the rates", () => {
  assert.equal(taxTable(["CGST SGST IGST", "1 997152 1019.75 0 0 0 0 18 999.00"]), null);
  assert.equal(taxTable(["1 997152 1019.75 0 0 0 0 18 183.56"]), null); // no header
});

test("KFintech: 'Inv serial No.' is the invoice number and 'CGST rules, 2017' is not tax", () => {
  const text = [
    "TAX INVOICE",
    "Gohil Investments GSTIN: 24AAAAA0000A1Z5",
    "Inv serial No. KF/26-27/0042 Date: 07-12-2026",
    "Bandhan Asset Management Company Limited",
    "GSTIN 27CCCCC2222C1Z7",
    "CGST SGST IGST",
    "Total 80.17",
    "Issued under section 31 of the CGST Act read with CGST rules, 2017",
  ].join("\n");
  const r = extractInvoice(text, OWNER)!;
  assert.equal(r.invoice_no, "KF/26-27/0042");
  assert.equal(r.party, "Bandhan Asset Management Company Limited");
  assert.equal(r.cgst_paise, 0);
  // GST is printed but unread, so the total must not be saved as taxable.
  assert.equal(r.needs_review, true);
});

test("an ordinary invoice that adds up is not held for review", () => {
  const text = [
    "SHREE TRADERS",
    "GSTIN: 24DDDDD3333D1Z8",
    "TAX INVOICE",
    "Invoice No: ST/2026/145 Invoice Date: 12-Nov-2026",
    "Bill To: Gohil Investments",
    "Taxable Value 5,000.00",
    "CGST @ 9% 450.00",
    "SGST @ 9% 450.00",
    "Grand Total 5,900.00",
  ].join("\n");
  const r = extractInvoice(text, OWNER)!;
  assert.equal(r.needs_review, false);
  assert.equal(r.kind, "purchase");
});

test("an invoice whose figures do not add up is held for review", () => {
  const text = ["TAX INVOICE", "Invoice No: X/1 Invoice Date: 01-12-2026", "Bill To: Someone Pvt Ltd", "Taxable Value 1,000.00", "IGST 180.00", "Grand Total 1,500.00"].join("\n");
  const r = extractInvoice(text, { gstin: "24AAAAA0000A1Z5" })!;
  assert.equal(r.needs_review, true);
});

test("KFintech layout: recipient block after the copy labels, tax table with 4-digit SAC and % rates", () => {
  const text = [
    "TAX INVOICE",
    "See Rule 46 of the CGST rules, 2017",
    "ORIGINAL FOR RECIPIENT",
    "Details of Supplier of Service DUPLICATE FOR SUPPLIER",
    "Name Test Distributor ( ARN-000000 )",
    "DAIRY ROAD, TOWN Date : 04/12/2026",
    "GUJARAT, 360000 Inv serial No. : EXTI/2026-27/001",
    "GSTIN/Unique ID 24AAAAA0000A1Z5",
    "Details of Recipient (Billed to)",
    "Name EXAMPLE INDIA MUTUAL FUND",
    "Address 30th Floor",
    "GSTIN/Unique ID 27BBBBB1111B1Z6",
    "Sr.No. Description of Services SAC Taxable Value CGST SGST IGST",
    "Rate Amt Rate Amt Rate Amt",
    "1 Distribution Commission for 9971 10000.00 0.00% 0.00 0.00% 0.00 18.00% 1800.00",
    "Total 10000.00 0.00 0.00 1800.00",
    "Total Invoice Value (In figure) 11800.00",
  ].join("\n");
  const r = extractInvoice(text, OWNER)!;
  assert.equal(r.kind, "sale");
  assert.equal(r.party, "EXAMPLE INDIA MUTUAL FUND");
  assert.equal(r.invoice_no, "EXTI/2026-27/001");
  assert.equal(r.invoice_date, "2026-12-04");
  assert.equal(r.taxable_paise, 1000000);
  assert.equal(r.igst_paise, 180000);
  assert.equal(r.total_paise, 1180000);
  assert.equal(r.needs_review, false);
});
