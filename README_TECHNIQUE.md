# README Technique — AMDataWrap (POC V4.1 / V4.5)

> **Statut** : Ce dépôt est un **Proof of Concept (POC)** développé de manière itérative (*drafting* V1 → V4.5) afin de valider la faisabilité fonctionnelle et technique d'une discothèque 3D interactive adossée aux historiques d'écoute musicaux.  
> Ce document recense l'architecture réelle actuelle, la stack exacte, les optimisations 3D déjà implémentées, ainsi que les **limites et dettes techniques** à dépasser pour construire un **produit fini professionnel**.

---

## 1. Vue d'ensemble de l'architecture (POC)

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Navigateur Client (frontend-v4.1/ — Port 5177 dev)                      │
│  ├─ React 19 + TypeScript + Tailwind CSS v4 + Zustand + GSAP            │
│  ├─ Moteur 3D : Three.js (WebGL2) + three-mesh-bvh + GLSL procédural    │
│  ├─ Audio : AudioWorklet (grain vinyle / foley) + Façade YouTube IFrame │
│  └─ 11 onglets analytiques lazy-loaded + Salon d'écoute 3D persistant   │
└───────────────────┬──────────────────────────────────┬──────────────────┘
                    │ REST / SSE / WS                  │ WS /ws/bridge
                    ▼                                  ▼
┌─────────────────────────────────────────┐  ┌────────────────────────────┐
│ Backend Local (backend/ — Port 8000)    │  │ Extension Navigateur MV3   │
│  ├─ FastAPI + Uvicorn (1 worker)        │  │ (extensions/amdatawrap-    │
│  ├─ SQLite (WAL + FTS5 + aiosqlite)     │  │  bridge/)                  │
│  ├─ DuckDB + PyArrow (Parquet snapshot) │  │  Pilote Apple Music Web,   │
│  ├─ Importers (Apple/Spotify/YTM/...)   │  │  Spotify, Deezer, YTM      │
│  └─ Enrichissement + Proxies Média      │  └────────────────────────────┘
└─────────────────────────────────────────┘
```

---

## 2. Stack Technique Exacte

### A. Frontend Principal (`frontend-v4.1/`)
| Couche | Technologies & Versions | Rôle |
| :--- | :--- | :--- |
| **Framework & Build** | React `19.0`, TypeScript `5.7`, Vite `6.2` | SPA modulaire avec `React.lazy` par onglet |
| **Style & UI** | Tailwind CSS `4.0`, `lucide-react` | Design « Salon d'écoute / Liner Notes » sans `backdrop-filter` au-dessus du WebGL |
| **État & Animation** | Zustand `5.0`, GSAP `3.12` | Store global léger, transitions caméra et bras de platine |
| **Moteur 3D** | Three.js `0.174` (WebGL2), `three-mesh-bvh` `0.9` | Rendu 3D impératif (sans React Three Fiber) |
| **Audio** | Web Audio API (`AudioWorklet`), YouTube IFrame API | Bruitages mécaniques, grain vinyle, lecture hybride |
| **Tests** | Vitest `5.1`, Testing Library, Playwright `1.50` | Tests unitaires + E2E Desktop 1440p + vérification WebGL |

### B. Backend (`backend/`)
| Couche | Technologies & Versions | Rôle |
| :--- | :--- | :--- |
| **Serveur API** | FastAPI `>=0.115`, Uvicorn `[standard] >=0.32`, `httpx` | REST, SSE (`/api/enrichment/stream`), WebSockets (`/ws/bridge`, `/ws/now-playing`) |
| **Base OLTP & Recherche** | SQLite 3 (mode `WAL` + `FTS5 unicode61`) via `aiosqlite` | Stockage principal (`data/amdatawrap.sqlite`), recherche full-text + fuzzy |
| **Moteur Analytique** | DuckDB `>=1.1`, PyArrow `>=18.0`, NumPy `>=2.0`, `ruptures` | Requêtes analytiques sur snapshot `data/analytics_snapshot.parquet` (`memory_limit: 64MB`, 2 threads), détection d'ères PELT |
| **Ingestion & Médias** | `openpyxl`, `ytmusicapi`, `Pillow`, `segno` | Parsing exports RGPD (`.zip`, `.json`, `.html`, `.xlsx`, `.csv`), résolution YouTube sans auth, proxy pochettes/audio |
| **Tests** | `pytest`, `hypothesis`, `schemathesis` | Tests unitaires, property-based et fuzzing OpenAPI |

### C. Extension Navigateur (`extensions/amdatawrap-bridge/`)
- **Manifest V3** (Chrome/Edge/Brave) avec scripts de contenu dédiés (`content-apple.js`, `apple-main-bridge.js` pour `MusicKit v3`, `content-spotify.js`, `content-deezer.js`, `content-ytm.js`).
- Reliée au backend local via `ws://127.0.0.1:8000/ws/bridge` pour piloter gratuitement un onglet déjà authentifié.

---

## 3. Architecture 3D Actuelle (`frontend-v4.1/src/scene/`)

Le moteur 3D a été écrit en **Three.js impératif** (hors cycle de rendu React) pour contenir la RAM (≤ 120 Mo) et l'usage GPU au repos :

- **`StageEngine.ts`** : planificateur *demand-driven* à 4 voies (`DIRTY_WEBGL`, `DIRTY_CAMERA`, `DIRTY_SHADOW`, `DIRTY_RAYCAST`). Boucle `requestAnimationFrame` auto-endormante (0 Hz / < 2 % GPU au repos). Ombres gelées (`shadowMap.autoUpdate = false`).
- **`VinylCrateRig.ts`** : bac à vinyles limité à **20 pochettes simultanées**, rendu en **1 seul draw call** via `InstancedMesh` + `DataArrayTexture` GPU-only (`384×384×20`) alimentée par `createImageBitmap` + `bitmap.close()` (0 MiB RAM CPU).
- **`TurntableRig.ts`** : tourne-disque direct-drive procédural (plateau stroboscopique, vinyle 12" avec sillons proportionnels aux durées de pistes, bras en S, *needle drop*, retournement Face A/B/C/D, Double LP Gatefold, capot verrouillable, fader volume).
- **`textures.ts`** : shaders GLSL analytiques générés sur GPU (micro-sillons, reflet anisotrope en sablier, crédence en noyer, mur en plâtre) pour éviter les textures lourdes en VRAM.
- **`RaycastController.ts`** : raycasting bridé à ≤ 30 Hz, zéro allocation GC, accéléré par `three-mesh-bvh` sur les géométries denses.
- **`RoomRig.ts` & `SleeveInspector.ts`** : environnement minimal (un seul meuble / crédence fixe, pas de déplacement libre dans une pièce complète avec plusieurs bacs, rayons CD, etc.).

---

## 4. Flux de Données, Enrichissement & Lecture

1. **Import de données** : uniquement par **export manuel RGPD** (`.zip` Apple Music, Spotify Extended History, Google Takeout YouTube Music, `.xlsx` Deezer, `.csv` TIDAL). **Aucune connexion OAuth temps réel** aux APIs officielles des plateformes pour synchroniser la bibliothèque ou l'historique.
2. **Enrichissement 0 €** : cascade asynchrone locale (Deezer → MusicBrainz + Cover Art Archive → iTunes → LRCLIB → Wikipédia) avec consensus multi-pistes pour fiabiliser les pochettes. Lent à la première installation (soumis aux *rate limits* externes, notamment MusicBrainz 1 req/s).
3. **Lecture audio** :
   - Par défaut : façade YouTube IFrame (`ytmusicapi` + lazy-mount avec hibernation 45 s).
   - Avancé : pilotage d'un onglet ouvert via l'extension MV3 (fragile face aux changements DOM des web players).
   - Fallback : extrait 30 s iTunes via `/api/audio-proxy`.

---

## 5. Limites & Dettes Techniques du POC (À résoudre pour le produit final)

Ce POC a été construit itérativement (V1 à V4.5 coexistent encore dans le dépôt). Pour passer à un **produit fini professionnel** (une véritable discothèque 3D navigable avec bacs à vinyles, rayons CD, découverte musicale et lecture intégrée), voici les verrous identifiés :

1. **Échelle 3D limitée** : la scène actuelle est un *diorama fixe* (1 platine + 1 bac de 20 vinyles). Passer à une **véritable discothèque explorable** (plusieurs bacs, centaines/milliers de vinyles et CD, déplacement fluide à la 1re/3e personne, éclairage réaliste, streaming de textures haute résolution) impose de repenser le moteur :
   - WebGL2 vs **WebGPU** (compute shaders, indirect drawing, meilleure gestion mémoire).
   - Three.js impératif vs alternatives (Babylon.js, PlayCanvas, moteur custom/WASM Rust Bevy/wgpu, ou pipeline glTF + KTX2/Basis Universal + LOD + frustum/occlusion culling + virtualisation spatiale des bacs).
2. **Synchronisation & Lecture sur les plateformes** :
   - Remplacer (ou compléter) les imports manuels RGPD par des **connecteurs OAuth officiels** (Spotify Web API / Web Playback SDK, Apple MusicKit JS officiel, Deezer, YouTube Music, Last.fm/ListenBrainz, fichiers locaux / Plex / Navidrome / Jellyfin).
   - Contraintes légales et techniques des SDK de lecture intégrée dans le navigateur (DRM, comptes Premium requis, restrictions de lecture complète).
3. **Architecture & Distribution** :
   - Aujourd'hui : monolithe local mono-utilisateur (`AMDW_DEFAULT_USER_ID=1`), sans authentification, nécessitant Python + Node ou un packaging lourd.
   - Pour un produit fini : arbitrage entre **SaaS Web** (client léger + backend cloud), **Application Desktop/Mobile native** (Tauri / Electron / Capacitor) ou **Local-First hybride** (SQLite/DuckDB-Wasm dans le navigateur + cache partagé de métadonnées/pochettes).
4. **Moteur de Découverte Musicale** :
   - Le POC analyse très bien le *passé* (stats, science, chronobiologie), mais n'intègre pas encore de moteur de **recommandation / découverte** permettant de glisser de nouveaux disques pertinents dans les bacs de la discothèque (graphes de similarité, tags MusicBrainz/AcousticBrainz, ListenBrainz Labs, embeddings audio/métadonnées).
5. **Dette de code du POC** :
   - 5 versions de frontends coexistent (`frontend/` à `frontend-v4.1/`), couplage fort entre certains endpoints V1/V3/V4, absence de pipeline d'assets 3D standardisé (glTF/Draco/KTX2).
