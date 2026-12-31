// Run against a static server at TRAINER_URL (default http://127.0.0.1:8765/inaturalist/).
// These fixtures exist only in tests; production continues to use the live iNaturalist API.
const test = require('node:test');
const assert = require('node:assert/strict');
const { chromium } = require('playwright');

const BASE_URL = process.env.TRAINER_URL || 'http://127.0.0.1:8765/inaturalist/';
const SCORE_KEY = 'inat-field-practice:v1:6930,6987';
const MALLARD = { id: 6930, name: 'Anas platyrhynchos', preferred_common_name: 'Mallard', rank: 'species', is_active: true, ancestor_ids: [48460, 1, 3, 6930] };
const GREY = { id: 6987, name: 'Anas superciliosa', preferred_common_name: 'Grey Duck', rank: 'species', is_active: true, ancestor_ids: [48460, 1, 3, 6987] };
const SUBSPECIES = { id: 121720, name: 'Anas superciliosa superciliosa', rank: 'subspecies', is_active: true, ancestor_ids: [48460, 1, 3, 6987, 121720] };
const HYBRID = { id: 410743, name: 'Anas superciliosa × platyrhynchos', preferred_common_name: 'Grey Duck × Mallard', rank: 'hybrid', is_active: true, ancestor_ids: [48460, 1, 3, 410743] };
const IMAGE = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#dce9d3"/><circle cx="320" cy="240" r="100" fill="#214c3c"/></svg>';

let browser;
test.before(async () => {
  browser = await chromium.launch({
    headless: true,
    ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}),
    args: ['--no-sandbox'],
  });
});
test.after(async () => { await browser?.close(); });

function observations(taxonId) {
  const taxon = [MALLARD, GREY, SUBSPECIES, HYBRID].find(item => item.id === taxonId);
  return Array.from({ length: 20 }, (_, i) => {
    const photoId = taxonId * 1000 + i;
    return {
      id: 100_000_000 + taxonId * 100 + i,
      quality_grade: 'research', taxon, community_taxon_id: taxonId,
      photos: [{ id: photoId, url: `https://inaturalist-open-data.s3.amazonaws.com/photos/${photoId}/square.jpeg`, license_code: 'cc-by', attribution: '(c) Fixture photographer, some rights reserved (CC BY)' }],
    };
  });
}

async function fixture(t, options = {}) {
  const context = await browser.newContext({ viewport: options.mobile ? { width: 375, height: 812 } : { width: 1280, height: 900 } });
  t.after(() => context.close());
  const requests = [];
  const errors = [];
  const fault = { api: false, image: false, original: false };
  await context.addInitScript(({ corrupt, unavailable }) => {
    Math.random = () => 0.1; // Always choose the first selected taxon; shuffle remains deterministic.
    if (unavailable) {
      Object.defineProperty(window, 'localStorage', { get() { throw new DOMException('Storage unavailable', 'SecurityError'); } });
    } else if (corrupt && !sessionStorage.getItem('fixture-storage-seeded')) {
      localStorage.setItem('inat-field-practice:v1:6930,6987', '{broken JSON');
      sessionStorage.setItem('fixture-storage-seeded', '1');
    }
  }, options);
  await context.route('https://api.inaturalist.org/v1/**', async route => {
    const url = new URL(route.request().url());
    requests.push(url);
    if (url.pathname.endsWith('/taxa/autocomplete')) {
      const query = url.searchParams.get('q').toLowerCase();
      const results = query === 'ducks' ? [MALLARD, GREY, SUBSPECIES, HYBRID] : query === 'mallard' ? [MALLARD] : query === 'grey duck' ? [GREY] : query === 'subspecies' ? [SUBSPECIES] : query === 'hybrid' ? [HYBRID] : [];
      return route.fulfill({ json: { results } });
    }
    if (fault.api) return route.fulfill({ status: 500, json: { error: 'Fixture API failure' } });
    return route.fulfill({ json: { results: observations(Number(url.searchParams.get('taxon_id'))) } });
  });
  await context.route('https://inaturalist-open-data.s3.amazonaws.com/photos/**', async route => {
    if (fault.image || (fault.original && new URL(route.request().url()).pathname.includes('/original.'))) return route.abort('failed');
    return route.fulfill({ contentType: 'image/svg+xml', body: IMAGE, headers: { 'Cache-Control': 'public,max-age=3600' } });
  });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(BASE_URL);
  await page.waitForFunction(() => document.getElementById('accuracy').textContent === '—');
  return { page, context, requests, errors, fault };
}

async function search(page, query) {
  await page.locator('#taxon-search').fill(query);
  await page.locator('#search-button').click();
  await page.locator('.taxon-result').first().waitFor();
}

async function select(page, query) {
  await search(page, query);
  await page.locator('.taxon-result').first().click();
}

async function choosePair(page) {
  await select(page, 'Mallard');
  assert.equal(await page.locator('#start-game').isDisabled(), true);
  await select(page, 'Grey Duck');
  assert.equal(await page.locator('#start-game').isDisabled(), false);
}

async function ready(page) {
  await page.waitForFunction(() => [...document.querySelectorAll('.answer-button')].length >= 2 && [...document.querySelectorAll('.answer-button')].every(button => !button.disabled), { timeout: 15000 });
  assert.equal(await page.locator('#quiz-photo').isVisible(), true);
}

async function start(page) {
  await page.locator('#start-game').click();
  await ready(page);
}

async function next(page) {
  await page.locator('#next-photo').click();
  await ready(page);
}

async function assertCounts(page, correct, wrong, streak) {
  assert.equal(await page.locator('#total-correct').textContent(), String(correct));
  assert.equal(await page.locator('#total-wrong').textContent(), String(wrong));
  assert.equal(await page.locator('#streak-count').textContent(), String(streak));
}

test('requires two choices and prevents overlapping taxa', async t => {
  const { page, errors } = await fixture(t);
  assert.equal(await page.locator('#start-game').isDisabled(), true);
  await select(page, 'Grey Duck');
  await search(page, 'Subspecies');
  assert.equal(await page.locator('.taxon-result').isDisabled(), true);
  assert.match(await page.locator('.taxon-result').textContent(), /Overlaps selection/);
  await select(page, 'Mallard');
  assert.equal(await page.locator('#start-game').isDisabled(), false);
  assert.deepEqual(errors, []);
});

test('scores an answer once, records mistakes, continues streaks, and skips without penalty', async t => {
  const { page, requests, errors } = await fixture(t);
  await choosePair(page);
  await start(page);
  assert.equal(await page.locator('#observation-link').isVisible(), false, 'answer source remains hidden before guessing');
  assert.equal(await page.locator('#quiz-photo').getAttribute('alt'), 'Observation to identify');
  assert.match(await page.locator('#photo-credit').textContent(), /Fixture photographer.*CC BY/);
  assert.equal(await page.locator('#photo-credit a').count(), 2);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').evaluate(button => { button.click(); button.click(); });
  await assertCounts(page, 1, 0, 1);
  assert.match(await page.locator('#feedback-title').textContent(), /Correct/);
  assert.equal(await page.locator('#high-scores li').count(), 0, 'unfinished streak is not a record');
  await next(page);
  await page.locator('#answer-buttons [data-taxon-id="6987"]').click();
  await assertCounts(page, 1, 1, 0);
  assert.match(await page.locator('#feedback-detail').textContent(), /New personal high score/);
  assert.equal(await page.locator('#best-count').textContent(), '1');
  assert.equal(await page.locator('#accuracy').textContent(), '50%');
  assert.match(await page.locator('#stats-chart').getAttribute('aria-label'), /1 correct and 1 incorrect/);
  assert.equal(await page.locator('#high-scores li').count(), 1);
  assert.equal(await page.locator('#next-photo').textContent(), 'Start next streak');
  await next(page);
  const beforeSkip = await page.locator('#quiz-photo').getAttribute('src');
  await page.locator('#skip-photo').click();
  await ready(page);
  assert.notEqual(await page.locator('#quiz-photo').getAttribute('src'), beforeSkip);
  assert.equal(await page.locator('#skip-photo').isDisabled(), true, 'a guess is required before another skip');
  await assertCounts(page, 1, 1, 0);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await assertCounts(page, 2, 1, 1);
  const apiRequests = requests.filter(url => url.pathname.endsWith('/observations'));
  assert.equal(apiRequests.length, 2, 'batches are reused rather than fetching once per answer');
  assert.equal(apiRequests[0].searchParams.get('quality_grade'), 'research');
  assert.equal(apiRequests[0].searchParams.get('order_by'), 'random');
  assert.deepEqual(errors, []);
});

test('session totals survive comparison changes and records survive a reload', async t => {
  const { page, errors } = await fixture(t);
  await choosePair(page);
  await start(page);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await next(page);
  await page.locator('#answer-buttons [data-taxon-id="6987"]').click();
  assert.equal(await page.locator('#high-scores li').count(), 1);
  await page.locator('#change-taxa').click();
  await assertCounts(page, 1, 1, 0);
  await page.getByRole('button', { name: 'Remove Grey Duck', exact: true }).click();
  await select(page, 'Hybrid');
  await start(page);
  await assertCounts(page, 1, 1, 0);
  assert.equal(await page.locator('#high-scores li').count(), 0, 'a different comparison has independent records');
  await page.reload();
  await choosePair(page);
  await start(page);
  await assertCounts(page, 0, 0, 0);
  assert.equal(await page.locator('#best-count').textContent(), '1');
  assert.equal(await page.locator('#high-scores li').count(), 1);
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), SCORE_KEY);
  assert.equal(stored[0].score, 1);
  assert.deepEqual(errors, []);
});

test('corrupted stored scores are ignored and replaced by a valid record', async t => {
  const { page, errors } = await fixture(t, { corrupt: true });
  await choosePair(page);
  await start(page);
  assert.equal(await page.locator('#best-count').textContent(), '0');
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await next(page);
  await page.locator('#answer-buttons [data-taxon-id="6987"]').click();
  assert.equal(await page.locator('#best-count').textContent(), '1');
  const stored = await page.evaluate(key => JSON.parse(localStorage.getItem(key)), SCORE_KEY);
  assert.equal(stored[0].score, 1);
  assert.deepEqual(errors, []);
});

test('unavailable browser storage keeps records in page memory and explains their lifetime', async t => {
  const { page, errors } = await fixture(t, { unavailable: true });
  await choosePair(page);
  await start(page);
  assert.match(await page.locator('#storage-status').textContent(), /storage is unavailable/);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await next(page);
  await page.locator('#answer-buttons [data-taxon-id="6987"]').click();
  assert.equal(await page.locator('#high-scores li').count(), 1);
  await page.locator('#change-taxa').click();
  await start(page);
  assert.equal(await page.locator('#best-count').textContent(), '1');
  assert.deepEqual(errors, []);
});

test('API and image failures leave scoring unchanged and allow recovery', async t => {
  const { page, fault, errors } = await fixture(t);
  await choosePair(page);
  fault.api = true;
  await page.locator('#start-game').click();
  await page.waitForFunction(() => !document.getElementById('setup-panel').hidden && document.getElementById('search-status').textContent.includes('(500)'));
  await assertCounts(page, 0, 0, 0);
  fault.api = false;
  fault.image = true;
  await page.locator('#start-game').click();
  await page.waitForFunction(() => document.getElementById('game-status').textContent.includes('Photo unavailable'), { timeout: 15000 });
  await assertCounts(page, 0, 0, 0);
  assert.equal(await page.locator('#answer-buttons [data-taxon-id="6930"]').isDisabled(), true);
  assert.equal(await page.locator('#next-photo').textContent(), 'Retry photo');
  fault.image = false;
  await next(page);
  await assertCounts(page, 0, 0, 0);
  assert.deepEqual(errors, []);
});

test('mobile setup and gameplay fit the viewport without horizontal overflow', async t => {
  const { page, errors } = await fixture(t, { mobile: true });
  const noOverflow = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  assert.equal(await noOverflow(), true);
  await choosePair(page);
  assert.equal(await noOverflow(), true);
  await start(page);
  assert.equal(await noOverflow(), true);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  assert.equal(await noOverflow(), true);
  assert.deepEqual(errors, []);
});

test('users can select several related creatures from one retained search result list', async t => {
  const { page, requests, errors } = await fixture(t);
  await search(page, 'Ducks');
  const requestCount = requests.length;
  assert.equal(await page.locator('.taxon-result').count(), 4);
  await page.locator('.taxon-result').nth(0).click();
  assert.equal(await page.locator('#taxon-search').inputValue(), 'Ducks');
  assert.equal(await page.locator('.taxon-result').count(), 4);
  assert.equal(await page.locator('.taxon-result').nth(0).isDisabled(), true);
  await page.locator('.taxon-result').nth(1).click();
  assert.equal(await page.locator('#selected-taxa li').count(), 2);
  assert.equal(await page.locator('.taxon-result').nth(2).isDisabled(), true);
  await page.getByRole('button', { name: 'Remove Grey Duck', exact: true }).click();
  assert.equal(await page.locator('.taxon-result').nth(2).isDisabled(), false);
  assert.equal(requests.length, requestCount);
  assert.deepEqual(errors, []);
});

test('native full-size modal closes by button, Escape, and backdrop without changing the question', async t => {
  const { page, errors } = await fixture(t);
  await choosePair(page); await start(page);
  const initial = await page.locator('#quiz-photo').getAttribute('src');
  await page.locator('#expand-photo').click();
  assert.equal(await page.locator('#photo-viewer').isVisible(), true);
  assert.equal(await page.locator('#full-size-photo').getAttribute('src'), initial.replace('/large.', '/original.'));
  await page.locator('#answer-buttons [data-taxon-id="6930"]').evaluate(button => button.click());
  await assertCounts(page, 0, 0, 0);
  await page.locator('#close-photo-viewer').click();
  assert.equal(await page.locator('#photo-viewer').isVisible(), false);
  await page.locator('#expand-photo').click();
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('#photo-viewer').isVisible(), false);
  await page.locator('#expand-photo').click();
  await page.mouse.click(1, 1);
  assert.equal(await page.locator('#photo-viewer').isVisible(), false);
  assert.equal(await page.locator('#quiz-photo').getAttribute('src'), initial);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await assertCounts(page, 1, 0, 1);
  assert.deepEqual(errors, []);
});

test('a missing original photo falls back to the quiz photo inside the viewer', async t => {
  const { page, fault, errors } = await fixture(t);
  await choosePair(page); await start(page);
  const displayed = await page.locator('#quiz-photo').getAttribute('src');
  fault.original = true;
  await page.locator('#expand-photo').click();
  await page.waitForFunction(expected => document.getElementById('full-size-photo').getAttribute('src') === expected, displayed);
  assert.match(await page.locator('#photo-viewer-status').textContent(), /original|full.size|unavailable/i);
  await page.locator('#close-photo-viewer').click();
  await assertCounts(page, 0, 0, 0);
  assert.deepEqual(errors, []);
});

test('dragging an enlarged photograph pans it without triggering the click-to-fit action', async t => {
  const { page, context, errors } = await fixture(t);
  const original = '<svg xmlns="http://www.w3.org/2000/svg" width="3000" height="2200"><rect width="3000" height="2200" fill="#214c3c"/><circle cx="1500" cy="1100" r="800" fill="#dce9d3"/></svg>';
  await context.route('**/original.*', route => route.fulfill({ contentType: 'image/svg+xml', body: original }));
  await choosePair(page); await start(page);
  const quizPhoto = await page.locator('#quiz-photo').getAttribute('src');
  const skipDisabled = await page.locator('#skip-photo').isDisabled();
  await page.locator('#expand-photo').click();
  await page.waitForFunction(() => document.getElementById('full-size-photo').naturalWidth === 3000);
  await page.locator('#full-size-photo').click();
  const stage = page.locator('.photo-viewer-stage');
  assert.equal(await stage.evaluate(element => element.classList.contains('is-zoomed')), true);
  const start = await stage.evaluate(element => {
    element.scrollLeft = 600;
    element.scrollTop = 500;
    const rect = element.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2, left: element.scrollLeft, top: element.scrollTop };
  });
  assert.ok(start.left > 100 && start.top > 70, 'the original photograph must overflow both axes for panning');
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  await page.mouse.move(start.x + 100, start.y + 70, { steps: 6 });
  await page.mouse.up();
  const panned = await stage.evaluate(element => ({ left: element.scrollLeft, top: element.scrollTop, zoomed: element.classList.contains('is-zoomed'), dragging: element.classList.contains('is-panning') }));
  assert.ok(Math.abs(panned.left - (start.left - 100)) <= 1);
  assert.ok(Math.abs(panned.top - (start.top - 70)) <= 1);
  assert.equal(panned.zoomed, true, 'the release click from a drag must not zoom out');
  assert.equal(panned.dragging, false);
  await page.mouse.click(start.x + 20, start.y + 15);
  assert.equal(await stage.evaluate(element => element.classList.contains('is-zoomed')), false, 'a subsequent ordinary click still fits the photograph');
  assert.equal(await page.locator('#quiz-photo').getAttribute('src'), quizPhoto);
  await assertCounts(page, 0, 0, 0);
  await page.locator('#close-photo-viewer').click();
  assert.equal(await page.locator('#skip-photo').isDisabled(), skipDisabled);
  assert.deepEqual(errors, []);
});

test('reset all scores clears every trainer comparison after confirmation and keeps unrelated storage', async t => {
  const { page, errors } = await fixture(t);
  await choosePair(page); await start(page);
  await page.locator('#answer-buttons [data-taxon-id="6930"]').click();
  await next(page);
  await page.locator('#answer-buttons [data-taxon-id="6987"]').click();
  await assertCounts(page, 1, 1, 0);
  await page.evaluate(() => {
    localStorage.setItem('inat-field-practice:v1:6930,410743', JSON.stringify([{ score: 7, date: '2027-01-01T00:00:00Z' }]));
    localStorage.setItem('another-app:settings', 'keep');
  });
  page.once('dialog', dialog => dialog.dismiss());
  await page.locator('#reset-scores').click();
  await assertCounts(page, 1, 1, 0);
  assert.equal(await page.locator('#best-count').textContent(), '1');
  page.once('dialog', dialog => dialog.accept());
  await page.locator('#reset-scores').click();
  await assertCounts(page, 0, 0, 0);
  assert.equal(await page.locator('#best-count').textContent(), '0');
  assert.equal(await page.locator('#high-scores li').count(), 0);
  assert.match(await page.locator('#reset-status').textContent(), /cleared|reset/i);
  assert.deepEqual(await page.evaluate(() => ({
    scoreKeys: Object.keys(localStorage).filter(key => key.startsWith('inat-field-practice:v1:')),
    other: localStorage.getItem('another-app:settings'),
  })), { scoreKeys: [], other: 'keep' });
  assert.deepEqual(errors, []);
});
