import React, { useEffect, useState } from "react";

interface VersionResponse {
  current_version: string;
  latest_version: string | null;
  update_available: boolean;
  release_url: string;
}

export const UpdateBanner: React.FC = () => {
  const [info, setInfo] = useState<VersionResponse | null>(null);
  const [dismissed, setDismissed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/version")
      .then((r) => (r.ok ? r.json() : null))
      .then((data: VersionResponse | null) => {
        if (!cancelled && data?.update_available) {
          setInfo(data);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, []);

  if (!info || !info.update_available || dismissed) return null;

  return (
    <div
      role="status"
      className="relative z-40 px-4 py-1.5 text-xs flex items-center justify-center gap-3 bg-emerald-950/90 border-b border-emerald-500/30 text-emerald-100"
    >
      <span>
        Nouvelle version <strong>v{info.latest_version}</strong> disponible (actuelle : v{info.current_version}).
      </span>
      <a
        href={info.release_url}
        target="_blank"
        rel="noopener noreferrer"
        className="px-2.5 py-0.5 rounded bg-emerald-400 text-emerald-950 font-semibold hover:opacity-90"
      >
        Télécharger sur GitHub Releases
      </a>
      <button
        type="button"
        onClick={() => setDismissed(true)}
        aria-label="Fermer la notification de mise à jour"
        className="text-emerald-300 hover:text-white px-1"
      >
        ✕
      </button>
    </div>
  );
};
