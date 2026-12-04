# AMDataWrap — Version 100 % Sans Backend (0 €/mois)

En parallèle de la version complète (Python FastAPI + SQLite + DuckDB), AMDataWrap dispose d'une **version 100 % statique sans backend** qui tourne intégralement dans le navigateur :

- **Aucune installation requise** pour l'utilisateur final : un simple lien web (PWA installable).
- **100 % privé** : vos archives ZIP/CSV/JSON/XLSX/HTML (**Apple Music + Paroles**, **Spotify Extended & Account Data**, **Deezer RGPD `.xlsx`/CSV** avec rejet IP, **YouTube Music Takeout JSON/HTML** avec extraction des `videoId`, **Tidal**) sont analysées localement dans votre navigateur (`fflate` + `IndexedDB`). Rien n'est envoyé à un serveur.
- **Même interface exacte** : Studio Vinyle 3D (Three.js + enrichissement pressage MusicBrainz / Cover Art Archive recto/verso/macaron), 12 pages d'analytics complètes (Overview, Tops, Chronobiologie, Persona, Comportement & phases d'obsession, Science avec Eddington/Gini/Shannon/Survie/Ponts/Camelot/Iceberg/Boussole, Atlas, Galaxie, Recherche, Wrapped, Hub), **lecture intégrale YouTube Music** (pas seulement 30 s : `videoId` Takeout → R2 → Worker `/v1/ytmusic/search` → MusicBrainz `url-rels` → Piped → fallback 30 s iTunes), paroles synchronisées (LRCLIB), export CSV & sauvegarde JSON.
- **Compatible Cloudflare R2 / D1 (`cache-worker`)** : lecture/écriture directe (CORS activé), proxy d'images CORS-safe pour les textures 3D WebGL, et résolution YouTube Music (`/v1/ytmusic/search`) à **0 €/mois**.

---

## 1. Tester en local (sans lancer Python)

```bash
cd frontend-v4.1
npm install
npm run dev:static
```

Ouvrez `http://localhost:5178` : l'application tourne **sans aucun backend**.

Pour construire le bundle statique prêt à héberger :

```bash
cd frontend-v4.1
npm run build:static
# -> Génère frontend-v4.1/dist-static/
```

---

## 2. Hébergement gratuit (0 €/mois)

### Option A — GitHub Pages (déjà configuré)
1. Allez dans **Settings → Pages** de votre dépôt GitHub.
2. Sous **Build and deployment**, choisissez **Source : GitHub Actions**.
3. Le workflow `.github/workflows/deploy-pages.yml` build, teste et déploie automatiquement `frontend-v4.1/dist-static/` à chaque push sur `main`.

### Option B — Cloudflare Pages (recommandé avec R2)
1. Connectez votre dépôt GitHub dans **Cloudflare Dashboard → Workers & Pages → Create → Pages**.
2. Paramètres de build :
   - **Root directory** : `frontend-v4.1`
   - **Build command** : `npm run build:static`
   - **Build output directory** : `dist-static`
   - **Variable d'environnement** : `VITE_STANDALONE=true` (et optionnellement `VITE_SHARED_CACHE_URL=https://amdatawrap-cache.<votre-compte>.workers.dev`).

### Option C — Netlify ou Vercel
- **Root directory** : `frontend-v4.1`
- **Build command** : `npm run build:static`
- **Output directory** : `dist-static`
- Le fichier `frontend-v4.1/public/_redirects` est déjà inclus pour le routage SPA.

---

## 3. Connecter le cache partagé Cloudflare R2 (0 €/mois)

1. Déployez le Worker mis à jour (avec support CORS + proxy d'images allowlisté) :
   ```bash
   cd cache-worker
   npx wrangler deploy
   ```
2. Dans l'application web statique, cliquez sur le bouton **« Cache partagé »** en bas à droite :
   - Activez le cache partagé
   - Renseignez l'URL de votre Worker (`https://amdatawrap-cache.<compte>.workers.dev`)
   - Renseignez votre token privé `X-AMDW-Token` (si configuré)
3. Les métadonnées et pochettes enrichies sont automatiquement lues depuis R2 et mises en cache à la volée (Write-Once, plafond strict 9 Go / 900k écritures par mois via D1).
