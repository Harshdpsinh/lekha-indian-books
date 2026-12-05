"use client";
import { useCallback, useEffect, useState } from "react";
import * as api from "@/lib/api";
import type { LedgerData } from "@/lib/api";
import UploadSection from "@/components/UploadSection";
import Dashboard from "@/components/Dashboard";
import SettingsPanel from "@/components/SettingsPanel";

type Section = "upload" | "dashboard";

export default function Home() {
  const [section, setSection] = useState<Section>("dashboard");
  const [data, setData] = useState<LedgerData | null>(null);
  const [error, setError] = useState("");
  const [settings, setSettings] = useState(false);
  const [mode, setMode] = useState("");

  const reload = useCallback(async () => {
    try {
      const d = await api.loadAll();
      setData(d);
      setError("");
      return d;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, []);

  useEffect(() => {
    api
      .session()
      .then((s) => {
        setMode(s.mode);
        if (!s.authorized) {
          setError(s.mode === "unconfigured" ? "Storage is not set up yet: add Vercel Blob storage to this project and redeploy." : "This address is not allowed. Open the site on its main address.");
          return;
        }
        return reload().then((d) => {
          if (d && !d.transactions.length && !d.invoices.length) setSection("upload");
        });
      })
      .catch((e) => setError(String(e.message || e)));
  }, [reload]);

  return (
    <main>
      <header className="top">
        <div className="brand">
          <span className="logo">ले</span>
          <div>
            <b>Lekha</b>
            <small>{data?.settings.business_name || "Books & accounts"}</small>
          </div>
        </div>
        <nav className="main-nav">
          <button className={section === "upload" ? "active" : ""} onClick={() => setSection("upload")}>
            ⬆ Upload
          </button>
          <button className={section === "dashboard" ? "active" : ""} onClick={() => setSection("dashboard")}>
            ▦ Dashboard
          </button>
        </nav>
        <button className="icon gear" title="Settings" onClick={() => setSettings(true)} disabled={!data}>
          ⚙
        </button>
      </header>
      {mode === "local" && <div className="local-banner">Running locally — data is saved in web/.data on this computer.</div>}
      <div className="container">
        {error && <p className="notice error">{error}</p>}
        {!data && !error && <p className="muted center pad">Loading your books…</p>}
        {data && section === "upload" && <UploadSection data={data} reload={reload} />}
        {data && section === "dashboard" && <Dashboard data={data} reload={reload} />}
      </div>
      {data && settings && <SettingsPanel data={data} reload={reload} onClose={() => setSettings(false)} />}
    </main>
  );
}
