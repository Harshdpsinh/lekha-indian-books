// Category → ledger account mapping. Every category posts to exactly one account.
export type AccountType = "asset" | "liability" | "equity" | "income" | "expense";
export type CatGroup = "Income" | "Expense" | "Transfer" | "Balance sheet" | "Review";
export type Cat = { name: string; type: AccountType; account?: string; group: CatGroup; custom?: boolean };
export type CustomCategory = { name: string; group: "Income" | "Expense" };

export const CATEGORY_DEFS: Cat[] = [
  { name: "Sales", type: "income", group: "Income" },
  { name: "Commission income", type: "income", group: "Income" },
  { name: "Interest income", type: "income", group: "Income" },
  { name: "Dividend", type: "income", group: "Income" },
  { name: "Salary", type: "income", group: "Income" },
  { name: "Refund", type: "income", account: "Refunds & cashback", group: "Income" },
  { name: "Other income", type: "income", group: "Income" },

  { name: "Purchases", type: "expense", group: "Expense" },
  { name: "Office expenses", type: "expense", group: "Expense" },
  { name: "Software & subscriptions", type: "expense", group: "Expense" },
  { name: "Telecom & internet", type: "expense", group: "Expense" },
  { name: "Utilities", type: "expense", group: "Expense" },
  { name: "Rent", type: "expense", group: "Expense" },
  { name: "Salaries & wages", type: "expense", group: "Expense" },
  { name: "Professional fees", type: "expense", group: "Expense" },
  { name: "Travel", type: "expense", group: "Expense" },
  { name: "Fuel", type: "expense", group: "Expense" },
  { name: "Groceries", type: "expense", group: "Expense" },
  { name: "Dining", type: "expense", group: "Expense" },
  { name: "Shopping", type: "expense", group: "Expense" },
  { name: "Insurance", type: "expense", group: "Expense" },
  { name: "Healthcare", type: "expense", group: "Expense" },
  { name: "Education", type: "expense", group: "Expense" },
  { name: "Bank charges", type: "expense", group: "Expense" },
  { name: "Interest paid", type: "expense", group: "Expense" },
  { name: "Income tax", type: "expense", group: "Expense" },
  { name: "Other expense", type: "expense", group: "Expense" },

  { name: "GST payment", type: "liability", account: "GST payable", group: "Balance sheet" },
  { name: "GST reimbursement", type: "liability", account: "GST collected (unmatched)", group: "Balance sheet" },
  { name: "Investment", type: "asset", account: "Investments", group: "Balance sheet" },
  { name: "Loan taken / repaid", type: "liability", account: "Loans", group: "Balance sheet" },
  { name: "Owner capital / drawings", type: "equity", account: "Owner capital & drawings", group: "Balance sheet" },

  { name: "Internal transfer", type: "asset", account: "Transfers in transit", group: "Transfer" },
  { name: "Card settlement", type: "asset", account: "Transfers in transit", group: "Transfer" },

  { name: "Uncategorised", type: "asset", account: "Suspense (to review)", group: "Review" },
];

export const CATEGORIES = CATEGORY_DEFS.map((c) => c.name);
export const GROUPS: CatGroup[] = ["Income", "Expense", "Balance sheet", "Transfer", "Review"];

// Built-in categories plus the owner's own (Settings → Categories).
let custom: Cat[] = [];
let byName = new Map(CATEGORY_DEFS.map((c) => [c.name.toLowerCase(), c]));

export function setCustomCategories(list: CustomCategory[] | undefined) {
  custom = (list || [])
    .filter((c) => c && c.name && !CATEGORY_DEFS.some((d) => d.name.toLowerCase() === c.name.trim().toLowerCase()))
    .map((c) => ({ name: c.name.trim(), type: c.group === "Income" ? "income" : "expense", group: c.group, custom: true }) as Cat);
  byName = new Map([...CATEGORY_DEFS, ...custom].map((c) => [c.name.toLowerCase(), c]));
}

/** Every category the owner can pick, built-in first then custom, in display order. */
export function allCategories(): Cat[] {
  const order = (c: Cat) => GROUPS.indexOf(c.group);
  return [...CATEGORY_DEFS, ...custom].sort((a, b) => order(a) - order(b) || Number(!!a.custom) - Number(!!b.custom));
}

// Older data used a few other names; map them so nothing is lost.
const ALIASES: Record<string, string> = {
  "taxes & gst": "GST payment",
  "loan principal": "Loan taken / repaid",
  utilities: "Utilities",
  telecom: "Telecom & internet",
  software: "Software & subscriptions",
  food: "Dining",
  personal: "Other expense",
  revenue: "Sales",
  tax: "Income tax",
  "capital gains": "Other income",
};

export function categoryDef(name: string | null | undefined): Cat {
  const key = String(name || "Uncategorised").toLowerCase();
  return byName.get(key) || byName.get((ALIASES[key] || "").toLowerCase()) || byName.get("uncategorised")!;
}
/** Ledger account id for a category, e.g. "expense:Rent". */
export function categoryAccount(name: string | null | undefined): string {
  const c = categoryDef(name);
  return `${c.type}:${c.account || c.name}`;
}
export const isTransfer = (name: string) => categoryDef(name).group === "Transfer";

const rules: { pattern: RegExp; category: string; dir?: "credit" | "debit" }[] = [
  { pattern: /SELF TRANSFER|OWN A\/?C|TRANSFER TO OWN|\bSELF\b/i, category: "Internal transfer" },
  { pattern: /CREDIT CARD PAYMENT|CC PAYMENT|CARD SETTLEMENT|AUTOPAY.*CARD|BBPS.*CARD|PAYMENT RECEIVED.*THANK|THANK YOU FOR (THE )?PAYMENT|PAYMENT - THANK/i, category: "Card settlement" },
  { pattern: /GST PAYMENT|GST CHALLAN|\bGSTN\b|CBIC|CPIN/i, category: "GST payment" },
  { pattern: /INCOME TAX|ADVANCE TAX|SELF ASSESSMENT TAX|CHALLAN 280|ITNS 280/i, category: "Income tax" },
  { pattern: /\bTDS\b.*(REFUND)|IT REFUND|CMP REFUND|REFUND|REVERSAL|CASHBACK/i, category: "Refund", dir: "credit" },
  { pattern: /DIVIDEND|\bDIV\b/i, category: "Dividend", dir: "credit" },
  { pattern: /INT\.?\s*PD|INTEREST CREDIT|SAVINGS INTEREST|FD INTEREST|\bINT CR\b|INTEREST PAID TILL/i, category: "Interest income", dir: "credit" },
  { pattern: /SALARY|PAYROLL/i, category: "Salary", dir: "credit" },
  { pattern: /BROKERAGE|COMMISSION|\bAMC\b|MUTUAL FUND.*(COMM|BROK)|INSURANCE.*COMM/i, category: "Commission income", dir: "credit" },
  { pattern: /SIP|MUTUAL FUND|NACH.*(AMC|MF)|MF PURCHASE|ZERODHA|GROWW|\bPPF\b|\bNPS\b|FIXED DEPOSIT|\bFD\b BOOK/i, category: "Investment", dir: "debit" },
  { pattern: /EMI|LOAN/i, category: "Loan taken / repaid" },
  { pattern: /SWIGGY|ZOMATO|RESTAURANT|CAFE|DOMINOS|PIZZA|STARBUCKS|MCDONALD/i, category: "Dining" },
  { pattern: /PETROL|DIESEL|FUEL|HPCL|IOCL|BPCL|INDIAN OIL|SHELL/i, category: "Fuel" },
  { pattern: /AIRTEL|JIO|VODAFONE|\bVI\b|BSNL|BROADBAND|ACT FIBERNET|HATHWAY/i, category: "Telecom & internet" },
  { pattern: /ELECTRICITY|POWER BILL|BESCOM|MSEDCL|TORRENT POWER|PGVCL|UGVCL|DGVCL|MGVCL|WATER BILL|GAS BILL|ADANI GAS/i, category: "Utilities" },
  { pattern: /GOOGLE|MICROSOFT|ADOBE|GITHUB|ZOHO|TALLY|AWS|NETFLIX|HOTSTAR|SPOTIFY|YOUTUBE|APPLE\.COM/i, category: "Software & subscriptions" },
  { pattern: /UBER|OLA|RAPIDO|IRCTC|AIRLINE|INDIGO|AIR INDIA|VISTARA|FLIGHT|HOTEL|MAKEMYTRIP|GOIBIBO|FASTAG/i, category: "Travel" },
  { pattern: /GROCERY|DMART|BIGBASKET|ZEPTO|BLINKIT|INSTAMART|RELIANCE FRESH|MORE RETAIL/i, category: "Groceries" },
  { pattern: /AMAZON|FLIPKART|MYNTRA|AJIO|NYKAA|MEESHO|CROMA|RELIANCE DIGITAL/i, category: "Shopping" },
  { pattern: /INSURANCE PREMIUM|LIC |LIC$|PREMIUM|POLICY/i, category: "Insurance" },
  { pattern: /HOSPITAL|PHARMACY|APOLLO|MEDPLUS|CLINIC|DIAGNOSTIC|1MG|PHARMEASY/i, category: "Healthcare" },
  { pattern: /SCHOOL|COLLEGE|UNIVERSITY|TUITION|COURSE|UDEMY|COURSERA/i, category: "Education" },
  { pattern: /RENT\b/i, category: "Rent" },
  { pattern: /CA FEES|AUDIT FEE|LEGAL|ADVOCATE|CONSULT/i, category: "Professional fees" },
  { pattern: /BANK CHARGE|SMS CHARGE|ANNUAL FEE|SERVICE CHARGE|\bCHRG|CHARGES|GST ON CHARGES|LATE FEE|FINANCE CHARGE/i, category: "Bank charges", dir: "debit" },
];

export function suggestCategory(row: { description: string; direction: "credit" | "debit" }): string {
  for (const rule of rules) {
    if (rule.dir && rule.dir !== row.direction) continue;
    if (rule.pattern.test(row.description)) return rule.category;
  }
  return "Uncategorised";
}

/** Rule learned from the owner's own recategorisations: first meaningful word of the description. */
export function learnKey(description: string): string {
  const stop = new Set(["UPI", "NEFT", "IMPS", "RTGS", "POS", "ECOM", "ACH", "NACH", "TO", "FROM", "BY", "TRANSFER", "PAYMENT", "THE", "MB", "IB", "INB", "BIL", "ONL", "DR", "CR"]);
  const words = description
    .toUpperCase()
    .replace(/[^A-Z ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 4 && !stop.has(w));
  return words[0] || "";
}

export function learnedCategory(description: string, learned: Record<string, string>): string | null {
  const key = learnKey(description);
  return key && learned[key] ? learned[key] : null;
}
