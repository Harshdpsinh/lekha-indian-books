# Lekha online — step-by-step map

Goal: a simple website on Vercel with **two sections**:

1. **Upload**: pick a month and year, drop PDFs (bank statements, credit-card bills, GST/commission invoices, sales/purchase invoices). The site works out the rest.
2. **Dashboard**: one page with the figures, charts and accounting reports.

There is no login page. Access is protected by Vercel Deployment Protection (Vercel account sign-in, outside the app).

---

## Step 1: Storage and security (server)
- [x] Keep Vercel Blob as the private store (works with the existing data on `lekha-online.vercel.app`).
- [x] Allowed host comes from `LEKHA_ALLOWED_HOSTS` (default `lekha-online.vercel.app`), not hard-coded.
- [x] Local development uses a file store in `web/.data/`, so `npm run dev` works without Vercel.
- [x] Password vault: AES-256-GCM with a required `LEKHA_VAULT_KEY`. If the key is missing, no password is saved (fails closed). Passwords saved under the old key are read once and re-encrypted with the new key.
- [x] Ledger API: upsert returns the stored ids (fix L15). Adds a `settings` table and a `journals` table.
- [x] File upload: orphaned chunks are cleaned up when an upload fails, and a retry gets a fresh path (fix L17).
- [x] Unused Supabase code, SQL and dependency removed.

## Step 2: Upload pipeline (browser)
- [x] Month + year selector; every document is filed under that period.
- [x] Auto-detects the document type: bank / credit card / invoice. It can be overridden.
- [x] Detects the account (bank + last 4 digits). Falls back to the bank name or file name, so nothing is dropped just because no account was found.
- [x] Detects the book (business / personal) from your saved business name and GSTIN in Settings.
- [x] Password-protected PDFs: tries your saved passwords, then the one you type, and can remember it (encrypted).
- [x] Duplicate-safe: the same file is skipped by its SHA-256 hash. Identical same-day transactions are kept, using an occurrence index (fix B2).
- [x] Signed-amount CSV/XLSX columns are read correctly (fix L14).
- [x] Invoice reader handles common Indian invoice layouts (Invoice No/Date, GSTIN, Taxable, CGST/SGST/IGST, Total), and checks that taxable + tax = total.
- [x] Statement opening and closing balances are captured where printed; the balance check is shown per document.
- [x] Deleting a document removes its transactions and invoices.

## Step 3: Accounting engine (double entry, automatic)
- [x] Chart of accounts generated automatically: banks, cards, receivables, payables, GST input/output, TDS, suspense, income and expense heads.
- [x] Every transaction and invoice is posted as a balanced journal entry in integer paise.
  - Bank debit → Dr expense, Cr bank. Bank credit → Dr bank, Cr income.
  - Card purchase → Dr expense, Cr card liability. Card payment → Dr card, Cr transfer clearing.
  - Sale invoice → Dr receivable; Cr sales and Cr GST output.
  - Purchase invoice → Dr expense and Dr GST input (ITC); Cr payable.
  - Bank receipt or payment linked to an invoice → settles the receivable or payable, so income is not counted twice.
  - Transfers and card settlements → clearing account (not income or expense).
  - Uncategorised → Suspense (shown as a review item).
- [x] Manual journal entries (adjustments) can be added, but never edited; reversal only.
- [x] Reports: Trial Balance, Profit & Loss, Balance Sheet, General Ledger per account, GST summary (output − ITC), Receivables/Payables ageing, monthly cash flow.

## Step 4: Dashboard
- [x] Filters: financial year (Apr–Mar) or a month, and book (All / Business / Personal).
- [x] KPI cards: income, expenses, net profit, GST payable (draft), receivables, items to review.
- [x] Charts: monthly income vs expense, expense by category, top payees.
- [x] Tabs: Overview · Transactions (search, recategorise, link to invoice) · Invoices · Accounting (P&L, Balance Sheet, Trial Balance, Ledger, Journals) · GST · Documents.
- [x] Exports: CA pack Excel (all reports), annual PDF, CSV.

## Step 5: Fixes from REPO_REVIEW.md in the desktop Python app
- [x] B1–B3 fingerprints and invoice dates; S1–S3 vault; L1 connection leaks; L3, L5–L9, L11–L13; M1–M3.
- [x] CI runs all Python tests plus web lint, tests and build.

## Step 6: Deploy (you)
1. In Vercel → Project → Settings → **Deployment Protection**: keep **Vercel Authentication = All Deployments** ON. This replaces a login page.
2. Settings → Environment Variables: add `LEKHA_VAULT_KEY`, a long random string (run `openssl rand -base64 32`). `BLOB_READ_WRITE_TOKEN` is already there from Blob storage.
3. Optional: `LEKHA_ALLOWED_HOSTS` if you use a custom domain.
4. Merge the branch. Vercel redeploys automatically.
5. Open the site → **Settings** (gear) → enter your business name and GSTIN once.

---

## More features worth adding next
| Feature | Why |
|---|---|
| OCR for scanned PDFs (Tesseract.js in browser) | Some bank statements and invoices are images |
| GSTR-2B JSON/Excel import with auto ITC matching | Confirms ITC before filing GSTR-3B |
| Bank-specific parsers with saved column templates ("teach once") | Higher accuracy per bank |
| Email-in: forward statements to an address and they appear in Upload | No manual download |
| Recurring-expense and subscription detector | Spots unwanted renewals |
| Budget per category with month alerts | Spend control |
| TDS 26AS / AIS import and reconciliation | Matches TDS credits to commission received |
| Advance-tax estimator per quarter (15 Jun / 15 Sep / 15 Dec / 15 Mar) | Avoids 234B/234C interest |
| Tally XML export | Hand-off to CA software |
| Monthly encrypted backup ZIP to Google Drive | Disaster recovery |
| Multi-GSTIN / multi-business books | If you add another firm |
