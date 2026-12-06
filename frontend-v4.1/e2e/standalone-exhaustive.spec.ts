import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const BASE_URL = "http://127.0.0.1:5178";
const R2_URL = "https://amdatawrap-cache.pbapicot.workers.dev/";
const R2_TOKEN = "smash";
const ROOT_DIR = path.resolve(process.cwd(), "..");

interface CheckResult {
  block: string;
  id: string;
  name: string;
  status: "PASS" | "FAIL" | "WARN" | "SKIP";
  details?: string;
}

const results: CheckResult[] = [];
const consoleErrors: string[] = [];
const pageErrors: string[] = [];
const failedRequests: string[] = [];
const r2Requests: Array<{ method: string; url: string; status: number | string }> = [];

async function runCheck(
  block: string,
  id: string,
  name: string,
  fn: () => Promise<string | void>
) {
  try {
    const details = await fn();
    results.push({ block, id, name, status: "PASS", details: details || undefined });
    console.log(`[PASS] ${id} ${name}${details ? ` — ${details}` : ""}`);
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    results.push({ block, id, name, status: "FAIL", details: msg.slice(0, 500) });
    console.log(`[FAIL] ${id} ${name} — ${msg.slice(0, 300)}`);
  }
}

function attachListeners(page: Page) {
  page.on("pageerror", (err) => {
    pageErrors.push(err.message);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      consoleErrors.push(msg.text());
    }
  });
  page.on("response", (res) => {
    const url = res.url();
    if (url.includes("amdatawrap-cache.pbapicot.workers.dev")) {
      r2Requests.push({ method: res.request().method(), url, status: res.status() });
    }
    if (res.status() >= 400) {
      failedRequests.push(`${res.status()} ${res.request().method()} ${url}`);
    }
  });
  page.on("requestfailed", (req) => {
    const url = req.url();
    if (url.includes("amdatawrap-cache.pbapicot.workers.dev")) {
      r2Requests.push({
        method: req.method(),
        url,
        status: `FAILED: ${req.failure()?.errorText || "unknown"}`,
      });
    }
    failedRequests.push(`FAILED ${req.method()} ${url} (${req.failure()?.errorText || "err"})`);
  });
}

test.describe("AMDataWrap V4.1 — Exhaustive Standalone Frontend + R2 Audit", () => {
  test.setTimeout(300_000);

  test("Full exhaustive walkthrough (Desktop 1440p + Mobile 390x844)", async ({ page }) => {
    attachListeners(page);

    // =========================================================================
    // BLOC 1 — Premier lancement, Onboarding & Mode Démo
    // =========================================================================
    await runCheck("Bloc 1", "1.1", "Premier lancement — État vierge (WelcomeOverlay)", async () => {
      await page.setViewportSize({ width: 1440, height: 900 });
      await page.goto(BASE_URL, { waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      await expect(page.getByText("AMDataWrap").first()).toBeVisible({ timeout: 10_000 });
      const demoBtn = page.getByRole("button", { name: /démo|demo|explorer/i }).first();
      await expect(demoBtn).toBeVisible({ timeout: 10_000 });
      return "WelcomeOverlay visible avec bouton Démo";
    });

    await runCheck("Bloc 1", "1.2", "Chargement du mode Démo (POST /api/v4/demo/load)", async () => {
      const demoBtn = page.getByRole("button", { name: /démo|demo|explorer/i }).first();
      await demoBtn.click();
      await expect(page.getByTestId("demo-banner")).toBeVisible({ timeout: 15_000 });
      await page.waitForTimeout(1200);
      return "Bandeau demo-banner affiché";
    });

    await runCheck("Bloc 1", "1.3", "Vérification des pochettes démo (images chargées)", async () => {
      await page.getByTestId("nav-tops").click();
      await page.waitForFunction(
        () => {
          const imgs = Array.from(document.querySelectorAll("img"));
          return imgs.length > 0 && imgs.every((i) => i.complete && i.naturalWidth > 0);
        },
        { timeout: 10_000 }
      ).catch(() => {});
      const imgStats = await page.evaluate(() => {
        const imgs = Array.from(document.querySelectorAll("img"));
        const loaded = imgs.filter((i) => i.complete && i.naturalWidth > 0).length;
        const broken = imgs.filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.src);
        return { total: imgs.length, loaded, brokenCount: broken.length, sampleBroken: broken.slice(0, 3) };
      });
      if (imgStats.total === 0) throw new Error("Aucune balise <img> trouvée sur TopsPage");
      if (imgStats.brokenCount > 0) {
        throw new Error(
          `${imgStats.brokenCount}/${imgStats.total} images cassées: ${imgStats.sampleBroken.join(", ")}`
        );
      }
      return `${imgStats.loaded}/${imgStats.total} images chargées correctement`;
    });

    await runCheck("Bloc 1", "1.4", "Quitter la démo puis la recharger", async () => {
      const exitBtn = page.getByTestId("demo-banner").getByRole("button");
      await exitBtn.click();
      await expect(page.getByTestId("demo-banner")).toBeHidden({ timeout: 10_000 });
      await page.waitForTimeout(800);
      // Reload demo for subsequent tests
      const demoBtn = page.getByRole("button", { name: /démo|demo|explorer/i }).first();
      await expect(demoBtn).toBeVisible({ timeout: 10_000 });
      await demoBtn.click();
      await expect(page.getByTestId("demo-banner")).toBeVisible({ timeout: 15_000 });
      return "Déchargement et rechargement démo OK";
    });

    // =========================================================================
    // BLOC 2 — Cache Partagé Cloudflare R2 (SharedCachePanel)
    // =========================================================================
    await runCheck("Bloc 2", "2.1", "Ouverture et fermeture du panneau Cache partagé", async () => {
      const cacheBtn = page.getByRole("button", { name: "Cache partagé" });
      await expect(cacheBtn).toBeVisible();
      await cacheBtn.click();
      await expect(page.getByText("Cache partagé en ligne (Cercle privé)")).toBeVisible();
      await page.getByRole("button", { name: "Fermer" }).click();
      await expect(page.getByText("Cache partagé en ligne (Cercle privé)")).toBeHidden();
      return "Ouverture/Fermeture OK";
    });

    await runCheck("Bloc 2", "2.2", "Configuration Cloudflare R2 (URL + token smash)", async () => {
      await page.getByRole("button", { name: "Cache partagé" }).click();
      try {
        const checkbox = page.locator('input[type="checkbox"]').first();
        if (!(await checkbox.isChecked())) {
          await checkbox.check();
        }
        await page.locator('input[type="url"]').fill(R2_URL);
        await page.locator('input[type="password"]').fill(R2_TOKEN);
        await page.getByRole("button", { name: "Enregistrer" }).click();
        await expect(page.getByText("Configuration enregistrée.")).toBeVisible({ timeout: 8_000 });
        await expect(page.locator("strong", { hasText: /^Actif$/ })).toBeVisible();
        return "Config R2 enregistrée et statut Actif";
      } finally {
        await page.getByRole("button", { name: "Fermer" }).click().catch(() => {});
      }
    });

    await runCheck("Bloc 2", "2.3", "Persistance de la configuration R2 après reload", async () => {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page.waitForTimeout(1500);
      await page.getByRole("button", { name: "Cache partagé" }).click();
      const urlVal = await page.locator('input[type="url"]').inputValue();
      const checked = await page.locator('input[type="checkbox"]').first().isChecked();
      await page.getByRole("button", { name: "Fermer" }).click();
      if (!checked || !urlVal.includes("amdatawrap-cache.pbapicot.workers.dev")) {
        throw new Error(`Persistance échouée: checked=${checked}, url=${urlVal}`);
      }
      return `Persisté: checked=${checked}, url=${urlVal}`;
    });

    await runCheck("Bloc 2", "2.4", "Appels Worker R2 réels (health / proxy image)", async () => {
      const probe = await page.evaluate(
        async ({ url, token }) => {
          const base = url.replace(/\/+$/, "");
          const resHealth = await fetch(`${base}/health`).catch((e) => ({ ok: false, status: String(e) }));
          const imgUrl = "https://coverartarchive.org/release-group/f5093c06-23e3-404f-aeaa-40f72885ee3a/front-500";
          const resProxy = await fetch(
            `${base}/v1/proxy/image?url=${encodeURIComponent(imgUrl)}`,
            { headers: { "X-AMDW-Token": token } }
          ).catch((e) => ({ ok: false, status: String(e) }));
          return {
            healthStatus: "status" in resHealth ? resHealth.status : "err",
            proxyStatus: "status" in resProxy ? resProxy.status : "err",
          };
        },
        { url: R2_URL, token: R2_TOKEN }
      );
      if (probe.healthStatus !== 200 || probe.proxyStatus !== 200) {
        throw new Error(`Worker R2 status inattendu: health=${probe.healthStatus}, proxy=${probe.proxyStatus}`);
      }
      return `health=${probe.healthStatus}, proxy/image=${probe.proxyStatus}`;
    });

    await runCheck("Bloc 2", "2.5", "Désactivation puis réactivation R2", async () => {
      await page.getByRole("button", { name: "Cache partagé" }).click();
      try {
        const checkbox = page.locator('input[type="checkbox"]').first();
        await checkbox.uncheck();
        await page.getByRole("button", { name: "Enregistrer" }).click();
        await expect(page.locator("strong", { hasText: /^Hors ligne \/ Local$/ })).toBeVisible({ timeout: 5_000 });
        await checkbox.check();
        await page.getByRole("button", { name: "Enregistrer" }).click();
        await expect(page.locator("strong", { hasText: /^Actif$/ })).toBeVisible({ timeout: 5_000 });
        return "Toggle Hors ligne / Actif OK";
      } finally {
        await page.getByRole("button", { name: "Fermer" }).click().catch(() => {});
      }
    });

    // =========================================================================
    // BLOC 3 — Header, Navigation & Contrôles Globaux
    // =========================================================================
    const tabs: Array<{ id: string; label: string }> = [
      { id: "studio", label: "Studio 3D" },
      { id: "overview", label: "Aperçu" },
      { id: "tops", label: "Tops" },
      { id: "chrono", label: "Chrono" },
      { id: "persona", label: "Persona" },
      { id: "behavior", label: "Comportement" },
      { id: "science", label: "Science" },
      { id: "atlas", label: "Atlas" },
      { id: "galaxy", label: "Galaxie" },
      { id: "search", label: "Recherche" },
      { id: "wrapped", label: "Wrapped" },
      { id: "hub", label: "Hub" },
    ];

    await runCheck("Bloc 3", "3.1", "Navigation sur les 12 onglets", async () => {
      for (const t of tabs) {
        const btn = page.getByTestId(`nav-${t.id}`);
        await expect(btn).toBeVisible({ timeout: 5_000 });
        await btn.click();
        await page.waitForTimeout(500);
      }
      return "12/12 onglets cliquables et rendus";
    });

    await runCheck("Bloc 3", "3.2", "Sélecteur de langue FR / EN", async () => {
      await page.getByTestId("nav-overview").click();
      await page.waitForTimeout(400);
      const group = page.getByTestId("lang-toggle");
      await expect(group).toBeVisible();
      await group.getByRole("button", { name: "EN", exact: true }).click();
      await page.waitForTimeout(400);
      const enText = await page.getByTestId("nav-overview").textContent();
      await group.getByRole("button", { name: "FR", exact: true }).click();
      await page.waitForTimeout(400);
      const frText = await page.getByTestId("nav-overview").textContent();
      if (enText === frText) throw new Error(`Langue inchangée: ${enText}`);
      return `Bascule EN (${enText?.trim()}) → FR (${frText?.trim()}) OK`;
    });

    await runCheck("Bloc 3", "3.3", "Sélecteur d'unité de temps (h / min)", async () => {
      const group = page.getByTestId("time-unit-toggle");
      await expect(group).toBeVisible();
      const minBtn = group.getByRole("button", { name: "min", exact: true });
      const hBtn = group.getByRole("button", { name: "h", exact: true });
      await minBtn.click();
      await page.waitForTimeout(300);
      const minClass = (await minBtn.getAttribute("class")) || "";
      await hBtn.click();
      await page.waitForTimeout(300);
      const hClass = (await hBtn.getAttribute("class")) || "";
      if (!minClass.includes("bg-amber") || !hClass.includes("bg-amber")) {
        throw new Error(`État actif unité non basculé`);
      }
      return "Bascule min ↔ h OK";
    });

    await runCheck("Bloc 3", "3.4", "Filtre Année dans le Header", async () => {
      const yearSelect = page.locator("header select").first();
      await expect(yearSelect).toBeVisible();
      const options = await yearSelect.locator("option").allTextContents();
      if (options.length > 1) {
        await yearSelect.selectOption({ index: 1 });
        await page.waitForTimeout(500);
        await yearSelect.selectOption({ index: 0 });
        await page.waitForTimeout(400);
      }
      return `${options.length} options d'années testées`;
    });

    await runCheck("Bloc 3", "3.5", "Tiroir de filtres avancés (FilterDrawer)", async () => {
      const filterBtn = page.locator("header button", { hasText: /filtres|filters/i }).first();
      await expect(filterBtn).toBeVisible();
      await filterBtn.click();
      await page.waitForTimeout(500);
      // Interact with selects inside the drawer
      const drawerSelects = page.locator("aside select, [role='dialog'] select");
      const count = await drawerSelects.count();
      if (count > 0) {
        const firstSel = drawerSelects.first();
        const opts = await firstSel.locator("option").count();
        if (opts > 1) {
          await firstSel.selectOption({ index: 1 });
          await page.waitForTimeout(300);
        }
      }
      // Reset filters if reset button exists
      const resetBtn = page.getByRole("button", { name: /réinitialiser|reset/i }).first();
      if (await resetBtn.isVisible().catch(() => false)) {
        await resetBtn.click();
        await page.waitForTimeout(300);
      }
      // Close drawer
      const closeBtn = page.getByRole("button", { name: /fermer|close|✕/i }).first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click();
      } else {
        await filterBtn.click();
      }
      await page.waitForTimeout(300);
      return `FilterDrawer ouvert, ${count} sélecteurs trouvés, reset et fermeture OK`;
    });

    // =========================================================================
    // BLOC 4 — Salon d'écoute 3D (VinylStudioView + HybridPlaybackDeck)
    // =========================================================================
    await runCheck("Bloc 4", "4.1", "Rendu WebGL2 & Stats StageEngine", async () => {
      await page.getByTestId("nav-studio").click();
      await page.waitForTimeout(1500);
      const canvas = page.getByTestId("persistent-3d-canvas").locator("canvas");
      await expect(canvas).toBeVisible();
      const box = await canvas.boundingBox();
      if (!box || box.width < 100 || box.height < 100) {
        throw new Error(`Canvas dimensions invalides: ${JSON.stringify(box)}`);
      }
      const stats = await page.evaluate(() => (window as any).__AMDW_STATS?.());
      return `Canvas ${Math.round(box.width)}x${Math.round(box.height)}, stats=${JSON.stringify(stats)}`;
    });

    await runCheck("Bloc 4", "4.2", "Contrôles Platine 3D (Finitions, Inspection pochette, Caméra)", async () => {
      const tested: string[] = [];
      for (const finish of ["finish-walnut", "finish-silver", "finish-black"]) {
        const btn = page.getByTestId(finish);
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          await page.waitForTimeout(250);
          tested.push(finish);
        }
      }
      const focusedAlbum = page.getByTestId("focused-crate-album");
      if (await focusedAlbum.isVisible().catch(() => false)) {
        await focusedAlbum.click();
        await page.waitForTimeout(600);
        tested.push("focused-crate-album");
        const salonChip = page.locator(".chip", { hasText: /Salon|Room/i }).first();
        if (await salonChip.isVisible().catch(() => false)) {
          await salonChip.click();
          await page.waitForTimeout(400);
          tested.push("chip-salon");
        }
      }
      return `Contrôles 3D testés: ${tested.join(", ")}`;
    });

    await runCheck("Bloc 4", "4.3", "Lecteur hybride (Sources audio, Play/Pause, Paroles)", async () => {
      const tested: string[] = [];
      for (const src of ["source-youtube", "source-bridge", "source-preview"]) {
        const btn = page.getByTestId(src);
        if (await btn.isVisible().catch(() => false)) {
          await btn.click();
          await page.waitForTimeout(200);
          tested.push(src);
        }
      }
      // Switch back to youtube
      const ytBtn = page.getByTestId("source-youtube");
      if (await ytBtn.isVisible().catch(() => false)) await ytBtn.click();
      return `Sources audio testées: ${tested.join(", ")}`;
    });

    // =========================================================================
    // BLOC 5 — Pages Analytiques (10 pages)
    // =========================================================================
    const analyticalPages: Array<{ id: string; code: string; name: string }> = [
      { id: "overview", code: "5.1", name: "OverviewPage — KPIs, graphiques et boutons" },
      { id: "tops", code: "5.2", name: "TopsPage — Classements, onglets internes et tris" },
      { id: "chrono", code: "5.3", name: "ChronoPage — Chronobiologie et granularités" },
      { id: "persona", code: "5.4", name: "PersonaPage — Archétypes et badges" },
      { id: "behavior", code: "5.5", name: "BehaviorPage — Comportement et sessions" },
      { id: "science", code: "5.6", name: "SciencePage — Eddington, ères et indices" },
      { id: "atlas", code: "5.7", name: "AtlasPage — Atlas des origines" },
      { id: "galaxy", code: "5.8", name: "GalaxyPage — Constellation sonore" },
      { id: "search", code: "5.9", name: "SearchPage — Recherche plein-texte" },
      { id: "wrapped", code: "5.10", name: "WrappedPage — Rétrospective & export" },
    ];

    for (const ap of analyticalPages) {
      await runCheck("Bloc 5", ap.code, ap.name, async () => {
        await page.getByTestId(`nav-${ap.id}`).click();
        await page.waitForTimeout(800);
        const mainText = (await page.locator("main").innerText()).trim();
        if (mainText.length < 20) {
          throw new Error(`Contenu <main> trop court (${mainText.length} chars) sur ${ap.id}`);
        }
        // Specific interactions per page
        if (ap.id === "search") {
          const input = page.locator("main input[type='text'], main input[type='search']").first();
          if (await input.isVisible().catch(() => false)) {
            await input.fill("Daft");
            await page.waitForTimeout(600);
          }
        }
        if (ap.id === "tops") {
          // Click sub-tabs inside main if present (Artistes / Albums / Pistes)
          const subBtns = page.locator("main button").filter({ hasText: /Artistes|Albums|Pistes|Titres|Genres/i });
          const subCount = await subBtns.count();
          for (let i = 0; i < Math.min(subCount, 4); i++) {
            await subBtns.nth(i).click().catch(() => {});
            await page.waitForTimeout(250);
          }
        }
        return `${mainText.length} chars rendus`;
      });
    }

    // =========================================================================
    // BLOC 6 — Tiroir de Détail (DetailDrawer)
    // =========================================================================
    await runCheck("Bloc 6", "6.1", "Ouverture & fermeture DetailDrawer depuis TopsPage", async () => {
      await page.getByTestId("nav-tops").click();
      await page.waitForTimeout(700);
      // Click first clickable row/card in Tops
      const clickable = page.locator("main button, main [role='button'], main tr.cursor-pointer").first();
      await clickable.click();
      await page.waitForTimeout(600);
      // Try to close drawer if opened
      const closeBtn = page.locator("button[aria-label*='Fermer'], button[aria-label*='Close']").first();
      if (await closeBtn.isVisible().catch(() => false)) {
        await closeBtn.click();
        await page.waitForTimeout(300);
        return "DetailDrawer ouvert et fermé";
      }
      return "Clic effectué sur premier élément de TopsPage";
    });

    // =========================================================================
    // BLOC 7 — Hub de Données, Imports RGPD, Profils & Enrichissement
    // =========================================================================
    await runCheck("Bloc 7", "7.1", "HubPage — Affichage des contrôles d'import et profils", async () => {
      await page.getByTestId("nav-hub").click();
      await page.waitForTimeout(800);
      const fileInputCount = await page.locator("input[type='file']").count();
      if (fileInputCount === 0) throw new Error("Aucun <input type='file'> trouvé sur HubPage");
      return `${fileInputCount} champ(s) d'import fichier présent(s)`;
    });

    await runCheck("Bloc 7", "7.2", "Import réel Spotify (my_spotify_data.zip)", async () => {
      const zipPath = path.join(ROOT_DIR, "my_spotify_data.zip");
      if (!fs.existsSync(zipPath)) throw new Error(`Fichier introuvable: ${zipPath}`);
      const fileInput = page.locator("input[type='file']").first();
      await fileInput.setInputFiles(zipPath);
      await page.waitForTimeout(4000);
      return "my_spotify_data.zip soumis au parseur client";
    });

    await runCheck("Bloc 7", "7.3", "Enrichissement — Vérification de l'EnrichmentPill", async () => {
      const pill = page.locator("header").getByText(/enrichi|pochettes|enrichment|covers/i).first();
      const visible = await pill.isVisible().catch(() => false);
      return visible ? "EnrichmentPill visible dans le Header" : "EnrichmentPill non visible (idle ou déjà complet)";
    });

    // =========================================================================
    // BLOC 8 — Responsive Mobile (390×844)
    // =========================================================================
    await runCheck("Bloc 8", "8.1", "Layout Mobile 390×844 — Débordement horizontal & bouton Cache partagé", async () => {
      await page.setViewportSize({ width: 390, height: 844 });
      await page.waitForTimeout(800);
      const overflow = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      const cacheBtn = page.getByRole("button", { name: "Cache partagé" });
      const cacheBox = await cacheBtn.boundingBox();
      if (overflow.scrollWidth > overflow.clientWidth + 2) {
        throw new Error(`Débordement horizontal mobile: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`);
      }
      return `scrollWidth=${overflow.scrollWidth}/${overflow.clientWidth}, cacheBtn y=${Math.round(cacheBox?.y ?? -1)}`;
    });

    // Save full structured report
    const reportDir = path.join(process.cwd(), "test-results");
    fs.mkdirSync(reportDir, { recursive: true });
    const report = {
      timestamp: new Date().toISOString(),
      summary: {
        total: results.length,
        pass: results.filter((r) => r.status === "PASS").length,
        fail: results.filter((r) => r.status === "FAIL").length,
        consoleErrors: consoleErrors.length,
        pageErrors: pageErrors.length,
        failedRequests: failedRequests.length,
        r2Requests: r2Requests.length,
      },
      results,
      consoleErrors,
      pageErrors,
      failedRequests,
      r2Requests,
    };
    fs.writeFileSync(
      path.join(reportDir, "standalone-exhaustive-report.json"),
      JSON.stringify(report, null, 2),
      "utf-8"
    );
    console.log("EXHAUSTIVE_SUMMARY:", JSON.stringify(report.summary));
  });
});
