(() => {
'use strict';

const PHOTO_LICENSES = new Map([
  ['cc0', { name: 'CC0 1.0', url: 'https://creativecommons.org/publicdomain/zero/1.0/' }],
  ['cc-by', { name: 'CC BY 4.0', url: 'https://creativecommons.org/licenses/by/4.0/' }],
  ['cc-by-sa', { name: 'CC BY-SA 4.0', url: 'https://creativecommons.org/licenses/by-sa/4.0/' }],
]);

function taxonLabel(taxon) {
  return taxon.preferred_common_name || taxon.name;
}

function setKey(taxa) {
  return taxa.map(taxon => taxon.id).sort((a, b) => a - b).join(',');
}

function normalizeTaxon(taxon) {
  if (!Number.isSafeInteger(taxon?.id) || taxon.id <= 0 || !taxon.name || taxon.is_active === false) return null;
  return {
    id: taxon.id,
    name: String(taxon.name),
    preferred_common_name: taxon.preferred_common_name ? String(taxon.preferred_common_name) : '',
    rank: String(taxon.rank || 'taxon'),
    ancestor_ids: Array.isArray(taxon.ancestor_ids) ? taxon.ancestor_ids.filter(id => id !== taxon.id) : [],
  };
}

function selectionConflict(taxon, selected) {
  return selected.find(other => other.id === taxon.id ||
    other.ancestor_ids.includes(taxon.id) || taxon.ancestor_ids.includes(other.id));
}

function safePhotoUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return null;
    const host = url.hostname;
    if (!(host === 'inaturalist-open-data.s3.amazonaws.com' || host === 'static.inaturalist.org' ||
      host === 'inaturalist.org' || host.endsWith('.inaturalist.org') ||
      host === 'live.staticflickr.com' || host.endsWith('.staticflickr.com'))) return null;
    url.pathname = url.pathname.replace('/square.', '/large.');
    return url.href;
  } catch { return null; }
}

function originalPhotoUrl(value) {
  const safe = safePhotoUrl(value);
  if (!safe) return null;
  const url = new URL(safe);
  url.pathname = url.pathname.replace(/\/(?:square|thumb|small|medium|large)\./, '/original.');
  return url.href;
}

function observationCandidates(observations, selected, expectedTaxonId) {
  const seen = new Set();
  return observations.flatMap(observation => {
    if (!Number.isSafeInteger(observation.id) || seen.has(observation.id) || observation.quality_grade !== 'research') return [];
    const taxon = observation.taxon;
    // Be conservative: an observer's finer ID is not proof of community agreement.
    if (!taxon || observation.community_taxon_id !== taxon.id) return [];
    const ancestors = new Set([taxon.id, ...(taxon.ancestor_ids || [])]);
    const matches = selected.filter(answer => ancestors.has(answer.id));
    if (matches.length !== 1 || matches[0].id !== expectedTaxonId) return [];
    const photos = (observation.photos || []).flatMap(photo => {
      const url = safePhotoUrl(photo.url);
      if (!url || !Number.isSafeInteger(photo.id) || !PHOTO_LICENSES.has(photo.license_code)) return [];
      return [{ id: photo.id, url, license: photo.license_code, attribution: String(photo.attribution || 'Creator credited on iNaturalist') }];
    });
    if (!photos.length) return [];
    seen.add(observation.id);
    return [{ id: observation.id, taxonId: matches[0].id, photos }];
  });
}

function shuffle(items, random = Math.random) {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

function newSession() {
  return { correct: 0, wrong: 0, streak: 0, best: 0, byTaxon: new Map() };
}

function recordAnswer(session, taxonId, isCorrect) {
  const endedStreak = session.streak;
  const tally = session.byTaxon.get(taxonId) || { correct: 0, wrong: 0 };
  if (isCorrect) {
    session.correct++;
    session.streak++;
    session.best = Math.max(session.best, session.streak);
    tally.correct++;
  } else {
    session.wrong++;
    session.streak = 0;
    tally.wrong++;
  }
  session.byTaxon.set(taxonId, tally);
  return isCorrect ? null : endedStreak;
}

function parseRecords(raw) {
  try {
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter(record => record && Number.isSafeInteger(record.score) && record.score > 0 &&
      typeof record.date === 'string' && Number.isFinite(Date.parse(record.date)))
      .map(({ score, date }) => ({ score, date })).sort((a, b) => b.score - a.score).slice(0, 10);
  } catch { return []; }
}

function addHighScore(records, score, date = new Date().toISOString()) {
  const best = records.reduce((max, record) => Math.max(max, record.score), 0);
  if (!Number.isSafeInteger(score) || score <= best) return { records, isRecord: false };
  return { records: [{ score, date }, ...records].slice(0, 10), isRecord: true };
}

// A shared namespace keeps these scripts usable over file:// as well as HTTP.
globalThis.InatTrainerCore = Object.freeze({
  PHOTO_LICENSES, taxonLabel, setKey, normalizeTaxon, selectionConflict, safePhotoUrl, originalPhotoUrl, observationCandidates, shuffle, newSession, recordAnswer, parseRecords, addHighScore,
});
})();
