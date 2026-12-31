(() => {
'use strict';

const {
  PHOTO_LICENSES, taxonLabel, setKey, normalizeTaxon, selectionConflict,
  observationCandidates, shuffle, newSession, recordAnswer, parseRecords, addHighScore, originalPhotoUrl,
} = globalThis.InatTrainerCore;

const $ = id => document.getElementById(id);
const session = newSession();
const knownTaxa = new Map();
const state = {
  selected: [], active: [], pools: new Map(), records: [], current: null,
  ready: false, answered: true, starting: false, loading: false, storageAvailable: true,
  controller: null, searchController: null, searchResults: [], skipLocked: false,
};
let searchTimer;
let viewerTimer;
let viewerRequest = 0;
let photoPan = null;
let panClick = null;
let apiQueue = Promise.resolve();
let lastRequest = 0;
const memoryScores = new Map();
const SCORE_PREFIX = 'inat-field-practice:v1:';
const SCORE_RESET_KEY = 'inat-field-practice:score-reset';

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function abortError() { return new DOMException('Request cancelled', 'AbortError'); }

function delay(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError());
    const finish = () => { signal?.removeEventListener('abort', cancel); resolve(); };
    const timer = setTimeout(finish, ms);
    const cancel = () => { clearTimeout(timer); reject(abortError()); };
    signal?.addEventListener('abort', cancel, { once: true });
  });
}

function api(path, params, signal) {
  // One shared queue for searches and observation batches; never a request per answer.
  const task = apiQueue.then(async () => {
    await delay(Math.max(0, 1100 - (Date.now() - lastRequest)), signal);
    if (signal?.aborted) throw abortError();
    const controller = new AbortController();
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    const timeout = setTimeout(() => controller.abort(), 25000);
    lastRequest = Date.now();
    const url = new URL(`https://api.inaturalist.org/v1/${path}`);
    url.search = new URLSearchParams(params).toString();
    try {
      const response = await fetch(url, { signal: controller.signal, credentials: 'omit' });
      if (response.status === 429) throw new Error('iNaturalist is limiting requests. Wait a minute, then try again.');
      if (!response.ok) throw new Error(`iNaturalist returned an error (${response.status}). Try again shortly.`);
      const data = await response.json();
      if (!Array.isArray(data.results)) throw new Error('iNaturalist returned an unexpected response. Try again.');
      return data.results;
    } catch (error) {
      if (signal?.aborted) throw abortError();
      if (error.name === 'AbortError') throw new Error('The iNaturalist request timed out. Check your connection and try again.');
      if (error instanceof TypeError) throw new Error('Could not reach iNaturalist. Check your connection and try again.');
      throw error;
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', cancel);
    }
  });
  apiQueue = task.catch(() => {});
  return task;
}

function taxonText(taxon) {
  const container = element('span', undefined, 'taxon-text');
  container.append(element('span', taxonLabel(taxon), 'taxon-name'));
  if (taxon.preferred_common_name) container.append(element('span', taxon.name, 'scientific-name'));
  return container;
}

function renderSelected() {
  $('selected-taxa').replaceChildren();
  for (const taxon of state.selected) {
    const item = element('li', undefined, 'taxon-chip');
    const remove = element('button', '×', 'remove-taxon');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${taxonLabel(taxon)}`);
    remove.addEventListener('click', () => {
      state.selected = state.selected.filter(other => other.id !== taxon.id);
      renderSelected();
      $('taxon-search').focus();
      $('search-status').textContent = `${state.selected.length} creatures selected. Choose at least two.`;
    });
    item.append(taxonText(taxon), remove);
    $('selected-taxa').append(item);
  }
  $('start-game').disabled = state.selected.length < 2 || state.starting;
  updateSearchResults();
  if (!$('setup-panel').hidden) { readScores(); renderScoreboard(); }
}

function updateSearchResults() {
  for (const button of $('search-results').children) {
    const taxon = state.searchResults.find(result => result.id === Number(button.dataset.taxonId));
    if (!taxon) continue;
    const conflict = selectionConflict(taxon, state.selected);
    button.disabled = Boolean(conflict);
    button.querySelector('.rank-label').textContent = conflict
      ? (conflict.id === taxon.id ? 'Selected' : 'Overlaps selection')
      : taxon.rank.replaceAll('_', ' ');
    button.title = conflict
      ? (conflict.id === taxon.id ? 'Already selected' : `Overlaps with ${taxonLabel(conflict)}. Choose creatures that do not contain one another.`)
      : '';
  }
}

function renderSearchResults() {
  $('search-results').replaceChildren();
  for (const taxon of state.searchResults) {
    const button = element('button', undefined, 'taxon-result');
    button.type = 'button';
    button.dataset.taxonId = String(taxon.id);
    button.append(taxonText(taxon), element('span', '', 'rank-label'));
    button.addEventListener('click', () => {
      if (selectionConflict(taxon, state.selected)) return;
      state.selected.push(taxon);
      knownTaxa.set(taxon.id, taxon);
      renderSelected();
      $('search-status').textContent = `${taxonLabel(taxon)} added. ${state.selected.length} selected. You can choose another result.`;
      const results = [...$('search-results').children];
      const index = results.indexOf(button);
      const next = results.slice(index + 1).find(result => !result.disabled) || results.find(result => !result.disabled);
      (next || $('taxon-search')).focus();
    });
    $('search-results').append(button);
  }
  updateSearchResults();
}

async function searchTaxa() {
  clearTimeout(searchTimer);
  state.searchController?.abort();
  const query = $('taxon-search').value.trim();
  state.searchResults = [];
  $('search-results').replaceChildren();
  if (query.length < 2) {
    $('search-status').textContent = 'Enter at least two characters to search.';
    return;
  }
  const controller = new AbortController();
  state.searchController = controller;
  $('search-status').textContent = 'Searching iNaturalist…';
  $('search-results').setAttribute('aria-busy', 'true');
  try {
    const results = await api('taxa/autocomplete', { q: query, is_active: 'true', per_page: '12', locale: 'en' }, controller.signal);
    if (controller.signal.aborted) return;
    state.searchResults = results.map(normalizeTaxon).filter(Boolean);
    renderSearchResults();
    $('search-status').textContent = state.searchResults.length
      ? `${state.searchResults.length} matches. Select creatures to add them.`
      : 'No matches. Try a scientific name or a shorter search.';
  } catch (error) {
    if (error.name !== 'AbortError') $('search-status').textContent = error.message;
  } finally {
    if (state.searchController === controller) $('search-results').removeAttribute('aria-busy');
  }
}

function scoreKey() {
  const taxa = $('setup-panel').hidden ? state.active : state.selected;
  return `${SCORE_PREFIX}${setKey(taxa)}`;
}

function readScores() {
  const key = scoreKey();
  try {
    state.records = parseRecords(localStorage.getItem(key));
    memoryScores.set(key, state.records);
  } catch {
    state.records = memoryScores.get(key) || [];
    state.storageAvailable = false;
  }
}

function saveRecord(score) {
  const key = scoreKey();
  // Re-read to avoid replacing a better record saved in another tab.
  if (state.storageAvailable) {
    try { state.records = parseRecords(localStorage.getItem(key)); }
    catch { state.storageAvailable = false; }
  }
  const result = addHighScore(state.records, score);
  state.records = result.records;
  if (result.isRecord) {
    memoryScores.set(key, state.records);
    try { localStorage.setItem(key, JSON.stringify(state.records)); }
    catch { state.storageAvailable = false; }
  }
  return result.isRecord;
}

function renderScoreboard() {
  $('high-scores').replaceChildren();
  for (const record of state.records) {
    const item = element('li');
    const date = element('time', new Date(record.date).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' }));
    date.dateTime = record.date;
    item.append(element('strong', `${record.score} ${record.score === 1 ? 'point' : 'points'}`), date);
    $('high-scores').append(item);
  }
  $('scoreboard-empty').hidden = state.records.length > 0;
  $('best-count').textContent = state.records[0]?.score || 0;
  $('storage-status').textContent = state.storageAvailable
    ? 'Saved in this browser for this exact set of creatures. No shared leaderboard.'
    : 'Browser storage is unavailable. Records will last only while this page stays open.';
}

function renderStats() {
  const total = session.correct + session.wrong;
  const percent = total ? Math.round(session.correct / total * 100) : 0;
  $('streak-count').textContent = session.streak;
  $('total-correct').textContent = session.correct;
  $('total-wrong').textContent = session.wrong;
  $('accuracy').textContent = total ? `${percent}%` : '—';
  $('session-best').textContent = session.best;
  $('stats-chart').style.setProperty('--correct-share', `${percent}%`);
  $('stats-chart').classList.toggle('is-empty', total === 0);
  $('stats-chart').setAttribute('aria-label', `${session.correct} correct and ${session.wrong} incorrect answers${total ? `, ${percent}% accuracy` : ''}.`);
  $('taxon-stats').replaceChildren();
  if (!session.byTaxon.size) return;
  const table = element('table');
  const caption = element('caption', 'Results by the creature shown');
  const head = element('thead');
  const header = element('tr');
  for (const label of ['Creature', 'Right', 'Wrong']) {
    const th = element('th', label);
    th.scope = 'col';
    header.append(th);
  }
  head.append(header);
  const body = element('tbody');
  for (const [id, tally] of session.byTaxon) {
    const row = element('tr');
    const name = element('th', taxonLabel(knownTaxa.get(id)));
    name.scope = 'row';
    row.append(name, element('td', tally.correct), element('td', tally.wrong));
    body.append(row);
  }
  table.append(caption, head, body);
  $('taxon-stats').append(table);
}

function applyScoreReset() {
  memoryScores.clear();
  state.records = [];
  Object.assign(session, newSession());
  if (!$('game-panel').hidden) {
    if (state.ready) $('game-status').textContent = 'Scores reset. Which creature is this?';
    else if (state.current && state.answered && !$('feedback').hidden) {
      $('feedback-title').textContent = 'Scores reset';
      $('feedback-detail').textContent = 'Your scores and session stats start from zero. Continue with the next photograph.';
      $('next-photo').textContent = 'Next photo';
      $('game-status').textContent = 'Scores reset. Continue when ready.';
    }
  }
  renderStats();
  renderScoreboard();
  renderSkip();
}

function resetAllScores() {
  if (!window.confirm('Reset all saved high scores for every comparison and this session’s stats?')) return;
  let failed = false;
  let storage;
  try {
    storage = window.localStorage;
    const keys = [];
    // Snapshot keys first: removing entries changes their storage indices.
    for (let i = 0; i < storage.length; i++) {
      const key = storage.key(i);
      if (key?.startsWith(SCORE_PREFIX)) keys.push(key);
    }
    for (const key of keys) {
      try { storage.removeItem(key); }
      catch { failed = true; }
    }
  } catch { failed = true; }
  if (storage) {
    try {
      // Other open trainer tabs must discard their old streaks and cached scores too.
      storage.setItem(SCORE_RESET_KEY, `${Date.now()}:${Math.random()}`);
    } catch { failed = true; }
  }
  state.storageAvailable = !failed;
  applyScoreReset();
  $('reset-status').textContent = failed
    ? 'Session stats and temporary scores cleared. Some saved scores could not be removed or checked because browser storage is unavailable. Try resetting again.'
    : 'All saved high scores and session stats cleared.';
}

async function fetchCandidates(taxon, signal) {
  const observations = await api('observations', {
    taxon_id: String(taxon.id), quality_grade: 'research', photos: 'true',
    photo_license: [...PHOTO_LICENSES.keys()].join(','), per_page: '100', order_by: 'random',
  }, signal);
  return observationCandidates(observations, state.active, taxon.id);
}

function renderAnswers() {
  $('answer-buttons').replaceChildren();
  for (const taxon of state.active) {
    const button = element('button', undefined, 'answer-button');
    button.type = 'button';
    button.dataset.taxonId = String(taxon.id);
    button.append(taxonText(taxon));
    button.disabled = true;
    button.addEventListener('click', () => answer(taxon.id));
    $('answer-buttons').append(button);
  }
}

function loadImage(url, signal) {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(abortError());
    const image = new Image();
    const finish = error => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      image.onload = null;
      image.onerror = null;
      if (error) { image.src = ''; reject(error); } else resolve(image.src);
    };
    const cancel = () => finish(abortError());
    const timer = setTimeout(() => finish(new Error('The photo took too long to load.')), 20000);
    signal.addEventListener('abort', cancel, { once: true });
    image.onload = () => finish();
    image.onerror = () => finish(new Error('This photo could not be loaded.'));
    image.referrerPolicy = 'no-referrer';
    image.src = url;
  });
}

function renderCredit(photo) {
  const source = element('a', photo.attribution);
  source.href = `https://www.inaturalist.org/photos/${photo.id}`;
  source.target = '_blank';
  source.rel = 'noopener noreferrer';
  const license = element('a', PHOTO_LICENSES.get(photo.license).name);
  license.href = PHOTO_LICENSES.get(photo.license).url;
  license.target = '_blank';
  license.rel = 'noopener noreferrer';
  $('photo-credit').replaceChildren(source, document.createTextNode(' · '), license);
}

function renderSkip() {
  $('skip-photo').disabled = !state.ready || state.answered || state.loading || state.skipLocked || $('photo-viewer').open;
  $('skip-status').textContent = state.skipLocked
    ? 'Make a guess before skipping again.'
    : 'Skips are unscored. One skip at a time.';
  $('skip-photo').title = state.skipLocked ? 'Make a guess before skipping again.' : '';
}

function closePhotoViewer() {
  if ($('photo-viewer').open) $('photo-viewer').close();
}

function cleanUpPhotoViewer() {
  endPhotoPan();
  viewerRequest++;
  clearTimeout(viewerTimer);
  const image = $('full-size-photo');
  image.onload = null;
  image.onerror = null;
  image.removeAttribute('src');
  image.closest('.photo-viewer-stage').classList.remove('is-zoomed');
  image.setAttribute('aria-label', 'Show photograph at original size');
  renderSkip();
}

function openPhotoViewer() {
  const dialog = $('photo-viewer');
  if (dialog.open || !state.current || state.loading || $('quiz-photo').hidden) return;
  const photo = state.current.photo;
  const original = originalPhotoUrl(photo.url) || photo.url;
  const image = $('full-size-photo');
  const request = ++viewerRequest;
  endPhotoPan();
  let fallback = false;
  image.hidden = false;
  image.alt = $('quiz-photo').alt;
  image.closest('.photo-viewer-stage').classList.remove('is-zoomed');
  image.setAttribute('aria-label', 'Show photograph at original size');
  $('full-size-credit').replaceChildren(...[...$('photo-credit').childNodes].map(node => node.cloneNode(true)));
  $('photo-viewer-status').textContent = 'Loading full-size photograph…';
  const fail = () => {
    if (request !== viewerRequest || !dialog.open) return;
    clearTimeout(viewerTimer);
    if (!fallback && original !== photo.url) {
      fallback = true;
      $('photo-viewer-status').textContent = 'The original image is unavailable. Loading the standard photograph…';
      viewerTimer = setTimeout(fail, 20000);
      image.src = photo.url;
    } else {
      image.hidden = true;
      endPhotoPan();
      image.onload = null;
      image.onerror = null;
      $('photo-viewer-status').textContent = 'This image could not be loaded. Close this view to return to the question.';
    }
  };
  image.onload = () => {
    if (request !== viewerRequest || !dialog.open) return;
    clearTimeout(viewerTimer);
    $('photo-viewer-status').textContent = fallback
      ? 'The original image is unavailable. Showing the standard photograph.'
      : 'Full-size photograph loaded.';
  };
  image.onerror = fail;
  dialog.showModal();
  renderSkip();
  viewerTimer = setTimeout(fail, 20000);
  image.src = original;
}

function togglePhotoZoom() {
  if (!$('photo-viewer').open || $('full-size-photo').hidden) return;
  endPhotoPan();
  const zoomed = $('full-size-photo').closest('.photo-viewer-stage').classList.toggle('is-zoomed');
  $('full-size-photo').setAttribute('aria-label', zoomed ? 'Fit photograph to screen. Drag to pan.' : 'Show photograph at original size');
}

function endPhotoPan(suppressClick = false) {
  const stage = $('full-size-photo').closest('.photo-viewer-stage');
  const gesture = photoPan;
  photoPan = null;
  stage.classList.remove('is-panning');
  panClick = suppressClick && gesture?.moved
    ? { pointerId: gesture.pointerId, expires: Date.now() + 1000 }
    : null;
  if (gesture?.captured) {
    try {
      if (!stage.hasPointerCapture || stage.hasPointerCapture(gesture.pointerId)) stage.releasePointerCapture(gesture.pointerId);
    } catch { /* Capture may already have been released by the browser. */ }
  }
}

function beginPhotoPan(event) {
  // A fresh press must never inherit suppression from the previous drag.
  panClick = null;
  const stage = $('full-size-photo').closest('.photo-viewer-stage');
  if (!$('photo-viewer').open || !stage.classList.contains('is-zoomed') || $('full-size-photo').hidden ||
    (event.pointerType !== 'mouse' && event.pointerType !== 'pen') || event.button !== 0 || event.isPrimary === false) return;
  if (photoPan) return;
  photoPan = {
    pointerId: event.pointerId, x: event.clientX, y: event.clientY,
    left: stage.scrollLeft, top: stage.scrollTop, moved: false, captured: false,
  };
}

function movePhotoPan(event) {
  if (!photoPan || event.pointerId !== photoPan.pointerId) return;
  const stage = $('full-size-photo').closest('.photo-viewer-stage');
  if (!$('photo-viewer').open || !stage.classList.contains('is-zoomed') || event.buttons === 0) {
    endPhotoPan(true);
    return;
  }
  const dx = event.clientX - photoPan.x;
  const dy = event.clientY - photoPan.y;
  if (!photoPan.moved) {
    if (Math.hypot(dx, dy) < 5) return;
    photoPan.moved = true;
    stage.classList.add('is-panning');
    // Capturing only after movement preserves a normal click's image target.
    try { stage.setPointerCapture(event.pointerId); photoPan.captured = true; }
    catch { /* Document listeners still track the drag if capture is unavailable. */ }
  }
  event.preventDefault();
  stage.scrollLeft = Math.max(0, Math.min(stage.scrollWidth - stage.clientWidth, photoPan.left - dx));
  stage.scrollTop = Math.max(0, Math.min(stage.scrollHeight - stage.clientHeight, photoPan.top - dy));
}

function finishPhotoPan(event) {
  if (photoPan && event.pointerId === photoPan.pointerId) endPhotoPan(true);
}

function suppressPanClick(event) {
  if (!panClick) return;
  const suppress = Date.now() <= panClick.expires && event.detail > 0 &&
    (typeof event.pointerId !== 'number' || event.pointerId === panClick.pointerId);
  panClick = null;
  if (suppress) {
    event.preventDefault();
    event.stopImmediatePropagation();
  }
}

async function nextPhoto() {
  const signal = state.controller?.signal;
  if (!signal || signal.aborted || state.loading || $('photo-viewer').open) return;
  state.loading = true;
  state.ready = false;
  state.answered = true;
  state.current = null;
  $('feedback').hidden = true;
  $('next-photo').hidden = true;
  $('skip-photo').disabled = true;
  $('quiz-photo').hidden = true;
  $('expand-photo').hidden = true;
  $('expand-photo').disabled = true;
  $('quiz-photo').alt = 'Observation to identify';
  $('photo-credit').replaceChildren();
  $('photo-placeholder').hidden = false;
  $('photo-placeholder').textContent = 'Loading the next observation…';
  $('photo-frame').classList.add('is-loading');
  $('game-status').textContent = 'Loading a photo…';
  for (const button of $('answer-buttons').children) {
    button.disabled = true;
    button.classList.remove('answer-correct', 'answer-wrong');
    button.removeAttribute('aria-label');
  }
  let repeated = false;
  try {
    for (let attempt = 0; attempt < 6; attempt++) {
      if (signal.aborted) throw abortError();
      const taxon = state.active[Math.floor(Math.random() * state.active.length)];
      const pool = state.pools.get(taxon.id);
      if (!pool.remaining.length) {
        const fresh = await fetchCandidates(taxon, signal);
        const usable = fresh.filter(candidate => !pool.failed.has(candidate.id));
        pool.all = [...new Map([...pool.all, ...usable].map(candidate => [candidate.id, candidate])).values()];
        pool.remaining = shuffle(usable.filter(candidate => !pool.seen.has(candidate.id)));
        if (!pool.remaining.length) {
          pool.remaining = shuffle(pool.all.filter(candidate => !pool.failed.has(candidate.id)));
          repeated = true;
        }
      }
      const candidate = pool.remaining.pop();
      if (!candidate) throw new Error(`No loadable photos remain for ${taxonLabel(taxon)}. Change creatures to try another set.`);
      const photo = candidate.photos[Math.floor(Math.random() * candidate.photos.length)];
      try {
        const src = await loadImage(photo.url, signal);
        if (signal.aborted) throw abortError();
        pool.seen.add(candidate.id);
        state.current = { ...candidate, photo };
        $('quiz-photo').src = src;
        $('quiz-photo').hidden = false;
        $('expand-photo').hidden = false;
        $('expand-photo').disabled = false;
        $('photo-placeholder').hidden = true;
        renderCredit(photo);
        state.ready = true;
        state.answered = false;
        for (const button of $('answer-buttons').children) button.disabled = false;
        $('game-status').textContent = repeated
          ? 'Which creature is this? Available examples have been used; some photos may repeat.'
          : 'Which creature is this?';
        $('answer-buttons').firstElementChild?.focus();
        return;
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        pool.failed.add(candidate.id);
      }
    }
    throw new Error('Several photos could not load. Check your connection and try again.');
  } catch (error) {
    if (error.name === 'AbortError') return;
    $('game-status').textContent = 'Photo unavailable. Your streak and stats are unchanged.';
    $('photo-placeholder').textContent = error.message;
    $('next-photo').textContent = 'Retry photo';
    $('next-photo').hidden = false;
    $('feedback-title').textContent = 'Could not load the next photo';
    $('feedback-detail').textContent = error.message;
    $('observation-link').hidden = true;
    $('feedback').hidden = false;
    $('next-photo').focus();
  } finally {
    if (state.controller?.signal === signal) {
      state.loading = false;
      if (!signal.aborted) $('photo-frame').classList.remove('is-loading');
      renderSkip();
    }
  }
}

function answer(chosenId) {
  if (!state.ready || state.answered || !state.current || $('photo-viewer').open) return;
  state.answered = true;
  state.ready = false;
  state.skipLocked = false;
  const actual = state.active.find(taxon => taxon.id === state.current.taxonId);
  const correct = chosenId === actual.id;
  const endedStreak = recordAnswer(session, actual.id, correct);
  const isRecord = !correct && saveRecord(endedStreak);
  for (const button of $('answer-buttons').children) {
    const id = Number(button.dataset.taxonId);
    button.disabled = true;
    if (id === actual.id) {
      button.classList.add('answer-correct');
      button.setAttribute('aria-label', `${taxonLabel(actual)}: correct answer`);
    } else if (id === chosenId) {
      button.classList.add('answer-wrong');
      button.setAttribute('aria-label', `${button.textContent}: incorrect answer`);
    }
  }
  $('quiz-photo').alt = `iNaturalist observation of ${taxonLabel(actual)}`;
  $('feedback-title').textContent = correct ? 'Correct · +1 point' : 'Incorrect · streak ended';
  $('feedback-detail').textContent = correct
    ? `${taxonLabel(actual)} (${actual.name}). Your streak is ${session.streak}.`
    : `The answer is ${taxonLabel(actual)} (${actual.name}). Final streak: ${endedStreak}.${isRecord ? ' New personal high score for this set!' : ''}`;
  $('observation-link').href = `https://www.inaturalist.org/observations/${state.current.id}`;
  $('observation-link').hidden = false;
  $('next-photo').textContent = correct ? 'Next photo' : 'Start next streak';
  $('next-photo').hidden = false;
  $('feedback').hidden = false;
  renderSkip();
  $('game-status').textContent = correct ? 'Answer recorded. Continue when ready.' : 'Streak recorded. Continue to practise.';
  renderStats();
  renderScoreboard();
  $('next-photo').focus();
}

async function startGame() {
  if (state.selected.length < 2 || state.starting) return;
  closePhotoViewer();
  state.searchController?.abort();
  clearTimeout(searchTimer);
  state.controller?.abort();
  state.controller = new AbortController();
  const signal = state.controller.signal;
  state.starting = true;
  state.loading = false;
  state.active = [...state.selected];
  state.pools = new Map();
  session.streak = 0;
  readScores();
  renderScoreboard();
  renderStats();
  renderSelected();
  renderAnswers();
  $('setup-panel').hidden = true;
  $('game-panel').hidden = false;
  $('feedback').hidden = true;
  $('skip-photo').disabled = true;
  $('quiz-photo').hidden = true;
  $('expand-photo').hidden = true;
  $('expand-photo').disabled = true;
  $('photo-credit').replaceChildren();
  $('photo-placeholder').hidden = false;
  try {
    for (let i = 0; i < state.active.length; i++) {
      const taxon = state.active[i];
      $('game-status').textContent = `Loading examples ${i + 1} of ${state.active.length}: ${taxonLabel(taxon)}…`;
      $('photo-placeholder').textContent = 'Finding Research Grade observations…';
      const candidates = await fetchCandidates(taxon, signal);
      if (signal.aborted) throw abortError();
      if (!candidates.length) throw new Error(`No usable Research Grade photos with matching community IDs and supported photo licences were found for ${taxonLabel(taxon)} in this batch. Try again or choose a broader taxon.`);
      state.pools.set(taxon.id, { all: candidates, remaining: shuffle(candidates), seen: new Set(), failed: new Set() });
    }
    state.starting = false;
    await nextPhoto();
  } catch (error) {
    if (error.name !== 'AbortError') returnToSetup(error.message);
  } finally {
    if (state.controller?.signal === signal) { state.starting = false; renderSelected(); }
  }
}

function returnToSetup(message) {
  closePhotoViewer();
  state.controller?.abort();
  state.ready = false;
  state.answered = true;
  state.starting = false;
  state.loading = false;
  session.streak = 0;
  $('game-panel').hidden = true;
  $('setup-panel').hidden = false;
  $('search-status').textContent = message || 'Choose your creatures. Changing creatures ends the current streak; session totals are kept.';
  renderSelected();
  renderStats();
  renderSkip();
  $('taxon-search').focus();
}

$('search-form').addEventListener('submit', event => { event.preventDefault(); searchTaxa(); });
$('taxon-search').addEventListener('input', () => {
  state.searchController?.abort();
  clearTimeout(searchTimer);
  state.searchResults = [];
  $('search-results').replaceChildren();
  const length = $('taxon-search').value.trim().length;
  $('search-status').textContent = length >= 2 ? 'Waiting to search…' : 'Enter at least two characters to search.';
  if (length >= 2) searchTimer = setTimeout(searchTaxa, 450);
});
$('start-game').addEventListener('click', startGame);
$('change-taxa').addEventListener('click', () => returnToSetup());
$('reset-scores').addEventListener('click', resetAllScores);
$('next-photo').addEventListener('click', () => { if (!state.ready) nextPhoto(); });
$('skip-photo').addEventListener('click', () => {
  if (!state.ready || state.answered || state.loading || state.skipLocked || $('photo-viewer').open) return;
  state.skipLocked = true;
  renderSkip();
  nextPhoto();
});
$('expand-photo').addEventListener('click', openPhotoViewer);
$('close-photo-viewer').addEventListener('click', closePhotoViewer);
$('photo-viewer').addEventListener('close', cleanUpPhotoViewer);
$('photo-viewer').addEventListener('cancel', event => { event.preventDefault(); closePhotoViewer(); });
$('photo-viewer').addEventListener('click', event => { if (event.target === $('photo-viewer')) closePhotoViewer(); });
$('full-size-photo').addEventListener('click', togglePhotoZoom);
$('full-size-photo').addEventListener('dragstart', event => event.preventDefault());
const photoStage = $('full-size-photo').closest('.photo-viewer-stage');
photoStage.addEventListener('pointerdown', beginPhotoPan);
photoStage.addEventListener('click', suppressPanClick, true);
photoStage.addEventListener('lostpointercapture', finishPhotoPan);
document.addEventListener('pointermove', movePhotoPan, { passive: false });
document.addEventListener('pointerup', finishPhotoPan);
document.addEventListener('pointercancel', finishPhotoPan);
window.addEventListener('blur', () => { if (photoPan) endPhotoPan(true); });
$('full-size-photo').addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); togglePhotoZoom(); }
});
window.addEventListener('storage', event => {
  if ((event.key === SCORE_RESET_KEY && event.newValue !== null) || event.key === null) {
    applyScoreReset();
    $('reset-status').textContent = 'Session stats and temporary scores were reset in another tab.';
  } else if (event.key?.startsWith(SCORE_PREFIX)) {
    memoryScores.delete(event.key);
    if (event.key === scoreKey()) { readScores(); renderScoreboard(); }
  }
});
try {
  const key = 'inat-field-practice:storage-check';
  localStorage.setItem(key, '1');
  localStorage.removeItem(key);
} catch { state.storageAvailable = false; }
renderSelected();
renderStats();
renderScoreboard();
renderSkip();

})();
