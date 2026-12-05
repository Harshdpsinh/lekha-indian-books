# Lekha — books & accounts from your statements

Upload your bank statements, credit-card bills and invoices once a month. Lekha reads them, files every entry, keeps double-entry books and gives you a dashboard with Profit & Loss, Balance Sheet, GST and a CA pack.

There are two ways to run it:

| | Website (recommended) | Desktop app |
|---|---|---|
| Folder | `web/` (Next.js) | `app/` + `lekha/` (Python + Streamlit) |
| Runs on | Vercel: open it from phone or laptop | Your own computer |
| Data | Private Vercel Blob storage | `~/.lekha/books.sqlite` |
| Sign-in | Vercel Deployment Protection (no login page in the app) | None (local only) |

See [ROADMAP.md](ROADMAP.md) for the step-by-step plan and the next features, and [REPO_REVIEW.md](REPO_REVIEW.md) for the review this work is based on.

---

## Website (`web/`)

### What it does
1. **Upload**: pick the month and year, then drop PDFs (or CSV/XLSX exports). For each file Lekha:
   - unlocks password-protected PDFs, trying your saved passwords (encrypted) first;
   - detects the document type (bank statement, credit-card bill or invoice), the account (bank + last 4 digits) and the book (business or personal);
   - reads the transactions or invoice details, categorises them, and skips any file or row it already has;
   - checks that opening balance + movements = closing balance;
   - links bank receipts and payments to invoices, including TDS deducted by the payer.
2. **Dashboard**:
   - KPIs: income, expenses, profit, draft GST payable, receivables, payables, bank balances, items to review.
   - Charts: monthly income vs expenses, spend by category, top payees, ageing.
   - Transactions: search, recategorise (Lekha learns from your changes) and link entries to invoices.
   - Invoices & GST: output tax, input tax credit (ITC), net payable, ITC review and month-wise GST.
   - Accounts: P&L, Balance Sheet, Trial Balance, ledgers and manual journals (reversal only, no edits).
   - Exports: CA pack (Excel), summary PDF, CSV, and a month ZIP of the original documents.

### Deploy on Vercel
1. Import this repo in Vercel with **Root Directory = `web`**.
2. Storage → create a **Blob** store and connect it to the project. This adds `BLOB_READ_WRITE_TOKEN`.
3. Settings → Environment Variables → add `LEKHA_VAULT_KEY`, a long random value (`openssl rand -base64 32`). Without it, PDF passwords are never saved.
4. Settings → **Deployment Protection** → Vercel Authentication **On** (All Deployments). This is your sign-in; the app has no login page.
5. If your domain is not `lekha-online.vercel.app`, set `LEKHA_ALLOWED_HOSTS` to your domain(s), comma-separated.
6. Open the site → ⚙ Settings → enter your business name and GSTIN.

### Run locally
```bash
cd web
npm install
npm run dev        # http://localhost:3000; data is saved in web/.data/
npm test           # parser + accounting tests
```

---

## Desktop app (Python)

### Windows
1. Install [Python 3.10+](https://www.python.org/downloads/) and tick **Add python.exe to PATH**.
2. Double-click `START-HERE.bat`.

### macOS / Linux
```bash
./run_app.sh
```

PDF passwords are stored only in the encrypted vault: unlock or create it in the sidebar. Old plaintext password files are moved into the vault automatically and then deleted.

Run the tests with:
```bash
python -m unittest discover -s tests -v
```

---

**Important:** figures are prepared automatically. GST figures are a draft until you match them against GSTR-2B. Review everything with your CA before you file.
