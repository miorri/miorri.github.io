// Exercises the same deployed files through relative HTTP and local-file URLs.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import jsdom from 'jsdom';

const { JSDOM, requestInterceptor, VirtualConsole } = jsdom;

const repository = fileURLToPath(new URL('../..', import.meta.url));
const root = path.resolve(process.env.TRAINER_PREVIEW_DIR || repository);
let home;
let game;
test.before(async () => {
  const [homeHtml, gameHtml] = await Promise.all([
    fs.readFile(path.join(root, 'index.html'), 'utf8'),
    fs.readFile(path.join(root, 'inaturalist', 'index.html'), 'utf8'),
  ]);
  home = new JSDOM(homeHtml);
  game = new JSDOM(gameHtml);
});
test.after(() => { home?.window.close(); game?.window.close(); });

test('homepage and game links name explicit HTML files for identical file and web navigation', () => {
  const toGame = home.window.document.querySelector('a.practice-link')?.getAttribute('href');
  const toHome = game.window.document.querySelector('a.home-link')?.getAttribute('href');
  assert.equal(toGame, 'inaturalist/index.html');
  assert.equal(toHome, '../index.html');
  for (const homeUrl of [
    pathToFileURL(path.join(root, 'index.html')).href,
    'https://miorri.github.io/',
    'https://miorri.github.io/index.html',
    'https://example.test/a/copied/site/index.html',
  ]) {
    const gameUrl = new URL(toGame, homeUrl);
    const returned = new URL(toHome, gameUrl);
    assert.equal(gameUrl.href, new URL('inaturalist/index.html', homeUrl).href);
    assert.equal(returned.href, new URL('index.html', homeUrl).href);
    assert.equal(gameUrl.origin, new URL(homeUrl).origin);
  }
});

test('each local navigation and game asset target exists with classic scripts in load order', async () => {
  const gameUrl = pathToFileURL(path.join(root, 'inaturalist', 'index.html'));
  const scripts = [...game.window.document.querySelectorAll('script[src]')];
  assert.deepEqual(scripts.map(script => script.getAttribute('src')), ['core.js', 'app.js']);
  for (const script of scripts) {
    assert.equal(script.defer, true);
    assert.notEqual(script.getAttribute('type'), 'module');
  }
  assert.equal(game.window.document.querySelector('link[rel="stylesheet"]')?.getAttribute('href'), 'trainer.css');
  const assets = [
    ...scripts.map(script => script.getAttribute('src')),
    ...[...game.window.document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.getAttribute('href')),
    game.window.document.querySelector('a.home-link').getAttribute('href'),
  ];
  for (const reference of assets) {
    assert.ok(!/^(?:[a-z]+:|\/)/i.test(reference), `asset must stay relative: ${reference}`);
    const target = new URL(reference, gameUrl);
    assert.equal(target.protocol, 'file:');
    assert.equal((await fs.stat(fileURLToPath(target))).isFile(), true);
  }
  const coreSource = await fs.readFile(new URL('core.js', gameUrl), 'utf8');
  const appSource = await fs.readFile(new URL('app.js', gameUrl), 'utf8');
  assert.doesNotMatch(coreSource + '\n' + appSource, /^\s*(?:import|export)\s/m);
});

test('the real game boots from file URLs with all network access blocked', async t => {
  const blocked = [];
  const errors = [];
  let apiCalls = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', error => errors.push(error.message));
  const dom = await JSDOM.fromFile(path.join(root, 'inaturalist', 'index.html'), {
    runScripts: 'dangerously',
    resources: {
      // Local-file loads stay real; intercept HTTP before it reaches the network.
      interceptors: [requestInterceptor(request => {
        blocked.push(request.url);
        return new Response('', { status: 503 });
      })],
    },
    virtualConsole,
    beforeParse(window) {
      window.fetch = async () => { apiCalls++; throw new Error('Network intentionally disabled'); };
    },
  });
  t.after(() => dom.window.close());
  if (dom.window.document.readyState !== 'complete') {
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Local-file startup timed out')), 3000);
      dom.window.addEventListener('load', () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }
  const document = dom.window.document;
  assert.equal(document.getElementById('accuracy').textContent, '—');
  assert.equal(document.getElementById('start-game').disabled, true);
  assert.match(document.getElementById('storage-status').textContent, /storage is unavailable/);
  assert.equal(document.styleSheets.length, 1);
  assert.equal(typeof dom.window.InatTrainerCore?.newSession, 'function');
  assert.ok(document.styleSheets[0].cssRules.length > 0);
  assert.equal(apiCalls, 0);
  assert.deepEqual(blocked, []);
  assert.deepEqual(errors, []);
});
