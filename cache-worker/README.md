# AMDataWrap Shared Cache Worker (Cloudflare R2 + D1 Free — 0 €/mois)

Déploiement en 5 minutes (sans nom de domaine requis, utilise `*.workers.dev`) :

```bash
cd cache-worker
npm install
npx wrangler login

# 1. Créer le bucket R2 privé (ne pas activer r2.dev)
npx wrangler r2 bucket create amdatawrap-shared-cache

# 2. Créer la base D1 Free et copier son database_id dans wrangler.toml
npx wrangler d1 create amdatawrap-cache-stats

# 3. Initialiser le schéma D1
npx wrangler d1 execute amdatawrap-cache-stats --remote --file=schema.sql

# 4. Définir le jeton partagé (cercle d'amis)
npx wrangler secret put SHARED_CACHE_TOKEN

# 5. Déployer le Worker
npm run deploy
```

Renseignez ensuite l'URL `https://amdatawrap-cache.<votre-sous-domaine>.workers.dev` et le jeton dans les paramètres d'AMDataWrap (ou via les variables d'environnement `AMDW_SHARED_CACHE_URL` et `AMDW_SHARED_CACHE_TOKEN`).
