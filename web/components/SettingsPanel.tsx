"use client";
import { useEffect, useState } from "react";
import type { LedgerData } from "@/lib/api";
import * as api from "@/lib/api";
import { GSTIN_RE } from "@/lib/auto-invoice";
import { monthLabel } from "@/lib/types";
import { GROUPS, allCategories, categoryAccount } from "@/lib/categories";
import { accountName } from "@/lib/accounting";

export default function SettingsPanel({ data, reload, onClose }: { data: LedgerData; reload: () => Promise<LedgerData | null>; onClose: () => void }) {
  const [s, setS] = useState(data.settings);
  const [vault, setVault] = useState<{ enabled?: boolean; count?: number }>({});
  const [closeMonth, setCloseMonth] = useState(new Date(Date.now() - 31 * 86400000).toISOString().slice(0, 7));
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api
      .vault("list")
      .then((r) => setVault({ enabled: r.enabled, count: r.passwords?.length || 0 }))
      .catch(() => setVault({ enabled: false }));
  }, []);

  /** Saves only the given fields; the server merges them into the stored settings. */
  async function save(patch: Partial<typeof s>) {
    if (patch.gstin !== undefined) {
      const g = patch.gstin.trim().toUpperCase();
      if (g && !new RegExp(`^${GSTIN_RE.source}$`).test(g)) return setMsg("That GSTIN does not look valid (15 characters, e.g. 24ABCDE1234F1Z5).");
      patch = { ...patch, gstin: g };
    }
    setBusy(true);
    try {
      await api.upsert("settings", [{ id: s.id, ...patch }]);
      const fresh = await reload();
      if (fresh) setS({ ...fresh.settings, business_name: patch.business_name ?? s.business_name, gstin: patch.gstin ?? s.gstin });
      setMsg("Saved.");
    } catch (e) {
      setMsg((e as Error).message);
    }
    setBusy(false);
  }
  const closed = s.closed_months || [];

  return (
    <div className="modal" role="dialog" aria-modal="true" onClick={onClose}>
      <div className="modal-body card" onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <h2 className="grow">Settings</h2>
          <button className="icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <h4>Your business</h4>
        <p className="small muted">Used to tell sales from purchases and business from personal documents.</p>
        <div className="grid2">
          <label>
            Business name (as on your invoices)
            <input value={s.business_name} onChange={(e) => setS({ ...s, business_name: e.target.value })} />
          </label>
          <label>
            Your GSTIN
            <input value={s.gstin} onChange={(e) => setS({ ...s, gstin: e.target.value })} placeholder="24ABCDE1234F1Z5" />
          </label>
        </div>
        <button className="btn" disabled={busy} onClick={() => void save({ business_name: s.business_name, gstin: s.gstin })}>
          Save
        </button>

        <h4>Close a month</h4>
        <p className="small muted">After you hand a month to your CA, close it so nothing in it can be changed by accident.</p>
        <div className="row gap wrap">
          <input type="month" value={closeMonth} onChange={(e) => setCloseMonth(e.target.value)} />
          <button
            className="btn ghost"
            disabled={busy || !closeMonth || closed.includes(closeMonth)}
            onClick={() => {
              void save({ closed_months: [...closed, closeMonth].sort() });
            }}
          >
            Close month
          </button>
        </div>
        <div className="row gap wrap">
          {closed.map((m) => (
            <span key={m} className="chip has">
              {monthLabel(m)}{" "}
              <button
                className="link"
                onClick={() => {
                  if (!confirm(`Reopen ${monthLabel(m)}?`)) return;
                  void save({ closed_months: closed.filter((x) => x !== m) });
                }}
              >
                reopen
              </button>
            </span>
          ))}
        </div>

        <h4>Saved PDF passwords</h4>
        {vault.enabled === false ? (
          <p className="small notice warn">Password saving is off. In Vercel → Settings → Environment Variables add LEKHA_VAULT_KEY (a long random value) and redeploy.</p>
        ) : (
          <div className="row gap">
            <span className="small">{vault.count ?? "…"} passwords saved, encrypted (AES-256-GCM).</span>
            <button
              className="btn ghost"
              disabled={!vault.count}
              onClick={async () => {
                if (!confirm("Forget all saved PDF passwords?")) return;
                await api.vault("clear");
                setVault({ ...vault, count: 0 });
              }}
            >
              Forget all
            </button>
          </div>
        )}

        <h4>Categories</h4>
        <p className="small muted">Every category posts to one account in your books. ★ = your own. Add new ones from any category dropdown (“＋ New category…”).</p>
        {GROUPS.map((g) => (
          <div key={g}>
            <b className="small">{g === "Review" ? "Not decided" : g}</b>
            <div className="cat-list">
              {allCategories()
                .filter((c) => c.group === g)
                .map((c) => {
                  const used = data.transactions.filter((t) => t.category === c.name).length;
                  return (
                    <div key={c.name}>
                      {c.name}
                      {c.custom ? " ★" : ""} <span className="muted small">→ {accountName(categoryAccount(c.name))}{used ? ` · ${used}` : ""}</span>
                      {c.custom && !used ? (
                        <button
                          className="link small"
                          onClick={() => {
                            void save({ custom_categories: (data.settings.custom_categories || []).filter((x) => x.name !== c.name) });
                          }}
                        >
                          {" "}remove
                        </button>
                      ) : null}
                    </div>
                  );
                })}
            </div>
          </div>
        ))}

        <h4>Learned categories</h4>
        <p className="small muted">{Object.keys(s.learned || {}).length} rules learned from your changes.</p>
        {Object.keys(s.learned || {}).length > 0 && (
          <button
            className="btn ghost"
            onClick={() => {
              if (!confirm("Forget learned category rules?")) return;
              void save({ learned: {} });
            }}
          >
            Reset learned rules
          </button>
        )}
        {msg && <p className="notice">{msg}</p>}
      </div>
    </div>
  );
}
