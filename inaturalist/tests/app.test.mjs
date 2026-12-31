// Exercises actual app.js and core.js with test-only API, image, and storage substitutes.
// Browser layout still requires the separate Playwright suite.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { JSDOM, VirtualConsole } from 'jsdom';

const directory = fileURLToPath(new URL('..', import.meta.url));
const SCORE_KEY = 'inat-field-practice:v1:6930,6987';
const TAXA = {
  Mallard: { id: 6930, name: 'Anas platyrhynchos', preferred_common_name: 'Mallard', rank: 'species', ancestor_ids: [48460, 1, 3, 6930] },
  'Grey Duck': { id: 6987, name: 'Anas superciliosa', preferred_common_name: 'Grey Duck', rank: 'species', ancestor_ids: [48460, 1, 3, 6987] },
  Subspecies: { id: 121720, name: 'Anas superciliosa superciliosa', rank: 'subspecies', ancestor_ids: [48460, 1, 3, 6987, 121720] },
  Hybrid: { id: 410743, name: 'Anas superciliosa × platyrhynchos', preferred_common_name: 'Grey Duck × Mallard', rank: 'hybrid', ancestor_ids: [48460, 1, 3, 410743] },
};
let html;
let app;
let core;
const runtimeDirectory = process.env.TRAINER_PREVIEW_DIR
  ? path.resolve(process.env.TRAINER_PREVIEW_DIR, 'inaturalist')
  : directory;
test.before(async () => {
  const sources = await Promise.all(['index.html', 'app.js', 'core.js'].map(name => fs.readFile(path.join(runtimeDirectory, name), 'utf8')));
  [html, app] = sources;
  core = (await import(`data:text/javascript;base64,${Buffer.from(sources[2] + '\nexport default globalThis.InatTrainerCore;').toString('base64')}`)).default;
});

function observations(id) {
  const taxon = Object.values(TAXA).find(item => item.id === id);
  return Array.from({ length: 20 }, (_, index) => ({
    id: id * 100 + index, taxon, community_taxon_id: id, quality_grade: 'research',
    photos: [{ id: id * 1000 + index, license_code: 'cc-by', attribution: '(c) Fixture photographer, some rights reserved (CC BY)', url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${id * 1000 + index}/square.jpeg` }],
  }));
}

async function until(predicate, message = 'condition was not reached') {
  const timeout = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > timeout) throw new Error(message);
    await new Promise(resolve => setTimeout(resolve, 2));
  }
}

function fixture(t, options = {}) {
  const errors = [];
  const console = new VirtualConsole();
  console.on('jsdomError', error => errors.push(error.message));
  const dom = new JSDOM(html, { url: 'http://localhost/inaturalist/', runScripts: 'outside-only', virtualConsole: console });
  const window = dom.window;
  t.after(() => window.close());
  const store = options.store || new Map();
  const mock = {
    apiFailure: false, imageFailure: false, requests: [], hold: null,
    confirmed: options.confirm !== false, confirmations: [], removeFailure: options.removeFailure || null,
  };
  window.confirm = message => { mock.confirmations.push(message); return mock.confirmed; };
  // JSDOM does not implement native modal display or its default Escape action.
  // Keep this shim limited to dialog lifecycle; production code still owns all behavior.
  const dialogFocus = new WeakMap();
  window.HTMLDialogElement.prototype.showModal = function () {
    if (this.open) throw new window.DOMException('Dialog already open', 'InvalidStateError');
    dialogFocus.set(this, window.document.activeElement);
    this.setAttribute('open', '');
    this.querySelector('[autofocus]')?.focus();
  };
  window.HTMLDialogElement.prototype.close = function () {
    if (!this.open) return;
    this.removeAttribute('open');
    this.dispatchEvent(new window.Event('close'));
    dialogFocus.get(this)?.focus();
  };
  Object.defineProperty(window, 'localStorage', {
    get() {
      if (options.unavailable) throw new window.DOMException('Storage unavailable', 'SecurityError');
      return {
        get length() { return store.size; },
        key: index => [...store.keys()][index] ?? null,
        getItem: key => store.has(key) ? store.get(key) : null,
        setItem: (key, value) => store.set(key, String(value)),
        removeItem: key => {
          if (mock.removeFailure === key) throw new window.DOMException('Removal unavailable', 'SecurityError');
          store.delete(key);
        },
      };
    },
  });
  // Speed up the API's deliberate queue delays; preserve timeout ordering.
  const setTimer = window.setTimeout.bind(window);
  window.setTimeout = (callback, ms, ...args) => setTimer(callback, ms < 2000 ? Math.min(ms, 5) : 1000, ...args);
  window.Math.random = () => 0.1;
  window.fetch = async (value, { signal } = {}) => {
    const url = new URL(value);
    mock.requests.push(url);
    if (url.pathname.endsWith('/taxa/autocomplete')) {
      const taxon = TAXA[url.searchParams.get('q')];
      const results = url.searchParams.get('q') === 'Ducks' ? Object.values(TAXA) : taxon ? [taxon] : [];
      return { ok: true, status: 200, json: async () => ({ results }) };
    }
    if (mock.hold) await mock.hold(signal);
    if (signal?.aborted) throw new window.DOMException('Cancelled', 'AbortError');
    if (mock.apiFailure) return { ok: false, status: 500 };
    return { ok: true, status: 200, json: async () => ({ results: observations(Number(url.searchParams.get('taxon_id'))) }) };
  };
  window.Image = class {
    set src(value) {
      this.value = value;
      if (value) window.setTimeout(() => {
        if (this.value !== value) return;
        if (mock.imageFailure) this.onerror?.(); else this.onload?.();
      }, 0);
    }
    get src() { return this.value; }
  };
  window.InatTrainerCore = core;
  window.eval(app);
  const $ = id => window.document.getElementById(id);
  return { dom, window, $, store, errors, mock };
}

async function search(f, query) {
  const before = f.mock.requests.length;
  f.$('taxon-search').value = query;
  f.$('search-form').dispatchEvent(new f.window.Event('submit', { bubbles: true, cancelable: true }));
  await until(() => f.mock.requests.length > before && f.$('search-results').children.length > 0 &&
    !f.$('search-results').hasAttribute('aria-busy'), 'search did not return a fixture taxon');
}

async function select(f, query) {
  await search(f, query);
  f.$('search-results').firstElementChild.click();
}

async function pair(f) { await select(f, 'Mallard'); await select(f, 'Grey Duck'); }
async function ready(f) {
  await until(() => f.$('answer-buttons').children.length >= 2 && [...f.$('answer-buttons').children].every(button => !button.disabled), `photo never became ready: ${f.$('game-status').textContent}`);
  assert.equal(f.$('quiz-photo').hidden, false);
}
async function start(f) { f.$('start-game').click(); await ready(f); }
async function next(f) { f.$('next-photo').click(); await ready(f); }
function choose(f, id) { f.window.document.querySelector(`#answer-buttons [data-taxon-id="${id}"]`).click(); }
function counts(f, correct, wrong, streak) {
  assert.equal(f.$('total-correct').textContent, String(correct));
  assert.equal(f.$('total-wrong').textContent, String(wrong));
  assert.equal(f.$('streak-count').textContent, String(streak));
}

function cancelViewer(f) {
  const viewer = f.$('photo-viewer');
  const allowed = viewer.dispatchEvent(new f.window.Event('cancel', { cancelable: true }));
  if (allowed && viewer.open) viewer.close();
}

test('selection requires two nonoverlapping taxa and setup shows records for its selected set', async t => {
  const store = new Map([[SCORE_KEY, JSON.stringify([{ score: 4, date: '2027-01-01T00:00:00Z' }])]]);
  const f = fixture(t, { store });
  assert.equal(f.$('start-game').disabled, true);
  await select(f, 'Grey Duck');
  assert.equal(f.$('start-game').disabled, true);
  await search(f, 'Subspecies');
  assert.equal(f.$('search-results').firstElementChild.disabled, true);
  assert.match(f.$('search-results').textContent, /Overlaps selection/);
  await select(f, 'Mallard');
  assert.equal(f.$('start-game').disabled, false);
  assert.equal(f.$('best-count').textContent, '4');
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  assert.equal(f.$('high-scores').children.length, 0);
  assert.deepEqual(f.errors, []);
});

test('correct answers score once, mistakes save a completed record, and skips do not affect totals', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  assert.equal(f.$('observation-link').closest('#feedback').hidden, true);
  assert.equal(f.$('quiz-photo').alt, 'Observation to identify');
  assert.match(f.$('photo-credit').textContent, /Fixture photographer.*CC BY/);
  assert.equal(f.$('photo-credit').children.length, 2);
  const correct = f.window.document.querySelector('#answer-buttons [data-taxon-id="6930"]');
  correct.click(); correct.dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  counts(f, 1, 0, 1);
  assert.equal(f.$('high-scores').children.length, 0);
  await next(f); choose(f, 6987);
  counts(f, 1, 1, 0);
  assert.equal(f.$('high-scores').children.length, 1);
  assert.equal(f.$('best-count').textContent, '1');
  assert.equal(f.$('accuracy').textContent, '50%');
  assert.match(f.$('stats-chart').getAttribute('aria-label'), /1 correct and 1 incorrect/);
  assert.match(f.$('feedback-detail').textContent, /New personal high score/);
  await next(f);
  const previous = f.$('quiz-photo').src;
  f.$('skip-photo').click(); f.$('skip-photo').click();
  await ready(f);
  assert.notEqual(f.$('quiz-photo').src, previous);
  counts(f, 1, 1, 0);
  choose(f, 6930); counts(f, 2, 1, 1);
  assert.equal(f.mock.requests.filter(url => url.pathname.endsWith('/observations')).length, 2);
  assert.deepEqual(f.errors, []);
});

test('three or more selected creatures each receive examples and an answer button', async t => {
  const f = fixture(t);
  await pair(f); await select(f, 'Hybrid');
  assert.equal(f.$('selected-taxa').children.length, 3);
  f.$('start-game').click(); f.$('start-game').click();
  await ready(f);
  assert.equal(f.$('answer-buttons').children.length, 3);
  const requestedTaxa = f.mock.requests.filter(url => url.pathname.endsWith('/observations')).map(url => Number(url.searchParams.get('taxon_id')));
  assert.deepEqual(requestedTaxa, [6930, 6987, 410743], 'a double start does not launch duplicate batch loads');
  choose(f, 6930); counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('comparison changes retain session totals and reload restores only completed highs', async t => {
  const store = new Map();
  const f = fixture(t, { store });
  await pair(f); await start(f);
  choose(f, 6930); await next(f); choose(f, 6987);
  f.$('change-taxa').click(); counts(f, 1, 1, 0);
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  await select(f, 'Hybrid');
  assert.equal(f.$('high-scores').children.length, 0, 'setup scoreboard follows the newly chosen set');
  await start(f); counts(f, 1, 1, 0);
  choose(f, 6930); counts(f, 2, 1, 1);
  const reloaded = fixture(t, { store });
  await pair(reloaded); await start(reloaded); counts(reloaded, 0, 0, 0);
  assert.equal(reloaded.$('best-count').textContent, '1');
  assert.equal(reloaded.$('high-scores').children.length, 1);
  assert.deepEqual([...f.errors, ...reloaded.errors], []);
});

test('malformed storage is ignored and a fresh record repairs its value', async t => {
  const f = fixture(t, { store: new Map([[SCORE_KEY, '{broken JSON']]) });
  await pair(f); await start(f);
  assert.equal(f.$('best-count').textContent, '0');
  choose(f, 6930); await next(f); choose(f, 6987);
  assert.equal(JSON.parse(f.store.get(SCORE_KEY))[0].score, 1);
  assert.deepEqual(f.errors, []);
});

test('unavailable localStorage uses page memory and explains persistence limits', async t => {
  const f = fixture(t, { unavailable: true });
  await pair(f); await start(f);
  assert.match(f.$('storage-status').textContent, /storage is unavailable/);
  choose(f, 6930); await next(f); choose(f, 6987);
  assert.equal(f.$('best-count').textContent, '1');
  f.$('change-taxa').click(); await start(f);
  assert.equal(f.$('best-count').textContent, '1');
  assert.deepEqual(f.errors, []);
});

test('API failures and image failures change no score and support retry', async t => {
  const f = fixture(t);
  await pair(f);
  f.mock.apiFailure = true;
  f.$('start-game').click();
  await until(() => !f.$('setup-panel').hidden && f.$('search-status').textContent.includes('(500)'));
  counts(f, 0, 0, 0);
  f.mock.apiFailure = false;
  f.mock.imageFailure = true;
  f.$('start-game').click();
  await until(() => f.$('game-status').textContent.includes('Photo unavailable'));
  counts(f, 0, 0, 0);
  assert.equal(f.$('answer-buttons').firstElementChild.disabled, true);
  assert.equal(f.$('next-photo').textContent, 'Retry photo');
  f.mock.imageFailure = false;
  await next(f); counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

test('cancelled startup cannot overwrite a newer comparison or add results', async t => {
  const f = fixture(t);
  await pair(f);
  let release;
  let entered = false;
  f.mock.hold = () => new Promise(resolve => { entered = true; release = resolve; });
  f.$('start-game').click();
  await until(() => entered);
  f.$('change-taxa').click();
  assert.equal(f.$('setup-panel').hidden, false);
  f.mock.hold = null;
  release();
  await start(f); counts(f, 0, 0, 0);
  assert.equal(f.$('game-panel').hidden, false);
  assert.deepEqual(f.errors, []);
});

test('search choices retain the query and result list so another comparison can be selected immediately', async t => {
  const f = fixture(t);
  await search(f, 'Ducks');
  const resultCount = f.$('search-results').children.length;
  const requestCount = f.mock.requests.length;
  f.$('search-results').children[0].click();
  assert.equal(f.$('taxon-search').value, 'Ducks');
  assert.equal(f.$('search-results').children.length, resultCount);
  assert.equal(f.$('search-results').children[0].disabled, true);
  assert.match(f.$('search-results').children[0].textContent, /Selected/);
  f.$('search-results').children[1].click();
  assert.equal(f.$('selected-taxa').children.length, 2);
  assert.equal(f.$('start-game').disabled, false);
  assert.equal(f.$('search-results').children.length, resultCount);
  assert.equal(f.mock.requests.length, requestCount, 'selecting another existing result makes no new API request');
  assert.deepEqual(f.errors, []);
});

test('retained results update overlap and duplicate states, including after removing a selection', async t => {
  const f = fixture(t);
  await search(f, 'Ducks');
  f.$('search-results').children[1].click(); // Grey Duck contains the listed subspecies.
  assert.equal(f.$('search-results').children[1].disabled, true);
  assert.equal(f.$('search-results').children[2].disabled, true);
  assert.match(f.$('search-results').children[2].textContent, /Overlaps selection/);
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  assert.equal(f.$('search-results').children.length, 4);
  assert.equal(f.$('search-results').children[1].disabled, false);
  assert.equal(f.$('search-results').children[2].disabled, false);
  assert.equal(f.$('taxon-search').value, 'Ducks');
  f.$('search-results').children[2].click();
  assert.equal(f.$('search-results').children[1].disabled, true, 'choosing the child also disables its parent');
  assert.equal(f.$('search-results').children[2].disabled, true);
  assert.equal(f.$('selected-taxa').children.length, 1);
  assert.deepEqual(f.errors, []);
});

test('one skip locks further skips until a correct or incorrect guess is made', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  assert.equal(f.$('skip-photo').disabled, false);
  f.$('skip-photo').click();
  f.$('skip-photo').dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  await ready(f);
  assert.equal(f.$('skip-photo').disabled, true);
  assert.match(f.$('skip-status').textContent, /guess/i);
  const afterSkip = f.$('quiz-photo').src;
  f.$('skip-photo').dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(f.$('quiz-photo').src, afterSkip, 'a manually dispatched click cannot bypass the lock');
  counts(f, 0, 0, 0);
  choose(f, 6930); await next(f);
  assert.equal(f.$('skip-photo').disabled, false, 'a correct guess permits the next skip');
  f.$('skip-photo').click(); await ready(f);
  assert.equal(f.$('skip-photo').disabled, true);
  choose(f, 6987); await next(f);
  assert.equal(f.$('skip-photo').disabled, false, 'an incorrect guess also permits the next skip');
  counts(f, 1, 1, 0);
  assert.deepEqual(f.errors, []);
});

test('photo retries and changing comparisons cannot clear the requirement to guess after a skip', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  f.mock.imageFailure = true;
  f.$('skip-photo').click();
  await until(() => f.$('game-status').textContent.includes('Photo unavailable'));
  counts(f, 0, 0, 0);
  assert.equal(f.$('skip-photo').disabled, true);
  f.mock.imageFailure = false;
  await next(f);
  assert.equal(f.$('skip-photo').disabled, true);
  f.$('change-taxa').click();
  await start(f);
  assert.equal(f.$('skip-photo').disabled, true);
  choose(f, 6930); await next(f);
  assert.equal(f.$('skip-photo').disabled, false);
  counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('full-size viewer preserves the question and blocks guesses until it is closed', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  const photo = f.$('quiz-photo').src;
  const expand = f.$('expand-photo');
  const viewer = f.$('photo-viewer');
  expand.focus(); expand.click();
  assert.equal(viewer.open, true);
  assert.equal(f.$('full-size-photo').src, photo.replace('/large.', '/original.'));
  assert.equal(f.$('full-size-photo').alt, 'Observation to identify');
  assert.match(f.$('full-size-credit').textContent, /Fixture photographer.*CC BY/);
  choose(f, 6930);
  f.$('skip-photo').dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  counts(f, 0, 0, 0);
  assert.equal(f.$('quiz-photo').src, photo);
  f.$('close-photo-viewer').click();
  assert.equal(viewer.open, false);
  assert.equal(f.$('quiz-photo').src, photo);
  assert.equal(f.$('skip-photo').disabled, false);
  assert.equal(f.window.document.activeElement, expand);
  choose(f, 6930); counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('Escape and backdrop dismiss the full-size viewer without consuming a guess or unlocking a skip', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  f.$('skip-photo').click(); await ready(f);
  const viewer = f.$('photo-viewer');
  f.$('expand-photo').click();
  cancelViewer(f);
  assert.equal(viewer.open, false);
  assert.equal(f.$('skip-photo').disabled, true);
  f.$('expand-photo').click();
  viewer.dispatchEvent(new f.window.MouseEvent('click', { bubbles: true, clientX: -1, clientY: -1 }));
  assert.equal(viewer.open, false);
  assert.equal(f.$('skip-photo').disabled, true);
  counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

test('full-size loading failures fall back to the displayed image and always leave a usable close control', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  const displayed = f.$('quiz-photo').src;
  f.$('expand-photo').click();
  f.$('full-size-photo').dispatchEvent(new f.window.Event('error'));
  assert.equal(f.$('full-size-photo').src, displayed);
  assert.match(f.$('photo-viewer-status').textContent, /original|full.size|unavailable/i);
  f.$('full-size-photo').dispatchEvent(new f.window.Event('error'));
  assert.match(f.$('photo-viewer-status').textContent, /could not|unavailable|failed/i);
  f.$('close-photo-viewer').click();
  assert.equal(f.$('photo-viewer').open, false);
  counts(f, 0, 0, 0);
  choose(f, 6930); counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

function pointer(f, target, type, options = {}) {
  const { pointerId = 1, pointerType = 'mouse', isPrimary = true, ...mouse } = options;
  const event = new f.window.MouseEvent(type, {
    bubbles: true, cancelable: true, button: 0,
    buttons: type === 'pointerup' || type === 'pointercancel' ? 0 : 1,
    clientX: 100, clientY: 100, ...mouse,
  });
  Object.defineProperties(event, {
    pointerId: { value: pointerId }, pointerType: { value: pointerType }, isPrimary: { value: isPrimary },
  });
  target.dispatchEvent(event);
  return event;
}

function pointerClick(f, target, options = {}) {
  const event = new f.window.MouseEvent('click', {
    bubbles: true, cancelable: true, detail: 1, button: 0, ...options,
  });
  Object.defineProperties(event, { pointerId: { value: 1 }, pointerType: { value: 'mouse' } });
  target.dispatchEvent(event);
  return event;
}

async function panFixture(t, { zoom = true } = {}) {
  const f = fixture(t);
  await pair(f); await start(f);
  f.$('expand-photo').click();
  const image = f.$('full-size-photo');
  const stage = image.closest('.photo-viewer-stage');
  Object.defineProperties(image, {
    naturalWidth: { configurable: true, value: 1600 }, naturalHeight: { configurable: true, value: 1200 },
    complete: { configurable: true, value: true },
  });
  image.dispatchEvent(new f.window.Event('load'));
  Object.defineProperties(stage, {
    clientWidth: { configurable: true, value: 400 }, clientHeight: { configurable: true, value: 300 },
    scrollWidth: { configurable: true, value: 1600 }, scrollHeight: { configurable: true, value: 1200 },
  });
  const captured = new Set();
  const captureCalls = [];
  stage.setPointerCapture = id => { captured.add(id); captureCalls.push(id); };
  stage.hasPointerCapture = id => captured.has(id);
  stage.releasePointerCapture = id => captured.delete(id);
  if (zoom) pointerClick(f, image);
  stage.scrollLeft = zoom ? 250 : 0;
  stage.scrollTop = zoom ? 200 : 0;
  assert.equal(stage.classList.contains('is-zoomed'), zoom);
  return { ...f, image, stage, captured, captureCalls };
}

test('zoomed photographs pan in both directions without a release click zooming them out', async t => {
  const f = await panFixture(t);
  const initialPhoto = f.$('quiz-photo').src;
  pointer(f, f.image, 'pointerdown', { clientX: 200, clientY: 180 });
  pointer(f, f.stage, 'pointermove', { clientX: 160, clientY: 120 });
  assert.equal(f.stage.scrollLeft, 290);
  assert.equal(f.stage.scrollTop, 260);
  assert.equal(f.stage.classList.contains('is-panning'), true);
  assert.deepEqual(f.captureCalls, [1]);
  pointer(f, f.stage, 'pointerup', { clientX: 160, clientY: 120 });
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), true, 'the click synthesized after dragging must not zoom out');
  assert.equal(f.stage.classList.contains('is-panning'), false);
  assert.equal(f.captured.size, 0);
  assert.equal(f.$('quiz-photo').src, initialPhoto);
  counts(f, 0, 0, 0);
  f.$('close-photo-viewer').click();
  assert.equal(f.$('skip-photo').disabled, false);
  assert.deepEqual(f.errors, []);
});

test('dragging clamps at image boundaries and can start from empty viewer space', async t => {
  const f = await panFixture(t);
  f.stage.scrollLeft = 50;
  f.stage.scrollTop = 40;
  pointer(f, f.stage, 'pointerdown');
  pointer(f, f.stage, 'pointermove', { clientX: 500, clientY: 500 });
  assert.equal(f.stage.scrollLeft, 0);
  assert.equal(f.stage.scrollTop, 0);
  pointer(f, f.stage, 'pointermove', { clientX: -1500, clientY: -1400 });
  assert.equal(f.stage.scrollLeft, 1200);
  assert.equal(f.stage.scrollTop, 900);
  pointer(f, f.stage, 'pointerup', { clientX: -1500, clientY: -1400 });
  assert.equal(f.stage.classList.contains('is-zoomed'), true);
  assert.deepEqual(f.errors, []);
});

test('a small pointer movement remains a normal zoom click and a later click works after panning', async t => {
  const f = await panFixture(t);
  pointer(f, f.image, 'pointerdown');
  pointer(f, f.stage, 'pointermove', { clientX: 103, clientY: 102 });
  assert.equal(f.stage.scrollLeft, 250);
  assert.equal(f.stage.scrollTop, 200);
  assert.equal(f.stage.classList.contains('is-panning'), false);
  pointer(f, f.stage, 'pointerup', { clientX: 103, clientY: 102 });
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), false);
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), true);
  pointer(f, f.image, 'pointerdown');
  pointer(f, f.stage, 'pointermove', { clientX: 80, clientY: 80 });
  pointer(f, f.stage, 'pointerup', { clientX: 80, clientY: 80 });
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), true);
  pointer(f, f.image, 'pointerdown');
  pointer(f, f.stage, 'pointerup');
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), false, 'only the completed drag click is suppressed');
  assert.deepEqual(f.errors, []);
});

test('fitted photos, touch gestures, and nonprimary buttons do not start custom mouse panning', async t => {
  const f = await panFixture(t, { zoom: false });
  pointer(f, f.image, 'pointerdown');
  pointer(f, f.stage, 'pointermove', { clientX: 50, clientY: 50 });
  pointer(f, f.stage, 'pointerup', { clientX: 50, clientY: 50 });
  assert.equal(f.stage.scrollLeft, 0);
  assert.equal(f.stage.scrollTop, 0);
  assert.equal(f.captureCalls.length, 0);
  pointerClick(f, f.image);
  assert.equal(f.stage.classList.contains('is-zoomed'), true);
  for (const options of [{ pointerType: 'touch' }, { button: 2, buttons: 2 }, { isPrimary: false }]) {
    const down = pointer(f, f.image, 'pointerdown', options);
    const move = pointer(f, f.stage, 'pointermove', { ...options, clientX: 50, clientY: 50 });
    pointer(f, f.stage, 'pointerup', options);
    assert.equal(down.defaultPrevented, false);
    assert.equal(move.defaultPrevented, false);
    assert.equal(f.stage.scrollLeft, 0);
    assert.equal(f.stage.scrollTop, 0);
    assert.equal(f.captureCalls.length, 0);
  }
  assert.deepEqual(f.errors, []);
});

test('primary pen dragging pans while unrelated pointer movements are ignored', async t => {
  const f = await panFixture(t);
  pointer(f, f.image, 'pointerdown', { pointerId: 4, pointerType: 'pen' });
  pointer(f, f.stage, 'pointermove', { pointerId: 8, pointerType: 'pen', clientX: 50, clientY: 50 });
  assert.equal(f.stage.scrollLeft, 250);
  assert.equal(f.stage.scrollTop, 200);
  pointer(f, f.stage, 'pointermove', { pointerId: 4, pointerType: 'pen', clientX: 70, clientY: 60 });
  assert.equal(f.stage.scrollLeft, 280);
  assert.equal(f.stage.scrollTop, 240);
  pointer(f, f.stage, 'pointerup', { pointerId: 4, pointerType: 'pen', clientX: 70, clientY: 60 });
  assert.equal(f.stage.classList.contains('is-panning'), false);
  assert.equal(f.captured.size, 0);
  assert.deepEqual(f.errors, []);
});

test('pointer cancellation, capture loss, and closing the viewer clear an active pan', async t => {
  const f = await panFixture(t);
  for (const type of ['pointercancel', 'lostpointercapture']) {
    pointer(f, f.image, 'pointerdown');
    pointer(f, f.stage, 'pointermove', { clientX: 70, clientY: 70 });
    assert.equal(f.stage.classList.contains('is-panning'), true);
    if (type === 'lostpointercapture') f.captured.delete(1);
    pointer(f, f.stage, type, { clientX: 70, clientY: 70 });
    assert.equal(f.stage.classList.contains('is-panning'), false);
    assert.equal(f.captured.size, 0);
    const left = f.stage.scrollLeft;
    const top = f.stage.scrollTop;
    pointer(f, f.stage, 'pointermove', { clientX: 10, clientY: 10 });
    assert.equal(f.stage.scrollLeft, left);
    assert.equal(f.stage.scrollTop, top);
  }
  pointer(f, f.image, 'pointerdown');
  pointer(f, f.stage, 'pointermove', { clientX: 70, clientY: 70 });
  f.$('close-photo-viewer').click();
  assert.equal(f.stage.classList.contains('is-panning'), false);
  assert.equal(f.captured.size, 0);
  f.$('expand-photo').click();
  assert.equal(f.stage.classList.contains('is-zoomed'), false);
  assert.equal(f.stage.classList.contains('is-panning'), false);
  counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

test('image drag gestures cannot start the browser native image-drag operation', async t => {
  const f = await panFixture(t);
  const drag = new f.window.Event('dragstart', { bubbles: true, cancelable: true });
  f.image.dispatchEvent(drag);
  assert.equal(drag.defaultPrevented, true);
  assert.equal(f.$('photo-viewer').open, true);
  counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

const SECOND_SCORE_KEY = 'inat-field-practice:v1:6930,410743';
const savedRecord = score => JSON.stringify([{ score, date: '2027-01-01T00:00:00Z' }]);

test('cancelling a score reset preserves stored records and current session progress', async t => {
  const f = fixture(t, { confirm: false, store: new Map([[SCORE_KEY, savedRecord(4)]]) });
  await pair(f); await start(f);
  choose(f, 6930); await next(f);
  const beforeStore = new Map(f.store);
  const beforePhoto = f.$('quiz-photo').src;
  f.$('reset-scores').click();
  assert.equal(f.mock.confirmations.length, 1);
  assert.match(f.mock.confirmations[0], /scores|high scores/i);
  assert.deepEqual(f.store, beforeStore);
  assert.equal(f.$('best-count').textContent, '4');
  assert.equal(f.$('quiz-photo').src, beforePhoto);
  counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('score reset clears every comparison while preserving unrelated browser data and selection', async t => {
  const f = fixture(t, { store: new Map([
    [SCORE_KEY, savedRecord(4)], [SECOND_SCORE_KEY, savedRecord(7)],
    ['inat-field-practice:v1:6930,121720', savedRecord(2)],
    ['another-app:settings', 'keep'], ['user-preference', 'keep too'],
  ]) });
  await pair(f);
  const selected = f.$('selected-taxa').textContent;
  const query = f.$('taxon-search').value;
  f.$('reset-scores').click();
  assert.equal([...f.store.keys()].filter(key => key.startsWith('inat-field-practice:v1:')).length, 0);
  assert.equal(f.store.get('another-app:settings'), 'keep');
  assert.equal(f.store.get('user-preference'), 'keep too');
  assert.equal(f.$('selected-taxa').textContent, selected);
  assert.equal(f.$('taxon-search').value, query);
  assert.equal(f.$('best-count').textContent, '0');
  assert.equal(f.$('high-scores').children.length, 0);
  assert.match(f.$('reset-status').textContent, /reset|cleared/i);
  await start(f);
  assert.equal(f.$('best-count').textContent, '0');
  counts(f, 0, 0, 0);
  assert.deepEqual(f.errors, []);
});

test('score reset clears session charts and streaks without replacing an unanswered question', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  choose(f, 6930); await next(f); choose(f, 6987); await next(f);
  choose(f, 6930); await next(f);
  counts(f, 2, 1, 1);
  const beforePhoto = f.$('quiz-photo').src;
  const beforeRequests = f.mock.requests.length;
  f.$('reset-scores').click();
  counts(f, 0, 0, 0);
  assert.equal(f.$('session-best').textContent, '0');
  assert.equal(f.$('accuracy').textContent, '—');
  assert.equal(f.$('taxon-stats').children.length, 0);
  assert.match(f.$('stats-chart').getAttribute('aria-label'), /0 correct and 0 incorrect/);
  assert.equal(f.$('stats-chart').classList.contains('is-empty'), true);
  assert.equal(f.$('quiz-photo').src, beforePhoto);
  assert.equal(f.mock.requests.length, beforeRequests);
  assert.equal([...f.$('answer-buttons').children].every(button => !button.disabled), true);
  choose(f, 6930);
  counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('resetting after an answer updates stale feedback and cannot score that photograph again', async t => {
  const f = fixture(t);
  await pair(f); await start(f); choose(f, 6930);
  assert.match(f.$('feedback-detail').textContent, /streak is 1/);
  f.$('reset-scores').click();
  counts(f, 0, 0, 0);
  assert.doesNotMatch(f.$('feedback-detail').textContent, /streak is 1/);
  f.window.document.querySelector('#answer-buttons [data-taxon-id="6930"]')
    .dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  counts(f, 0, 0, 0);
  assert.equal(f.$('next-photo').hidden, false);
  await next(f); choose(f, 6930);
  counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('resetting scores does not bypass the requirement to guess after skipping', async t => {
  const f = fixture(t);
  await pair(f); await start(f);
  f.$('skip-photo').click(); await ready(f);
  const beforePhoto = f.$('quiz-photo').src;
  f.$('reset-scores').click();
  assert.equal(f.$('skip-photo').disabled, true);
  f.$('skip-photo').dispatchEvent(new f.window.MouseEvent('click', { bubbles: true }));
  assert.equal(f.$('quiz-photo').src, beforePhoto);
  counts(f, 0, 0, 0);
  choose(f, 6930); await next(f);
  assert.equal(f.$('skip-photo').disabled, false);
  counts(f, 1, 0, 1);
  assert.deepEqual(f.errors, []);
});

test('resetting scores clears page-memory records across all comparisons when storage is unavailable', async t => {
  const f = fixture(t, { unavailable: true });
  await pair(f); await start(f);
  choose(f, 6930); await next(f); choose(f, 6987);
  assert.equal(f.$('best-count').textContent, '1');
  f.$('change-taxa').click();
  f.window.document.querySelector('[aria-label="Remove Grey Duck"]').click();
  await select(f, 'Hybrid'); await start(f);
  choose(f, 6930); await next(f); choose(f, 410743);
  assert.equal(f.$('best-count').textContent, '1');
  f.$('reset-scores').click();
  counts(f, 0, 0, 0);
  assert.equal(f.$('best-count').textContent, '0');
  assert.match(f.$('reset-status').textContent, /memory|session|page|unavailable|could not|unable|couldn't/i);
  f.$('change-taxa').click();
  f.window.document.querySelector('[aria-label="Remove Grey Duck × Mallard"]').click();
  await select(f, 'Grey Duck'); await start(f);
  assert.equal(f.$('best-count').textContent, '0', 'the other comparison memory must be cleared too');
  assert.equal(f.$('high-scores').children.length, 0);
  assert.deepEqual(f.errors, []);
});

test('a partial storage deletion failure is reported instead of claiming all saved scores were cleared', async t => {
  const f = fixture(t, {
    store: new Map([[SCORE_KEY, savedRecord(5)], [SECOND_SCORE_KEY, savedRecord(8)], ['another-app:settings', 'keep']]),
    removeFailure: SCORE_KEY,
  });
  await pair(f); await start(f); choose(f, 6930);
  f.$('reset-scores').click();
  counts(f, 0, 0, 0);
  assert.equal(f.store.get(SCORE_KEY), savedRecord(5));
  assert.equal(f.store.get('another-app:settings'), 'keep');
  assert.match(f.$('reset-status').textContent, /could not|unable|not.*clear|failed|some.*remain|unavailable|couldn't/i);
  assert.deepEqual(f.errors, []);
});

test('a reset from another tab clears stale session streaks before they can recreate an old score', async t => {
  const store = new Map([[SCORE_KEY, savedRecord(4)], [SECOND_SCORE_KEY, savedRecord(7)]]);
  const f = fixture(t, { store });
  await pair(f); await start(f); choose(f, 6930); await next(f);
  counts(f, 1, 0, 1);
  const beforePhoto = f.$('quiz-photo').src;
  const otherTab = fixture(t, { store });
  otherTab.$('reset-scores').click();
  const marker = store.get('inat-field-practice:score-reset');
  assert.equal(typeof marker, 'string');
  f.window.dispatchEvent(new f.window.StorageEvent('storage', {
    key: 'inat-field-practice:score-reset', newValue: marker, url: 'http://localhost/inaturalist/',
  }));
  counts(f, 0, 0, 0);
  assert.equal(f.$('quiz-photo').src, beforePhoto);
  assert.equal(f.$('best-count').textContent, '0');
  assert.equal(f.$('high-scores').children.length, 0);
  assert.match(f.$('reset-status').textContent, /reset|cleared/i);
  choose(f, 6987);
  counts(f, 0, 1, 0);
  assert.equal(store.has(SCORE_KEY), false, 'the old in-progress streak must not be saved after the cross-tab reset');
  assert.deepEqual([...f.errors, ...otherTab.errors], []);
});
