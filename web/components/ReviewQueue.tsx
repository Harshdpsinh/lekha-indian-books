"use client";
import { useMemo, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { GROUPS, allCategories, type CustomCategory } from "@/lib/categories";
import { applyCategory, reviewGroups } from "@/lib/review";
import { money } from "@/lib/types";

/** Category dropdown with every category grouped, plus "＋ New category…". */
export function CategoryPicker({
  value,
  direction,
  data,
  reload,
  onChange,
  disabled,
  placeholder,
}: {
  value: string;
  direction?: "credit" | "debit";
  data: LedgerData;
  reload: () => Promise<LedgerData | null>;
  onChange: (category: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [group, setGroup] = useState<CustomCategory["group"]>(direction === "credit" ? "Income" : "Expense");
  const cats = allCategories();
  // Show the most likely group first: money in → income, money out → expense.
  const order = direction === "credit" ? ["Income", ...GROUPS.filter((g) => g !== "Income")] : direction === "debit" ? ["Expense", ...GROUPS.filter((g) => g !== "Expense")] : GROUPS;

  async function add() {
    const n = name.trim();
    if (!n) return;
    if (cats.some((c) => c.name.toLowerCase() === n.toLowerCase())) {
      onChange(cats.find((c) => c.name.toLowerCase() === n.toLowerCase())!.name);
      setAdding(false);
      return;
    }
    const list = [...(data.settings.custom_categories || []), { name: n, group }];
    await api.upsert("settings", [{ id: data.settings.id, custom_categories: list }]);
    await reload();
    setAdding(false);
    setName("");
    onChange(n);
  }

  if (adding)
    return (
      <span className="linker">
        <input className="small-input" autoFocus placeholder="New category name" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Enter" && void add()} />
        <select value={group} onChange={(e) => setGroup(e.target.value as CustomCategory["group"])}>
          <option value="Expense">Expense</option>
          <option value="Income">Income</option>
        </select>
        <button className="link" onClick={() => void add()}>
          add
        </button>
        <button className="link" onClick={() => setAdding(false)}>
          cancel
        </button>
      </span>
    );
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => (e.target.value === "__new" ? setAdding(true) : e.target.value && onChange(e.target.value))}
    >
      {placeholder && (
        <option value="" disabled>
          {placeholder}
        </option>
      )}
      {order.map((g) => (
        <optgroup key={g} label={g === "Review" ? "Not decided" : g}>
          {cats
            .filter((c) => c.group === g)
            .map((c) => (
              <option key={c.name} value={c.name}>
                {c.name}
                {c.custom ? " ★" : ""}
              </option>
            ))}
        </optgroup>
      ))}
      <option value="__new">＋ New category…</option>
    </select>
  );
}

/**
 * Uncategorised entries grouped by payee. Pick a category once per payee; it is
 * applied to all of that payee's entries and remembered for future uploads.
 */
export default function ReviewQueue({ data, reload, title = "Needs a category", limit = 25 }: { data: LedgerData; reload: () => Promise<LedgerData | null>; title?: string; limit?: number }) {
  const groups = useMemo(() => reviewGroups(data.transactions), [data.transactions]);
  const [choice, setChoice] = useState<Record<string, string>>({});
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState("");
  const [msg, setMsg] = useState("");
  const total = groups.reduce((s, g) => s + g.items.length, 0);
  if (!total)
    return msg ? (
      <div className="card review done">
        <p className="good">✓ {msg} Every entry now has a category.</p>
      </div>
    ) : null;

  async function save(ids: string[], category: string, key: string, similar: boolean) {
    setBusy(key);
    try {
      const n = await applyCategory(data, ids, category, similar);
      setMsg(`${n} ${n === 1 ? "entry" : "entries"} set to “${category}”.`);
      await reload();
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy("");
  }

  return (
    <div className="card review">
      <div className="row wrap gap">
        <h3 className="grow">
          {title} <span className="badge">{total}</span>
        </h3>
        <span className="small muted">Grouped by payee — one choice sets them all and is remembered for next time.</span>
      </div>
      {msg && <p className="notice">{msg}</p>}
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Payee / description</th>
              <th className="num">Entries</th>
              <th className="num">Amount</th>
              <th>Category</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {groups.slice(0, limit).map((g) => (
              <ReviewRow
                key={g.key}
                g={g}
                data={data}
                reload={reload}
                busy={busy === g.key}
                anyBusy={!!busy}
                choice={choice[g.key] || ""}
                setChoice={(c) => setChoice({ ...choice, [g.key]: c })}
                open={open === g.key}
                toggle={() => setOpen(open === g.key ? null : g.key)}
                save={save}
              />
            ))}
          </tbody>
        </table>
      </div>
      {groups.length > limit && <p className="small muted">Showing {limit} of {groups.length} payees. Set these and the rest will appear.</p>}
    </div>
  );
}

function ReviewRow({
  g,
  data,
  reload,
  busy,
  anyBusy,
  choice,
  setChoice,
  open,
  toggle,
  save,
}: {
  g: ReturnType<typeof reviewGroups>[number];
  data: LedgerData;
  reload: () => Promise<LedgerData | null>;
  busy: boolean;
  anyBusy: boolean;
  choice: string;
  setChoice: (c: string) => void;
  open: boolean;
  toggle: () => void;
  save: (ids: string[], category: string, key: string, similar: boolean) => Promise<void>;
}) {
  const dates = g.items.map((t) => t.txn_date).sort();
  return (
    <>
      <tr className="flag">
        <td className="desc">
          <b>{g.label}</b> <span className={"tag " + (g.direction === "credit" ? "tag-in" : "tag-out")}>{g.direction === "credit" ? "money in" : "money out"}</span>
          <div className="small muted">
            {g.items[0].description}
            {g.items.length > 1 ? ` · ${dates[0]} → ${dates[dates.length - 1]}` : ` · ${dates[0]} · ${g.items[0].account_label}`}
          </div>
          {g.items.length > 1 && (
            <button className="link small" onClick={toggle}>
              {open ? "hide entries" : `show ${g.items.length} entries`}
            </button>
          )}
        </td>
        <td className="num">{g.items.length}</td>
        <td className={"num " + (g.direction === "credit" ? "in" : "out")}>{money(g.total)}</td>
        <td>
          <CategoryPicker value={choice} placeholder="Choose category…" direction={g.direction} data={data} reload={reload} onChange={setChoice} disabled={anyBusy} />
        </td>
        <td>
          <button className="btn" disabled={!choice || anyBusy} onClick={() => void save(g.items.map((t) => t.id), choice, g.key, true)}>
            {busy ? "Saving…" : g.items.length > 1 ? `Set all ${g.items.length}` : "Set"}
          </button>
        </td>
      </tr>
      {open &&
        g.items.map((t) => (
          <tr key={t.id} className="sub">
            <td className="desc small">
              {t.txn_date} · {t.description} <span className="muted">· {t.account_label}</span>
            </td>
            <td />
            <td className="num small">{money(t.amount_paise)}</td>
            <td colSpan={2}>
              <CategoryPicker value="" placeholder="Set just this one…" direction={t.direction} data={data} reload={reload} disabled={anyBusy} onChange={(c) => void save([t.id], c, g.key, false)} />
            </td>
          </tr>
        ))}
    </>
  );
}
