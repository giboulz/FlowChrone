# Extension navigateur — Jira Days In Progress
**Spécifications fonctionnelles et techniques — v1.1**
**Navigateurs supportés : Chrome (MV3) · Firefox (MV3)**

---

## 1. Objectif

Ajouter sur chaque carte du board Kanban Jira (`https://jira.vsct.fr/secure/`) deux badges indiquant :

- le nombre de jours écoulés depuis la première entrée de l'issue dans le statut **"In Progress"** ;
- le temps cumulé passé par l'issue dans le statut **"In Test"**.

Ces badges permettent d'identifier visuellement les User Stories en cours depuis trop longtemps ainsi que celles qui ont consommé beaucoup de temps en phase de test.

---

## 2. Périmètre et déclenchement

### 2.1 URL cible

```
Pattern : https://jira.vsct.fr/secure/*
```

### 2.2 Déclenchement

- Au chargement initial de la page
- À chaque mutation du DOM via `MutationObserver` (le board Jira est une SPA — les cartes peuvent être ajoutées dynamiquement sans rechargement de page)
- Cible du MutationObserver : `div#ghx-pool` (conteneur principal du board)

---

## 3. Récupération des données via l'API Jira

### 3.1 Identification des issues dans le DOM

Chaque carte issue est un élément DOM sélectionnable par :

```
div.ghx-issue[data-issue-key]
```

Extraire l'attribut `data-issue-key` (ex : `IVTS-102492`) pour chaque carte visible.

### 3.2 Endpoint API

```
GET https://jira.vsct.fr/rest/api/2/issue/{issueKey}
    ?expand=changelog&fields=status,labels
```

> **Authentification** : aucune gestion de token requise. L'extension s'exécute dans le contexte navigateur de l'utilisateur. Les cookies de session Jira sont transmis automatiquement via `credentials: "include"`.

### 3.3 Structure de la réponse changelog

La réponse contient un objet `changelog.histories[]` — validé sur `IVTS-102492` :

```json
{
  "changelog": {
    "startAt": 0,
    "maxResults": 9,
    "total": 9,
    "histories": [
      {
        "id": "20817215",
        "created": "2026-03-18T09:49:09.546+0100",
        "items": [
          {
            "field": "status",
            "fieldtype": "jira",
            "fromString": "To do",
            "toString": "In Progress"
          }
        ]
      }
    ]
  }
}
```

### 3.4 Pagination du changelog

Si `changelog.total > changelog.maxResults`, paginer avec le paramètre `startAt`.

En pratique, pour chercher la première entrée **In Progress**, on peut s'arrêter dès qu'elle est trouvée dans le premier batch — elle sera toujours en début de liste (ordre chronologique ascendant garanti par l'API).

---

## 4. Algorithme de calcul

### 4.1 Extraction de la date

**Règle** : prendre la première occurrence dans `changelog.histories` où `item.field === "status"` ET `item.toString === "In Progress"`. Les histories sont retournées en ordre chronologique ascendant.

```js
function getFirstInProgressDate(changelog) {
  for (const history of changelog.histories) {
    for (const item of history.items) {
      if (item.field === 'status' && item.toString === 'In Progress') {
        return new Date(history.created);
      }
    }
  }
  return null; // jamais passé In Progress
}
```

### 4.2 Calcul du nombre de jours

```js
const entryDate = getFirstInProgressDate(changelog);
if (!entryDate) return null;

const mergedDate = getFirstMergedDate(changelog);
const endDate = mergedDate ?? new Date();
const diffDays = Math.floor((endDate - entryDate) / (1000 * 60 * 60 * 24));
return diffDays;
```

> Si l'issue est déjà passée par `Merged`, le calcul est figé à la **première** entrée dans ce statut. Sinon, le calcul continue jusqu'à la date courante.

### 4.3 Calcul du temps passé en `In Test`

```js
function getDaysInTest(changelog, now = Date.now()) {
  let totalMs = 0;
  let activeSince = null;

  for (const history of changelog.histories) {
    const createdAt = new Date(history.created).getTime();

    for (const item of history.items) {
      if (item.field !== 'status') continue;

      if (item.toString === 'In Test') {
        activeSince = createdAt;
      }

      if (item.fromString === 'In Test' && activeSince !== null) {
        totalMs += createdAt - activeSince;
        activeSince = null;
      }
    }
  }

  if (activeSince !== null) {
    totalMs += now - activeSince;
  }

  return Math.floor(totalMs / (1000 * 60 * 60 * 24));
}
```

> Le temps `In Test` est **cumulé** sur tous les passages dans cette colonne. Si le ticket est encore en `In Test`, le calcul continue jusqu'à maintenant.

---

## 5. Règles d'affichage du badge

### 5.1 Statuts : afficher ou masquer

Le badge flow `🔧` est affiché ou masqué selon le statut courant de l'issue (champ `fields.status.name`) :

| Statut Jira       | Comportement      |
|-------------------|-------------------|
| In Progress       | Badge affiché ✅  |
| Review            | Badge affiché ✅  |
| In Test           | Badge affiché ✅  |
| Ready to Merge    | Badge affiché ✅  |
| Merged            | Badge affiché ✅  |
| Ready to Prod     | Badge affiché ✅  |
| FT à activer      | Badge affiché ✅  |
| Dev Reviewing     | Badge affiché ✅  |
| Ready for Test    | Badge affiché ✅  |
| Done              | Badge masqué ❌   |
| Aborted           | Badge masqué ❌   |
| Backlog           | Badge masqué ❌   |
| maturation        | Badge masqué ❌   |
| In Maturation     | Badge masqué ❌   |
| To do             | Badge masqué ❌   |

> La valeur exacte du statut courant est validée via l'API. Le champ `fields.status.name` retourne la casse exacte configurée dans Jira (ex : `"In Progress"`, `"maturation"`).

> Quand le statut courant est `Merged`, le badge flow conserve la même valeur figée et les mêmes seuils de couleur, mais son libellé devient `Flowtime = Xj` au lieu de `🔧 Xj`.

Le badge test `🧪` suit une règle d'affichage supplémentaire :

- il n'apparaît **que si le statut courant Jira de l'issue est `To test` ou `In Test`** ;
- s'il existe une métrique `In Test` mais que l'issue est dans un autre état, le badge `🧪` est masqué.

Une règle visuelle supplémentaire s'applique à la carte entière :

- si l'issue possède le label Jira **`PRIO_SEMAINE`**, la carte `.ghx-issue` reçoit une mise en valeur avec **dégradé rouge léger** et **liseré rouge**.
- exception : cette mise en valeur est **désactivée quand le statut courant est `Merged`**.
- si l'issue est **actuellement `Merged`** et que sa dernière transition vers `Merged` date de **moins de 24h**, la carte `.ghx-issue` reçoit une mise en valeur temporaire dédiée.

### 5.2 Seuils de couleur

#### Badge ` In Progress`

| Plage (jours) | Couleur       | Hex       | Signification        |
|---------------|---------------|-----------|----------------------|
| 0 – 9 jours   |  Vert       | `#2d8c3c` | Dans les délais      |
| 10 – 19 jours |  Jaune/Orange | `#cc7000` | Attention requise    |
| ≥ 20 jours    |  Rouge      | `#de350b` | Dépassement critique |

#### Badge ` In Test`

| Plage (jours) | Couleur  | Hex       | Signification                  |
|---------------|----------|-----------|--------------------------------|
| 0 – 1 jour    |  Vert  | `#2d8c3c` | Temps de test acceptable       |
| > 1 jour      |  Rouge | `#de350b` | Temps de test à surveiller     |

> Le seuil du badge `` se base sur la **durée exacte** passée en `In Test`, pas sur la valeur affichée arrondie à l'inférieur. Exemple : `1 jour + 1 heure` s'affiche encore `1j`, mais la couleur devient déjà rouge.

### 5.3 Cas particuliers

- **Issue jamais passée en In Progress** : pas de badge (retour `null` de la fonction)
- **Issue en statut Done ou Aborted** : pas de badge, même si un passage In Progress existe dans l'historique
- **Issue déjà passée par Merged** : badge toujours visible sur les statuts non exclus, mais nombre de jours figé à la date de première fusion et affiché sous la forme `Flowtime = Xj`
- **Issue jamais passée en In Test** : pas de badge `🧪`
- **Issue passée plusieurs fois en In Test** : le badge `🧪` affiche la somme de toutes les périodes passées dans cette colonne
- **Issue hors des états `To test` et `In Test`** : le badge `🧪` est masqué, même si la métrique `In Test` existe
- **Issue avec le label `PRIO_SEMAINE`** : la carte est mise en valeur, sauf si le statut courant est `Merged`
- **Issue récemment passée en `Merged`** : la carte est mise en valeur pendant 24h après sa dernière transition vers `Merged`, puis cet effet disparaît automatiquement
- **Issue à 0 jours** (passée In Progress aujourd'hui) : badge vert affiché avec `"0j"`

---

## 6. Injection dans le DOM

### 6.1 Point d'injection

Dans chaque carte `.ghx-issue`, insérer les badges dans `.ghx-card-footer` :

- badge `` après l'élément `.ghx-days`
- badge `🧪` après le badge `🔧` s'il existe, sinon après `.ghx-days`

```html
<div class="ghx-card-footer">
  <div class="ghx-avatar">...</div>
  <div class="ghx-type">...</div>
  <div class="ghx-flags">...</div>
  <div class="ghx-days" title="2 days in this column">...</div>
  <!-- ← INSÉRER ICI -->
  <span class="ghx-ip-badge ghx-ip-green" title="In Progress depuis 3 jours">
     🔧 3j
  </span>
  <span class="ghx-test-badge ghx-test-green" title="In Test pendant 1 jour">
     🧪 1j
  </span>
</div>
```

### 6.2 Structure HTML du badge

```html
<span class="ghx-ip-badge ghx-ip-[green|yellow|red]"
      title="In Progress depuis X jours">
   🔧 Xj
</span>

<span class="ghx-ip-badge ghx-ip-[green|yellow|red]"
      title="Flowtime = X jours">
   Flowtime = Xj
</span>

<span class="ghx-test-badge ghx-test-[green|red]"
      title="In Test pendant Y jours">
   🧪 Yj
</span>
```
Classe CSS dynamique selon seuil : `ghx-ip-green` / `ghx-ip-yellow` / `ghx-ip-red` et `ghx-test-green` / `ghx-test-red`

### 6.3 Mise en valeur des cartes prioritaires

```html
<div class="ghx-issue ghx-prio-semaine" data-issue-key="IVTS-102492">
  ...
</div>
```

La classe `ghx-prio-semaine` applique un dégradé rouge discret sur la carte et un liseré rouge à gauche lorsque le label Jira `PRIO_SEMAINE` est présent.
La classe `ghx-recently-merged` applique une mise en valeur temporaire aux cartes récemment passées en `Merged` pendant 24h.
Classe CSS dynamique selon seuil : `ghx-ip-green` / `ghx-ip-yellow` / `ghx-ip-red` et `ghx-test-green` / `ghx-test-yellow` / `ghx-test-red`

### 6.3 CSS (`content.css`)

```css
.ghx-ip-badge {
  display: inline-flex;
  align-items: center;
  font-size: 11px;
  font-weight: bold;
  color: white;
  border-radius: 3px;
  padding: 1px 5px;
  margin-left: 4px;
  vertical-align: middle;
  white-space: nowrap;
}

.ghx-ip-green  { background-color: #2d8c3c; }
.ghx-ip-yellow { background-color: #cc7000; }
.ghx-ip-red    { background-color: #de350b; }

.ghx-test-green  { background-color: #2d8c3c; }
.ghx-test-yellow { background-color: #cc7000; }
.ghx-test-red    { background-color: #de350b; }
```

---

## 7. Performance et cache

### 7.1 Appels API

- Ne pas faire un appel par carte à la suite. Identifier toutes les issue keys visibles sur le board, puis lancer les appels **en parallèle** via `Promise.all`.
- Limiter à **10 appels simultanés maximum** pour éviter le rate limiting Jira.

### 7.2 Cache `sessionStorage`

| Paramètre | Valeur |
|-----------|--------|
| Clé       | `ip_days_{issueKey}` (ex : `ip_days_IVTS-102492`) |
| Valeur    | `{ inProgressDays: number|null, inTestDays: number|null, timestamp: epoch }` |
| TTL       | **5 minutes** |

Évite de re-fetcher à chaque re-render du board (drag & drop, filtres, scroll).

### 7.3 MutationObserver

- Observer `div#ghx-pool` pour détecter les nouvelles cartes ajoutées dynamiquement.
- Configuration : `{ childList: true, subtree: true }`
- À chaque mutation, resynchroniser les badges de toutes les cartes visibles en s'appuyant sur le cache `sessionStorage` pour éviter les appels API inutiles.

---

## 8. Structure de l'extension

### 8.1 Compatibilité navigateurs

| Composant      | Chrome | Firefox | Notes |
|----------------|--------|---------|-------|
| `content.js`   | ✅     | ✅      | Uniquement des Web APIs standard (`fetch`, `sessionStorage`, `MutationObserver`, DOM) — aucune API navigateur propriétaire |
| `content.css`  | ✅     | ✅      | CSS standard, identique sur les deux navigateurs |
| `manifest.json`| ✅     | ✅      | MV3 sur les deux — Firefox requiert un champ `browser_specific_settings` supplémentaire |

> `content.js` et `content.css` sont **un seul et même fichier** pour les deux navigateurs. Seul le manifest diffère.

### 8.2 Fichiers

```
extension/
├── manifest.json          ← manifest commun (Chrome MV3 + Firefox MV3)
├── content.js             ← logique principale (injection, API, cache) — identique Chrome/Firefox
└── content.css            ← styles du badge — identique Chrome/Firefox
```

### 8.3 `manifest.json` (Manifest V3 — Chrome + Firefox)

```json
{
  "manifest_version": 3,
  "name": "Jira Days In Progress",
  "version": "1.1",
  "description": "Affiche le nombre de jours depuis In Progress sur le board Kanban",
  "browser_specific_settings": {
    "gecko": {
      "id": "jira-days-in-progress@flowchrome",
      "strict_min_version": "109.0"
    }
  },
  "content_scripts": [{
    "matches": ["https://jira.vsct.fr/secure/*"],
    "js": ["content.js"],
    "css": ["content.css"],
    "run_at": "document_idle"
  }],
  "host_permissions": ["https://jira.vsct.fr/*"]
}
```

> **`browser_specific_settings.gecko`** : ignoré par Chrome, requis par Firefox pour identifier l'extension et garantir la compatibilité. `strict_min_version: "109.0"` correspond à Firefox 109 (janvier 2023), première version avec support stable de MV3.

---

## 9. Logique complète `content.js`

### 9.1 Statuts exclus (pas de badge)

```js
const EXCLUDED_STATUSES = new Set([
  "Done", "Aborted", "Backlog",
  "maturation", "In Maturation", "To do"
]);
```

### 9.2 Seuils de couleur

```js
function getBadgeClass(days) {
  if (days <= 9)  return 'ghx-ip-green';
  if (days <= 19) return 'ghx-ip-yellow';
  return 'ghx-ip-red';
}
```

### 9.3 Extraction depuis changelog

```js
function getFirstInProgressDate(changelog) {
  for (const history of changelog.histories) {
    for (const item of history.items) {
      if (item.field === 'status' && item.toString === 'In Progress') {
        return new Date(history.created);
      }
    }
  }
  return null;
}

function getFirstMergedDate(changelog) {
  for (const history of changelog.histories) {
    for (const item of history.items) {
      if (item.field === 'status' && item.toString === 'Merged') {
        return new Date(history.created);
      }
    }
  }
  return null;
}
```

### 9.4 Fetch avec cache

```js
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

async function fetchDaysInProgress(issueKey, currentStatus) {
  if (EXCLUDED_STATUSES.has(currentStatus)) return null;

  const cacheKey = `ip_days_${issueKey}`;
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) {
    const { days, timestamp } = JSON.parse(cached);
    if (Date.now() - timestamp < CACHE_TTL) return days;
  }

  const res = await fetch(
    `/rest/api/2/issue/${issueKey}?expand=changelog&fields=status`,
    { credentials: 'include' }
  );
  const data = await res.json();

  const entryDate = getFirstInProgressDate(data.changelog);
  if (!entryDate) return null;

  const mergedDate = getFirstMergedDate(data.changelog);
  const endDate = mergedDate ?? new Date();
  const days = Math.floor((endDate - entryDate) / 86400000);
  sessionStorage.setItem(cacheKey, JSON.stringify({ days, timestamp: Date.now() }));
  return days;
}
```

### 9.5 Injection du badge

```js
function injectBadge(card, days) {
  const footer = card.querySelector('.ghx-card-footer');
  if (!footer || footer.querySelector('.ghx-ip-badge')) return;

  const badge = document.createElement('span');
  badge.className = `ghx-ip-badge ${getBadgeClass(days)}`;
  badge.title = `In Progress depuis ${days} jours`;
  badge.textContent = ` ${days}j`;

  const ghxDays = footer.querySelector('.ghx-days');
  if (ghxDays) ghxDays.insertAdjacentElement('afterend', badge);
  else footer.appendChild(badge);
}
```

### 9.6 Traitement du board

```js
async function processBoard() {
  const cards = document.querySelectorAll('.ghx-issue[data-issue-key]');
  const toProcess = Array.from(cards).filter(card =>
    !card.querySelector('.ghx-ip-badge')
  );

  for (let i = 0; i < toProcess.length; i += 10) {
    const batch = toProcess.slice(i, i + 10);
    await Promise.all(batch.map(async card => {
      const key = card.dataset.issueKey;
      try {
        const days = await fetchDaysInProgress(key, null);
        if (days !== null) injectBadge(card, days);
      } catch(e) {
        console.warn(`[IP-Days] Erreur sur ${key}:`, e);
      }
    }));
  }
}
```

### 9.7 MutationObserver et initialisation

```js
processBoard();

const observer = new MutationObserver(() => processBoard());
const pool = document.getElementById('ghx-pool');
if (pool) {
  observer.observe(pool, { childList: true, subtree: true });
}
```

---

## 10. Validation API — résultats obtenus

**Issue testée** : `IVTS-102492` (Montée de version PAO 209)
**Endpoint** : `https://jira.vsct.fr/rest/api/2/issue/IVTS-102492?expand=changelog&fields=status`

| Point validé                     | Valeur observée                         |
|----------------------------------|-----------------------------------------|
| Casse du statut                  | `"In Progress"`                         |
| Date première entrée IP          | `"2026-03-18T09:49:09.546+0100"`        |
| Transition précédente            | To do → In Progress                     |
| Statut courant                   | `"In Progress"`                         |
| Calcul au 21/03/2026             | 3 jours → badge **VERT**              |
| Total histories retournées       | 9 / 9 (pas de pagination nécessaire)    |

---

## 11. Installation de l'extension

### 11.1 Chrome (mode développeur)

1. Placer les 3 fichiers (`manifest.json`, `content.js`, `content.css`) dans un dossier
2. Ouvrir Chrome → `chrome://extensions/`
3. Activer le **"Mode développeur"** (toggle en haut à droite)
4. Cliquer **"Charger l'extension non empaquetée"** → sélectionner le dossier
5. Naviguer sur `https://jira.vsct.fr/secure/` → les badges apparaissent automatiquement

> ⚠️ Après toute modification des fichiers, cliquer sur l'icône **⟳ Recharger** dans `chrome://extensions/`.

### 11.2 Firefox (mode développeur)

1. Placer les 3 fichiers dans un dossier
2. Ouvrir Firefox → `about:debugging#/runtime/this-firefox`
3. Cliquer **"Charger un module complémentaire temporaire…"**
4. Sélectionner le fichier `manifest.json` dans le dossier
5. Naviguer sur `https://jira.vsct.fr/secure/` → les badges apparaissent automatiquement

> ⚠️ L'extension temporaire Firefox est **supprimée au redémarrage du navigateur**. Recharger via `about:debugging` après chaque restart.

### 11.3 Firefox (installation permanente via `web-ext`)

Pour une installation persistante sur Firefox sans publication sur addons.mozilla.org :

```bash
npm install -g web-ext
cd /chemin/vers/extension/
web-ext run    # Lance Firefox avec l'extension chargée (rechargement auto)
web-ext build  # Génère un .zip signable
```

> `web-ext` détecte automatiquement les erreurs de manifest et recharge l'extension à chaque modification de fichier.
