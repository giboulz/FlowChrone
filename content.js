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
const DAY_IN_MS = 86400000;
const TEST_BADGE_STATUS_NAMES = new Set([
  'Ready for test',
  'In Test',
]);
const PRIO_SEMAINE_LABEL = 'PRIO_SEMAINE';
const PRIO_SEMAINE_CARD_CLASS = 'ghx-prio-semaine';
const PRIO_SEMAINE_DISABLED_STATUSES = new Set([
  'Merged',
  'Ready to Prod',
]);
const FLOWTIME_STATUSES = new Set(['Merged', 'Ready to Prod']);
const MERGED_HIGHLIGHT_DURATION_MS = 24 * 60 * 60 * 1000;
const RECENTLY_MERGED_CARD_CLASS = 'ghx-recently-merged';
const FETCH_TIMEOUT_MS = 15 * 1000;
const BOARD_BATCH_SIZE = 10;
const PROCESS_BOARD_DEBOUNCE_MS = 150;
const recentlyMergedHighlightTimeouts = new WeakMap();
const inflightBadgeMetrics = new Map();
let scheduledProcessBoardTimer = null;
let activeProcessBoardPromise = null;
let shouldRerunProcessBoard = false;

// ── 9.2 Seuils de couleur ────────────────────────────────────
function getBadgeClass(days) {
  if (days <= 9)  return 'ghx-ip-green';
  if (days <= 19) return 'ghx-ip-yellow';
  return 'ghx-ip-red';
}

function getTestBadgeClass(days) {
  return days <= 1 ? 'ghx-test-green' : 'ghx-test-red';
}

function getTestBadgeClassFromDurationMs(durationMs) {
  return durationMs <= DAY_IN_MS ? 'ghx-test-green' : 'ghx-test-red';
}

function getBadgeClassForPrefix(days, prefix, options = {}) {
  if (prefix === 'ghx-test') {
    if (options.exactDurationMs !== null && options.exactDurationMs !== undefined) {
      return getTestBadgeClassFromDurationMs(options.exactDurationMs);
    }
    return getTestBadgeClass(days);
  }
  return getBadgeClass(days).replace('ghx-ip', prefix);
}

function normalizeStatusLabel(label) {
  return typeof label === 'string' ? label.trim().toLowerCase() : '';
}

function normalizeIssueLabel(label) {
  return typeof label === 'string' ? label.trim().toLowerCase() : '';
}

function matchesNormalizedStatus(statuses, currentStatus) {
  const normalizedCurrentStatus = normalizeStatusLabel(currentStatus);
  if (!normalizedCurrentStatus) return false;

  return Array.from(statuses).some(
    status => normalizeStatusLabel(status) === normalizedCurrentStatus
  );
}

function toStatusSet(statuses) {
  if (statuses instanceof Set) return statuses;
  if (Array.isArray(statuses)) return new Set(statuses);
  return new Set([statuses]);
}

function shouldShowTestBadge(currentStatus) {
  return matchesNormalizedStatus(TEST_BADGE_STATUS_NAMES, currentStatus);
}

function isTestWorkflowStatus(status) {
  return matchesNormalizedStatus(TEST_BADGE_STATUS_NAMES, status);
}

function isFlowtimeStatus(currentStatus) {
  return matchesNormalizedStatus(FLOWTIME_STATUSES, currentStatus);
}

function getInProgressBadgeDisplay(currentStatus) {
  if (isFlowtimeStatus(currentStatus)) {
    return {
      textPrefix: 'Flowtime =',
      titlePrefix: 'Flowtime =',
    };
  }

  return {
    textPrefix: '🔧',
    titlePrefix: 'In Progress depuis',
  };
}

function extractLabelsFromIssueData(issueData) {
  return Array.isArray(issueData?.fields?.labels) ? issueData.fields.labels : [];
}

function hasIssueLabel(labels, targetLabel) {
  const normalizedTarget = normalizeIssueLabel(targetLabel);
  if (!normalizedTarget || !Array.isArray(labels)) return false;

  return labels.some(label => normalizeIssueLabel(label) === normalizedTarget);
}

function shouldHighlightPrioSemaine(hasPrioSemaine, currentStatus) {
  return Boolean(hasPrioSemaine)
    && !matchesNormalizedStatus(PRIO_SEMAINE_DISABLED_STATUSES, currentStatus);
}

function clearRecentlyMergedHighlightTimeout(card) {
  const timeoutId = recentlyMergedHighlightTimeouts.get(card);
  if (timeoutId !== undefined) {
    clearTimeout(timeoutId);
    recentlyMergedHighlightTimeouts.delete(card);
  }
}

function fetchWithTimeout(resource, options = {}, timeoutMs = FETCH_TIMEOUT_MS) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  return fetch(resource, {
    ...options,
    signal: controller.signal,
  }).catch(error => {
    if (error?.name === 'AbortError') {
      throw new Error(`Timeout après ${timeoutMs}ms pour ${resource}`);
    }

    throw error;
  }).finally(() => {
    clearTimeout(timeoutId);
  });
}

function isElementNode(node) {
  return Boolean(node) && node.nodeType === 1;
}

function nodeContainsIssueCard(node) {
  if (!isElementNode(node)) return false;

  return node.matches?.('.ghx-issue[data-issue-key]')
    || Boolean(node.querySelector?.('.ghx-issue[data-issue-key]'));
}

function hasRelevantBoardMutations(mutations = []) {
  return mutations.some(mutation => {
    const changedNodes = [
      ...(mutation.addedNodes ?? []),
      ...(mutation.removedNodes ?? []),
    ];

    return changedNodes.some(nodeContainsIssueCard);
  });
}

// ── 9.3 Extraction depuis changelog ──────────────────────────
/**
 * Retourne la date (Date) de la première entrée dans un statut cible,
 * ou null si l'issue n'y est jamais passée.
 * Les histories sont en ordre chronologique ascendant.
 */
function getFirstStatusDate(changelog, targetStatus) {
  if (!Array.isArray(changelog?.histories)) return null;

  const targetStatuses = toStatusSet(targetStatus);

  for (const history of changelog.histories) {
    for (const item of history.items ?? []) {
      if (item.field === 'status' && matchesNormalizedStatus(targetStatuses, item.toString)) {
        return new Date(history.created);
      }
    }
  }
  return null;
}

function getFirstInProgressDate(changelog) {
  return getFirstStatusDate(changelog, 'In Progress');
}

function getFirstInTestDate(changelog) {
  if (!Array.isArray(changelog?.histories)) return null;

  for (const history of changelog.histories) {
    for (const item of history.items ?? []) {
      if (item.field === 'status' && isTestWorkflowStatus(item.toString)) {
        return new Date(history.created);
      }
    }
  }

  return null;
}

function getFirstMergedDate(changelog) {
  return getFirstStatusDate(changelog, 'Merged');
}

function getFirstFlowtimeDate(changelog) {
  return getFirstStatusDate(changelog, FLOWTIME_STATUSES);
}

function getLastStatusDate(changelog, targetStatus) {
  if (!Array.isArray(changelog?.histories)) return null;

  const targetStatuses = toStatusSet(targetStatus);

  for (let i = changelog.histories.length - 1; i >= 0; i -= 1) {
    const history = changelog.histories[i];
    for (let j = (history.items?.length ?? 0) - 1; j >= 0; j -= 1) {
      const item = history.items[j];
      if (item.field === 'status' && matchesNormalizedStatus(targetStatuses, item.toString)) {
        return new Date(history.created);
      }
    }
  }

  return null;
}

function getLastMergedDate(changelog) {
  return getLastStatusDate(changelog, 'Merged');
}

function getRecentlyMergedUntil(lastMergedDate) {
  return lastMergedDate instanceof Date && !Number.isNaN(lastMergedDate.getTime())
    ? lastMergedDate.getTime() + MERGED_HIGHLIGHT_DURATION_MS
    : null;
}

function isRecentlyMerged(lastMergedDate, now = Date.now()) {
  const mergedUntil = getRecentlyMergedUntil(lastMergedDate);
  return mergedUntil !== null && now < mergedUntil;
}

function getElapsedDays(startDate, endTime = Date.now()) {
  return Math.max(0, Math.floor((endTime - startDate.getTime()) / DAY_IN_MS));
}

function getDaysInProgress(changelog, endTime = Date.now()) {
  const entryDate = getFirstInProgressDate(changelog);
  if (!entryDate) return null;

  const flowtimeDate = getFirstFlowtimeDate(changelog);
  const stopTime = flowtimeDate && flowtimeDate >= entryDate
    ? flowtimeDate.getTime()
    : endTime;

  return getElapsedDays(entryDate, stopTime);
}

function getDaysInTest(changelog, endTime = Date.now()) {
  const totalMs = getTimeInTestMs(changelog, endTime);
  if (totalMs === null) return null;

  return Math.max(0, Math.floor(totalMs / DAY_IN_MS));
}

function getTimeInTestMs(changelog, endTime = Date.now()) {
  const firstInTestDate = getFirstInTestDate(changelog);
  if (!firstInTestDate) return null;

  let totalMs = 0;
  let activeSince = null;

  for (const history of changelog.histories ?? []) {
    const createdAt = new Date(history.created).getTime();

    for (const item of history.items ?? []) {
      if (item.field !== 'status') continue;

      if (isTestWorkflowStatus(item.toString)) {
        activeSince = createdAt;
      }

      if (isTestWorkflowStatus(item.fromString) && activeSince !== null) {
        totalMs += Math.max(0, createdAt - activeSince);
        activeSince = null;
      }
    }
  }

  if (activeSince !== null) {
    totalMs += Math.max(0, endTime - activeSince);
  }

  return Math.max(0, totalMs);
}

function buildBadgeMetrics(changelog, endTime = Date.now()) {
  const inTestDurationMs = getTimeInTestMs(changelog, endTime);
  const lastMergedDate = getLastMergedDate(changelog);
  const recentlyMergedUntil = getRecentlyMergedUntil(lastMergedDate);
  return {
    inProgressDays: getDaysInProgress(changelog, endTime),
    inTestDays: inTestDurationMs === null ? null : Math.max(0, Math.floor(inTestDurationMs / DAY_IN_MS)),
    inTestDurationMs,
    isRecentlyMerged: isRecentlyMerged(lastMergedDate, endTime),
    recentlyMergedUntil,
  };
}

// ── 9.4 Fetch avec cache sessionStorage ──────────────────────
/**
 * Retourne les métriques de badges pour une issue.
 */
async function fetchBadgeMetrics(issueKey, currentStatus) {
  const emptyMetrics = {
    inProgressDays: null,
    inTestDays: null,
    inTestDurationMs: null,
    isRecentlyMerged: false,
    recentlyMergedUntil: null,
    currentStatus: currentStatus ?? null,
    labels: [],
    hasPrioSemaine: false,
  };

  // Statut exclu → pas de badge
  if (currentStatus && EXCLUDED_STATUSES.has(currentStatus)) return emptyMetrics;

  // Vérifier le cache sessionStorage
  const cacheKey = `badge_metrics_${issueKey}`;
  const cached = sessionStorage.getItem(cacheKey);
  if (cached) {
    try {
      const parsedCache = JSON.parse(cached);
      const {
        inProgressDays,
        inTestDays,
        inTestDurationMs,
        isRecentlyMerged,
        recentlyMergedUntil,
        currentStatus: cachedStatus,
        labels,
        hasPrioSemaine,
        timestamp,
      } = parsedCache;

      const hasCachedStatus = Object.prototype.hasOwnProperty.call(parsedCache, 'currentStatus');
      const isFreshCache = typeof timestamp === 'number' && Date.now() - timestamp < CACHE_TTL;

      if (!hasCachedStatus) {
        sessionStorage.removeItem(cacheKey);
      } else if (isFreshCache) {
        return {
          inProgressDays,
          inTestDays,
          inTestDurationMs,
          isRecentlyMerged: Boolean(isRecentlyMerged),
          recentlyMergedUntil: typeof recentlyMergedUntil === 'number' ? recentlyMergedUntil : null,
          currentStatus: cachedStatus ?? null,
          labels: Array.isArray(labels) ? labels : [],
          hasPrioSemaine: Boolean(hasPrioSemaine),
        };
      }
    } catch (_) {
      sessionStorage.removeItem(cacheKey);
    }
  }

  if (inflightBadgeMetrics.has(issueKey)) {
    return inflightBadgeMetrics.get(issueKey);
  }

  const requestPromise = (async () => {
    // Appel API Jira (cookies de session transmis automatiquement)
    const res = await fetchWithTimeout(
      `/rest/api/2/issue/${issueKey}?expand=changelog&fields=status,labels`,
      { credentials: 'include' }
    );

    if (!res.ok) {
      throw new Error(`API ${res.status} pour ${issueKey}`);
    }

    const data = await res.json();

    // Vérifier le statut courant retourné par l'API
    const apiStatus = data.fields?.status?.name;
    const labels = extractLabelsFromIssueData(data);
    const hasPrioSemaine = hasIssueLabel(labels, PRIO_SEMAINE_LABEL);

    if (apiStatus && EXCLUDED_STATUSES.has(apiStatus)) {
      return { ...emptyMetrics, currentStatus: apiStatus, labels, hasPrioSemaine };
    }

    const metrics = {
      ...buildBadgeMetrics(data.changelog, Date.now()),
      currentStatus: apiStatus ?? null,
      labels,
      hasPrioSemaine,
    };

    // Mettre en cache
    sessionStorage.setItem(cacheKey, JSON.stringify({ ...metrics, timestamp: Date.now() }));
    return metrics;
  })().finally(() => {
    inflightBadgeMetrics.delete(issueKey);
  });

  inflightBadgeMetrics.set(issueKey, requestPromise);
  return requestPromise;
}

async function fetchDaysInProgress(issueKey, currentStatus) {
  const { inProgressDays } = await fetchBadgeMetrics(issueKey, currentStatus);
  return inProgressDays;
}

async function fetchDaysInTest(issueKey, currentStatus) {
  const { inTestDays } = await fetchBadgeMetrics(issueKey, currentStatus);
  return inTestDays;
}

// ── 9.5 Injection du badge ────────────────────────────────────
/**
 * Synchronise un badge dans le footer de la carte.
 */
function syncBadge(card, {
  selector,
  baseClass,
  classPrefix,
  titlePrefix,
  icon,
  anchorSelectors,
}, days, options = {}) {
  const footer = card.querySelector('.ghx-card-footer');
  if (!footer) return;

  const existing = footer.querySelector(selector);
  if (days === null || days === undefined) {
    if (existing) existing.remove();
    return;
  }

  const badge = existing || document.createElement('span');
  badge.className = `${baseClass} ${getBadgeClassForPrefix(days, classPrefix, options)}`;
  badge.title = `${titlePrefix} ${days} jour${days > 1 ? 's' : ''}`;
  badge.textContent = `${icon} ${days}j`;

  if (existing) return;

  for (const anchorSelector of anchorSelectors) {
    const anchor = footer.querySelector(anchorSelector);
    if (anchor) {
      anchor.insertAdjacentElement('afterend', badge);
      return;
    }
  }

  footer.appendChild(badge);
}

function injectBadge(card, days, currentStatus = null) {
  const { textPrefix, titlePrefix } = getInProgressBadgeDisplay(currentStatus);
  syncBadge(card, {
    selector: '.ghx-ip-badge',
    baseClass: 'ghx-ip-badge',
    classPrefix: 'ghx-ip',
    titlePrefix,
    icon: textPrefix,
    anchorSelectors: ['.ghx-days'],
  }, days);
}

function injectTestBadge(card, days, inTestDurationMs = null, currentStatus = null) {
  const visibleDays = shouldShowTestBadge(currentStatus) ? days : null;

  syncBadge(card, {
    selector: '.ghx-test-badge',
    baseClass: 'ghx-test-badge',
    classPrefix: 'ghx-test',
    titlePrefix: 'In Test pendant',
    icon: '🧪',
    anchorSelectors: ['.ghx-ip-badge', '.ghx-days'],
  }, visibleDays, { exactDurationMs: inTestDurationMs });
}

function applyPrioSemaineStyle(card, hasPrioSemaine, currentStatus = null) {
  if (!card) return;

  card.classList.toggle(
    PRIO_SEMAINE_CARD_CLASS,
    shouldHighlightPrioSemaine(hasPrioSemaine, currentStatus)
  );
}

function applyRecentlyMergedStyle(card, isRecentlyMerged, recentlyMergedUntil = null) {
  if (!card) return;

  clearRecentlyMergedHighlightTimeout(card);
  card.classList.toggle(RECENTLY_MERGED_CARD_CLASS, Boolean(isRecentlyMerged));

  if (!isRecentlyMerged || typeof recentlyMergedUntil !== 'number') return;

  const delay = Math.max(0, recentlyMergedUntil - Date.now());
  const timeoutId = setTimeout(() => {
    card.classList.remove(RECENTLY_MERGED_CARD_CLASS);
    recentlyMergedHighlightTimeouts.delete(card);
  }, delay);

  recentlyMergedHighlightTimeouts.set(card, timeoutId);
}

function syncBadges(card, metrics) {
  injectBadge(card, metrics.inProgressDays, metrics.currentStatus);
  injectTestBadge(card, metrics.inTestDays, metrics.inTestDurationMs, metrics.currentStatus);
  applyPrioSemaineStyle(card, metrics.hasPrioSemaine, metrics.currentStatus);
  applyRecentlyMergedStyle(card, metrics.isRecentlyMerged, metrics.recentlyMergedUntil);
}

// ── 9.6 Traitement du board ───────────────────────────────────
/**
 * Parcourt toutes les cartes visibles, ignore celles déjà traitées,
 * et injecte les badges par batch de 10 max (anti rate-limiting).
 */
async function processBoard() {
  const toProcess = Array.from(document.querySelectorAll('.ghx-issue[data-issue-key]'));

  if (toProcess.length === 0) return;

  // Traitement par batch limité
  for (let i = 0; i < toProcess.length; i += BOARD_BATCH_SIZE) {
    const batch = toProcess.slice(i, i + BOARD_BATCH_SIZE);

    await Promise.all(batch.map(async card => {
      if (!card.isConnected) return;

      const key = card.dataset.issueKey;
      if (!key) return;

      try {
        // currentStatus à null → l'API décidera via fields.status.name
        const metrics = await fetchBadgeMetrics(key, null);
        if (!card.isConnected) return;
        syncBadges(card, metrics);
      } catch (e) {
        console.warn(`[IP-Days] Erreur sur ${key}:`, e);
      }
    }));
  }
}

function runProcessBoardCycle() {
  if (activeProcessBoardPromise) {
    shouldRerunProcessBoard = true;
    return activeProcessBoardPromise;
  }

  activeProcessBoardPromise = (async () => {
    do {
      shouldRerunProcessBoard = false;
      await processBoard();
    } while (shouldRerunProcessBoard);
  })().finally(() => {
    activeProcessBoardPromise = null;
  });

  return activeProcessBoardPromise;
}

function scheduleProcessBoard({ immediate = false } = {}) {
  if (scheduledProcessBoardTimer !== null) {
    clearTimeout(scheduledProcessBoardTimer);
    scheduledProcessBoardTimer = null;
  }

  if (immediate) {
    return runProcessBoardCycle();
  }

  scheduledProcessBoardTimer = setTimeout(() => {
    scheduledProcessBoardTimer = null;
    void runProcessBoardCycle();
  }, PROCESS_BOARD_DEBOUNCE_MS);

  return Promise.resolve();
}

function handleBoardMutations(mutations) {
  if (!hasRelevantBoardMutations(mutations)) return;
  void scheduleProcessBoard();
}

// ── 9.7 MutationObserver et initialisation ────────────────────

/* istanbul ignore next */
if (typeof module !== 'undefined') {
  // Mode Node.js / Jest — export des fonctions pures uniquement
  module.exports = {
    EXCLUDED_STATUSES,
    CACHE_TTL,
    DAY_IN_MS,
    TEST_BADGE_STATUS_NAMES,
    PRIO_SEMAINE_LABEL,
    PRIO_SEMAINE_CARD_CLASS,
    PRIO_SEMAINE_DISABLED_STATUSES,
    FLOWTIME_STATUSES,
    MERGED_HIGHLIGHT_DURATION_MS,
    RECENTLY_MERGED_CARD_CLASS,
    FETCH_TIMEOUT_MS,
    BOARD_BATCH_SIZE,
    PROCESS_BOARD_DEBOUNCE_MS,
    getFirstStatusDate,
    getBadgeClass,
    getTestBadgeClass,
    getTestBadgeClassFromDurationMs,
    getBadgeClassForPrefix,
    normalizeStatusLabel,
    normalizeIssueLabel,
    matchesNormalizedStatus,
    shouldShowTestBadge,
    isTestWorkflowStatus,
    isFlowtimeStatus,
    getInProgressBadgeDisplay,
    extractLabelsFromIssueData,
    hasIssueLabel,
    shouldHighlightPrioSemaine,
    clearRecentlyMergedHighlightTimeout,
    fetchWithTimeout,
    hasRelevantBoardMutations,
    getFirstInProgressDate,
    getFirstInTestDate,
    getFirstMergedDate,
    getFirstFlowtimeDate,
    getLastStatusDate,
    getLastMergedDate,
    getRecentlyMergedUntil,
    isRecentlyMerged,
    getElapsedDays,
    getDaysInProgress,
    getDaysInTest,
    getTimeInTestMs,
    buildBadgeMetrics,
    fetchBadgeMetrics,
    fetchDaysInProgress,
    fetchDaysInTest,
    syncBadge,
    injectBadge,
    injectTestBadge,
    applyPrioSemaineStyle,
    applyRecentlyMergedStyle,
    syncBadges,
    processBoard,
    scheduleProcessBoard,
    handleBoardMutations,
  };
} else {
  // Mode navigateur — lancement réel
  void scheduleProcessBoard({ immediate: true });

  const pool = document.getElementById('ghx-pool');
  if (pool) {
    const observer = new MutationObserver(handleBoardMutations);
    observer.observe(pool, { childList: true, subtree: true });
  } else {
    const waitForPool = new MutationObserver(mutations => {
      const p = document.getElementById('ghx-pool');
      if (p && hasRelevantBoardMutations(mutations)) {
        waitForPool.disconnect();
        const observer = new MutationObserver(handleBoardMutations);
        observer.observe(p, { childList: true, subtree: true });
        void scheduleProcessBoard({ immediate: true });
      }
    });
    waitForPool.observe(document.body, { childList: true, subtree: true });
  }
}
