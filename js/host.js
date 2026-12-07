// Host console: players, category search and board build, board review, answering and rulings,
// and round/game flow. This window is the only writer of game state.

import { $, fmt, icon, ROUND_TYPES } from './dom.js';
import {
  load, save, subscribe, defaultState, loadUi, saveUi, getBoard, hasBoard, putBoard, prune, periodLabel,
  lastTwelveMonths
} from './store.js';
import * as wiki from './wiki.js';
import {
  MARKET, points, topItem, turnOrder, turnSlot, upNext, hasOpenSlot, totals, standings,
  revealItems, pickedTitles, roundScore, currentRound, playerName
} from './scoring.js';
import { titleCase } from './titles.js';

const SCOREBOARD_URL = 'scoreboard.html';
const SCOREBOARD_NAME = 'wikiest-link-scoreboard';
const SCOREBOARD_FEATURES = 'popup,width=1280,height=720';
const MAX_PLAYERS = 6;
// Phases before the first round, when there is nothing for the scoreboard to show.
const BEFORE_GAME = ['splash', 'welcome', 'lobby'];
const MISS_LABELS = { miss: 'Miss', nofit: 'Doesn\'t fit', repeat: 'Repeat' };
// Why the board rules left an entry unchecked, keyed by the `reason` wiki.js gives it.
const REASON_TAGS = {
  'section link': 'linked to a section of this article',
  'side section': 'under a side heading',
  'other performer': 'another performer\'s work'
};
const MAX_QUEUE = 3;
// Phases in which Up next exists and its boards build: from the first category search to the last round's end.
const QUEUE_PHASES = ['setup', 'playing', 'ended'];
const QUEUE_REST = 'Boards for these build in the background, so each is ready when its round comes. Up to three.';

/**
 * A category queued in Up next. Boards never live here: ui is saved on every answer keystroke.
 * @typedef {object} QueueEntry
 * @property {string} title as queued, then the board's canonical title once one is built or found cached
 * @property {{from: string, to: string}} period stamped when queued; with title, names the cached board
 * @property {number} [valid] the valid items on its board, known once a board was read; a label only
 */

function defaultUi() {
  return {
    q: '', filter: '', answer: '', sort: 'views:desc', lookup: null, building: null, draft: null, home: false,
    queue: []
  };
}

let state = load();
let ui = Object.assign(defaultUi(), loadUi());
let popupBlocked = false;
let suggestions = [];
let searchTimer = 0;
let messageTimer = 0;
const controllers = { search: new AbortController(), lookup: new AbortController(), queue: new AbortController() };
// The one build in flight: {title, period, controller, label, done, total}, or null.
let runner = null;
// Up next entries the runner finished a board for since the page loaded; none is built in the background twice.
const built = new WeakSet();
// Up next entry → why its last build failed. A reload forgets it, which retries the entry.
const failures = new WeakMap();
let queueSuggestions = [];
let queueTimer = 0;
// Set by a click on the Up next summary, so only an opening the host asked for moves focus into the box.
let summaryClicked = false;
const boardRows = { review: [], play: [] };
// The Up next entries behind the rows of #queue-list, in row order, as renderQueue() last drew them.
let queueRows = [];
const foldCache = new WeakMap();
const collator = new Intl.Collator('en', { numeric: true, sensitivity: 'base' });

/**
 * Abort the running request of one kind and start tracking its replacement.
 * @param {string} key 'search', 'lookup' or 'queue'
 * @returns {AbortController}
 */
function restart(key) {
  controllers[key].abort();
  controllers[key] = new AbortController();
  return controllers[key];
}

function commit() {
  try {
    save(state);
  } catch (err) {
    console.log('Could not save game state', err);
    showMessage('Could not save the game, so the scoreboard will not show this change: ' + err.message);
  }
  pump();
  render();
}

// The status region stays in the page so screen readers announce what is put into it.
function showMessage(text) {
  const box = document.createElement('article');
  box.append(icon('circle-info'), ' ' + text);
  $('message').replaceChildren(box);
  clearTimeout(messageTimer);
  messageTimer = setTimeout(function () { $('message').replaceChildren(); }, 8000);
}

// A table row; each cell is a <td> or <th>, or text or a node to put in a new <td>.
function row(cells) {
  const tr = document.createElement('tr');
  cells.forEach(function (cell) {
    if (cell instanceof HTMLTableCellElement) tr.append(cell);
    else tr.insertCell().append(cell);
  });
  return tr;
}

// ---------- Scoreboard window ----------

function openScoreboard() {
  const win = window.open(SCOREBOARD_URL, SCOREBOARD_NAME, SCOREBOARD_FEATURES);
  popupBlocked = !win;
  if (popupBlocked) showMessage('The scoreboard popup was blocked. Use "Open scoreboard" to open it.');
  renderHeader();
}

function renderHeader() {
  $('open-scoreboard').hidden = BEFORE_GAME.includes(state.phase) && !popupBlocked;
}

// ---------- Splash and welcome ----------

// The wordmark shows the splash as host-only UI state, so a game in progress keeps its phase and scoreboard.
// Modified clicks fall through to the link.
$('brand-link').addEventListener('click', function (event) {
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  ui.home = true;
  saveUi(ui);
  render();
  focusView();
});

$('begin-game').addEventListener('click', function () {
  ui.home = false;
  saveUi(ui);
  if (state.phase === 'splash') state.phase = 'welcome';
  commit();
  focusView();
});

$('start-new-game').addEventListener('click', function () {
  state.phase = 'lobby';
  commit();
  $('add-player').elements.name.focus();
});

// ---------- Lobby ----------

function renderLobby() {
  const last = state.players.length - 1;
  $('player-list').replaceChildren(...state.players.map(function (player, i) {
    const tr = document.importNode($('tpl-player-row').content.firstElementChild, true);
    tr.dataset.index = String(i);
    tr.cells[0].append(' ' + (i + 1) + '. ' + player.name);
    tr.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-label', button.getAttribute('aria-label') + ': ' + player.name);
    });
    tr.querySelector('[data-act="up"]').disabled = i === 0;
    tr.querySelector('[data-act="down"]').disabled = i === last;
    return tr;
  }));
  const full = state.players.length >= MAX_PLAYERS;
  const form = $('add-player');
  form.querySelector('fieldset').disabled = full;
  form.elements.name.placeholder = full ? 'Six players maximum' : 'Player name';
  $('start-game').disabled = state.players.length === 0;
}

function playerAction(act, i) {
  const players = state.players;
  if (act === 'remove') {
    players.splice(i, 1);
    commit();
    $('add-player').elements.name.focus();
    return;
  }
  const to = act === 'up' ? Math.max(i - 1, 0) : Math.min(i + 1, players.length - 1);
  players.splice(to, 0, players.splice(i, 1)[0]);
  commit();
  // A row moved to either end has that direction's button disabled, so focus goes to the other one.
  const moved = $('player-list').rows[to];
  const same = moved.querySelector('[data-act="' + act + '"]');
  (same.disabled ? moved.querySelector('[data-act="' + (act === 'up' ? 'down' : 'up') + '"]') : same).focus();
}

$('player-list').addEventListener('click', function (event) {
  const button = event.target.closest('button[data-act]');
  if (button) playerAction(button.dataset.act, Number(button.closest('tr').dataset.index));
});

$('add-player').addEventListener('submit', function (event) {
  event.preventDefault();
  const input = event.target.elements.name;
  const name = input.value.trim();
  if (!name || state.players.length >= MAX_PLAYERS) return;
  state.players.push({ id: state.nextId++, name: name });
  input.value = '';
  commit();
  // A full lobby disables the input, so focus moves on to starting the game.
  (input.matches(':disabled') ? $('start-game') : input).focus();
});

$('start-game').addEventListener('click', function () {
  if (!state.players.length) return;
  openScoreboard();
  state.phase = 'setup';
  commit();
  $('category-form').elements.q.focus();
});

$('open-scoreboard').addEventListener('click', openScoreboard);

// ---------- Category search and board build ----------

function renderSetup() {
  $('setup-heading').textContent = 'Round ' + (state.rounds.length + 1) + ': choose a category';
  const input = $('category-form').elements.q;
  if (document.activeElement !== input) input.value = ui.q;
  $('build').hidden = !ui.building;
  if (ui.building) paintProgress();
  $('end-game-setup').hidden = state.rounds.length === 0;
  renderSuggestions();
  renderReview();
}

function renderSuggestions() {
  $('suggestions').replaceChildren(...suggestionOptions(suggestions));
}

// Takes the category box's suggestions from runSuggest.
function showSuggestions(titles) {
  suggestions = titles;
  renderSuggestions();
}

function looksLikeUrl(text) {
  return /^https?:\/\//i.test(text);
}

/**
 * The text each search suggestion or result shows: its title in title case, unless that would make it read the same
 * as another, when both keep Wikipedia's spelling so each still names its own page.
 * @param {Array<string>} titles Wikipedia titles
 * @returns {Array<string>} in the same order
 */
function shownTitles(titles) {
  const shown = titles.map(titleCase);
  return shown.map(function (text, i) {
    return shown.indexOf(text) === shown.lastIndexOf(text) ? text : titles[i];
  });
}

// Datalist options for a search box's suggestions. A picked option puts its value in the box, so the value is the
// shown text.
function suggestionOptions(titles) {
  return shownTitles(titles).map(function (text) { return new Option('', text); });
}

/**
 * The suggestion a picked datalist option stands for.
 * @param {Array<string>} titles the box's suggestions
 * @param {string} text the box's text after the pick
 * @returns {string|undefined} its Wikipedia title, or undefined when the text is no option's
 */
function suggestedTitle(titles, text) {
  const i = shownTitles(titles).indexOf(text);
  return i === -1 ? undefined : titles[i];
}

/**
 * Suggest titles for a search box, replacing that box's request in flight. A failed search is logged and leaves the
 * suggestions as they were.
 * @param {string} key 'search' for the category box or 'queue' for the Up next box
 * @param {string} text the box's text, trimmed
 * @param {function(Array<string>)} show receives the titles, none for empty text or a URL
 */
async function runSuggest(key, text, show) {
  const controller = restart(key);
  if (!text || looksLikeUrl(text)) {
    show([]);
    return;
  }
  try {
    const titles = await wiki.search(text, controller.signal);
    if (controller.signal.aborted) return;
    show(titles);
  } catch (err) {
    if (!controller.signal.aborted) console.log('Suggestion search failed', err);
  }
}

$('category-form').elements.q.addEventListener('input', function (event) {
  ui.q = event.target.value;
  clearTimeout(searchTimer);
  // Picking a datalist option replaces the text instead of typing it; some browsers send a plain Event.
  const picked = event.inputType === 'insertReplacementText' || event.inputType === undefined;
  const title = picked ? suggestedTitle(suggestions, ui.q) : undefined;
  if (title !== undefined) {
    // The box takes Wikipedia's title in place of the option's title case, so building it again builds that page.
    ui.q = title;
    event.target.value = title;
    chooseCategory(title);
    return;
  }
  searchTimer = setTimeout(function () { runSuggest('search', ui.q.trim(), showSuggestions); }, 300);
});

$('category-form').elements.q.addEventListener('change', function () {
  saveUi(ui);
});

$('category-form').addEventListener('submit', function (event) {
  event.preventDefault();
  const text = event.target.elements.q.value.trim();
  if (!text) return;
  let title;
  try {
    title = wiki.titleFromUrl(text) || text;
  } catch (err) {
    showMessage(err.message);
    return;
  }
  chooseCategory(title);
});

/**
 * Make a title the board the setup screen waits for. A title already in Up next lends its spelling and period, so a
 * build in flight for it carries on instead of starting again, and a failed one is tried again.
 * @param {string} title
 */
function chooseCategory(title) {
  clearTimeout(searchTimer);
  controllers.search.abort();
  suggestions = [];
  renderSuggestions();
  const entry = entryNamed(title);
  ui.building = entry ? { title: entry.title, period: entry.period } : { title: title, period: lastTwelveMonths() };
  if (entry) failures.delete(entry);
  saveUi(ui);
  pump();
  render();
}

function setProgress(label, done, total) {
  const progress = $('build-progress');
  if (total > 0) {
    progress.max = total;
    progress.value = done;
    $('build-label').textContent = label + ': ' + done + ' of ' + total;
  } else {
    progress.removeAttribute('value');
    $('build-label').textContent = label;
  }
}

// Shows the runner's latest step where the host watches it: on the setup screen's bar for the board that screen
// waits for, else on the Up next line. Writes text and the bar only.
function paintProgress() {
  if (runner && ui.building && sameJob(ui.building, runner)) {
    setProgress(titleCase(runner.title) + ' · ' + runner.label, runner.done, runner.total);
  } else if (ui.building) {
    setProgress(titleCase(ui.building.title) + ' · Starting', 0, 0);
  } else {
    paintQueue();
  }
}

// ---------- Build runner ----------

// The text two spellings of one title share: case, underscores and runs of spaces never tell two titles apart.
function titleKey(title) {
  return title.replace(/[\s_]+/g, ' ').trim().toLowerCase();
}

// Whether two builds are one: the same title, spelled alike, over the same period.
function sameJob(a, b) {
  return a.title === b.title && a.period.from === b.period.from && a.period.to === b.period.to;
}

// The Up next entry for a title, however it is spelled, or undefined.
function entryNamed(title) {
  const key = titleKey(title);
  return ui.queue.find(function (entry) { return titleKey(entry.title) === key; });
}

// Whether the setup screen is reviewing, or waiting for, a board with this title.
function onScreen(title) {
  if (state.phase !== 'setup') return false;
  const key = titleKey(title);
  return [ui.draft, ui.building].some(function (job) { return !!job && titleKey(job.title) === key; });
}

// The Up next entries the host sees, which are the ones MAX_QUEUE counts: all but the category on screen.
function shownQueue() {
  return ui.queue.filter(function (entry) { return !onScreen(entry.title); });
}

// Whether an entry's last build failed and no board for it has turned up since.
function failed(entry) {
  return failures.has(entry) && !hasBoard(entry.title, entry.period);
}

// Whether the runner owes an entry a background build: it has no board, and no build of it finished or failed.
function needsBuild(entry) {
  return !failures.has(entry) && !built.has(entry) && !hasBoard(entry.title, entry.period);
}

// The latest round of this game played on a title, or undefined.
function playedRound(title) {
  const key = titleKey(title);
  return state.rounds.findLast(function (round) { return titleKey(round.title) === key; });
}

// Puts a board on the setup screen for review, in place of any build that screen waited for. Does not save or render.
function openDraft(board) {
  ui.draft = {
    title: board.title, period: board.period, items: board.items, dropped: board.dropped, type: MARKET, final: false
  };
  ui.building = null;
  ui.filter = '';
  ui.q = '';
}

/**
 * The build the runner should be on: the board the setup screen is waiting for, else the first Up next entry that
 * still needs one. The category on screen is passed over, because its board is already on the setup screen.
 * @returns {{title: string, period: object}|null} ui.building, an entry of ui.queue, or null
 */
function wanted() {
  if (ui.building) return ui.building;
  if (!QUEUE_PHASES.includes(state.phase)) return null;
  return shownQueue().find(needsBuild) || null;
}

/**
 * On the setup screen with nothing chosen, take the first Up next entry that has not failed as this round's
 * category: its cached board opens for review, or it becomes the board the setup screen waits for, so a build in
 * flight for it carries on. The entry stays in ui.queue until its round starts.
 * @returns {boolean} true when it changed ui.draft or ui.building
 */
function offerNext() {
  if (state.phase !== 'setup' || ui.draft || ui.building) return false;
  const entry = ui.queue.find(function (e) { return !failed(e); });
  if (!entry) return false;
  const board = getBoard(entry.title, entry.period);
  if (board) openDraft(board);
  else ui.building = { title: entry.title, period: entry.period };
  saveUi(ui);
  return true;
}

// Whether the runner is building an Up next entry that still needs its board.
function owed(run) {
  return QUEUE_PHASES.includes(state.phase) && shownQueue().some(function (entry) {
    return sameJob(entry, run) && needsBuild(entry);
  });
}

/**
 * Bring Up next and the build runner in line with the game. Safe after any change, and called after every change
 * to the phase, ui.building, ui.draft or ui.queue. The build in flight is aborted only for the board the setup screen
 * waits for, or when nothing needs it any more: a background build is never dropped for another, so a retry or a new
 * order takes effect when it finishes. Never renders and never moves focus.
 * @returns {boolean} true when the setup screen's own content changed, so the caller must render()
 */
function pump() {
  // A phase changed from another window can leave these behind.
  if (!QUEUE_PHASES.includes(state.phase) && ui.queue.length) ui.queue = [];
  if (state.phase !== 'setup') ui.building = null;
  const took = offerNext();
  const job = wanted();
  if (runner && !(job && sameJob(job, runner)) && (ui.building || !owed(runner))) {
    runner.controller.abort();
    runner = null;
  }
  if (job && !runner) runBuild(job);
  // Only the board the setup screen waits for may use the whole request budget.
  if (runner) wiki.setBackground(runner.controller.signal, !(ui.building && sameJob(ui.building, runner)));
  return took;
}

/**
 * Build one board as the build in flight, or read it from the cache, and report to boardLanded or buildFailed unless
 * pump() replaced this build meanwhile. A finished board is cached either way.
 * @param {{title: string, period: object}} job ui.building or an Up next entry, as wanted() gave it
 */
async function runBuild(job) {
  const mine = {
    title: job.title, period: job.period, controller: new AbortController(), label: 'Starting', done: 0, total: 0
  };
  runner = mine;
  // buildBoard passes its first request through the throttle before it returns, so the mark cannot wait for pump().
  wiki.setBackground(mine.controller.signal, job !== ui.building);
  let board = null;
  let failure = null;
  try {
    // Awaiting the cache hit keeps a build from finishing inside the pump() that started it.
    board = await (getBoard(mine.title, mine.period) ||
      wiki.buildBoard(mine.title, mine.period, function (label, done, total) {
        Object.assign(mine, { label: label, done: done, total: total });
        if (runner === mine) paintProgress();
      }, mine.controller.signal, function (canonical) {
        return getBoard(canonical, mine.period);
      }));
  } catch (err) {
    failure = err;
  }
  // Finished work is kept even when nobody waits for it any more.
  if (board) putBoard(board);
  if (runner !== mine) return;
  runner = null;
  if (board) boardLanded(mine, board);
  else buildFailed(mine, failure);
}

/**
 * Take in a board the runner finished. The Up next entry it was built for takes the board's canonical title, period
 * and valid count, and a later entry that turns out to be the same page leaves the list. The setup screen opens the
 * board when it was waiting for it, which is the only case that renders more than the Up next box.
 * @param {{title: string, period: object}} job the build, as runBuild started it
 * @param {object} board
 */
function boardLanded(job, board) {
  console.log('Board ready: ' + board.title + ' (' + board.items.length + ' candidates)');
  const keys = [titleKey(job.title), titleKey(board.title)];
  const same = ui.queue.filter(function (entry) { return keys.includes(titleKey(entry.title)); });
  const keep = same[0];
  const merged = same.length > 1;
  if (keep) {
    keep.title = board.title;
    keep.period = board.period;
    keep.valid = board.items.filter(function (item) { return item.valid; }).length;
    built.add(keep);
    failures.delete(keep);
  }
  if (merged) {
    ui.queue = ui.queue.filter(function (entry) { return entry === keep || !same.includes(entry); });
    queueSay('"' + titleCase(job.title) + '" is ' + titleCase(board.title) + ', which is already up next.');
  }
  const awaited = !!ui.building && sameJob(ui.building, job);
  if (awaited) openDraft(board);
  saveUi(ui);
  // A board that a full store refused is not ready, and its row says so. An entry that turned out to be the category
  // on screen stays queued but hidden from the list, so the news says where it went.
  if (keep && !awaited && !merged && hasBoard(board.title, board.period)) {
    const named = titleCase(board.title);
    queueSay(onScreen(keep.title)
      ? '"' + titleCase(job.title) + '" is ' + named + ', which is on screen for this round.'
      : 'Up next is ready: ' + named + '.');
  }
  if (pump() || awaited) render();
  else renderQueue();
}

/**
 * Take in a build that failed. Its Up next entry is marked failed, so it is passed over until the host retries it.
 * The banner shows only when the setup screen was waiting for the board; other failures are Up next news, because
 * the banner would move the answer box.
 * @param {{title: string, period: object}} job the build, as runBuild started it
 * @param {Error} err
 */
function buildFailed(job, err) {
  console.log('Board build failed', err);
  const entry = entryNamed(job.title);
  if (entry) failures.set(entry, err.message);
  const awaited = !!ui.building && sameJob(ui.building, job);
  if (awaited) {
    showMessage('Could not build a board for "' + titleCase(job.title) + '": ' + err.message);
    ui.building = null;
    saveUi(ui);
  } else {
    queueSay('Up next could not be built: ' + titleCase(job.title) + '. ' + err.message);
  }
  if (pump() || awaited) render();
  else renderQueue();
}

// ---------- Board tables ----------

function fold(text) {
  return text.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function foldedNames(item) {
  let names = foldCache.get(item);
  if (!names) {
    names = [item.title].concat(item.aliases).map(fold);
    foldCache.set(item, names);
  }
  return names;
}

// 1 exact, 2 prefix, 3 word prefix, 4 substring, 0 no match.
function matchRank(item, query) {
  let best = 0;
  foldedNames(item).forEach(function (name) {
    let rank = 0;
    if (name === query) rank = 1;
    else if (name.indexOf(query) === 0) rank = 2;
    else if ((' ' + name).indexOf(' ' + query) !== -1) rank = 3;
    else if (name.indexOf(query) !== -1) rank = 4;
    if (rank && (!best || rank < best)) best = rank;
  });
  return best;
}

// Ascending comparators keyed by the first half of a sort value such as 'views:desc'.
const COMPARE = {
  valid: function (a, b) { return (a.valid ? 1 : 0) - (b.valid ? 1 : 0); },
  title: function (a, b) { return collator.compare(a.title, b.title); },
  description: function (a, b) { return collator.compare(a.description, b.description); },
  views: function (a, b) { return a.views - b.views; }
};

function sortItems(items, sort) {
  const parts = sort.split(':');
  const compare = COMPARE[parts[0]];
  const dir = parts[1] === 'asc' ? 1 : -1;
  return items.slice().sort(function (a, b) {
    return (compare(a, b) * dir) || (b.views - a.views);
  });
}

// Filter by title and aliases; ranked rows put the best match first so Enter can take it.
function filterItems(items, text, ranked, sort) {
  const query = fold(text);
  if (!query) return sortItems(items, sort);
  const matches = [];
  items.forEach(function (item) {
    const rank = matchRank(item, query);
    if (rank) matches.push({ item: item, rank: rank });
  });
  if (!ranked) {
    return sortItems(matches.map(function (m) { return m.item; }), sort);
  }
  matches.sort(function (a, b) {
    return (a.rank - b.rank) || ((b.item.valid ? 1 : 0) - (a.item.valid ? 1 : 0)) || (b.item.views - a.item.views);
  });
  return matches.map(function (m) { return m.item; });
}

function itemTags(item, pickedBy) {
  const tags = [];
  if (pickedBy !== undefined) tags.push('picked by ' + playerName(state, pickedBy));
  if (item.offList) tags.push('off-list');
  if (item.reason) tags.push(REASON_TAGS[item.reason]);
  else if (item.outlier) tags.push('unlike the other items');
  if (item.also) tags.push('listed as ' + titleCase(item.also));
  if (item.disambig) tags.push('disambiguation');
  if (item.error) tags.push('pageviews failed');
  else if (item.noData) tags.push('no pageview data');
  return tags.join(' · ');
}

function appendNote(cell, text) {
  if (!text) return;
  const small = document.createElement('small');
  small.textContent = text;
  cell.append(document.createElement('br'), small);
}

// The top match is the one Enter takes, so it is filled and labelled; picked and unchecked rows are muted.
function assignButton(item, pickedBy, isTop) {
  const button = document.createElement('button');
  button.type = 'button';
  if (pickedBy !== undefined) {
    button.className = 'secondary outline';
    const struck = document.createElement('s');
    struck.textContent = titleCase(item.title);
    button.append(struck);
  } else {
    button.className = isTop ? '' : item.valid ? 'outline' : 'secondary outline';
    button.textContent = titleCase(item.title);
  }
  if (isTop) {
    const key = document.createElement('kbd');
    key.textContent = 'Enter';
    key.setAttribute('aria-hidden', 'true');
    button.append(' ', key);
    button.setAttribute('aria-keyshortcuts', 'Enter');
  }
  return button;
}

function renderBoard(table, rows, opts) {
  const trs = rows.map(function (item, i) {
    const tr = document.importNode($('tpl-board-row').content.firstElementChild, true);
    tr.dataset.index = String(i);
    const cells = tr.cells;
    const box = cells[0].firstElementChild;
    box.checked = item.valid;
    box.disabled = opts.mode !== 'review';
    box.setAttribute('aria-label', 'Valid: ' + titleCase(item.title));
    const pickedBy = opts.picked ? opts.picked.get(item.title) : undefined;
    if (opts.mode === 'play') cells[1].append(assignButton(item, pickedBy, opts.highlightTop && i === 0));
    else cells[1].textContent = titleCase(item.title);
    appendNote(cells[1], itemTags(item, pickedBy));
    appendNote(cells[1], item.aliases.slice(0, 4).join(' · '));
    cells[2].textContent = item.description;
    cells[3].textContent = fmt.format(item.views);
    cells[4].textContent = String(points(opts.type, item.views, opts.top));
    return tr;
  });
  if (!trs.length) {
    trs.push(row([opts.empty]));
    trs[0].cells[0].colSpan = 5;
  }
  table.tBodies[0].replaceChildren(...trs);
}

function renderSortHeaders() {
  const parts = ui.sort.split(':');
  $('review-sort').value = ui.sort;
  document.querySelectorAll('#review-board th[data-key]').forEach(function (th) {
    if (th.dataset.key === parts[0]) {
      th.setAttribute('aria-sort', parts[1] === 'asc' ? 'ascending' : 'descending');
    } else {
      th.removeAttribute('aria-sort');
    }
  });
}

// ---------- Board review ----------

function renderReview() {
  const draft = ui.draft;
  $('review').hidden = !draft;
  if (!draft) return;
  $('review-title').textContent = titleCase(draft.title);
  $('review-meta').textContent = (entryNamed(draft.title) ? 'From Up next · ' : '') +
    draft.items.length + ' candidates' +
    (draft.dropped ? ' · ' + draft.dropped + ' unrelated links left off' : '') +
    ' · English Wikipedia pageviews, ' + periodLabel(draft.period);
  const form = $('round-form');
  form.elements.type.value = draft.type;
  form.elements.final.checked = draft.final;
  const filter = $('review-filter');
  if (document.activeElement !== filter) filter.value = ui.filter;
  renderReviewSummary();
  renderSortHeaders();
  const top = topItem(draft.items);
  boardRows.review = filterItems(draft.items, ui.filter, false, ui.sort);
  renderBoard($('review-board'), boardRows.review, {
    mode: 'review', type: draft.type, top: top ? top.views : 0, empty: 'No candidates match the filter.'
  });
}

/**
 * Why the draft cannot start a round, or '' when it can.
 * @param {object|null} top the draft's top item
 * @returns {string}
 */
function startBlocker(top) {
  if (!top) return 'Check at least one item to start the round.';
  if (!top.views) return 'The top item has no pageviews, so nothing could score.';
  return '';
}

function renderReviewSummary() {
  const draft = ui.draft;
  const top = topItem(draft.items);
  const valid = draft.items.filter(function (i) { return i.valid; }).length;
  const blocker = startBlocker(top);
  $('review-summary').textContent = valid + ' valid · top: ' +
    (top ? titleCase(top.title) + ' (' + fmt.format(top.views) + ' views)' : 'none') +
    (blocker ? ' · ' + blocker : '');
  $('start-round').disabled = !!blocker;
}

// Toggling validity can move the top, so every points cell refreshes without rebuilding rows.
function refreshReviewPoints() {
  const draft = ui.draft;
  const top = topItem(draft.items);
  const topViews = top ? top.views : 0;
  $('review-board').tBodies[0].querySelectorAll('tr[data-index]').forEach(function (tr) {
    const item = boardRows.review[Number(tr.dataset.index)];
    tr.cells[4].textContent = String(points(draft.type, item.views, topViews));
  });
  renderReviewSummary();
}

$('review-board').tBodies[0].addEventListener('change', function (event) {
  if (event.target.type !== 'checkbox') return;
  const item = boardRows.review[Number(event.target.closest('tr').dataset.index)];
  item.valid = event.target.checked;
  saveUi(ui);
  refreshReviewPoints();
});

$('review-sort').addEventListener('change', function (event) {
  ui.sort = event.target.value;
  saveUi(ui);
  renderReview();
});

$('review-filter').addEventListener('input', function (event) {
  ui.filter = event.target.value;
  renderReview();
});

$('review-filter').addEventListener('change', function () {
  saveUi(ui);
});

$('round-form').addEventListener('change', function (event) {
  const form = event.currentTarget;
  ui.draft.type = form.elements.type.value;
  ui.draft.final = form.elements.final.checked;
  saveUi(ui);
  refreshReviewPoints();
});

$('round-form').addEventListener('submit', function (event) {
  event.preventDefault();
  const draft = ui.draft;
  if (!draft) return;
  const top = topItem(draft.items);
  if (startBlocker(top)) return;
  // The category leaves Up next only now, so a change of mind on the setup screen puts it back in the list.
  ui.queue = ui.queue.filter(function (e) { return titleKey(e.title) !== titleKey(draft.title); });
  ui.building = null;
  state.rounds.push({
    number: state.rounds.length + 1,
    title: draft.title,
    period: draft.period,
    type: draft.type,
    final: draft.final,
    top: { title: top.title, views: top.views },
    items: draft.items,
    slots: turnOrder(state).map(function (id) {
      return { playerId: id, pickId: null };
    }),
    picks: [],
    override: null,
    reveal: false
  });
  ui.draft = null;
  state.phase = 'playing';
  ui.answer = '';
  ui.lookup = null;
  ui.filter = '';
  saveUi(ui);
  commit();
  $('answer-form').elements.answer.focus();
});

$('end-game-setup').addEventListener('click', endGame);

// ---------- Play ----------

function renderPlay() {
  const round = currentRound(state);
  const info = ROUND_TYPES[round.type];
  $('play-title').textContent = 'Round ' + round.number + ': ' + titleCase(round.title);
  $('play-meta').textContent = info.name + ' · ' + info.goal + (round.final ? ' · Final round' : '') + ' · top: ' +
    titleCase(round.top.title) + ' (' + fmt.format(round.top.views) + ' views) · ' + periodLabel(round.period);

  const slot = turnSlot(round);
  const filled = round.picks.length;
  if (slot === -1) {
    $('turn-name').textContent = 'Everyone has picked';
    $('turn-detail').textContent = '';
  } else {
    $('turn-name').textContent = 'Now picking: ' + playerName(state, round.slots[slot].playerId);
    const next = upNext(round, 3).map(function (id) { return playerName(state, id); });
    $('turn-detail').textContent = 'pick ' + (filled + 1) + ' of ' + round.slots.length +
      (round.override !== null ? ' · out of order' : '') + (next.length ? ' · then ' + next.join(', ') : '');
  }

  renderPlayerButtons(round, slot);

  const last = round.picks[round.picks.length - 1];
  const summary = last ? pickSummary(round, last) : 'No picks yet.';
  // Rewriting identical text would make screen readers repeat it on every render.
  if ($('last-pick').textContent !== summary) $('last-pick').textContent = summary;

  const input = $('answer-form').elements.answer;
  if (input.value !== ui.answer) input.value = ui.answer;
  $('search-live').disabled = !ui.answer.trim();
  $('undo').disabled = !round.picks.length;
  const end = $('end-round');
  end.classList.toggle('outline', slot !== -1);

  renderPicksLog(round);
  renderPlayBoard();
  renderLookup();
}

function renderPlayerButtons(round, slot) {
  const sums = totals(state);
  const current = slot === -1 ? null : round.slots[slot].playerId;
  $('player-buttons').replaceChildren(...state.players.map(function (player) {
    const button = document.createElement('button');
    button.type = 'button';
    button.dataset.id = String(player.id);
    button.append(icon('user'), ' ' + player.name + ' · ' + sums[player.id]);
    button.className = player.id === current ? '' : 'secondary outline';
    button.setAttribute('aria-pressed', String(round.override === player.id));
    button.disabled = !hasOpenSlot(round, player.id);
    return button;
  }));
}

$('player-buttons').addEventListener('click', function (event) {
  const button = event.target.closest('button[data-id]');
  const round = currentRound(state);
  if (!button || !round) return;
  const id = Number(button.dataset.id);
  round.override = round.override === id ? null : id;
  commit();
  $('answer-form').elements.answer.focus();
});

// A miss's typed text as shown. A pick taken from the board or a lookup with nothing typed records its title as the
// typed text, and that title shows in title case; what the host typed shows as typed.
function typedText(pick) {
  return pick.typed && pick.typed === pick.title ? titleCase(pick.typed) : pick.typed;
}

// The picks log's answer cell: the title, marked when off-list or ruled valid, or a miss's struck-out text.
function pickAnswer(pick) {
  const td = document.createElement('td');
  if (pick.miss) {
    const struck = document.createElement('s');
    struck.textContent = typedText(pick) || '—';
    td.append(icon('xmark'), ' ', struck, ' ' + MISS_LABELS[pick.reason]);
  } else if (pick.offList) {
    td.append(icon('globe'), ' ' + titleCase(pick.title) + ' (off-list)');
  } else if (pick.ruled) {
    td.append(icon('gavel'), ' ' + titleCase(pick.title) + ' (ruled valid)');
  } else {
    td.append(titleCase(pick.title));
  }
  return td;
}

function renderPicksLog(round) {
  $('picks-log').replaceChildren(...round.picks.map(function (pick, i) {
    return row([
      String(i + 1), playerName(state, pick.playerId), pickAnswer(pick),
      pick.miss ? '—' : fmt.format(pick.views), String(pick.points)
    ]);
  }));
}

function renderPlayBoard() {
  const round = currentRound(state);
  const query = ui.answer.trim();
  boardRows.play = filterItems(round.items, query, true, ui.sort);
  renderBoard($('play-board'), boardRows.play, {
    mode: 'play',
    type: round.type,
    top: round.top.views,
    picked: pickedTitles(round),
    highlightTop: !!fold(query),
    empty: 'Not on the board. Search Wikipedia, or record a miss.'
  });
}

function typedOr(fallback) {
  return ui.answer.trim() || fallback || '';
}

function clearAnswer() {
  controllers.lookup.abort();
  ui.answer = '';
  ui.lookup = null;
  saveUi(ui);
}

// The last-pick readout, such as "Alice: Paris, 73 points. Bob is up."
function pickSummary(round, pick) {
  const answer = pick.miss ? MISS_LABELS[pick.reason] + (pick.typed ? ' "' + typedText(pick) + '"' : '')
    : titleCase(pick.title);
  const slot = turnSlot(round);
  return playerName(state, pick.playerId) + ': ' + answer + ', ' + pick.points +
    (pick.points === 1 ? ' point. ' : ' points. ') +
    (slot === -1 ? 'Everyone has picked.' : playerName(state, round.slots[slot].playerId) + ' is up.');
}

function recordPick(round, fields) {
  const slot = turnSlot(round);
  const pick = Object.assign({
    id: state.nextId++,
    slot: slot,
    playerId: round.slots[slot].playerId,
    typed: ui.answer.trim(),
    title: null,
    views: null,
    points: 0,
    miss: false,
    reason: null,
    offList: false,
    ruled: false,
    override: round.override
  }, fields);
  round.slots[slot].pickId = pick.id;
  round.picks.push(pick);
  round.override = null;
  console.log('Pick: ' + playerName(state, pick.playerId) + ' → ' + (pick.title || pick.typed) + ' = ' + pick.points);
  clearAnswer();
  commit();
  $('answer-form').elements.answer.focus();
}

// `ruled` marks an unchecked board item the host ruled valid, so undo can uncheck it again.
function recordHit(round, item, ruled) {
  recordPick(round, {
    title: item.title,
    views: item.views,
    points: points(round.type, item.views, round.top.views),
    offList: item.offList,
    ruled: ruled
  });
}

function recordMiss(round, typed, reason, title) {
  recordPick(round, { typed: typed, title: title || null, miss: true, reason: reason });
}

function canPick(round) {
  if (state.phase !== 'playing' || !round) return false;
  if (turnSlot(round) === -1) {
    showMessage('Every slot is filled. Undo a pick or end the round.');
    return false;
  }
  return true;
}

/**
 * Record a board item for the current turn: a repeat miss when it was already picked this round, else a hit that
 * rules it valid if it was unchecked.
 * @param {object} round
 * @param {object} item an entry in round.items
 */
function takeEntry(round, item) {
  if (pickedTitles(round).has(item.title)) {
    recordMiss(round, typedOr(item.title), 'repeat', item.title);
    return;
  }
  const ruled = !item.valid;
  item.valid = true;
  recordHit(round, item, ruled);
}

function assignItem(item) {
  const round = currentRound(state);
  if (!canPick(round)) return;
  if (item.valid || pickedTitles(round).has(item.title)) takeEntry(round, item);
  else openRuling(item);
}

$('play-board').tBodies[0].addEventListener('click', function (event) {
  const button = event.target.closest('button');
  if (button) assignItem(boardRows.play[Number(button.closest('tr').dataset.index)]);
});

$('answer-form').elements.answer.addEventListener('input', function (event) {
  ui.answer = event.target.value;
  if (ui.lookup) {
    controllers.lookup.abort();
    ui.lookup = null;
  }
  saveUi(ui);
  $('search-live').disabled = !ui.answer.trim();
  renderPlayBoard();
  renderLookup();
});

$('answer-form').addEventListener('submit', function (event) {
  event.preventDefault();
  if (!ui.answer.trim()) return;
  if (fold(ui.answer) && boardRows.play.length) assignItem(boardRows.play[0]);
  else liveSearch();
});

$('search-live').addEventListener('click', liveSearch);

$('miss').addEventListener('click', function () {
  const round = currentRound(state);
  if (canPick(round)) recordMiss(round, ui.answer.trim(), 'miss', null);
});

$('undo').addEventListener('click', undo);
$('undo-end').addEventListener('click', undo);

function undo() {
  const round = currentRound(state);
  if (!round) return;
  if (state.phase === 'ended') {
    state.phase = 'playing';
    round.reveal = false;
  } else {
    const pick = round.picks.pop();
    if (!pick) return;
    round.slots[pick.slot].pickId = null;
    round.override = pick.override;
    if (pick.offList) {
      round.items = round.items.filter(function (item) { return !(item.offList && item.title === pick.title); });
    }
    if (pick.ruled) {
      const item = boardEntry(round, pick.title);
      if (item) item.valid = false;
    }
    console.log('Undid pick ' + pick.id);
  }
  commit();
  $('answer-form').elements.answer.focus();
}

$('end-round').addEventListener('click', function () {
  const round = currentRound(state);
  if (!round || state.phase !== 'playing') return;
  clearAnswer();
  round.override = null;
  state.phase = 'ended';
  commit();
  $('next-round').focus();
});

// ---------- Live lookup and rulings ----------

function openRuling(item) {
  controllers.lookup.abort();
  ui.lookup = {
    query: ui.answer.trim(), results: [], selected: item.title, status: 'ready', entry: Object.assign({}, item)
  };
  saveUi(ui);
  renderLookup();
  $('rule-counts').focus();
}

async function liveSearch() {
  const round = currentRound(state);
  const text = ui.answer.trim();
  if (!text || !round) return;
  const controller = restart('lookup');
  ui.lookup = { query: text, results: [], selected: null, status: 'searching', entry: null };
  saveUi(ui);
  renderLookup();
  try {
    const results = await wiki.search(text, controller.signal, true);
    if (controller.signal.aborted) return;
    ui.lookup.results = results;
    if (!results.length) {
      ui.lookup.status = 'none';
      saveUi(ui);
      renderLookup();
      return;
    }
    await selectLookup(results[0]);
  } catch (err) {
    lookupFailed(controller, err);
  }
}

async function selectLookup(title) {
  const round = currentRound(state);
  if (!round || !ui.lookup) return;
  const controller = restart('lookup');
  ui.lookup.selected = title;
  ui.lookup.status = 'loading';
  ui.lookup.entry = null;
  saveUi(ui);
  renderLookup();
  try {
    const entry = await wiki.lookup(title, round.period, controller.signal);
    if (controller.signal.aborted) return;
    ui.lookup.entry = entry;
    ui.lookup.status = entry ? 'ready' : 'notarticle';
    saveUi(ui);
    renderLookup();
  } catch (err) {
    lookupFailed(controller, err);
  }
}

function lookupFailed(controller, err) {
  if (controller.signal.aborted || !ui.lookup) return;
  console.log('Live lookup failed', err);
  ui.lookup.status = 'error';
  ui.lookup.error = err.message;
  saveUi(ui);
  renderLookup();
}

// The live board entry for a looked-up title, so undo and reloads never leave a stale label. An entry that stands
// for its main article also answers to the article the list links.
function boardEntry(round, title) {
  return round.items.find(function (i) { return i.title === title || i.also === title; }) || null;
}

function lookupHeading(lk, round) {
  const entry = lk.entry;
  switch (lk.status) {
    case 'searching': return 'Searching Wikipedia for "' + lk.query + '"…';
    case 'loading': return 'Looking up ' + titleCase(lk.selected) + '…';
    case 'none': return 'No English Wikipedia article matches "' + lk.query + '".';
    case 'notarticle': return titleCase(lk.selected) + ' is not an article.';
    case 'error': return 'Lookup failed: ' + lk.error;
  }
  const onBoard = boardEntry(round, entry.title);
  if (pickedTitles(round).has((onBoard || entry).title)) return 'Already picked this round: counts as a miss';
  if (!onBoard) return 'Not on the board: your ruling';
  return onBoard.valid ? 'On the board' : 'On the board but unchecked: your ruling';
}

function renderLookup() {
  const round = currentRound(state);
  const lk = ui.lookup;
  $('lookup').hidden = !lk;
  if (!lk) return;
  const status = $('lookup-status');
  status.textContent = lookupHeading(lk, round);
  status.setAttribute('aria-busy', String(lk.status === 'searching' || lk.status === 'loading'));

  const results = $('lookup-results');
  const shown = shownTitles(lk.results);
  results.replaceChildren(...lk.results.map(function (title, i) {
    return new Option(shown[i], title, false, title === lk.selected);
  }));
  results.hidden = lk.results.length < 2;

  // Only the 'ready' status shows the actions, and every path that sets it also sets lk.entry.
  const entry = lk.status === 'ready' ? (boardEntry(round, lk.entry.title) || lk.entry) : null;
  $('lookup-detail').hidden = !entry;
  $('lookup-actions').hidden = !entry;
  if (!entry) return;
  $('lookup-title').textContent = titleCase(entry.title);
  $('lookup-desc').textContent = entry.description || 'No short description';
  const notes = [];
  if (entry.error) notes.push('pageviews failed to load');
  else if (entry.noData) notes.push('no pageview data');
  if (entry.disambig) notes.push('disambiguation page');
  $('lookup-stats').textContent = fmt.format(entry.views) + ' views, ' + periodLabel(round.period) +
    ' · would score ' + points(round.type, entry.views, round.top.views) +
    (notes.length ? ' · ' + notes.join(' · ') : '');
}

$('lookup-results').addEventListener('change', function (event) {
  selectLookup(event.target.value);
});

$('rule-counts').addEventListener('click', function () {
  const round = currentRound(state);
  const lk = ui.lookup;
  if (!lk || lk.status !== 'ready' || !canPick(round)) return;
  let item = boardEntry(round, lk.entry.title);
  if (!item) {
    item = Object.assign({}, lk.entry, { aliases: lk.entry.aliases.slice(), valid: true, offList: true });
    if (lk.query && fold(lk.query) !== fold(item.title)) item.aliases.push(lk.query);
    round.items.push(item);
  }
  takeEntry(round, item);
});

$('rule-nofit').addEventListener('click', function () {
  const round = currentRound(state);
  const lk = ui.lookup;
  if (!lk || lk.status !== 'ready' || !canPick(round)) return;
  recordMiss(round, typedOr(lk.entry.title), 'nofit', lk.entry.title);
});

// ---------- Round over and game over ----------

function renderEnded() {
  const round = currentRound(state);
  const info = ROUND_TYPES[round.type];
  const sums = totals(state);
  $('ended-title').textContent = 'Round ' + round.number + ' over: ' + titleCase(round.title);
  $('ended-meta').textContent = info.name + ' · ' + state.players.map(function (p) {
    return p.name + ' +' + roundScore(round, p.id) + ' (' + sums[p.id] + ')';
  }).join(' · ');
  $('reveal-heading').textContent = info.reveal;
  $('reveal-list').replaceChildren(...revealItems(round).map(function (item) {
    const li = document.createElement('li');
    li.textContent = titleCase(item.title) + ' · ' + fmt.format(item.views) + ' views';
    return li;
  }));
  const toggle = $('toggle-reveal');
  $('toggle-reveal-text').textContent = round.reveal ? 'Hide reveal on scoreboard' : 'Show reveal on scoreboard';
  toggle.setAttribute('aria-pressed', String(round.reveal));
}

$('toggle-reveal').addEventListener('click', function () {
  const round = currentRound(state);
  round.reveal = !round.reveal;
  commit();
});

// Finished rounds drop their boards to save storage; only their picks are read again. When Up next put a board on
// screen, focus goes to its heading and never to "Start round", where a repeated Enter would start it unreviewed.
$('next-round').addEventListener('click', function () {
  currentRound(state).items = [];
  state.phase = 'setup';
  ui.q = '';
  saveUi(ui);
  commit();
  (ui.draft ? $('review-heading') : $('category-form').elements.q).focus();
});

$('end-game').addEventListener('click', endGame);

function endGame() {
  const round = currentRound(state);
  if (round) round.items = [];
  ui.queue = [];
  ui.building = null;
  ui.draft = null;
  saveUi(ui);
  state.phase = 'over';
  commit();
  $('over-heading').focus();
}

function renderOver() {
  $('final-standings').replaceChildren(...standings(state).map(function (r) {
    const name = document.createElement('th');
    name.scope = 'row';
    if (r.rank === 1) name.append(icon('crown'), ' ');
    name.append(r.player.name);
    return row([r.label, name, String(r.total), String(r.finalScore)]);
  }));
}

// ---------- Up next ----------

// Moves the Up next box into the current phase's slot: closed, except open on the round-over screen, with its note
// at rest. A phase without a slot leaves the box where it was, hidden with that section.
function placeQueue() {
  const slot = $(state.phase).querySelector('[data-queue-slot]');
  const queue = $('queue');
  if (!slot || queue.parentNode === slot) return;
  slot.append(queue);
  queue.open = state.phase === 'ended';
  $('queue-note').textContent = QUEUE_REST;
}

// Writes a node's text only when it differs, so a tick that changes nothing is neither repainted nor read out again.
function setText(node, text) {
  if (node.textContent !== text) node.textContent = text;
}

/**
 * Where a build has got to, for the Up next line and rows. Only the Pageviews step gives a time estimate, from its
 * entries left at the background rate.
 * @param {{label: string, done: number, total: number}} run the runner
 * @returns {string} e.g. '412 of 600 · about 2 min left', 'Resolving titles: 3 of 12' or 'Fetching page'
 */
function stepText(run) {
  if (run.total > 0 && run.label === 'Pageviews') {
    const mins = (run.total - run.done) / wiki.BACKGROUND_RATE;
    return run.done + ' of ' + run.total + ' · ' +
      (mins < 1 ? 'under a minute left' : 'about ' + Math.ceil(mins) + ' min left');
  }
  if (run.total > 0) return run.label + ': ' + run.done + ' of ' + run.total;
  return run.label;
}

/**
 * An Up next entry's status: ready, failed, the runner's step, not kept, or waiting, whichever applies first.
 * @param {QueueEntry} entry
 * @param {boolean} brief true for the one-line summary, which leaves out the valid count, the failure's reason and
 *   whether the category was already played
 * @returns {string}
 */
function entryStatus(entry, brief) {
  let text = 'waiting';
  if (hasBoard(entry.title, entry.period)) {
    text = 'ready';
    if (!brief && typeof entry.valid === 'number') {
      text += entry.valid ? ' · ' + entry.valid + ' valid' : ' · 0 valid, so this page may not be a list';
    }
  } else if (failures.has(entry)) {
    text = 'could not be built' + (brief ? '' : ': ' + failures.get(entry));
  } else if (runner && sameJob(entry, runner)) {
    text = stepText(runner);
  } else if (built.has(entry)) {
    text = 'not kept: storage is full';
  }
  if (brief) return text;
  const played = playedRound(entry.title);
  if (!played) return text;
  if (played === currentRound(state)) return text + ' · this round\'s category';
  return text + ' · played in round ' + played.number;
}

// Refreshes the Up next line and the status of the row being built. Text only, so it is safe on every progress tick:
// no row is rebuilt and focus never moves.
function paintQueue() {
  const shown = shownQueue();
  const first = shown[0];
  let status = '';
  if (first) {
    const more = shown.length - 1;
    status = '· ' + entryStatus(first, true);
    if (more) status += ' · +' + more + ' more';
    if (more && runner && shown.slice(1).some(function (entry) { return sameJob(entry, runner); })) {
      status += ', building';
    }
  }
  setText($('queue-head'), first ? titleCase(first.title) : 'nothing queued');
  setText($('queue-state'), status);
  const mark = first && failed(first) ? 'failed' : '';
  if ($('queue').dataset.state !== mark) $('queue').dataset.state = mark;
  const running = $('queue-list').querySelector('tr[data-running]');
  const entry = running ? ui.queue[Number(running.dataset.index)] : null;
  if (entry) setText(running.cells[1], entryStatus(entry, false));
}

// Focuses the Up next box, or its summary when a full list has disabled the box.
function focusQueueBox() {
  const input = $('queue-form').elements.q;
  (input.disabled ? $('queue').querySelector('summary') : input).focus();
}

/**
 * Redraw the Up next rows, the box's limit and what "Next round" will do, then the line. Rows are rebuilt, so a row
 * button that had focus gets it back: the same button, else its row's Remove, else the Up next box. A box that had
 * focus when a full list disabled it hands focus to its summary.
 */
function renderQueue() {
  const list = $('queue-list');
  const active = document.activeElement;
  const held = list.contains(active) ? active.closest('button[data-act]') : null;
  // A landing board renames its entry in place, so the held row is found again by its entry, not by its title.
  const heldEntry = held ? queueRows[Array.from(list.rows).indexOf(held.closest('tr'))] : null;
  const shown = shownQueue();
  queueRows = shown;
  list.replaceChildren(...shown.map(function (entry) {
    const tr = document.importNode($('tpl-queue-row').content.firstElementChild, true);
    tr.dataset.index = String(ui.queue.indexOf(entry));
    if (runner && sameJob(entry, runner)) tr.dataset.running = '';
    const shown = titleCase(entry.title);
    tr.cells[0].textContent = shown;
    tr.cells[1].textContent = entryStatus(entry, false);
    tr.querySelectorAll('button').forEach(function (button) {
      button.setAttribute('aria-label', button.getAttribute('aria-label') + ': ' + shown);
    });
    if (!failed(entry)) tr.querySelector('[data-act="retry"]').remove();
    return tr;
  }));

  const full = shown.length >= MAX_QUEUE;
  const form = $('queue-form');
  const typing = document.activeElement === form.elements.q;
  form.elements.q.disabled = full;
  form.querySelector('button').disabled = full;
  form.elements.q.placeholder = full ? 'Up next is full' : 'Category for a later round';
  // A list that filled while the host was in the box disables it, so focus goes to the summary, not to <body>.
  if (typing && full) focusQueueBox();

  if (held) {
    const at = shown.indexOf(heldEntry);
    const tr = at === -1 ? null : list.rows[at];
    const button = tr && (tr.querySelector('[data-act="' + held.dataset.act + '"]') ||
      tr.querySelector('[data-act="remove"]'));
    if (button) button.focus();
    else focusQueueBox();
  }

  const next = ui.queue.find(function (entry) { return !failed(entry); });
  let desc = 'You will choose a category.';
  if (next) {
    desc = 'Opens ' + titleCase(next.title) +
      (hasBoard(next.title, next.period) ? ', ready to review.' : ', which is still building.');
  }
  setText($('next-desc'), desc);
  paintQueue();
}

// Up next news: shown under its box, and spoken by the live region, which is never moved or hidden.
function queueSay(text) {
  $('queue-note').textContent = text;
  $('queue-live').textContent = text;
}

// Takes the Up next box's suggestions from runSuggest.
function showQueueSuggestions(titles) {
  queueSuggestions = titles;
  $('queue-suggestions').replaceChildren(...suggestionOptions(titles));
}

// Empties the Up next box, along with its suggestions and the search for more.
function clearQueueBox() {
  $('queue-form').elements.q.value = '';
  clearTimeout(queueTimer);
  controllers.queue.abort();
  showQueueSuggestions([]);
}

/**
 * Queue a category in Up next from typed text or a pasted URL, and say what happened in the Up next note. Refused,
 * with the reason, for a URL that is not an English Wikipedia page, a full list, or a category already on screen or
 * in the list. On an empty setup screen the new entry is taken as this round's category at once.
 * @param {string} text a title or URL, trimmed and not empty
 * @returns {boolean} whether the category was queued
 */
function addToQueue(text) {
  let title;
  try {
    title = wiki.titleFromUrl(text) || text;
  } catch (err) {
    queueSay(err.message);
    return false;
  }
  if (shownQueue().length >= MAX_QUEUE) {
    queueSay('Up next is full. Remove one to add another.');
    return false;
  }
  if (onScreen(title)) {
    queueSay('"' + titleCase(title) + '" is already on screen for this round.');
    return false;
  }
  if (entryNamed(title)) {
    queueSay('"' + titleCase(title) + '" is already up next.');
    return false;
  }
  const period = lastTwelveMonths();
  const board = getBoard(title, period);
  const entry = { title: board ? board.title : title, period: period };
  if (board) entry.valid = board.items.filter(function (item) { return item.valid; }).length;
  ui.queue.push(entry);
  saveUi(ui);
  const took = pump();
  if (took && onScreen(entry.title)) {
    queueSay('Nothing was chosen for this round, so ' + titleCase(entry.title) + ' is on screen for it now.');
  } else {
    const played = playedRound(entry.title);
    let tail = '';
    if (played === currentRound(state)) tail = ' It is this round\'s category.';
    else if (played) tail = ' It was round ' + played.number + ' of this game.';
    queueSay('Added to Up next: ' + titleCase(entry.title) + '.' +
      (hasBoard(entry.title, entry.period) ? ' Its board is ready.' : '') + tail);
  }
  if (took) render();
  else renderQueue();
  return true;
}

/**
 * Add the Up next box's text to the list, as Enter, the Add button and a picked suggestion all do. A queued category
 * empties the box, and focus goes back to the answer box during play, with the panel closed; elsewhere it stays in
 * the Up next box. A refusal leaves the panel open with the text selected.
 */
function submitQueue() {
  const input = $('queue-form').elements.q;
  const text = input.value.trim();
  if (!text) return;
  if (!addToQueue(text)) {
    input.focus();
    input.select();
    return;
  }
  clearQueueBox();
  if (state.phase === 'playing') {
    $('queue').open = false;
    $('answer-form').elements.answer.focus();
  } else {
    focusQueueBox();
  }
}

// The box is uncontrolled: its text lives only in the input, and no render writes it.
$('queue-form').elements.q.addEventListener('input', function (event) {
  clearTimeout(queueTimer);
  // As in the category box, picking a datalist option replaces the text instead of typing it, and the box then takes
  // Wikipedia's title in place of the option's title case.
  const picked = event.inputType === 'insertReplacementText' || event.inputType === undefined;
  const title = picked ? suggestedTitle(queueSuggestions, event.target.value) : undefined;
  if (title !== undefined) {
    event.target.value = title;
    submitQueue();
    return;
  }
  queueTimer = setTimeout(function () {
    runSuggest('queue', $('queue-form').elements.q.value.trim(), showQueueSuggestions);
  }, 300);
});

$('queue-form').addEventListener('submit', function (event) {
  event.preventDefault();
  submitQueue();
});

// Escape first clears the box, then closes the panel and hands focus back.
$('queue-form').elements.q.addEventListener('keydown', function (event) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  if (event.target.value) {
    clearQueueBox();
    return;
  }
  $('queue').open = false;
  (state.phase === 'playing' ? $('answer-form').elements.answer : $('queue').querySelector('summary')).focus();
});

$('queue').querySelector('summary').addEventListener('click', function () {
  summaryClicked = true;
});

// The round-over screen opens the panel by script, which must not take focus from "Next round".
$('queue').addEventListener('toggle', function (event) {
  const asked = summaryClicked;
  summaryClicked = false;
  if (!asked || !event.target.open) return;
  $('queue-note').textContent = QUEUE_REST;
  focusQueueBox();
});

$('queue-list').addEventListener('click', function (event) {
  const button = event.target.closest('button[data-act]');
  const entry = button ? ui.queue[Number(button.closest('tr').dataset.index)] : null;
  if (!entry) return;
  const removing = button.dataset.act === 'remove';
  if (removing) {
    ui.queue.splice(ui.queue.indexOf(entry), 1);
    queueSay('Removed from Up next: ' + titleCase(entry.title) + '.');
    saveUi(ui);
  } else {
    failures.delete(entry);
    built.delete(entry);
  }
  if (pump()) render();
  else renderQueue();
  // A retried entry keeps its row unless an empty setup screen took it for this round.
  const row = removing ? null : $('queue-list').querySelector('tr[data-index="' + ui.queue.indexOf(entry) + '"]');
  if (row) row.querySelector('[data-act="remove"]').focus();
  else focusQueueBox();
});

// ---------- Settings ----------

function renderSettings() {
  const form = $('settings-form');
  form.elements.picks.value = String(state.settings.picksPerPlayer);
  form.elements.order.value = state.settings.order;
}

// Enter in the picks field would otherwise submit the form and reload the page.
$('settings-form').addEventListener('submit', function (event) {
  event.preventDefault();
});

$('settings-form').elements.picks.addEventListener('change', function (event) {
  const n = Math.round(Number(event.target.value));
  if (n >= 1 && n <= 10) state.settings.picksPerPlayer = n;
  commit();
});

$('settings-form').elements.order.addEventListener('change', function (event) {
  state.settings.order = event.target.value;
  commit();
});

// The New game button opens this dialog through its command attributes.
$('confirm-new').addEventListener('close', function (event) {
  const dialog = event.target;
  const confirmed = dialog.returnValue === 'confirm';
  dialog.returnValue = '';
  if (!confirmed) return;
  Object.keys(controllers).forEach(restart);
  const fresh = defaultState();
  // The players stay, so a new game skips the welcome page.
  fresh.phase = 'lobby';
  fresh.players = state.players;
  fresh.nextId = state.nextId;
  fresh.settings = state.settings;
  state = fresh;
  ui = defaultUi();
  saveUi(ui);
  suggestions = [];
  clearQueueBox();
  // The lobby has no slot for Up next, so nothing else would close a panel left open on the setup screen.
  $('queue').open = false;
  commit();
});

// ---------- Render and restore ----------

// Each phase has a section with the same id. The splash and welcome sections are static.
const PHASES = {
  splash: function () {},
  welcome: function () {},
  lobby: renderLobby,
  setup: renderSetup,
  playing: renderPlay,
  ended: renderEnded,
  over: renderOver
};

function view() {
  return ui.home ? 'splash' : state.phase;
}

// A section's first heading takes focus when the view switches to it, as after a page load.
function focusView() {
  $(view()).querySelector('h1, h2').focus();
}

function render() {
  const shown = view();
  Object.keys(PHASES).forEach(function (phase) { $(phase).hidden = phase !== shown; });
  $('settings').hidden = shown === 'splash' || shown === 'welcome';
  $('begin-game-text').textContent = BEFORE_GAME.includes(state.phase) ? 'Begin game' : 'Return to game';
  renderHeader();
  PHASES[state.phase]();
  renderSettings();
  placeQueue();
  renderQueue();
}

subscribe(function () {
  state = load();
  pump();
  render();
});

prune();
// prune() deleted the boards of entries queued under an earlier period, so they move to the current one, and so does
// a build the setup screen was waiting for.
const months = lastTwelveMonths();
if (!Array.isArray(ui.queue)) ui.queue = [];
ui.queue.concat(ui.building ? [ui.building] : []).forEach(function (entry) {
  if (!sameJob(entry, { title: entry.title, period: months })) entry.period = months;
});
pump();
render();

if (ui.lookup && state.phase === 'playing') {
  if (ui.lookup.status === 'searching') liveSearch();
  else if (ui.lookup.status === 'loading') selectLookup(ui.lookup.selected);
}
