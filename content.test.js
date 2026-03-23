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
  getBadgeClass,
  getFirstInProgressDate,
  fetchDaysInProgress,
  injectBadge,
} = require('./content');

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

/** Crée une carte DOM simulant une carte Jira */
function makeCard({ withFooter = true, withGhxDays = true, withBadge = false } = {}) {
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
function makeApiResponse(statusName, changelog) {
  return {
    fields: { status: { name: statusName } },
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

describe('fetchDaysInProgress — cache + appel API (spec v1.1 §7 / §9.4)', () => {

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

  test('retourne null immédiatement si currentStatus est exclu (sans appel API)', async () => {
    const result = await fetchDaysInProgress('IVTS-001', 'Done');
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('retourne null si currentStatus = "Aborted" (sans appel API)', async () => {
    const result = await fetchDaysInProgress('IVTS-001', 'Aborted');
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('retourne null si currentStatus = "To do" (sans appel API)', async () => {
    const result = await fetchDaysInProgress('IVTS-001', 'To do');
    expect(result).toBeNull();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  // ── Cache hit ─────────────────────────────────────────────────

  test('retourne la valeur du cache si TTL non expiré (spec §7.2)', async () => {
    const cacheKey = 'ip_days_IVTS-002';
    sessionStorage.setItem(cacheKey, JSON.stringify({ days: 5, timestamp: Date.now() - 1000 }));

    const result = await fetchDaysInProgress('IVTS-002', null);
    expect(result).toBe(5);
    expect(global.fetch).not.toHaveBeenCalled();
  });

  test('ignore le cache si TTL expiré (spec §7.2) et refetch', async () => {
    const cacheKey = 'ip_days_IVTS-003';
    // Cache expiré : timestamp = il y a 6 minutes
    sessionStorage.setItem(cacheKey, JSON.stringify({
      days: 3,
      timestamp: Date.now() - (CACHE_TTL + 60_000),
    }));

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-003', null);
    expect(result).toBe(3); // 21 - 18 = 3 jours
    expect(global.fetch).toHaveBeenCalledTimes(1);
  });

  test('ignore le cache si JSON corrompu et refetch (spec §9.4)', async () => {
    const cacheKey = 'ip_days_IVTS-004';
    sessionStorage.setItem(cacheKey, 'INVALID_JSON{{{');

    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-20T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-004', null);
    expect(result).toBe(1); // 21 - 20 = 1 jour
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

    await fetchDaysInProgress('IVTS-102492', null);

    expect(global.fetch).toHaveBeenCalledWith(
      '/rest/api/2/issue/IVTS-102492?expand=changelog&fields=status',
      { credentials: 'include' }
    );
  });

  test('retourne le bon nombre de jours depuis In Progress (cas réel : 3 jours)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-102492', null);
    expect(result).toBe(3);
  });

  test('retourne 0 si l\'issue est passée In Progress aujourd\'hui (spec §5.3)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-21T06:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-TODAY', null);
    expect(result).toBe(0);
  });

  test('retourne null si l\'API retourne un statut exclu (spec §5.1)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-10T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Done', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-DONE', null);
    expect(result).toBeNull();
  });

  test('retourne null si l\'issue n\'est jamais passée In Progress (spec §5.3)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'Review', created: '2026-03-15T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('Review', changelog),
    });

    const result = await fetchDaysInProgress('IVTS-NEVER', null);
    expect(result).toBeNull();
  });

  test('lève une erreur si l\'API répond avec un statut HTTP non-ok', async () => {
    global.fetch.mockResolvedValue({ ok: false, status: 403 });

    await expect(fetchDaysInProgress('IVTS-FORBIDDEN', null))
      .rejects.toThrow('API 403 pour IVTS-FORBIDDEN');
  });

  test('met en cache après un appel API réussi (spec §7.2)', async () => {
    const changelog = makeChangelog([
      { fromString: 'To do', toString: 'In Progress', created: '2026-03-18T12:00:00.000Z' },
    ]);
    global.fetch.mockResolvedValue({
      ok: true,
      json: async () => makeApiResponse('In Progress', changelog),
    });

    await fetchDaysInProgress('IVTS-CACHE', null);

    const cached = JSON.parse(sessionStorage.getItem('ip_days_IVTS-CACHE'));
    expect(cached).not.toBeNull();
    expect(cached.days).toBe(3);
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

  test('injecte un badge avec le texte "⏱ 3j"', () => {
    const card = makeCard();
    injectBadge(card, 3);
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge).not.toBeNull();
    expect(badge.textContent).toBe('⏱ 3j');
  });

  test('injecte un badge avec le texte "⏱ 0j" pour 0 jour (spec §5.3)', () => {
    const card = makeCard();
    injectBadge(card, 0);
    const badge = card.querySelector('.ghx-ip-badge');
    expect(badge.textContent).toBe('⏱ 0j');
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

  test('un badge vert à 9 jours (borne haute)', () => {
    const card = makeCard();
    injectBadge(card, 9);
    expect(card.querySelector('.ghx-ip-badge').classList.contains('ghx-ip-green')).toBe(true);
    expect(card.querySelector('.ghx-ip-badge').textContent).toBe('⏱ 9j');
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
