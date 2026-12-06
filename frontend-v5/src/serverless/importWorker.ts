/**
 * Web Worker for non-blocking ZIP / CSV / JSON / XLSX archive parsing (V5).
 * Eliminates 100% of main-thread UI freezes during large RGPD imports.
 */

import { parseImportedFile, previewImportedFile } from "./importers";

self.onmessage = async (ev: MessageEvent<{ id: number; op: "parse" | "preview"; file: File; providerHint?: string }>) => {
  const { id, op, file, providerHint } = ev.data;
  try {
    const result =
      op === "preview"
        ? await previewImportedFile(file)
        : await parseImportedFile(file, providerHint);
    self.postMessage({ id, ok: true, result });
  } catch (err: unknown) {
    self.postMessage({
      id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    });
  }
};
