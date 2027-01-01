// Downloads: CA pack (Excel), summary PDF, transactions CSV, month ZIP of originals.
import type { LedgerData } from "./api";
import { downloadFile } from "./api";
import { balanceSheet, gstSummary, ledger as accountLedger, monthly, outstanding, profitAndLoss, trialBalance, type Filter, type Posting } from "./accounting";
import type { Transaction } from "./types";

function save(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}
const r = (p: number) => Math.round(p) / 100;
const fname = (label: string, ext: string) => `Lekha_${label.replace(/[^A-Za-z0-9_-]+/g, "_")}.${ext}`;

export async function caPackExcel(label: string, data: LedgerData, postings: Posting[], f: Filter, txns: Transaction[]) {
  const { default: ExcelJS } = await import("exceljs");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Lekha";
  const pl = profitAndLoss(postings, f);
  const bs = balanceSheet(postings, f);
  const tb = trialBalance(postings, f);
  const gst = gstSummary(postings, data.invoices, f);

  const s1 = wb.addWorksheet("Profit & Loss");
  s1.addRow([`Profit & Loss — ${label}`]).font = { bold: true, size: 14 };
  s1.addRow(["Income", "₹"]).font = { bold: true };
  pl.income.forEach((a) => s1.addRow([a.name, r(a.balance)]));
  s1.addRow(["Total income", r(pl.totalIncome)]).font = { bold: true };
  s1.addRow([]);
  s1.addRow(["Expenses", "₹"]).font = { bold: true };
  pl.expense.forEach((a) => s1.addRow([a.name, r(a.balance)]));
  s1.addRow(["Total expenses", r(pl.totalExpense)]).font = { bold: true };
  s1.addRow(["Profit before tax", r(pl.profitBeforeTax)]).font = { bold: true };
  pl.tax.forEach((a) => s1.addRow([a.name, r(a.balance)]));
  s1.addRow(["Net profit", r(pl.netProfit)]).font = { bold: true };

  const s2 = wb.addWorksheet("Balance Sheet");
  s2.addRow([`Balance Sheet as on ${f.to || "today"}`]).font = { bold: true, size: 14 };
  const block = (title: string, rows: { name: string; balance: number }[], total: number) => {
    s2.addRow([title, "₹"]).font = { bold: true };
    rows.forEach((a) => s2.addRow([a.name, r(a.balance)]));
    s2.addRow(["Total " + title.toLowerCase(), r(total)]).font = { bold: true };
    s2.addRow([]);
  };
  block("Assets", bs.assets, bs.totalAssets);
  block("Liabilities", bs.liabilities, bs.totalLiabilities);
  block("Capital & reserves", [...bs.equity, { name: "Profit & loss (accumulated)", balance: bs.retainedEarnings }], bs.totalEquity);

  const s3 = wb.addWorksheet("Trial Balance");
  s3.addRow(["Account", "Type", "Debit ₹", "Credit ₹"]).font = { bold: true };
  tb.forEach((a) => {
    const net = a.debit - a.credit;
    s3.addRow([a.name, a.type, net > 0 ? r(net) : 0, net < 0 ? r(-net) : 0]);
  });
  s3.addRow(["Total", "", r(tb.reduce((s, a) => s + Math.max(0, a.debit - a.credit), 0)), r(tb.reduce((s, a) => s + Math.max(0, a.credit - a.debit), 0))]).font = { bold: true };

  const s4 = wb.addWorksheet("GST Summary");
  s4.addRow(["Draft only — verify with GSTR-1 / GSTR-2B before filing GSTR-3B"]).font = { italic: true };
  s4.addRow(["Month", "Taxable sales ₹", "Output GST ₹", "Taxable purchases ₹", "Input GST (ITC) ₹", "Net payable ₹"]).font = { bold: true };
  gst.months.forEach((m) => s4.addRow([m.month, r(m.taxableSales), r(m.output), r(m.taxablePurchases), r(m.input), r(m.output - m.input)]));
  s4.addRow(["Total", r(gst.taxableSales), r(gst.outputTotal), r(gst.taxablePurchases), r(gst.inputTotal), r(gst.netPayable)]).font = { bold: true };

  const s5 = wb.addWorksheet("Transactions");
  s5.addRow(["Date", "Book", "Account", "Description", "Dr/Cr", "Amount ₹", "Category", "Linked invoice", "TDS ₹", "Reviewed"]).font = { bold: true };
  const invNo = new Map(data.invoices.map((i) => [i.id, i.invoice_no]));
  txns.forEach((t) => s5.addRow([t.txn_date, t.entity, t.account_label, t.description, t.direction, r(t.amount_paise), t.category, t.invoice_id ? invNo.get(t.invoice_id) || "" : "", r(t.tds_paise || 0), t.reviewed ? "Yes" : "No"]));

  const s6 = wb.addWorksheet("Invoices");
  s6.addRow(["Type", "Date", "Number", "Party", "GSTIN", "Taxable ₹", "CGST ₹", "SGST ₹", "IGST ₹", "Total ₹", "Settled ₹", "Due ₹", "ITC"]).font = { bold: true };
  outstanding(
    data.invoices.filter((i) => (!f.from || i.invoice_date >= f.from) && (!f.to || i.invoice_date <= f.to) && (!f.entity || f.entity === "all" || i.entity === f.entity)),
    data.transactions,
  ).forEach(({ invoice: i, settled, due }) =>
    s6.addRow([i.kind, i.invoice_date, i.invoice_no, i.party, i.gstin || "", r(i.taxable_paise), r(i.cgst_paise), r(i.sgst_paise), r(i.igst_paise), r(i.total_paise), r(settled), r(due), i.kind === "purchase" ? i.itc_status : ""]),
  );

  const s7 = wb.addWorksheet("Journal");
  s7.addRow(["Date", "Narration", "Account", "Debit ₹", "Credit ₹"]).font = { bold: true };
  postings
    .filter((p) => (!f.from || p.date >= f.from) && (!f.to || p.date <= f.to) && (!f.entity || f.entity === "all" || p.entity === f.entity))
    .forEach((p) => p.lines.forEach((l, i) => s7.addRow([i ? "" : p.date, i ? "" : p.memo, l.account.replace(/^\w+:/, ""), l.debit_paise ? r(l.debit_paise) : "", l.credit_paise ? r(l.credit_paise) : ""])));

  const s8 = wb.addWorksheet("Bank Books");
  const bankAccounts = tb.filter((x) => x.account.startsWith("asset:Bank · ") || x.account.startsWith("liability:Credit card · "));
  if (!bankAccounts.length) s8.addRow(["No bank or card transactions for this period"]).font = { italic: true };
  for (const a of bankAccounts) {
    const l = accountLedger(postings, a.account, f);
    s8.addRow([a.name]).font = { bold: true };
    s8.addRow(["Opening", "", "", "", r(l.opening)]);
    l.rows.forEach((x) => s8.addRow([x.date, x.memo, x.debit ? r(x.debit) : "", x.credit ? r(x.credit) : "", r(x.balance)]));
    s8.addRow(["Closing", "", "", "", r(l.closing)]).font = { bold: true };
    s8.addRow([]);
  }

  for (const sh of wb.worksheets) {
    // ExcelJS leaves columns null on a sheet with no cells.
    (sh.columns ?? []).forEach((c, i) => (c.width = i === 0 ? 34 : i === 3 && sh.name === "Transactions" ? 50 : 18));
    sh.eachRow((row) => row.eachCell((cell) => typeof cell.value === "number" && (cell.numFmt = "#,##,##0.00")));
  }
  const buf = await wb.xlsx.writeBuffer();
  save(new Blob([new Uint8Array(buf as ArrayBuffer)], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), fname(label + "_CA_pack", "xlsx"));
}

export async function summaryPdf(label: string, data: LedgerData, postings: Posting[], f: Filter) {
  const { PDFDocument, StandardFonts, rgb } = await import("pdf-lib");
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const bold = await doc.embedFont(StandardFonts.HelveticaBold);
  let page = doc.addPage([595, 842]);
  let y = 800;
  const inr = (p: number) => "Rs " + new Intl.NumberFormat("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(p / 100);
  const write = (left: string, right = "", o: { size?: number; strong?: boolean } = {}) => {
    const size = o.size ?? 10;
    if (y < 60) {
      page = doc.addPage([595, 842]);
      y = 800;
    }
    const clean = (s: string) => s.replace(/[^\x20-\x7E]/g, " ");
    page.drawText(clean(left).slice(0, 70), { x: 48, y, size, font: o.strong ? bold : font, color: rgb(0.1, 0.15, 0.3) });
    if (right) page.drawText(clean(right), { x: 547 - (o.strong ? bold : font).widthOfTextAtSize(clean(right), size), y, size, font: o.strong ? bold : font });
    y -= size + 7;
  };
  const pl = profitAndLoss(postings, f);
  const bs = balanceSheet(postings, f);
  const gst = gstSummary(postings, data.invoices, f);
  write("Lekha — Accounts summary", "", { size: 18, strong: true });
  write(label, "", { size: 12 });
  write("Prepared automatically from uploaded documents. Not audited.", "", { size: 8 });
  y -= 10;
  write("PROFIT & LOSS", "", { size: 12, strong: true });
  pl.income.forEach((a) => write(a.name, inr(a.balance)));
  write("Total income", inr(pl.totalIncome), { strong: true });
  pl.expense.forEach((a) => write(a.name, inr(a.balance)));
  write("Total expenses", inr(pl.totalExpense), { strong: true });
  pl.tax.forEach((a) => write(a.name, inr(a.balance)));
  write("Net profit", inr(pl.netProfit), { strong: true });
  y -= 10;
  write("BALANCE SHEET (as on " + (f.to || "today") + ")", "", { size: 12, strong: true });
  bs.assets.forEach((a) => write(a.name, inr(a.balance)));
  write("Total assets", inr(bs.totalAssets), { strong: true });
  bs.liabilities.forEach((a) => write(a.name, inr(a.balance)));
  bs.equity.forEach((a) => write(a.name, inr(a.balance)));
  write("Profit & loss (accumulated)", inr(bs.retainedEarnings));
  write("Total liabilities & capital", inr(bs.totalLiabilities + bs.totalEquity), { strong: true });
  y -= 10;
  write("GST (draft)", "", { size: 12, strong: true });
  write("Output GST on sales", inr(gst.outputTotal));
  write("Input tax credit on purchases", inr(gst.inputTotal));
  write("Net GST payable", inr(gst.netPayable), { strong: true });
  y -= 10;
  write("MONTH-WISE", "", { size: 12, strong: true });
  monthly(postings, f).forEach((m) => write(`${m.month}   income ${inr(m.income)}   expenses ${inr(m.expense)}`, inr(m.income - m.expense), { size: 9 }));
  const bytes = await doc.save();
  save(new Blob([new Uint8Array(bytes)], { type: "application/pdf" }), fname(label + "_summary", "pdf"));
}

export function transactionsCsv(label: string, txns: Transaction[]) {
  const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const lines = [["Date", "Book", "Account", "Description", "Direction", "Amount", "Category", "Reference"].join(",")];
  for (const t of txns) lines.push([t.txn_date, t.entity, t.account_label, t.description, t.direction, (t.amount_paise / 100).toFixed(2), t.category, t.reference || ""].map(esc).join(","));
  save(new Blob(["﻿" + lines.join("\n")], { type: "text/csv" }), fname(label + "_transactions", "csv"));
}

export async function monthZip(month: string, data: LedgerData) {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const d of data.documents.filter((x) => x.month === month)) {
    try {
      zip.file(d.name, await downloadFile(d.storage_path));
    } catch {
      zip.file(d.name + ".MISSING.txt", "Could not download this file.");
    }
  }
  save(await zip.generateAsync({ type: "blob" }), fname(month + "_documents", "zip"));
}

