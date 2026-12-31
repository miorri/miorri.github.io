import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const source = await readFile(new URL('../core.js', import.meta.url), 'utf8');
const {
  PHOTO_LICENSES, taxonLabel, setKey, normalizeTaxon, selectionConflict,
  safePhotoUrl, originalPhotoUrl, observationCandidates, shuffle, newSession, recordAnswer,
  parseRecords, addHighScore,
} = (await import(`data:text/javascript;base64,${Buffer.from(source + '\nexport default globalThis.InatTrainerCore;').toString('base64')}`)).default;

const parent = normalizeTaxon({ id: 6987, name: 'Anas superciliosa', ancestor_ids: [48460, 1, 6987] });
const subspecies = normalizeTaxon({ id: 121720, name: 'Anas superciliosa superciliosa', ancestor_ids: [48460, 1, 6987, 121720] });
const mallard = normalizeTaxon({ id: 6930, name: 'Anas platyrhynchos', preferred_common_name: 'Mallard', ancestor_ids: [48460, 1, 6930] });

function photo(overrides = {}) {
  return {
    id: 80, license_code: 'cc-by', attribution: '(c) Photographer, some rights reserved (CC BY)',
    url: 'https://inaturalist-open-data.s3.amazonaws.com/photos/80/square.jpeg',
    ...overrides,
  };
}

function observation(overrides = {}) {
  return {
    id: 400, quality_grade: 'research', community_taxon_id: mallard.id,
    taxon: { id: mallard.id, ancestor_ids: [48460, 1, mallard.id] },
    photos: [photo()], ...overrides,
  };
}

test('a wrong answer ends the streak without losing session totals or best streak', () => {
  const session = newSession();
  assert.equal(recordAnswer(session, mallard.id, true), null);
  assert.equal(recordAnswer(session, subspecies.id, true), null);
  assert.equal(recordAnswer(session, mallard.id, false), 2);
  assert.equal(session.correct, 2);
  assert.equal(session.wrong, 1);
  assert.equal(session.streak, 0);
  assert.equal(session.best, 2);
  assert.deepEqual(session.byTaxon.get(mallard.id), { correct: 1, wrong: 1 });
  assert.deepEqual(session.byTaxon.get(subspecies.id), { correct: 1, wrong: 0 });
  recordAnswer(session, mallard.id, true);
  assert.equal(session.streak, 1);
  assert.equal(session.best, 2);
});

test('records are created only when a completed streak exceeds the previous high score', () => {
  const session = newSession();
  let records = [];
  recordAnswer(session, mallard.id, true);
  recordAnswer(session, mallard.id, true);
  assert.deepEqual(records, [], 'an unfinished streak has no completed record');
  const endedStreak = recordAnswer(session, mallard.id, false);
  const result = addHighScore(records, endedStreak, '2027-01-01T10:00:00.000Z');
  assert.equal(result.isRecord, true);
  records = result.records;
  assert.equal(records[0].score, 2);
  for (const score of [0, 1, 2, -1, 1.5, NaN, Infinity]) {
    const rejected = addHighScore(records, score);
    assert.equal(rejected.isRecord, false);
    assert.strictEqual(rejected.records, records);
  }
  const improved = addHighScore(records, 3, '2027-01-01T11:00:00.000Z');
  assert.equal(improved.isRecord, true);
  assert.deepEqual(improved.records.map(record => record.score), [3, 2]);
});

test('record history is bounded and corrupted storage cannot break startup', () => {
  for (const raw of [null, '', '{invalid', '{}', 'null', '123', '[null]']) assert.deepEqual(parseRecords(raw), []);
  const records = parseRecords(JSON.stringify([
    { score: 7, date: '2027-01-01T10:00:00Z', extra: 'discard' },
    null,
    { score: 2, date: '2027-01-01T09:00:00Z' },
    { score: '8', date: '2027-01-01T09:00:00Z' },
    { score: 0, date: '2027-01-01T09:00:00Z' },
    { score: 4, date: 'invalid' },
  ]));
  assert.deepEqual(records, [
    { score: 7, date: '2027-01-01T10:00:00Z' },
    { score: 2, date: '2027-01-01T09:00:00Z' },
  ]);
  const many = Array.from({ length: 15 }, (_, i) => ({ score: i + 1, date: '2027-01-01T10:00:00Z' }));
  assert.equal(parseRecords(JSON.stringify(many)).length, 10);
  assert.equal(addHighScore(many.slice(0, 10), 20).records.length, 10);
});

test('scoreboard identity depends on the selected taxon set rather than selection order', () => {
  assert.equal(setKey([mallard, subspecies]), setKey([subspecies, mallard]));
  assert.notEqual(setKey([mallard, subspecies]), setKey([mallard, parent]));
  assert.notEqual(setKey([{ id: 1 }, { id: 23 }]), setKey([{ id: 12 }, { id: 3 }]));
});

test('taxa normalization removes self ancestry and rejects inactive or invalid taxa', () => {
  assert.deepEqual(mallard.ancestor_ids, [48460, 1]);
  assert.equal(taxonLabel(mallard), 'Mallard');
  assert.equal(taxonLabel(subspecies), 'Anas superciliosa superciliosa');
  for (const taxon of [null, {}, { id: '1', name: 'test' }, { id: -1, name: 'test' }, { id: 1, name: 'test', is_active: false }]) {
    assert.equal(normalizeTaxon(taxon), null);
  }
});

test('duplicate and ancestor/descendant choices are rejected in both selection orders', () => {
  assert.strictEqual(selectionConflict(mallard, [mallard]), mallard);
  assert.strictEqual(selectionConflict(parent, [subspecies]), subspecies);
  assert.strictEqual(selectionConflict(subspecies, [parent]), parent);
  assert.equal(selectionConflict(mallard, [subspecies]), undefined);
});

test('research grade alone does not validate an observer-only subspecies assignment', () => {
  const unconfirmedSubspecies = observation({
    taxon: { id: subspecies.id, ancestor_ids: [48460, 1, parent.id, subspecies.id] },
    community_taxon_id: parent.id,
  });
  assert.deepEqual(observationCandidates([unconfirmedSubspecies], [subspecies, mallard], subspecies.id), []);
  assert.deepEqual(observationCandidates([observation({ quality_grade: 'needs_id' })], [subspecies, mallard], mallard.id), []);
  assert.deepEqual(observationCandidates([observation({ community_taxon_id: null })], [subspecies, mallard], mallard.id), []);
});

test('confirmed descendant observations map to exactly one selected ancestor', () => {
  const confirmed = observation({
    taxon: { id: subspecies.id, ancestor_ids: [48460, 1, parent.id, subspecies.id] },
    community_taxon_id: subspecies.id,
  });
  const results = observationCandidates([confirmed], [parent, mallard], parent.id);
  assert.equal(results.length, 1);
  assert.equal(results[0].taxonId, parent.id);
  assert.deepEqual(observationCandidates([confirmed], [parent, subspecies], parent.id), [], 'ambiguous answer sets cannot leak through');
  assert.deepEqual(observationCandidates([confirmed], [parent, mallard], mallard.id), [], 'an unexpected endpoint result cannot become a wrong label');
  assert.deepEqual(observationCandidates([confirmed], [mallard], mallard.id), []);
});

test('photo licensing is checked per photo even when an observation has one licensed photo', () => {
  const mixed = observation({ photos: [
    photo({ id: 1, license_code: null }),
    photo({ id: 2, license_code: 'cc-by-nc' }),
    photo({ id: 3, license_code: 'cc-by-sa', attribution: '(c) Actual photo creator' }),
    photo({ id: 4, license_code: 'cc0' }),
    photo({ id: 5, url: 'https://untrusted.example/photo.jpg' }),
  ] });
  const results = observationCandidates([mixed], [mallard, subspecies], mallard.id);
  assert.deepEqual(results[0].photos.map(item => item.id), [3, 4]);
  assert.equal(results[0].photos[0].attribution, '(c) Actual photo creator');
  assert.equal(results[0].photos[0].url, 'https://inaturalist-open-data.s3.amazonaws.com/photos/80/large.jpeg');
  assert.deepEqual(observationCandidates([observation({ photos: [] })], [mallard, subspecies], mallard.id), []);
  assert.deepEqual(observationCandidates([observation({ photos: [photo({ license_code: null })] })], [mallard, subspecies], mallard.id), []);
  assert.deepEqual([...PHOTO_LICENSES.keys()], ['cc0', 'cc-by', 'cc-by-sa']);
});

test('the candidate pool contains an observation only once', () => {
  const valid = observation();
  assert.equal(observationCandidates([valid, valid, { ...valid }], [mallard, subspecies], mallard.id).length, 1);
});

test('photo URL conversion preserves host and extension and rejects unsafe sources', () => {
  assert.equal(safePhotoUrl('https://static.inaturalist.org/photos/80/square.png?x=1'), 'https://static.inaturalist.org/photos/80/large.png?x=1');
  assert.equal(safePhotoUrl('https://live.staticflickr.com/80/photo.jpg'), 'https://live.staticflickr.com/80/photo.jpg');
  for (const value of ['javascript:alert(1)', 'data:image/png;base64,abc', 'http://static.inaturalist.org/photos/80/square.jpg', 'https://static.inaturalist.org.attacker.example/photo.jpg', '//static.inaturalist.org/photo.jpg', 'invalid']) {
    assert.equal(safePhotoUrl(value), null);
  }
});

test('full-size URLs use the original image size while preserving extension, query and non-sized URLs', () => {
  assert.equal(originalPhotoUrl('https://static.inaturalist.org/photos/80/large.png?x=1'), 'https://static.inaturalist.org/photos/80/original.png?x=1');
  assert.equal(originalPhotoUrl('https://inaturalist-open-data.s3.amazonaws.com/photos/80/large.jpeg'), 'https://inaturalist-open-data.s3.amazonaws.com/photos/80/original.jpeg');
  assert.equal(originalPhotoUrl('https://live.staticflickr.com/80/photo.jpg'), 'https://live.staticflickr.com/80/photo.jpg');
});

test('shuffling preserves every candidate and never mutates its input', () => {
  const input = [1, 2, 3, 4];
  const result = shuffle(input, () => 0);
  assert.deepEqual(input, [1, 2, 3, 4]);
  assert.notDeepEqual(result, input);
  assert.deepEqual([...result].sort(), input);
});
