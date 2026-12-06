import React, { useEffect, useState } from "react";

interface SharedCacheStatus {
  enabled: boolean;
  configured: boolean;
  worker_url: string;
  has_token: boolean;
  circuit_open: boolean;
  read_only: boolean;
}

export const SharedCachePanel: React.FC = () => {
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState<SharedCacheStatus | null>(null);
  const [enabled, setEnabled] = useState(false);
  const [workerUrl, setWorkerUrl] = useState("");
  const [token, setToken] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    fetch("/api/shared-cache/config")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: SharedCacheStatus | null) => {
        if (data) {
          setStatus(data);
          setEnabled(data.enabled);
          setWorkerUrl(data.worker_url || "");
        }
      })
      .catch(() => {});
  }, [open]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedMsg(null);
    try {
      const payload: Record<string, unknown> = {
        enabled,
        worker_url: workerUrl.trim(),
      };
      if (token.trim()) {
        payload.token = token.trim();
      }
      const res = await fetch("/api/shared-cache/config", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (res.ok) {
        const updated = (await res.json()) as SharedCacheStatus;
        setStatus(updated);
        setToken("");
        setSavedMsg("Configuration enregistrée.");
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Paramètres du cache partagé (0 €/mois)"
        className="fixed bottom-20 right-3 sm:bottom-20 sm:right-4 z-40 px-3 py-1.5 rounded-full text-xs font-medium bg-[#181412]/90 border border-white/15 text-stone-200 hover:border-amber/60 hover:text-white shadow-lg backdrop-blur"
      >
        Cache partagé
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm p-4">
          <div className="w-full max-w-md rounded-xl bg-[#161210] border border-white/15 p-5 text-stone-100 shadow-2xl">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-base font-semibold">Cache partagé en ligne (Cercle privé)</h2>
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="text-stone-400 hover:text-white text-sm"
              >
                ✕
              </button>
            </div>

            <p className="text-xs text-stone-400 mb-4">
              Activez le cache partagé Cloudflare R2 pour mutualiser les pochettes WebP et métadonnées entre proches.
              Désactivez-le pour rester 100 % local et hors ligne.
            </p>

            <form onSubmit={handleSave} className="space-y-3 text-xs">
              <label className="flex items-center gap-2.5 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={enabled}
                  onChange={(e) => setEnabled(e.target.checked)}
                  className="rounded border-white/20"
                />
                <span className="font-medium text-stone-100">Participer au cache partagé</span>
              </label>

              <div>
                <label className="block text-stone-400 mb-1">URL du Worker Cloudflare</label>
                <input
                  type="url"
                  placeholder="https://amdatawrap-cache.<sous-domaine>.workers.dev"
                  value={workerUrl}
                  onChange={(e) => setWorkerUrl(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-black/40 border border-white/15 text-stone-100 focus:outline-none focus:border-amber"
                />
              </div>

              <div>
                <label className="block text-stone-400 mb-1">
                  Jeton privé {status?.has_token ? "(déjà configuré — laisser vide pour conserver)" : ""}
                </label>
                <input
                  type="password"
                  placeholder="X-AMDW-Token"
                  value={token}
                  onChange={(e) => setToken(e.target.value)}
                  className="w-full px-3 py-1.5 rounded bg-black/40 border border-white/15 text-stone-100 focus:outline-none focus:border-amber"
                />
              </div>

              {status && (
                <div className="text-[11px] text-stone-400 flex items-center gap-3 pt-1">
                  <span>
                    État :{" "}
                    <strong className={status.circuit_open ? "text-red-400" : "text-emerald-400"}>
                      {status.circuit_open ? "Coupe-circuit actif (fallback local)" : status.enabled ? "Actif" : "Hors ligne / Local"}
                    </strong>
                  </span>
                  {status.read_only && <span className="text-amber">(Lecture seule — quota 9 Go)</span>}
                </div>
              )}

              {savedMsg && <p className="text-emerald-400 text-xs">{savedMsg}</p>}

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setOpen(false)}
                  className="px-3 py-1.5 rounded border border-white/15 text-stone-300 hover:text-white"
                >
                  Fermer
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="px-3.5 py-1.5 rounded bg-amber text-[#1a0f07] font-semibold hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? "Enregistrement..." : "Enregistrer"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
};
