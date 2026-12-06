# PLAN V5 — AMDataWrap (100 % Frontend, Parallèle `frontend-v5/`)

> **Isolation stricte** : `frontend-v4.1/` n'est pas modifié. La V5 vit dans `frontend-v5/` (port dev `5179`, `VITE_STANDALONE=true` par défaut).

---

## 1. Piliers Fonctionnels & 3D

### A. Wrapped 3D Cinématique + Nouveaux Objets 3D (`WrappedPage.tsx` + `WrappedStageFX.ts` + `PersistentStageCanvas.tsx`)
- **Scène 3D persistante active pendant le Wrapped** : le Salon d'écoute WebGL2 reste visible et animé en arrière-plan du Wrapped.
- **Nouveaux éléments 3D dédiés au Wrapped (`WrappedStageFX.ts`)** :
  - **Anneau lumineux flottant (`TorusGeometry`)** au-dessus du plateau, dont la couleur et l'intensité évoluent à chaque chapitre (Ambre, Terracotta, Or, Émeraude, Bleu Ardoise, Laiton).
  - **Nuage de particules dorées 3D (`THREE.Points`, additive blending)** en lévitation douce autour de la platine.
  - **Projecteur cinématique dynamique (`SpotLight` / `PointLight`)** qui teinte l'ambiance du salon selon le chapitre actif.
- **Chorégraphie de caméra GSAP** : 6 angles de caméra distincts (`intro`, `top_artist`, `top_album`, `top_track`, `chrono`, `finale`) avec transitions `power3.inOut` de 1,15 s.
- **Contrôles** : barre de progression cliquable par chapitre, mode **Autoplay 3D**, navigation clavier (`←`/`→`/`Espace`), lecture directe du titre N°1, export Poster PNG & Ticket Collector PNG.

### B. Refonte UX/UI de la Galaxie des Artistes (`GalaxyPage.tsx`)
- **Clustering visuel par genre** : spirale d'angle d'or par famille musicale (zéro chevauchement) + légende interactive cliquable pour isoler un genre.
- **Lisibilité maximale** : liens d'affinité affichés uniquement pour l'artiste survolé ou sélectionné (fini le plat de spaghettis), labels avec fond contrasté pour les top artistes.
- **Navigation & Inspection** : recherche instantanée, zoom `+`/`-`/`Recentrer`, pan à la souris, panneau latéral avec **artistes voisins cliquables**, bouton *Écouter* et bouton *Fiche complète* (`DetailDrawer`).

### C. Stats Adaptatives par Plateforme & Zéro Stats Mortes (`platformAvailability.ts`)
- Adaptation automatique aux capacités réelles du ou des ZIP importés (Apple Music, Spotify, YouTube Music, Deezer, TIDAL), tout en conservant la **fusion multi-plateformes**.
- Masquage automatique des métriques non renseignées par les sources actives (pas de cartes `0 %` / `N/A` inutiles) et affichage d'un indicateur clair des sources combinées.

---

## 2. Plan de Tests E2E V5 (Playwright **headed**, `msedge`)

Fichier : `frontend-v5/e2e/v5-exhaustive.spec.ts` (config `frontend-v5/playwright.v5.config.ts`, port `5179`) :
1. **Non-régression complète** : Onboarding Démo, `demo-banner`, déchargement Démo, R2 (`https://amdatawrap-cache.pbapicot.workers.dev/` + jeton `smash`), 12 onglets, `FR/EN`, `h/min`, `FilterDrawer`, Studio 3D WebGL2 + finitions + sources audio, `DetailDrawer`, import réel `my_spotify_data.zip`.
2. **Wrapped 3D Cinématique** : canvas 3D visible pendant le Wrapped, présence de `wrapped-3d-stage`, navigation sur les 6 chapitres (`wrapped-next`, `wrapped-prev`, `wrapped-chapter-*`), toggle `Autoplay 3D`, export Poster PNG.
3. **Galaxie V5** : canvas galaxie, recherche artiste (`galaxy-search`), filtre genre (`galaxy-genre-filter`), zoom `+`/`-`/`Recentrer`, panneau inspecteur (`galaxy-inspector`) + ouverture `DetailDrawer` (`galaxy-open-drawer`).
4. **Zéro stats mortes & zéro `NaN`/`undefined`** sur toutes les pages analytiques.
5. **Responsive Mobile (`390×844`)** : zéro débordement horizontal sur `Studio`, `Wrapped`, `Galaxy` et `Hub`.
