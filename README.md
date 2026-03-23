# FlowChrome — Jira Days In Progress

> Extension **Chrome et Firefox** qui affiche sur chaque carte du board Kanban Jira le nombre de jours écoulés depuis l'entrée en statut **"In Progress"**.

---

## Pourquoi cette extension ?

Sur un board Kanban Jira, il est difficile d'identifier d'un coup d'œil les User Stories qui traînent en cours depuis trop longtemps. FlowChrome injecte un **badge coloré** directement sur chaque carte pour rendre cette information immédiatement visible, sans quitter le board.

---

## Aperçu

```
┌─────────────────────────────┐
│  IVTS-102492                │
│  Montée de version PAO 209  │
│                             │
│  👤  🏷️  🚩  📅  ⏱ 3j     │  ← badge injecté
└─────────────────────────────┘
```

### Code couleur

| Badge       | Délai        | Signification        |
|-------------|--------------|----------------------|
| 🟢 Vert     | 0 – 9 jours  | Dans les délais      |
| 🟡 Orange   | 10 – 19 jours | Attention requise   |
| 🔴 Rouge    | ≥ 20 jours   | Dépassement critique |

---

## Fonctionnement

1. **Détection des cartes** — l'extension scanne les éléments `div.ghx-issue[data-issue-key]` du board.
2. **Appel API Jira** — pour chaque issue, elle interroge l'endpoint REST Jira avec le changelog afin de trouver la date de première entrée en statut *In Progress*.
3. **Calcul** — nombre de jours = aujourd'hui − date première entrée *In Progress*.
4. **Injection du badge** — un `<span>` coloré `⏱ Xj` est inséré dans le footer de chaque carte.
5. **Cache** — les résultats sont mis en cache dans le `sessionStorage` (TTL 5 min) pour éviter les appels API répétés lors des drag & drop et rechargements partiels.
6. **MutationObserver** — le board Jira étant une SPA, un observateur surveille les nouvelles cartes ajoutées dynamiquement.

### Statuts où le badge est affiché

`In Progress`, `Review`, `In Test`, `Ready to Merge`, `Merged`, `Ready to Prod`, `FT à activer`, `Dev Reviewing`, `Ready for Test`

### Statuts où le badge est masqué

`Done`, `Aborted`, `Backlog`, `maturation`, `In Maturation`, `To do`

---

## Structure du projet

```
FlowChrome/
├── manifest.json   ← déclaration Manifest V3
├── content.js      ← logique principale (API, cache, badge, MutationObserver)
├── content.css     ← styles du badge (vert / orange / rouge)
├── spec.md         ← spécifications fonctionnelles et techniques complètes
└── README.md       ← ce fichier
```

---

## Installation en mode développeur (Chrome)

> Aucune publication sur le Chrome Web Store n'est requise. L'extension se charge directement depuis votre poste.

### Étape 1 — Récupérer les fichiers

Cloner le dépôt ou télécharger les fichiers :

```bash
git clone https://github.com/giboulz/FlowChrone.git
```

### Sur Chrome

**Étape 2** — Ouvrir `chrome://extensions/`

**Étape 3** — Activer le **"Mode développeur"** (toggle en haut à droite)

**Étape 4** — Cliquer **"Charger l'extension non empaquetée"** → sélectionner le dossier `FlowChrome/`

**Étape 5** — L'extension **"Jira Days In Progress"** apparaît dans la liste activée

**Étape 6** — Naviguer sur `https://jira.vsct.fr/secure/` → les badges apparaissent

> ⚠️ Après modification des fichiers : `chrome://extensions/` → icône **⟳ Recharger**

---

### Sur Firefox

**Étape 2** — Ouvrir `about:debugging#/runtime/this-firefox`

**Étape 3** — Cliquer **"Charger un module complémentaire temporaire…"**

**Étape 4** — Sélectionner le fichier **`manifest.json`** dans le dossier `FlowChrome/`

**Étape 5** — L'extension apparaît sous "Extensions temporaires"

**Étape 6** — Naviguer sur `https://jira.vsct.fr/secure/` → les badges apparaissent

> ⚠️ L'extension temporaire Firefox disparaît au redémarrage du navigateur. Pour un rechargement automatique en développement, utiliser `web-ext run`.

---

## Prérequis

- **Chrome** (≥ 88) ou **Firefox** (≥ 109)
- Être **connecté à Jira** (`https://jira.vsct.fr`) — les cookies de session sont utilisés automatiquement, aucune configuration de token n'est nécessaire
- Accès au board Kanban sur `https://jira.vsct.fr/secure/*`

---

## Spécifications complètes

Voir [`spec.md`](./spec.md) pour le détail complet des règles métier, de l'algorithme de calcul, de la structure de l'API Jira et des choix techniques.
