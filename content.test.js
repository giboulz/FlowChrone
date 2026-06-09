/**
 * Tests Jest — Jira Days In Progress (content.js)
 * Basés sur les spécifications fonctionnelles v1.1
 * Navigateurs supportés : Chrome (MV3) · Firefox (MV3)
 */

const path = require('path');
const fs   = require('fs');

const {
  EXCLUDED_STATUSES,
  CACHE_TTL,
  DAY_IN_MS,
  TEST_BADGE_STATUS_NAME,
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
  hasRelevantBoardMutations,
  getFirstInProgressDate,
  getFirstInTestDate,
  getFirstMergedDate,
  getFirstFlowtimeDate,
  getLastStatusDate,
  getLastMergedDate,
  getRecentlyMergedUntil,
  isRecentlyMerged,
  getDaysInProgress,
  getDaysInTest,
  getTimeInTestMs,
  buildBadgeMetrics,
  fetchBadgeMetrics,
  fetchDaysInProgress,
  fetchDaysInTest,
  injectBadge,
  injectTestBadge,
  applyPrioSemaineStyle,
  applyRecentlyMergedStyle,
  syncBadges,
  processBoard,
} = require('./content');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Crée une carte DOM simulant une carte Jira */
function makeCard({ withFooter = true, withGhxDays = true, withBadge = false, withTestBadge = false } = {}) {
  const card = document.createElement('div');
  card.className = 'ghx-issue';
  card.dataset.issueKey = 'IVTS-000001';

  if (withFooter) {
    const footer = document.createElement('div');
    footer.className = 'ghx-card-footer';

    if (withGhxDays) {
      const ghxDays = document.createElement('div');
      ghxDays.className = 'ghx-days';
      ghxDays.title = '2 days in this column';
      footer.appendChild(ghxDays);
    }

    if (withBadge) {
      const badge = document.createElement('span');
      badge.className = 'ghx-ip-badge ghx-ip-green';
      footer.appendChild(badge);
    }

    if (withTestBadge) {
      const testBadge = document.createElement('span');
      testBadge.className = 'ghx-test-badge ghx-test-green';
      footer.appendChild(testBadge);
    }

    card.appendChild(footer);
  }

  return card;
}

/** Construit un objet changelog avec une transition "In Progress" */
function makeChangelog(entries = []) {
  return {
    histories: entries.map(({ fromString, toString, created, field = 'status' }) => ({
      created,
      items: [{ field, fieldtype: 'jira', fromString, toString }],
    })),
  };
}

/** Réponse API Jira complète */
function makeApiResponse(statusName, changelog, labels = []) {
  return {
    fields: { status: { name: statusName }, labels },
    changelog,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 9.2 — getBadgeClass
// ─────────────────────────────────────────────────────────────────────────────

describe('getBadgeClass — seuils de couleur (spec v1.1 §5.2 / §9.2)', () => {
  // Frontières exactes : 0, 9, 10, 19, 20

  test('0 jour → vert', () => {
    expect(getBadgeClass(0)).toBe('ghx-ip-green');
  });

  test('5 jours → vert', () => {
    expect(getBadgeClass(5)).toBe('ghx-ip-green');
  });

  test('9 jours (borne haute vert) → vert', () => {
    expect(getBadgeClass(9)).toBe('ghx-ip-green');
  });

  test('10 jours (borne basse orange) → yellow', () => {
    expect(getBadgeClass(10)).toBe('ghx-ip-yellow');
  });

  test('15 jours → yellow', () => {
    expect(getBadgeClass(15)).toBe('ghx-ip-yellow');
  });

  test('19 jours (borne haute orange) → yellow', () => {
    expect(getBadgeClass(19)).toBe('ghx-ip-yellow');
  });

  test('20 jours (borne basse rouge) → red', () => {
    expect(getBadgeClass(20)).toBe('ghx-ip-red');
  });

  test('50 jours → red', () => {
    expect(getBadgeClass(50)).toBe('ghx-ip-red');
  });

  test('100 jours → red', () => {
    expect(getBadgeClass(100)).toBe('ghx-ip-red');
  });

  test('badge In Test reste vert jusqu’à 1 jour', () => {
    expect(getTestBadgeClass(0)).toBe('ghx-test-green');
    expect(getTestBadgeClass(1)).toBe('ghx-test-green');
  });

  test('badge In Test devient rouge au-dessus de 1 jour', () => {
    expect(getTestBadgeClass(2)).toBe('ghx-test-red');
  });

  test('badge In Test devient rouge dès que la durée exacte dépasse 24h', () => {
    expect(getTestBadgeClassFromDurationMs(DAY_IN_MS)).toBe('ghx-test-green');
    expect(getTestBadgeClassFromDurationMs(DAY_IN_MS + (60 * 60 * 1000))).toBe('ghx-test-red');
  });

  test('normalise un statut Jira de manière tolérante', () => {
    expect(normalizeStatusLabel('  Ready for test  ')).toBe('ready for test');
  });

  test('normalise un label Jira de manière tolérante', () => {
    expect(normalizeIssueLabel('  PRIO_SEMAINE  ')).toBe('prio_semaine');
  });

  test('autorise le badge In Test pour les statuts "Ready for test" et "In Test"', () => {
    expect(shouldShowTestBadge('Ready for test')).toBe(true);
    expect(shouldShowTestBadge('  Ready for test ')).toBe(true);
    expect(shouldShowTestBadge('In Test')).toBe(true);
    expect(shouldShowTestBadge('  in test ')).toBe(true);
    expect(shouldShowTestBadge('Review')).toBe(false);
  });

  test('exporte l’ensemble des statuts autorisés pour le badge test', () => {
    expect(TEST_BADGE_STATUS_NAMES.has('Ready for test')).toBe(true);
    expect(TEST_BADGE_STATUS_NAMES.has('In Test')).toBe(true);
  });

  test('reconnaît les statuts Jira de la phase de test', () => {
    expect(isTestWorkflowStatus('Ready for test')).toBe(true);
    expect(isTestWorkflowStatus('In Test')).toBe(true);
    expect(isTestWorkflowStatus('Done')).toBe(false);
  });

  test('exporte la constante du label PRIO_SEMAINE', () => {
    expect(PRIO_SEMAINE_LABEL).toBe('PRIO_SEMAINE');
  });

  test('exporte les statuts qui désactivent le dégradé PRIO_SEMAINE', () => {
    expect(PRIO_SEMAINE_DISABLED_STATUSES.has('Merged')).toBe(true);
    expect(PRIO_SEMAINE_DISABLED_STATUSES.has('Ready to Prod')).toBe(true);
  });

  test('exporte les statuts qui activent l’affichage Flowtime', () => {
    expect(FLOWTIME_STATUSES.has('Merged')).toBe(true);
    expect(FLOWTIME_STATUSES.has('Ready to Prod')).toBe(true);
  });

  test('exporte la durée de mise en valeur des cartes Merged récentes', () => {
    expect(MERGED_HIGHLIGHT_DURATION_MS).toBe(24 * 60 * 60 * 1000);
  });

  test('exporte la taille de batch du traitement board', () => {
    expect(BOARD_BATCH_SIZE).toBe(10);
  });

  test('exporte le debounce du traitement board', () => {
    expect(PROCESS_BOARD_DEBOUNCE_MS).toBe(150);
  });

  test('exporte le timeout réseau des requêtes Jira', () => {
    expect(FETCH_TIMEOUT_MS).toBe(15 * 1000);
  });

  test('exporte la classe CSS des cartes Merged récentes', () => {
    expect(RECENTLY_MERGED_CARD_CLASS).toBe('ghx-recently-merged');
  });

  test('détecte le statut Flowtime au statut Merged', () => {
    expect(isFlowtimeStatus('Merged')).toBe(true);
    expect(isFlowtimeStatus('Ready to Prod')).toBe(true);
    expect(isFlowtimeStatus('Review')).toBe(false);
  });

  test('peut vérifier un statut dans un ensemble avec normalisation', () => {
    expect(matchesNormalizedStatus(FLOWTIME_STATUSES, '  ready to prod ')).toBe(true);
    expect(matchesNormalizedStatus(PRIO_SEMAINE_DISABLED_STATUSES, 'Review')).toBe(false);
  });

  test('renvoie le bon affichage pour le badge flow selon le statut', () => {
    expect(getInProgressBadgeDisplay('Merged')).toEqual({
      textPrefix: 'Flowtime =',
      titlePrefix: 'Flowtime =',
    });
    expect(getInProgressBadgeDisplay('Ready to Prod')).toEqual({
      textPrefix: 'Flowtime =',
      titlePrefix: 'Flowtime =',
    });
    expect(getInProgressBadgeDisplay('Review')).toEqual({
      textPrefix: '🔧',
      titlePrefix: 'In Progress depuis',
    });
  });

  test('peut dériver une classe pour le badge In Test', () => {
    expect(getBadgeClassForPrefix(2, 'ghx-test')).toBe('ghx-test-red');
  });

  test('peut dériver une classe rouge pour In Test même si la valeur affichée reste 1 jour', () => {
    expect(getBadgeClassForPrefix(1, 'ghx-test', { exactDurationMs: DAY_IN_MS + (60 * 60 * 1000) })).toBe('ghx-test-red');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9.3 — getFirstInProgressDate
// ─────────────────────────────────────────────────────────────────────────────

describe('getFirstInProgressDate — extraction changelog (spec v1.1 §4.1 / §9.3)', () => {

  test('retourne la date de la première transition vers "In Progress"', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T09:49:09.546+0100' },
    ]);
    const result = getFirstInProgressDate(changelog);
    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe(new Date('2026-03-18T09:49:09.546+0100').toISOString());
  });

  test('retourne null si histories est vide', () => {
    const changelog = { histories: [] };
    expect(getFirstInProgressDate(changelog)).toBeNull();
  });

  test('retourne null si aucune transition vers "In Progress"', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'Review', created: '2026-03-10T10:00:00.000Z' },
      { fromString: 'Review', toString: 'Done', created: '2026-03-12T10:00:00.000Z' },
    ]);
    expect(getFirstInProgressDate(changelog)).toBeNull();
  });

  test('retourne la PREMIÈRE occurrence si plusieurs transitions In Progress (spec §4.1)', () => {
    const changelog = makeChangelog([
      { fromString: 'To do',       toString: 'In Progress', created: '2026-01-01T08:00:00.000Z' },
      { fromString: 'In Progress', toString: 'Review',      created: '2026-01-05T08:00:00.000Z' },
      { fromString: 'Review',      toString: 'In Progress', created: '2026-01-10T08:00:00.000Z' }, // 2e passage
    ]);
    const result = getFirstInProgressDate(changelog);
    expect(result.toISOString()).toBe(new Date('2026-01-01T08:00:00.000Z').toISOString());
  });

  test('ignore les items où field !== "status"', () => {
    const changelog = {
      histories: [{
        created: '2026-03-18T09:49:09.546+0100',
        items: [
          { field: 'assignee', fieldtype: 'jira', fromString: null, toString: 'In Progress' }, // piège
          { field: 'status',   fieldtype: 'jira', fromString: 'To do', toString: 'Review' },
        ],
      }],
    };
    expect(getFirstInProgressDate(changelog)).toBeNull();
  });

  test('ignore les transitions status dont toString !== "In Progress"', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'Review', created: '2026-03-18T09:49:09.546+0100' },
    ]);
    expect(getFirstInProgressDate(changelog)).toBeNull();
  });

  test('cas réel validé : IVTS-102492 — 2026-03-18 → 3 jours au 2026-03-21', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T09:49:09.546+0100' },
    ]);
    const date = getFirstInProgressDate(changelog);
    const now = new Date('2026-03-21T12:00:00.000Z');
    const diffDays = Math.floor((now - date) / 86400000);
    expect(diffDays).toBe(3);
  });
});

describe('getFirstInTestDate — extraction changelog In Test', () => {

  test('retourne la date de la première transition vers "In Test"', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-19T09:49:09.546+0100' },
    ]);
    const result = getFirstInTestDate(changelog);
    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe(new Date('2026-03-19T09:49:09.546+0100').toISOString());
  });

  test('retourne null si aucune transition vers "In Test"', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'Ready to Merge', created: '2026-03-19T09:49:09.546+0100' },
    ]);
    expect(getFirstInTestDate(changelog)).toBeNull();
  });

  test('retourne la PREMIÈRE occurrence si plusieurs passages en In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-10T08:00:00.000Z' },
      { fromString: 'In Test', toString: 'Review', created: '2026-03-12T08:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-15T08:00:00.000Z' },
    ]);
    expect(getFirstInTestDate(changelog)?.toISOString()).toBe('2026-03-10T08:00:00.000Z');
  });

  test('reconnaît aussi une première transition vers "Ready for test"', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'Ready for test', created: '2026-03-19T09:49:09.546+0100' },
    ]);
    const result = getFirstInTestDate(changelog);
    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe(new Date('2026-03-19T09:49:09.546+0100').toISOString());
  });
});

describe('getFirstMergedDate — extraction de la première fusion (spec v1.2 §4.2)', () => {

  test('retourne la date de la première transition vers "Merged"', () => {
    const changelog = makeChangelog([
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-19T09:00:00.000Z' },
      { fromString: 'Merged', toString: 'Ready to Prod', created: '2026-03-20T09:00:00.000Z' },
    ]);

    const result = getFirstMergedDate(changelog);
    expect(result).toBeInstanceOf(Date);
    expect(result.toISOString()).toBe('2026-03-19T09:00:00.000Z');
  });

  test('retourne null si l\'issue n\'est jamais passée par "Merged"', () => {
    const changelog = makeChangelog([
      { fromString: 'In Progress', toString: 'Review', created: '2026-03-19T09:00:00.000Z' },
    ]);

    expect(getFirstMergedDate(changelog)).toBeNull();
  });

  test('getFirstStatusDate permet de cibler n\'importe quel statut', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T09:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-19T09:00:00.000Z' },
    ]);

    expect(getFirstStatusDate(changelog, 'Merged')?.toISOString()).toBe('2026-03-19T09:00:00.000Z');
  });

  test('getFirstStatusDate normalise la casse et les espaces du statut ciblé', () => {
    const changelog = makeChangelog([
      { fromString: 'Ready to Merge', toString: ' merged ', created: '2026-03-19T09:00:00.000Z' },
    ]);

    expect(getFirstStatusDate(changelog, 'Merged')?.toISOString()).toBe('2026-03-19T09:00:00.000Z');
    expect(getFirstMergedDate(changelog)?.toISOString()).toBe('2026-03-19T09:00:00.000Z');
  });

  test('getFirstFlowtimeDate retourne aussi la première entrée en Ready to Prod', () => {
    const changelog = makeChangelog([
      { fromString: 'In Progress', toString: 'Ready to Prod', created: '2026-03-19T09:00:00.000Z' },
    ]);

    expect(getFirstFlowtimeDate(changelog)?.toISOString()).toBe('2026-03-19T09:00:00.000Z');
  });

  test('getLastStatusDate permet de récupérer la dernière transition vers un statut', () => {
    const changelog = makeChangelog([
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-18T09:00:00.000Z' },
      { fromString: 'Merged', toString: 'Ready to Prod', created: '2026-03-19T09:00:00.000Z' },
      { fromString: 'Ready to Prod', toString: 'Merged', created: '2026-03-20T09:00:00.000Z' },
    ]);

    expect(getLastStatusDate(changelog, 'Merged')?.toISOString()).toBe('2026-03-20T09:00:00.000Z');
    expect(getLastMergedDate(changelog)?.toISOString()).toBe('2026-03-20T09:00:00.000Z');
  });
});

describe('getDaysInProgress / getDaysInTest — calcul des durées métier', () => {
  const now = new Date('2026-03-21T12:00:00.000Z').getTime();

  test('getDaysInProgress reste figé à la première entrée en Merged', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-15T12:00:00.000Z' },
      { fromString: 'Merged', toString: 'Ready to Prod', created: '2026-03-16T12:00:00.000Z' },
    ]);

    expect(getDaysInProgress(changelog, now)).toBe(5);
  });

  test('getDaysInProgress reste figé même si le changelog contient "merged" avec une casse différente', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: ' merged ', created: '2026-03-15T12:00:00.000Z' },
    ]);

    expect(getDaysInProgress(changelog, now)).toBe(5);
  });

  test('getDaysInProgress se fige aussi à la première entrée en Ready to Prod', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Review', toString: 'Ready to Prod', created: '2026-03-15T12:00:00.000Z' },
    ]);

    expect(getDaysInProgress(changelog, now)).toBe(5);
  });

  test('getDaysInTest retourne null si l\'issue n\'est jamais passée par In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'In Progress', toString: 'Review', created: '2026-03-10T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBeNull();
  });

  test('getDaysInTest calcule le temps du passage terminé en In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-12T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-15T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBe(3);
  });

  test('getDaysInTest cumule plusieurs passages en In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Review', created: '2026-03-11T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-14T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-16T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBe(3);
  });

  test('getDaysInTest continue jusqu\'à maintenant si le ticket est encore en In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-20T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBe(1);
  });

  test('getDaysInTest continue aussi jusqu\'à maintenant si le ticket est encore en Ready for test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'Ready for test', created: '2026-03-20T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBe(1);
  });

  test('getDaysInTest cumule un passage Ready for test puis In Test', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'Ready for test', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Ready for test', toString: 'Review', created: '2026-03-11T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-14T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-16T12:00:00.000Z' },
    ]);

    expect(getDaysInTest(changelog, now)).toBe(3);
  });

  test('getTimeInTestMs conserve la durée exacte au-delà du jour affiché', () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-20T11:00:00.000Z' },
    ]);

    expect(getTimeInTestMs(changelog, now)).toBe(DAY_IN_MS + (60 * 60 * 1000));
    expect(getDaysInTest(changelog, now)).toBe(1);
  });

  test('buildBadgeMetrics combine les deux badges dans un seul objet', () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-12T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-15T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-18T12:00:00.000Z' },
    ]);

    expect(buildBadgeMetrics(changelog, now)).toEqual({
      inProgressDays: 8,
      inTestDays: 3,
      inTestDurationMs: 3 * DAY_IN_MS,
      isRecentlyMerged: false,
      recentlyMergedUntil: new Date('2026-03-19T12:00:00.000Z').getTime(),
    });
    expect(DAY_IN_MS).toBe(24 * 60 * 60 * 1000);
  });

  test('getRecentlyMergedUntil calcule la fin de mise en valeur 24h après Merged', () => {
    const mergedDate = new Date('2026-03-20T18:30:00.000Z');
    expect(getRecentlyMergedUntil(mergedDate)).toBe(new Date('2026-03-21T18:30:00.000Z').getTime());
  });

  test('isRecentlyMerged retourne true avant 24h puis false à 24h', () => {
    const mergedDate = new Date('2026-03-20T12:00:00.000Z');
    expect(isRecentlyMerged(mergedDate, new Date('2026-03-21T11:59:59.999Z').getTime())).toBe(true);
    expect(isRecentlyMerged(mergedDate, new Date('2026-03-21T12:00:00.000Z').getTime())).toBe(false);
  });
});

describe('labels Jira — extraction et détection PRIO_SEMAINE', () => {
  test('extrait les labels de la réponse Jira', () => {
    expect(extractLabelsFromIssueData(makeApiResponse('In Progress', makeChangelog(), ['PRIO_SEMAINE', 'AUTRE']))).toEqual(['PRIO_SEMAINE', 'AUTRE']);
  });

  test('retourne un tableau vide si les labels sont absents', () => {
    expect(extractLabelsFromIssueData({ fields: { status: { name: 'In Progress' } } })).toEqual([]);
  });

  test('détecte PRIO_SEMAINE de manière insensible à la casse', () => {
    expect(hasIssueLabel(['prio_semaine', 'AUTRE'], 'PRIO_SEMAINE')).toBe(true);
  });

  test('retourne false si le label recherché est absent', () => {
    expect(hasIssueLabel(['AUTRE'], 'PRIO_SEMAINE')).toBe(false);
  });

  test('désactive la mise en valeur PRIO_SEMAINE quand le statut est Merged', () => {
    expect(shouldHighlightPrioSemaine(true, 'Merged')).toBe(false);
    expect(shouldHighlightPrioSemaine(true, 'Ready to Prod')).toBe(false);
    expect(shouldHighlightPrioSemaine(true, 'In Progress')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// EXCLUDED_STATUSES — liste des statuts exclus
// ─────────────────────────────────────────────────────────────────────────────

describe('EXCLUDED_STATUSES — statuts masquant le badge (spec v1.1 §5.1 / §9.1)', () => {

  const masques = ['Done', 'Aborted', 'Backlog', 'maturation', 'In Maturation', 'To do'];
  const affiches = ['In Progress', 'Review', 'In Test', 'Ready to Merge', 'Merged',
                    'Ready to Prod', 'FT à activer', 'Dev Reviewing', 'Ready for Test'];

  masques.forEach(status => {
    test(`"${status}" est exclu (badge masqué)`, () => {
      expect(EXCLUDED_STATUSES.has(status)).toBe(true);
    });
  });

  affiches.forEach(status => {
    test(`"${status}" n'est pas exclu (badge affiché)`, () => {
      expect(EXCLUDED_STATUSES.has(status)).toBe(false);
    });
  });

  test('la casse est respectée — "done" (minuscule) n\'est PAS exclu', () => {
    expect(EXCLUDED_STATUSES.has('done')).toBe(false);
  });

  test('la casse est respectée — "DONE" (majuscule) n\'est PAS exclu', () => {
    expect(EXCLUDED_STATUSES.has('DONE')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9.4 — fetchDaysInProgress
// ─────────────────────────────────────────────────────────────────────────────

describe('fetchBadgeMetrics / wrappers — cache + appel API', () => {

  beforeEach(() => {
    // Vider le sessionStorage avant chaque test
    sessionStorage.clear();
    // Mocker fetch globalement
    global.fetch = jest.fn();
    // Date fixe : 2026-03-21 12:00:00 UTC
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-21T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  // ── Statuts exclus ────────────────────────────────────────────

  test('retourne des métriques vides immédiatement si currentStatus est exclu (sans appel API)', async () => {
    const result = await fetchBadgeMetrics('IVTS-001', 'Done');
    expect(result).toEqual({ inProgressDays: null, inTestDays: null, inTestDurationMs: null, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'Done', labels: [], hasPrioSemaine: false });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('fetchDaysInProgress retourne null si currentStatus = "Aborted"', async () => {
    const result = await fetchDaysInProgress('IVTS-001', 'Aborted');
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('fetchDaysInTest retourne null si currentStatus = "To do"', async () => {
    const result = await fetchDaysInTest('IVTS-001', 'To do');
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // ── Cache hit ─────────────────────────────────────────────────

  test('retourne les métriques du cache si TTL non expiré', async () => {
    const cacheKey = 'badge_metrics_IVTS-002';
    sessionStorage.setItem(cacheKey, JSON.stringify({
      inProgressDays: 5,
      inTestDays: 2,
      inTestDurationMs: 2 * DAY_IN_MS,
      isRecentlyMerged: true,
      recentlyMergedUntil: Date.now() + 1000,
      currentStatus: 'Ready for test',
      labels: ['PRIO_SEMAINE'],
      hasPrioSemaine: true,
      timestamp: Date.now() - 1000,
    }));

    const result = await fetchBadgeMetrics('IVTS-002', null);
    expect(result).toEqual({ inProgressDays: 5, inTestDays: 2, inTestDurationMs: 2 * DAY_IN_MS, isRecentlyMerged: true, recentlyMergedUntil: Date.now() + 1000, currentStatus: 'Ready for test', labels: ['PRIO_SEMAINE'], hasPrioSemaine: true });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('ignore un ancien cache sans currentStatus et refetch pour restaurer le libellé Flowtime', async () => {
    const cacheKey = 'badge_metrics_IVTS-LEGACY';
    sessionStorage.setItem(cacheKey, JSON.stringify({
      inProgressDays: 5,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: false,
      recentlyMergedUntil: null,
      timestamp: Date.now() - 1000,
    }));

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-15T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-20T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Merged', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-LEGACY', null);

    expect(global.fetch).toHaveBeenCalledTimes(1);
    expect(result.currentStatus).toBe('Merged');
    expect(result.inProgressDays).toBe(5);
  });

  test('ignore le cache si TTL expiré et refetch', async () => {
    const cacheKey = 'badge_metrics_IVTS-003';
    // Cache expiré : timestamp = il y a 6 minutes
    sessionStorage.setItem(cacheKey, JSON.stringify({
      inProgressDays: 3,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: false,
      recentlyMergedUntil: null,
      currentStatus: 'Review',
      labels: [],
      hasPrioSemaine: false,
      timestamp: Date.now() - (CACHE_TTL + 60_000),
    }));

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-003', null);
    expect(result).toEqual({ inProgressDays: 3, inTestDays: null, inTestDurationMs: null, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'In Progress', labels: [], hasPrioSemaine: false });
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('ignore le cache si JSON corrompu et refetch', async () => {
    const cacheKey = 'badge_metrics_IVTS-004';
    sessionStorage.setItem(cacheKey, 'INVALID_JSON{{{');

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-20T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-21T06:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-004', null);
    expect(result).toEqual({ inProgressDays: 1, inTestDays: 0, inTestDurationMs: 21600000, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'In Progress', labels: [], hasPrioSemaine: false });
  });

  // ── Cache miss → appel API ────────────────────────────────────

  test('appelle l\'API Jira avec les bons paramètres (spec §3.2)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    await fetchBadgeMetrics('IVTS-102492', null);

    expect(global.fetch).toHaveBeenCalledWith(
      '/rest/api/2/issue/IVTS-102492?expand=changelog&fields=status,labels',
      expect.objectContaining({
        credentials: 'include',
        signal: expect.any(Object),
      })
    );
  });

  test('abandonne une requête Jira trop lente avec un message explicite', async () => {
    global.fetch.mockImplementation((_, options = {}) => new Promise((_, reject) => {
      options.signal?.addEventListener('abort', () => {
        const abortError = new Error('aborted');
        abortError.name = 'AbortError';
        reject(abortError);
      }, { once: true });
    }));

    const promise = fetchBadgeMetrics('IVTS-TIMEOUT', null);
    const assertion = expect(promise).rejects.toThrow(
      `Timeout après ${FETCH_TIMEOUT_MS}ms pour /rest/api/2/issue/IVTS-TIMEOUT?expand=changelog&fields=status,labels`
    );

    await jest.advanceTimersByTimeAsync(FETCH_TIMEOUT_MS);
    await assertion;
  });

  test('déduplique les requêtes simultanées pour une même issue', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);

    let resolveFetch;
    global.fetch.mockImplementation(() => new Promise(resolve => {
      resolveFetch = () => resolve({
        ok: true,
        json: async () => makeApiResponse('In Progress', changelog),
      });
    }));

    const firstPromise = fetchBadgeMetrics('IVTS-DUPE', null);
    const secondPromise = fetchBadgeMetrics('IVTS-DUPE', null);

    expect(global.fetch).toHaveBeenCalledTimes(1);

    resolveFetch();

    await expect(firstPromise).resolves.toEqual({
      inProgressDays: 3,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: false,
      recentlyMergedUntil: null,
      currentStatus: 'In Progress',
      labels: [],
      hasPrioSemaine: false,
    });

    await expect(secondPromise).resolves.toEqual({
      inProgressDays: 3,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: false,
      recentlyMergedUntil: null,
      currentStatus: 'In Progress',
      labels: [],
      hasPrioSemaine: false,
    });
  });

  test('retourne les deux métriques quand le ticket est en In Test', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-20T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Test', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-102492', null);
    expect(result).toEqual({ inProgressDays: 3, inTestDays: 1, inTestDurationMs: DAY_IN_MS, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'In Test', labels: [], hasPrioSemaine: false });
  });

  test('retourne hasPrioSemaine à true quand le label PRIO_SEMAINE est présent', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog, ['PRIO_SEMAINE', 'AUTRE']),
    });

    const result = await fetchBadgeMetrics('IVTS-PRIO', null);
    expect(result).toEqual({ inProgressDays: 3, inTestDays: null, inTestDurationMs: null, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'In Progress', labels: ['PRIO_SEMAINE', 'AUTRE'], hasPrioSemaine: true });
  });

  test('retourne isRecentlyMerged à true si la transition Merged date de moins de 24h', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-19T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-21T06:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Merged', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-RECENT-MERGED', null);
    expect(result).toEqual({
      inProgressDays: 1,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: true,
      recentlyMergedUntil: new Date('2026-03-22T06:00:00.000Z').getTime(),
      currentStatus: 'Merged',
      labels: [],
      hasPrioSemaine: false,
    });
  });

  test('fige In Progress à Merged mais conserve la durée réellement passée en In Test', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-12T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-15T12:00:00.000Z' },
      { fromString: 'Ready to Merge', toString: 'Merged', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Merged', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-MERGED', null);
    expect(result).toEqual({ inProgressDays: 8, inTestDays: 3, inTestDurationMs: 3 * DAY_IN_MS, isRecentlyMerged: false, recentlyMergedUntil: new Date('2026-03-19T12:00:00.000Z').getTime(), currentStatus: 'Merged', labels: [], hasPrioSemaine: false });
  });

  test('cumule plusieurs passages en In Test', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-12T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Review', created: '2026-03-13T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-14T12:00:00.000Z' },
      { fromString: 'In Test', toString: 'Ready to Merge', created: '2026-03-16T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Ready to Merge', changelog),
    });

    const result = await fetchDaysInTest('IVTS-AFTER-MERGE', null);
    expect(result).toBe(3);
  });

  test('retourne 0 si l\'issue est passée In Test aujourd\'hui', async () => {
    const changelog = makeChangelog([
      { fromString: 'Review', toString: 'In Test', created: '2026-03-21T06:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Test', changelog),
    });

    const result = await fetchDaysInTest('IVTS-TODAY', null);
    expect(result).toBe(0);
  });

  test('retourne des métriques vides si l\'API retourne un statut exclu', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Done', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-DONE', null);
    expect(result).toEqual({ inProgressDays: null, inTestDays: null, inTestDurationMs: null, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'Done', labels: [], hasPrioSemaine: false });
  });

  test('retourne inTestDays = null si l\'issue n\'est jamais passée In Test', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-15T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Review', changelog),
    });

    const result = await fetchBadgeMetrics('IVTS-NEVER', null);
    expect(result).toEqual({ inProgressDays: 6, inTestDays: null, inTestDurationMs: null, isRecentlyMerged: false, recentlyMergedUntil: null, currentStatus: 'Review', labels: [], hasPrioSemaine: false });
  });

  test('lève une erreur si l\'API répond avec un statut HTTP non-ok', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 403 });

    await expect(fetchDaysInProgress('IVTS-FORBIDDEN', null))
      .rejects.toThrow('API 403 pour IVTS-FORBIDDEN');
  });

  test('met les deux métriques en cache après un appel API réussi', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
      { fromString: 'Review', toString: 'In Test', created: '2026-03-20T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Test', changelog),
    });

    await fetchBadgeMetrics('IVTS-CACHE', null);

    const cached = JSON.parse(sessionStorage.getItem('badge_metrics_IVTS-CACHE'));
    expect(cached).not.toBeNull();
    expect(cached.inProgressDays).toBe(3);
    expect(cached.inTestDays).toBe(1);
    expect(cached.inTestDurationMs).toBe(DAY_IN_MS);
    expect(cached.isRecentlyMerged).toBe(false);
    expect(cached.recentlyMergedUntil).toBeNull();
    expect(cached.currentStatus).toBe('In Test');
    expect(cached.labels).toEqual([]);
    expect(cached.hasPrioSemaine).toBe(false);
    expect(cached.timestamp).toBe(Date.now());
  });

  test('le TTL du cache est bien de 5 minutes (spec §7.2)', () => {
    expect(CACHE_TTL).toBe(5 * 60 * 1000);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// 9.5 — injectBadge
// ─────────────────────────────────────────────────────────────────────────────

describe('injectBadge — injection DOM (spec v1.1 §6)', () => {

  // ── Structure du badge ────────────────────────────────────────

  test('injecte un badge avec le texte "🔧 3j"', () => {
    const card = makeCard();
    injectBadge(card, 3);
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('🔧 3j');
  });

  test('injecte un badge avec le texte "🔧 0j" pour 0 jour (spec §5.3)', () => {
    const card = makeCard();
    injectBadge(card, 0);
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge.textContent).toBe('🔧 0j');
  });

  test('au statut Merged, injecte un badge avec le texte "Flowtime = 3j"', () => {
    const card = makeCard();
    injectBadge(card, 3, 'Merged');
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('Flowtime = 3j');
  });

  test('au statut Ready to Prod, injecte un badge avec le texte "Flowtime = 3j"', () => {
    const card = makeCard();
    injectBadge(card, 3, 'Ready to Prod');
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('Flowtime = 3j');
  });

  // ── Couleurs dynamiques ───────────────────────────────────────

  test('badge vert pour 3 jours (ghx-ip-green)', () => {
    const card = makeCard();
    injectBadge(card, 3);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-green')).toBe(true);
  });

  test('badge orange pour 15 jours (ghx-ip-yellow)', () => {
    const card = makeCard();
    injectBadge(card, 15);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-yellow')).toBe(true);
  });

  test('badge rouge pour 25 jours (ghx-ip-red)', () => {
    const card = makeCard();
    injectBadge(card, 25);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-red')).toBe(true);
  });

  // ── Title (tooltip) ───────────────────────────────────────────

  test('title au singulier pour 0 jour', () => {
    const card = makeCard();
    injectBadge(card, 0);
    expect(card.querySelector('.ghx-ip-badge').title).toBe('In Progress depuis 0 jour');
  });

  test('title au singulier pour 1 jour', () => {
    const card = makeCard();
    injectBadge(card, 1);
    expect(card.querySelector('.ghx-ip-badge').title).toBe('In Progress depuis 1 jour');
  });

  test('title au pluriel pour 3 jours', () => {
    const card = makeCard();
    injectBadge(card, 3);
    expect(card.querySelector('.ghx-ip-badge').title).toBe('In Progress depuis 3 jours');
  });

  test('au statut Merged, le title du badge flow affiche Flowtime', () => {
    const card = makeCard();
    injectBadge(card, 3, 'Merged');
    expect(card.querySelector('.ghx-ip-badge').title).toBe('Flowtime = 3 jours');
  });

  test('au statut Ready to Prod, le title du badge flow affiche Flowtime', () => {
    const card = makeCard();
    injectBadge(card, 3, 'Ready to Prod');
    expect(card.querySelector('.ghx-ip-badge').title).toBe('Flowtime = 3 jours');
  });

  // ── Positionnement dans le DOM (spec §6.1) ────────────────────

  test('insère le badge APRÈS .ghx-days si présent (spec §6.1)', () => {
    const card = makeCard({ withGhxDays: true });
    injectBadge(card, 3);
    const footer = card.querySelector('.ghx-card-footer');
    const children = Array.from(footer.children);
    const ghxDaysIdx = children.findIndex(el => el.classList.contains('ghx-days'));
    const badgeIdx   = children.findIndex(el => el.classList.contains('ghx-ip-badge'));
    expect(badgeIdx).toBe(ghxDaysIdx + 1);
  });

  test('appende le badge en fin de footer si .ghx-days absent', () => {
    const card = makeCard({ withGhxDays: false });
    injectBadge(card, 3);
    const footer = card.querySelector('.ghx-card-footer');
    const last = footer.lastElementChild;
    expect(last.classList.contains('ghx-ip-badge')).toBe(true);
  });

  // ── Cas particuliers ─────────────────────────────────────────

  test('ne fait rien si le footer est absent (spec §6.1)', () => {
    const card = makeCard({ withFooter: false });
    expect(() => injectBadge(card, 3)).not.toThrow();
    expect(card.querySelector('.ghx-ip-badge')).toBeNull();
  });

  test('est idempotent — n\'injecte pas un 2e badge si déjà présent (spec §7.3)', () => {
    const card = makeCard({ withBadge: true });
    injectBadge(card, 5);
    const badges = card.querySelectorAll('.ghx-ip-badge');
    expect(badges.length).toBe(1);
  });

  test('au statut Merged, met à jour un badge existant sans dupliquer et avec le libellé Flowtime', () => {
    const card = makeCard({ withBadge: true });
    injectBadge(card, 5, 'Merged');
    const badges = card.querySelectorAll('.ghx-ip-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe('Flowtime = 5j');
  });

  test('au statut Ready to Prod, met à jour un badge existant sans dupliquer et avec le libellé Flowtime', () => {
    const card = makeCard({ withBadge: true });
    injectBadge(card, 5, 'Ready to Prod');
    const badges = card.querySelectorAll('.ghx-ip-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe('Flowtime = 5j');
  });

  test('un badge vert à 9 jours (borne haute)', () => {
    const card = makeCard();
    injectBadge(card, 9);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-green')).toBe(true);
    expect(card.querySelector('.ghx-ip-badge').textContent).toBe('🔧 9j');
  });

  test('un badge orange à 10 jours (borne basse orange)', () => {
    const card = makeCard();
    injectBadge(card, 10);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-yellow')).toBe(true);
  });

  test('un badge rouge à 20 jours (borne basse rouge)', () => {
    const card = makeCard();
    injectBadge(card, 20);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-red')).toBe(true);
  });
});

describe('injectTestBadge / syncBadges — second badge In Test', () => {

  test('injecte un badge In Test avec le texte "🧪 2j"', () => {
    const card = makeCard();
    injectTestBadge(card, 2, null, 'Ready for test');
    const badge = card.querySelector('.ghx-test-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('🧪 2j');
  });

  test('injecte aussi un badge In Test avec le texte "🧪 2j" au statut In Test', () => {
    const card = makeCard();
    injectTestBadge(card, 2, null, 'In Test');
    const badge = card.querySelector('.ghx-test-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('🧪 2j');
  });

  test('title In Test au pluriel', () => {
    const card = makeCard();
    injectTestBadge(card, 2, null, 'Ready for test');
    expect(card.querySelector('.ghx-test-badge').title).toBe('In Test pendant 2 jours');
  });

  test('utilise la palette de couleur dédiée au badge In Test', () => {
    const card = makeCard();
    injectTestBadge(card, 1, null, 'Ready for test');
    expect(card.querySelector('.ghx-test-badge').classList.contains('ghx-test-green')).toBe(true);
  });

  test('passe en rouge dès 2 jours pour le badge In Test', () => {
    const card = makeCard();
    injectTestBadge(card, 2, null, 'Ready for test');
    expect(card.querySelector('.ghx-test-badge').classList.contains('ghx-test-red')).toBe(true);
  });

  test('passe en rouge à 1 jour affiché si la durée réelle dépasse 24h', () => {
    const card = makeCard();
    injectTestBadge(card, 1, DAY_IN_MS + (60 * 60 * 1000), 'Ready for test');
    const badge = card.querySelector('.ghx-test-badge');
    expect(badge.textContent).toBe('🧪 1j');
    expect(badge.classList.contains('ghx-test-red')).toBe(true);
  });

  test('insère le badge In Test après le badge In Progress si présent', () => {
    const card = makeCard({ withBadge: true });
    injectTestBadge(card, 2, null, 'Ready for test');
    const footer = card.querySelector('.ghx-card-footer');
    const children = Array.from(footer.children);
    const ipIdx = children.findIndex(el => el.classList.contains('ghx-ip-badge'));
    const testIdx = children.findIndex(el => el.classList.contains('ghx-test-badge'));
    expect(testIdx).toBe(ipIdx + 1);
  });

  test('insère le badge In Test après .ghx-days si le badge In Progress est absent', () => {
    const card = makeCard({ withGhxDays: true });
    injectTestBadge(card, 2, null, 'Ready for test');
    const footer = card.querySelector('.ghx-card-footer');
    const children = Array.from(footer.children);
    const ghxDaysIdx = children.findIndex(el => el.classList.contains('ghx-days'));
    const testIdx = children.findIndex(el => el.classList.contains('ghx-test-badge'));
    expect(testIdx).toBe(ghxDaysIdx + 1);
  });

  test('met à jour le badge In Test existant sans le dupliquer', () => {
    const card = makeCard({ withTestBadge: true });
    injectTestBadge(card, 12, null, 'Ready for test');
    const badges = card.querySelectorAll('.ghx-test-badge');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toBe('🧪 12j');
    expect(badges[0].classList.contains('ghx-test-red')).toBe(true);
  });

  test('n’affiche pas le badge In Test hors des états "Ready for test" et "In Test"', () => {
    const card = makeCard();
    injectTestBadge(card, 2, 2 * DAY_IN_MS, 'Merged');
    expect(card.querySelector('.ghx-test-badge')).toBeNull();
  });

  test('retire le badge In Test existant si la carte quitte l’état "Ready for test"', () => {
    const card = makeCard({ withTestBadge: true });
    injectTestBadge(card, 2, 2 * DAY_IN_MS, 'Merged');
    expect(card.querySelector('.ghx-test-badge')).toBeNull();
  });

  test('syncBadges injecte les deux badges', () => {
    const card = makeCard();
    syncBadges(card, { inProgressDays: 4, inTestDays: 2, inTestDurationMs: 2 * DAY_IN_MS, currentStatus: 'Ready for test', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 4j');
    expect(card.querySelector('.ghx-test-badge')?.textContent).toBe('🧪 2j');
  });

  test('syncBadges injecte aussi le badge test au statut In Test', () => {
    const card = makeCard();
    syncBadges(card, { inProgressDays: 4, inTestDays: 2, inTestDurationMs: 2 * DAY_IN_MS, currentStatus: 'In Test', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 4j');
    expect(card.querySelector('.ghx-test-badge')?.textContent).toBe('🧪 2j');
  });

  test('syncBadges affiche Flowtime pour le badge flow au statut Merged', () => {
    const card = makeCard();
    syncBadges(card, { inProgressDays: 8, inTestDays: null, inTestDurationMs: null, currentStatus: 'Merged', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('Flowtime = 8j');
    expect(card.querySelector('.ghx-ip-badge')?.title).toBe('Flowtime = 8 jours');
  });

  test('syncBadges affiche Flowtime pour le badge flow au statut Ready to Prod', () => {
    const card = makeCard();
    syncBadges(card, { inProgressDays: 8, inTestDays: null, inTestDurationMs: null, currentStatus: 'Ready to Prod', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('Flowtime = 8j');
    expect(card.querySelector('.ghx-ip-badge')?.title).toBe('Flowtime = 8 jours');
  });

  test('syncBadges retire le badge In Test quand la métrique vaut null', () => {
    const card = makeCard({ withTestBadge: true });
    syncBadges(card, { inProgressDays: 4, inTestDays: null, inTestDurationMs: null, currentStatus: 'Ready for test', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-test-badge')).toBeNull();
  });

  test('syncBadges retire aussi le badge In Progress quand la métrique vaut null', () => {
    const card = makeCard({ withBadge: true, withTestBadge: true });
    syncBadges(card, { inProgressDays: null, inTestDays: 2, inTestDurationMs: 2 * DAY_IN_MS, currentStatus: 'Ready for test', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')).toBeNull();
    expect(card.querySelector('.ghx-test-badge')?.textContent).toBe('🧪 2j');
  });

  test('syncBadges conserve le badge flow mais masque le badge test hors des états de test', () => {
    const card = makeCard();
    syncBadges(card, { inProgressDays: 4, inTestDays: 2, inTestDurationMs: 2 * DAY_IN_MS, currentStatus: 'Merged', hasPrioSemaine: false });
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('Flowtime = 4j');
    expect(card.querySelector('.ghx-test-badge')).toBeNull();
  });
});

describe('PRIO_SEMAINE — mise en valeur des cartes', () => {
  test('applique la classe CSS de priorité semaine sur la carte', () => {
    const card = makeCard();
    applyPrioSemaineStyle(card, true, 'In Progress');
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(true);
  });

  test('retire la classe CSS de priorité semaine quand le label est absent', () => {
    const card = makeCard();
    card.classList.add(PRIO_SEMAINE_CARD_CLASS);
    applyPrioSemaineStyle(card, false, 'In Progress');
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(false);
  });

  test('retire la classe CSS de priorité semaine quand la carte est au statut Merged', () => {
    const card = makeCard();
    applyPrioSemaineStyle(card, true, 'Merged');
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(false);
  });

  test('retire la classe CSS de priorité semaine quand la carte est au statut Ready to Prod', () => {
    const card = makeCard();
    applyPrioSemaineStyle(card, true, 'Ready to Prod');
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(false);
  });

  test('syncBadges conserve les badges et met en valeur la carte PRIO_SEMAINE', () => {
    const card = makeCard();
    syncBadges(card, {
      inProgressDays: 4,
      inTestDays: 2,
      inTestDurationMs: 2 * DAY_IN_MS,
      currentStatus: 'Ready for test',
      labels: ['PRIO_SEMAINE'],
      hasPrioSemaine: true,
    });
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(true);
    expect(card.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 4j');
    expect(card.querySelector('.ghx-test-badge')?.textContent).toBe('🧪 2j');
  });

  test('syncBadges ne met pas en valeur une carte PRIO_SEMAINE au statut Merged', () => {
    const card = makeCard();
    syncBadges(card, {
      inProgressDays: 4,
      inTestDays: null,
      inTestDurationMs: null,
      currentStatus: 'Merged',
      labels: ['PRIO_SEMAINE'],
      hasPrioSemaine: true,
    });
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(false);
  });

  test('syncBadges ne met pas en valeur une carte PRIO_SEMAINE au statut Ready to Prod', () => {
    const card = makeCard();
    syncBadges(card, {
      inProgressDays: 4,
      inTestDays: null,
      inTestDurationMs: null,
      currentStatus: 'Ready to Prod',
      labels: ['PRIO_SEMAINE'],
      hasPrioSemaine: true,
    });
    expect(card.classList.contains(PRIO_SEMAINE_CARD_CLASS)).toBe(false);
  });
});

describe('Merged récent — mise en valeur temporaire des cartes', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-21T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('ajoute la classe CSS des cartes récemment Merged', () => {
    const card = makeCard();
    applyRecentlyMergedStyle(card, true, Date.now() + (60 * 60 * 1000));
    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(true);
    clearRecentlyMergedHighlightTimeout(card);
  });

  test('retire la classe CSS des cartes récemment Merged quand le flag vaut false', () => {
    const card = makeCard();
    card.classList.add(RECENTLY_MERGED_CARD_CLASS);
    applyRecentlyMergedStyle(card, false, null);
    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(false);
  });

  test('retire automatiquement la mise en valeur Merged après expiration des 24h', () => {
    const card = makeCard();
    applyRecentlyMergedStyle(card, true, Date.now() + 1000);
    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(true);

    jest.advanceTimersByTime(1001);

    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(false);
  });

  test('syncBadges applique la mise en valeur pour une carte Merged récente', () => {
    const card = makeCard();
    syncBadges(card, {
      inProgressDays: 1,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: true,
      recentlyMergedUntil: Date.now() + MERGED_HIGHLIGHT_DURATION_MS,
      currentStatus: 'Merged',
      labels: [],
      hasPrioSemaine: false,
    });

    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(true);
    clearRecentlyMergedHighlightTimeout(card);
  });

  test('syncBadges retire la mise en valeur quand la carte n’est plus Merged récente', () => {
    const card = makeCard();
    card.classList.add(RECENTLY_MERGED_CARD_CLASS);
    syncBadges(card, {
      inProgressDays: 8,
      inTestDays: null,
      inTestDurationMs: null,
      isRecentlyMerged: false,
      recentlyMergedUntil: new Date('2026-03-20T12:00:00.000Z').getTime(),
      currentStatus: 'Merged',
      labels: [],
      hasPrioSemaine: false,
    });

    expect(card.classList.contains(RECENTLY_MERGED_CARD_CLASS)).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// manifest.json — compatibilité Chrome + Firefox (spec v1.1 §8.1 / §8.3)
// ─────────────────────────────────────────────────────────────────────────────

describe('manifest.json — structure Chrome + Firefox (spec v1.1 §8.3)', () => {
  let manifest;

  beforeAll(() => {
    const raw = fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf-8');
    manifest = JSON.parse(raw);
  });

  // ── Champs communs MV3 ────────────────────────────────────────

  test('manifest_version est 3 (Manifest V3)', () => {
    expect(manifest.manifest_version).toBe(3);
  });

  test('version est "1.1" (alignée avec la spec v1.1)', () => {
    expect(manifest.version).toBe('1.1');
  });

  test('name est défini', () => {
    expect(typeof manifest.name).toBe('string');
    expect(manifest.name.length).toBeGreaterThan(0);
  });

  test('content_scripts cible https://jira.vsct.fr/secure/* (spec §2.1)', () => {
    const matches = manifest.content_scripts?.[0]?.matches ?? [];
    expect(matches).toContain('https://jira.vsct.fr/secure/*');
  });

  test('content_scripts charge content.js', () => {
    const js = manifest.content_scripts?.[0]?.js ?? [];
    expect(js).toContain('content.js');
  });

  test('content_scripts charge content.css', () => {
    const css = manifest.content_scripts?.[0]?.css ?? [];
    expect(css).toContain('content.css');
  });

  test('run_at est "document_idle" (spec §8.3)', () => {
    expect(manifest.content_scripts?.[0]?.run_at).toBe('document_idle');
  });

  test('host_permissions inclut https://jira.vsct.fr/*', () => {
    expect(manifest.host_permissions).toContain('https://jira.vsct.fr/*');
  });

  // ── Compatibilité Firefox — browser_specific_settings (spec v1.1 §8.3) ──

  test('browser_specific_settings est défini (requis par Firefox)', () => {
    expect(manifest.browser_specific_settings).toBeDefined();
  });

  test('browser_specific_settings.gecko est défini', () => {
    expect(manifest.browser_specific_settings?.gecko).toBeDefined();
  });

  test('gecko.id est une chaîne non vide (identifiant unique Firefox)', () => {
    const id = manifest.browser_specific_settings?.gecko?.id;
    expect(typeof id).toBe('string');
    expect(id.length).toBeGreaterThan(0);
  });

  test('gecko.strict_min_version est "109.0" (Firefox MV3 stable — spec v1.1 §8.3)', () => {
    expect(manifest.browser_specific_settings?.gecko?.strict_min_version).toBe('109.0');
  });

  // ── Ignoré par Chrome ──────────────────────────────────────────

  test('browser_specific_settings n\'interfère pas avec les champs Chrome obligatoires', () => {
    // Chrome ignore browser_specific_settings — les champs essentiels restent présents
    expect(manifest.manifest_version).toBeDefined();
    expect(manifest.content_scripts).toBeDefined();
    expect(manifest.host_permissions).toBeDefined();
  });
});

describe('board processing — anti-freeze Jira', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
    sessionStorage.clear();
    global.fetch = jest.fn();
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-03-21T12:00:00.000Z'));
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  test('ignore les mutations qui n’ajoutent que les badges injectés par l’extension', () => {
    const footer = document.createElement('div');
    footer.className = 'ghx-card-footer';

    const badge = document.createElement('span');
    badge.className = 'ghx-ip-badge ghx-ip-green';

    expect(hasRelevantBoardMutations([{
      addedNodes: [badge],
      removedNodes: [],
      target: footer,
    }])).toBe(false);
  });

  test('détecte l’ajout d’une vraie carte Jira dans le board', () => {
    const card = makeCard();

    expect(hasRelevantBoardMutations([{
      addedNodes: [card],
      removedNodes: [],
      target: document.body,
    }])).toBe(true);
  });

  test('processBoard traite les cartes par batch sans dupliquer les appels d’une même issue', async () => {
    document.body.innerHTML = '<div id="ghx-pool"></div>';
    const pool = document.getElementById('ghx-pool');

    const firstCard = makeCard();
    firstCard.dataset.issueKey = 'IVTS-001';
    pool.appendChild(firstCard);

    const duplicateCard = makeCard();
    duplicateCard.dataset.issueKey = 'IVTS-001';
    pool.appendChild(duplicateCard);

    const secondCard = makeCard();
    secondCard.dataset.issueKey = 'IVTS-002';
    pool.appendChild(secondCard);

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);

    global.fetch.mockImplementation(url => Promise.resolve({
      ok: true,
      json: async () => makeApiResponse(url.includes('IVTS-002') ? 'Review' : 'In Progress', changelog),
    }));

    await processBoard();

    expect(global.fetch).toHaveBeenCalledTimes(2);
    expect(firstCard.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 3j');
    expect(duplicateCard.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 3j');
    expect(secondCard.querySelector('.ghx-ip-badge')?.textContent).toBe('🔧 3j');
  });
});

