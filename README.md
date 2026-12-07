# SolarTwin Tunisia

Ouvrir `index.html` dans un navigateur (hors ligne, aucune dépendance).

Onglets : 1 Prévision (Ons) · 2 Fault Lab (Soulaymen) · 3 Optimiseur (Nour) · 4 Limites (Amal).

## Honnêteté des données
- Tout est simulé (journée synthétique de 96 pas de 15 min). Ce ne sont pas des données STEG.
- Les modèles de prévision sont émulés (bruit croissant). Pour le rapport, remplacez `fc()` par les vraies prévisions d'Ons.
- Le détecteur utilise le résiduel prévision/réel (z robuste). Pour Isolation Forest réel : scikit-learn `IsolationForest` sur [résidu, production, heure], puis comparer avec ce détecteur.
- Les tarifs sont fictifs, à remplacer par les tarifs STEG vérifiés.

## Backend (Node ≥ 18, zéro dépendance)

```
npm start          # http://127.0.0.1:3000  (sert aussi index.html)
npm test           # 10 tests (node:test)
```

Variables d'environnement : `PORT`, `HOST`, `API_KEY` (active l'en-tête `x-api-key`), `CORS_ORIGIN`, `RATE_LIMIT` (req/min/IP), `MAX_BODY_BYTES`, `DATA_DIR`, `LOG_LEVEL`.

| Méthode | Route | Rôle |
|---|---|---|
| GET | `/api/health`, `/api/meta` | état, liste des routes |
| GET | `/api/data?seed=` | journée simulée (solaire + charge) |
| GET | `/api/forecast?model=&noise=&seed=` | prévision + MAE/RMSE/R² |
| GET | `/api/forecast/compare` | classement des 3 modèles |
| POST | `/api/anomalies` `{model,noise,threshold,faults:[{type,start,length}],logIncidents}` | détection MAD, alertes, précision/rappel/F1, maintenance |
| POST | `/api/optimize` `{capacityKwh,powerKw,efficiency,initialSoc,feedInTariff,tariffs}` | simple vs optimisé, planning 96 pas |
| GET/POST/PATCH/DELETE | `/api/incidents[/:id]` | journal d'incidents persistant (`backend/data/incidents.json`) |

Robustesse : validation stricte des entrées (400 détaillés), limite de taille (413), type de contenu (415), rate limiting (429), clé API optionnelle (comparaison à temps constant), en-têtes de sécurité, logs JSON avec `X-Request-Id`, protection contre le path traversal, arrêt propre.
Les données restent **simulées** (non STEG) ; les tarifs sont fictifs.
