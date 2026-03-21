// =============================================================
// Jira Days In Progress — content.js
// Affiche sur chaque carte Kanban le nb de jours depuis "In Progress"
// Spec v1.0
// =============================================================

// ── 9.1 Statuts exclus (pas de badge) ────────────────────────
const EXCLUDED_STATUSES = new Set([
  "Done",
  "Aborted",
  "Backlog",
  "maturation",
  "In Maturation",
  "To do"
]);

// ── Cache TTL ─────────────────────────────────────────────────
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes en ms

// ── 9.2 Seuils de couleur ────────────────────────────────────
function getBadgeClass(days) {
  if (days <= 9)  return 'ghx-ip-green';
  if (days <= 19) return 'ghx-ip-yellow';
  return 'ghx-ip-red';
}

// ── 9.3 Extraction depuis changelog ──────────────────────────
/**
 * Retourne la date (Date) de la première entrée en statut "In Progress",
 * ou null si l'issue n'a jamais été In Progress.
 * Les histories sont en ordre chronologique ascendant.
 */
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

// ── 9.4 Fetch avec cache sessionStorage ──────────────────────
/**
 * Retourne le nombre de jours depuis "In Progress", ou null si :
 *  - le statut courant est exclu
 *  - l'issue n'a jamais été In Progress
 */
async function fetchDaysInProgress(issueKey, currentStatus) {
  // Statut exclu → pas de badge
  if (currentStatus && EXCLUDED_STATUSES.has(currentStatus)) return null;

  // Vérifier le cache sessionStorage
  const cacheKey = `ip_days_${issueKey}`;
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) {
    try {
      const { days, timestamp } = JSON.parse(cached);
      if (Date.now() - timestamp < CACHE_TTL) return days;
    } catch (_) {
      sessionStorage.removeItem(cacheKey);
    }
  }

  // Appel API Jira (cookies de session transmis automatiquement)
  const res = await fetch(
    `/rest/api/2/issue/${issueKey}?expand=changelog&fields=status`,
    { credentials: 'include' }
  );

  if (!res.ok) {
    throw new Error(`API ${res.status} pour ${issueKey}`);
  }

  const data = await res.json();

  // Vérifier le statut courant retourné par l'API
  const apiStatus = data.fields?.status?.name;
  if (apiStatus && EXCLUDED_STATUSES.has(apiStatus)) {
    return null;
  }

  const entryDate = getFirstInProgressDate(data.changelog);
  if (!entryDate) return null;

  const days = Math.floor((Date.now() - entryDate) / 86400000);

  // Mettre en cache
  sessionStorage.setItem(cacheKey, JSON.stringify({ days, timestamp: Date.now() }));
  return days;
}

// ── 9.5 Injection du badge ────────────────────────────────────
/**
 * Insère le badge ⏱ Xj dans le footer de la carte.
 * Ne fait rien si un badge est déjà présent.
 */
function injectBadge(card, days) {
  const footer = card.querySelector('.ghx-card-footer');
  if (!footer) return;
  if (footer.querySelector('.ghx-ip-badge')) return; // déjà injecté

  const badge = document.createElement('span');
  badge.className = `ghx-ip-badge ${getBadgeClass(days)}`;
  badge.title = `In Progress depuis ${days} jour${days > 1 ? 's' : ''}`;
  badge.textContent = `⏱ ${days}j`;

  // Insérer après .ghx-days si présent, sinon en fin de footer
  const ghxDays = footer.querySelector('.ghx-days');
  if (ghxDays) {
    ghxDays.insertAdjacentElement('afterend', badge);
  } else {
    footer.appendChild(badge);
  }
}

// ── 9.6 Traitement du board ───────────────────────────────────
/**
 * Parcourt toutes les cartes visibles, ignore celles déjà traitées,
 * et injecte les badges par batch de 10 max (anti rate-limiting).
 */
async function processBoard() {
  const cards = document.querySelectorAll('.ghx-issue[data-issue-key]');

  // Filtrer les cartes sans badge
  const toProcess = Array.from(cards).filter(
    card => !card.querySelector('.ghx-ip-badge')
  );

  if (toProcess.length === 0) return;

  // Traitement par batch de 10
  for (let i = 0; i < toProcess.length; i += 10) {
    const batch = toProcess.slice(i, i + 10);

    await Promise.all(batch.map(async card => {
      const key = card.dataset.issueKey;
      try {
        // currentStatus à null → l'API décidera via fields.status.name
        const days = await fetchDaysInProgress(key, null);
        if (days !== null) {
          injectBadge(card, days);
        }
      } catch (e) {
        console.warn(`[IP-Days] Erreur sur ${key}:`, e);
      }
    }));
  }
}

// ── 9.7 MutationObserver et initialisation ────────────────────

/* istanbul ignore next */
if (typeof module !== 'undefined') {
  // Mode Node.js / Jest — export des fonctions pures uniquement
  module.exports = {
    EXCLUDED_STATUSES,
    CACHE_TTL,
    getBadgeClass,
    getFirstInProgressDate,
    fetchDaysInProgress,
    injectBadge,
    processBoard,
  };
} else {
  // Mode navigateur — lancement réel
  processBoard();

  const pool = document.getElementById('ghx-pool');
  if (pool) {
    const observer = new MutationObserver(() => processBoard());
    observer.observe(pool, { childList: true, subtree: true });
  } else {
    const waitForPool = new MutationObserver(() => {
      const p = document.getElementById('ghx-pool');
      if (p) {
        waitForPool.disconnect();
        const observer = new MutationObserver(() => processBoard());
        observer.observe(p, { childList: true, subtree: true });
        processBoard();
      }
    });
    waitForPool.observe(document.body, { childList: true, subtree: true });
  }
}
