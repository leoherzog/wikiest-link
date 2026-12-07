// Browser client for the MediaWiki Action API on English Wikipedia and Wikidata, and the Wikimedia pageviews API:
// category search, page link extraction, title resolution, pageviews, and board building.

const API = 'https://en.wikipedia.org/w/api.php';
const WIKIDATA = 'https://www.wikidata.org/w/api.php';
const PAGEVIEWS = 'https://wikimedia.org/api/rest_v1/metrics/pageviews/per-article/en.wikipedia/all-access/user/';
const WIKI_BASE = 'https://en.wikipedia.org/wiki/';
const USER_AGENT = 'WikiestLink/1.0 (https://spitball.show; podcast@spitball.show)';
const RETRIES = 5;
const ATTEMPT_TIMEOUT_MS = 30000;
const BATCH = 50;
// Wikimedia's published limit for unauthenticated browser requests is 200 per minute across its sites and APIs;
// this leaves headroom.
const RATE_LIMIT = 180;
const RATE_WINDOW_MS = 60000;
// Requests a minute a background build leaves unspent, so searches and live lookups never wait behind it.
const RATE_RESERVE = 30;
// A waiting request looks again at least this often, so a change of priority reaches it within a second.
const RATE_POLL_MS = 1000;
// Where a tab keeps the times of its last minute of requests in sessionStorage, so a reload does not forget them.
const SENT_KEY = 'wikiest-link:sent';

/** Requests per rolling minute a background build may bring the window to. */
export const BACKGROUND_RATE = RATE_LIMIT - RATE_RESERVE;

// Links inside these never become candidates.
const SKIP = '.navbox, .vertical-navbox, .sidebar, .reflist, .references, sup.reference, .hatnote, ' +
  '.shortdescription, .ambox, .metadata, .sistersitebox, .portalbox';
// Candidate links. Parsoid gives self-links an href, which legacy markup omits.
const LINK = 'a[href]:not(.mw-selflink)';
// Regions whose rows and list items are not list entries, though their links are still candidates.
const NOT_ITEMS = '.infobox, .gallery, figure, .thumb';
const END_SECTIONS = ['see also', 'notes', 'references', 'citations', 'sources', 'bibliography',
  'further reading', 'external links'];
// Headings over links that are not the list's own entries, though the links keep their groups. "Former", "defunct",
// "discontinued", "upcoming" and "concept" stay off: they head real entries more often than not.
const NON_ENTRY_HEADING = /\b(proposed|future|planned|under construction|unbuilt|cancell?ed|unreleased|unproduced|unlicensed|finalists?|nominees?|candidates?|honou?rable mentions?|accolades|awards|terminology)\b|^(related|similar)\b/i;
const NAME_HEADER = /\b(name|title)s?\b/i;
// A name column leads a table instead of its list-noun column when it gives at least NAME_MIN_LEADS lead links and
// NAME_LEAD_RATIO times as many as the noun column.
const NAME_MIN_LEADS = 3;
const NAME_LEAD_RATIO = 2;
// Header words that name a role or attribute of a row rather than its subject. The fallback column skips them.
const ROLE_HEADER = /\b(artists?|bands?|brands?|manufacturers?|makers?|compan(y|ies)|studios?|labels?|publishers?|developers?|producers?|produced|directors?|directed|writers?|written|screenplay|story|composers?|composed|lyricists?|performers?|performed|actors?|actress(es)?|cast|portrayed|voiced|played|hosts?|hosted|networks?|channels?|stations?|nominees?|category|countr(y|ies)|nations?|nationality|states?|regions?|locations?|origin|birthplace|genre|platforms?)\b/i;
const NAMESPACE = /^(file|image|media|category|template|help|wikipedia|wp|portal|special|talk|user|module|draft|mediawiki|timedtext)( talk)?:/i;
// A list title's qualifier clause, so "List of airlines of the United States" has the subject "airlines".
const TITLE_QUALIFIER = /\s(of|in|by|on|from|with|for|at|to|that|who|which)\s.*$/i;
const STOPWORDS = new Set(['and', 'or', 'the', 'a', 'an', 'list', 'lists']);
// Text before an entry's link on its line may hold only quotes, brackets, numbering and bullets.
const LEAD_OK = /^[\s"'“‘(\[\d.–—\-:•*†‡#]*$/;
// Text after an entry's link must end the entry, open a parenthetical, footnote or separator, start a new line, or
// give an alternate name, as in "Lipizzan or Lipizzaner".
const TRAIL_OK = /^\s*($|[\n(\[,;:–—\-\/†*‡"'’”)]|\.(\s|$)|(or|aka|a\.k\.a\.|also known as)\s)/;
// A plain name and an open parenthesis, as in "Sumac (", whose italic link is the scientific name.
const SCI_LEAD = /^[^()\n]*\($/;
// A quoted title and an opening quoted parenthesis, as in "Bóg się rodzi" (", whose link is the translated title.
const QUOTED_LEAD = /^\s*["“][^"”\n]+["”]\s*\(\s*["“]$/;
// One to three plain words and "or", as in "Doctor bird or ", a local name before the linked one. A leading quote or
// digit never matches, so a title such as "Dead or Alive" that links only its last word stays unclaimed.
const ALIAS_LEAD = /^\s*(?:\p{L}[\p{L}\p{M}'’.-]*\s+){1,3}or\s+$/u;
// Formatting that, around both a local name and its link, makes them one title, as in <i>Trick or [[Treat]]</i>.
const RUN = 'i, b, em, strong, q';
// Markup whose text is not part of an entry's visible name.
const HIDDEN = 'sup, style, script, .sortkey, .flagicon, [style*="display:none"], [style*="display: none"]';
// Nested structures whose text is not the entry's own name, unless the entry's link sits inside them.
const NESTED = 'ul, ol, dl, table, div';
// Categories that mark people, countries and US states. Lists mostly of something else never take them as items.
const KINDS = [
  /^Category:(\d{3,4}s? (births|deaths)|Living people|Possibly living people)$/,
  /^Category:(Member states of the United Nations|Countries in (Africa|Asia|Europe|Oceania|North America|South America))$/,
  /^Category:(States of the United States|Territories of the United States|Insular areas of the United States)$/
];
// Typicality thresholds, as a share of the median item's typicality: items below the first start unchecked,
// other links below the second are left off the board. Lists with fewer items than the minimum are not filtered.
const OUTLIER_SCORE = 0.25;
const EXTRA_SCORE = 0.5;
const PROFILE_MIN_ITEMS = 5;
// Longest lead link text asked about as a main article's title.
const MAX_MAIN_TEXT = 100;
// The fewest items, and the least share of them, that must carry one of a main article's categories other than its
// own.
const MAIN_SHARED_ITEMS = 2;
const MAIN_SHARED_SHARE = 0.02;
// A trailing parenthetical holding a year, as in Dumbo (2019 film), marks one of several works of one name.
const DATED_QUALIFIER = /\([^()]*\b\d{4}\b[^()]*\)\s*$/;
// A kind of item from KINDS stays an item only when at least this share of the list's items are that kind.
const KIND_MIN_SHARE = 0.25;
// Words that never count when comparing a link's text with its target's title, or a title with a category's name.
const MINOR_WORDS = new Set(['the', 'a', 'an', 'of', 'and', 'or', 'in', 'on', 'for', 'to', 'de', 'la', 'le', 'el', 'da',
  'di', 'von', 'van', 's']);
// The Wikidata property whose shared value marks a list of one performer's works.
const PERFORMER = 'P175';
// The Wikidata property that marks a taxon, which never moves to a broader main article.
const PARENT_TAXON = 'P171';
// The dominant performer rule applies when PERFORMER_MIN_SHARE of the items have performers and one performer is on
// DOMINANT_SHARE of those. An item whose performers are all on under PERFORMER_ALLOW_SHARE of them then starts
// unchecked. Its own performer is one of them, so that takes more than 1 / PERFORMER_ALLOW_SHARE items with performers.
const PERFORMER_MIN_SHARE = 0.3;
const DOMINANT_SHARE = 0.5;
const PERFORMER_ALLOW_SHARE = 0.05;

/** Board rules version; cached boards built under other rules are rebuilt. */
export const RULES = 7;

function sleep(ms, signal) {
  if (signal) signal.throwIfAborted();
  return new Promise(function (resolve, reject) {
    function onAbort() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    const timer = setTimeout(function () {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

// The request times this tab saved that are still inside the window, oldest first. None when nothing was saved or
// there is no session storage to read, as in Node. A time ahead of the clock is left out, so a clock that was set
// back cannot hold requests.
function savedSent() {
  try {
    const now = Date.now();
    const saved = JSON.parse(sessionStorage.getItem(SENT_KEY));
    return Array.isArray(saved) ? saved.filter(function (t) { return t <= now && now - t < RATE_WINDOW_MS; }) : [];
  } catch (err) {
    return [];
  }
}

// Saves the window for a reload of this tab. Without session storage the window lives in memory only.
function saveSent() {
  try {
    sessionStorage.setItem(SENT_KEY, JSON.stringify(sent));
  } catch (err) {
    // Kept quiet: this runs on every request, and the window in memory still counts it.
  }
}

// Times of the requests sent in the last minute, oldest first. A reloaded tab starts from the ones it saved, so a
// build restarted by the reload cannot spend the same minute's budget twice.
const sent = savedSent();
// Signals whose requests are background work. Held weakly, so a finished build's signal is forgotten with it.
const background = new WeakSet();

/**
 * Mark the requests made with a signal as background work, or as foreground work again. Background requests go out
 * only while fewer than BACKGROUND_RATE requests of any kind were sent in the last minute. The throttle reads the
 * mark before every request, so a build under way changes at its next request, within RATE_POLL_MS.
 * @param {AbortSignal} signal the signal a build was started with
 * @param {boolean} on
 */
export function setBackground(signal, on) {
  if (on) background.add(signal);
  else background.delete(signal);
}

// Waits until one more request keeps this window under the signal's limit per rolling minute, then records it.
// The limit is read again on every pass, and an aborted signal throws before it can spend a request.
async function throttle(signal) {
  for (;;) {
    if (signal) signal.throwIfAborted();
    const now = Date.now();
    while (sent.length && now - sent[0] >= RATE_WINDOW_MS) sent.shift();
    const limit = signal && background.has(signal) ? BACKGROUND_RATE : RATE_LIMIT;
    if (sent.length < limit) {
      sent.push(now);
      saveSent();
      return;
    }
    // The window drops under the limit when this request leaves it.
    const wait = sent[sent.length - limit] + RATE_WINDOW_MS - now;
    await sleep(Math.min(wait, RATE_POLL_MS), signal);
  }
}

/**
 * Rate-limited fetch() that retries 429, 5xx, network errors, and attempts that time out, honoring Retry-After where
 * the host exposes it. Rejects with the caller's abort reason once `init.signal` aborts.
 * @param {string} url
 * @param {object} init
 * @returns {Promise<Response>}
 */
async function fetchRetry(url, init) {
  const signal = init.signal;
  for (let attempt = 0; ; attempt++) {
    await throttle(signal);
    // The timeout stays armed while the caller reads the body, so a stalled body rejects with TimeoutError, unretried.
    const timeout = AbortSignal.timeout(ATTEMPT_TIMEOUT_MS);
    const attemptSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    let res = null;
    let failure = null;
    try {
      res = await fetch(url, Object.assign({}, init, { signal: attemptSignal }));
    } catch (err) {
      if ((signal && signal.aborted) || attempt >= RETRIES) throw err;
      failure = err.name === 'TimeoutError' ? 'timed out' : 'network error';
    }
    if (res && ((res.status !== 429 && res.status < 500) || attempt >= RETRIES)) return res;
    // Doubling from 2 s, the retries span just over a minute: the window Wikimedia's limits are measured over.
    const retryAfter = res ? Number(res.headers.get('Retry-After')) : 0;
    const delay = retryAfter > 0 ? retryAfter * 1000 : 1000 * 2 ** (attempt + 1);
    console.log('Retrying in ' + delay + ' ms (' + (res ? 'HTTP ' + res.status : failure) + '): ' + url);
    await sleep(delay, signal);
  }
}

// One anonymous CORS GET to an Action API, in formatversion=2 JSON. HTTP and API errors throw.
async function actionApi(endpoint, name, params, signal) {
  const query = new URLSearchParams(Object.assign({}, params, { format: 'json', formatversion: '2', origin: '*' }));
  const res = await fetchRetry(endpoint + '?' + query.toString(), {
    headers: { 'Api-User-Agent': USER_AGENT },
    signal: signal
  });
  if (!res.ok) throw new Error(name + ' API HTTP ' + res.status);
  const data = await res.json();
  if (data.error) throw new Error(data.error.info || data.error.code);
  return data;
}

function api(params, signal) {
  return actionApi(API, 'Wikipedia', params, signal);
}

function wikidata(params, signal) {
  return actionApi(WIKIDATA, 'Wikidata', params, signal);
}

/**
 * Calls fetchBatch on each run of up to 50 values, one run at a time, and merges the Maps it returns.
 * @param {Array} values
 * @param {string} label the step label for onProgress
 * @param {function(string, number, number)} onProgress called with (label, batches done, total batches) before each
 *   batch and once after the last; never called for no values
 * @param {function(Array): Promise<Map>} fetchBatch
 * @returns {Promise<Map>} the batches' entries, in batch order
 */
async function inBatches(values, label, onProgress, fetchBatch) {
  const merged = new Map();
  const total = Math.ceil(values.length / BATCH);
  for (let i = 0; i < total; i++) {
    onProgress(label, i, total);
    (await fetchBatch(values.slice(i * BATCH, (i + 1) * BATCH))).forEach(function (value, key) {
      merged.set(key, value);
    });
  }
  if (total) onProgress(label, total, total);
  return merged;
}

/**
 * Each part of a Wikipedia query's answer, following `continue` until the answer is whole.
 * @param {object} params query parameters, without the continue ones
 * @param {AbortSignal} [signal]
 * @yields {object} each response's `query`, or {} when it has none
 */
async function* queryParts(params, signal) {
  let cont = {};
  while (cont) {
    const data = await api(Object.assign({}, params, cont), signal);
    yield data.query || {};
    cont = data.continue || null;
  }
}

/**
 * Article suggestions for a search box. Unresolved suggestions keep the typed text, so a datalist still shows them.
 * @param {string} text
 * @param {AbortSignal} [signal]
 * @param {boolean} [resolve] return redirect targets instead of the redirects themselves
 * @returns {Promise<Array<string>>} titles, canonical when `resolve` is set
 */
export async function search(text, signal, resolve) {
  const params = { action: 'opensearch', search: text, namespace: '0', limit: '10' };
  if (resolve) params.redirects = 'resolve';
  const data = await api(params, signal);
  return data[1] || [];
}

/**
 * Page title from a pasted English Wikipedia URL.
 * @param {string} text
 * @returns {string|null} null when `text` is not a URL; throws for non-English Wikipedia URLs
 */
export function titleFromUrl(text) {
  let url;
  try {
    url = new URL(text.trim());
  } catch (err) {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (!/^en\.(m\.)?wikipedia\.org$/.test(url.hostname)) {
    throw new Error('Only English Wikipedia URLs are supported.');
  }
  const title = urlTitle(url);
  if (!title) throw new Error('That URL does not point to a Wikipedia page.');
  return title;
}

// Page title in a URL's `title` parameter or /wiki/ path, with underscores as spaces; null when there is none.
function urlTitle(url) {
  let raw = url.searchParams.get('title');
  if (!raw && url.pathname.startsWith('/wiki/')) {
    try {
      raw = decodeURIComponent(url.pathname.slice(6));
    } catch (err) {
      return null;
    }
  }
  const title = raw ? raw.replace(/_/g, ' ').trim() : '';
  return title || null;
}

// Page title a link in parsed HTML points to, with underscores as spaces, and whether the href names a section of it,
// or null for links off en.wikipedia.org/wiki/. Hrefs resolve against the /wiki/ base because the parsers differ:
// '/wiki/X#Y', './X#Y', and absolute URLs all occur.
function hrefTarget(href) {
  let url;
  try {
    url = new URL(href, WIKI_BASE);
  } catch (err) {
    return null;
  }
  // Red links carry ?action=edit&redlink=1, and no plain article link has a query.
  if (url.hostname !== 'en.wikipedia.org' || url.search) return null;
  const title = urlTitle(url);
  // A bare '#' leaves hash empty, so it names no section.
  return title ? { title: title, fragment: url.hash !== '' } : null;
}

// Page title a link in parsed HTML points to, or null, as hrefTarget gives it.
function titleFromHref(href) {
  const target = hrefTarget(href);
  return target ? target.title : null;
}

/**
 * Rendered HTML of a page, following redirects.
 * @param {string} title
 * @param {AbortSignal} [signal]
 * @returns {Promise<{title: string, html: string}>}
 */
async function fetchPage(title, signal) {
  const data = await api({
    action: 'parse',
    page: title,
    prop: 'text',
    redirects: '1',
    disableeditsection: '1',
    disabletoc: '1',
    disablelimitreport: '1'
  }, signal);
  return { title: data.parse.title, html: data.parse.text };
}

// First end-matter h2; everything after it is skipped. With edit links disabled, an h2's text is its heading.
function findCutoff(doc) {
  return Array.from(doc.querySelectorAll('h2')).find(function (h2) {
    return END_SECTIONS.includes(h2.textContent.replace(/\s+/g, ' ').trim().toLowerCase());
  });
}

// Cell grid that accounts for rowspan and colspan, so column indexes line up across rows.
function tableGrid(table) {
  const rows = Array.from(table.rows);
  const grid = rows.map(function () { return []; });
  rows.forEach(function (row, r) {
    let c = 0;
    Array.from(row.cells).forEach(function (cell) {
      while (grid[r][c]) c++;
      const rowSpan = Math.min(Math.max(1, cell.rowSpan || 1), rows.length - r);
      const colSpan = Math.max(1, cell.colSpan || 1);
      for (let i = 0; i < rowSpan; i++) {
        for (let j = 0; j < colSpan; j++) grid[r + i][c + j] = cell;
      }
      c += colSpan;
    });
  });
  return { rows: rows, grid: grid };
}

// Links in `container` that belong to `scope` rather than a nested table or list, and that can be articles:
// files, categories, and other namespaces never count as a row's item.
function articleLinks(container, scope) {
  return Array.from(container.querySelectorAll(LINK)).filter(function (a) {
    const title = titleFromHref(a.getAttribute('href'));
    return a.closest(scope.tagName) === scope && title && !NAMESPACE.test(title);
  });
}

function isHeaderRow(row) {
  return row.cells.length > 0 && Array.from(row.cells).every(function (cell) { return cell.tagName === 'TH'; });
}

// Leading all-th rows, or the first all-th row when the table does not open with one.
function headerRows(rows) {
  const lead = [];
  while (lead.length < rows.length && isHeaderRow(rows[lead.length])) lead.push(lead.length);
  if (lead.length) return lead;
  const first = rows.findIndex(isHeaderRow);
  return first === -1 ? [] : [first];
}

// Header cell text without footnotes, TemplateStyles blocks and "(s)" plural markers.
function headerText(cell) {
  const copy = cell.cloneNode(true);
  copy.querySelectorAll('sup, style, script').forEach(function (el) { el.remove(); });
  return copy.textContent.replace(/\(s\)/g, '').replace(/\s+/g, ' ').trim();
}

// A list title's subject, lowercased: "List of airlines of the United States" gives "airlines".
function titleSubject(title) {
  return title.replace(/^Lists? of\s+/i, '').replace(TITLE_QUALIFIER, '').toLowerCase();
}

/**
 * Head nouns of a list title's subject: the last word of each coordinated part, so "biscuits and cookies" gives
 * both and "popular Christmas singles" gives "singles".
 * @param {string} title list article title
 * @returns {Array<string>} lowercased, in title order
 */
function headNouns(title) {
  return titleSubject(title).split(/\s+(?:and|or|&)\s+/).map(function (part) {
    const words = part.split(/[^\p{L}\p{N}'’-]+/u).filter(function (w) { return w && !STOPWORDS.has(w); });
    return words[words.length - 1];
  }).filter(Boolean);
}

// Whether two lowercased words are the same noun, singular or plural.
function sameNoun(a, b) {
  function forms(w) {
    const out = [w, w + 's', w + 'es'];
    if (w.endsWith('y')) out.push(w.slice(0, -1) + 'ies');
    if (w.endsWith('s')) out.push(w.slice(0, -1));
    if (w.endsWith('es')) out.push(w.slice(0, -2));
    if (w.endsWith('ies')) out.push(w.slice(0, -3) + 'y');
    return out;
  }
  return a === b || forms(a).includes(b) || forms(b).includes(a);
}

// A header names a noun when its first word is that noun: "Film" and "Mountain name" do, "Total parks" does not.
function headerHasNoun(cell, noun) {
  const words = headerText(cell).toLowerCase().split(/[^\p{L}\p{N}'’-]+/u).filter(Boolean);
  return words.length > 0 && sameNoun(words[0], noun);
}

// Every grid column under the first header cell that `test` accepts, so a header spanning columns covers them all.
function matchColumns(grid, header, test) {
  for (let h = 0; h < header.length; h++) {
    const cells = grid[header[h]];
    const match = cells.find(function (cell) { return cell && test(cell); });
    if (match) {
      const cols = [];
      cells.forEach(function (cell, c) { if (cell === match) cols.push(c); });
      return cols;
    }
  }
  return [];
}

// Columns under a header naming one of the list's head nouns, trying the title's own head noun first.
function nounColumns(grid, header, nouns) {
  for (let i = nouns.length - 1; i >= 0; i--) {
    const cols = matchColumns(grid, header, function (cell) { return headerHasNoun(cell, nouns[i]); });
    if (cols.length) return cols;
  }
  return [];
}

function nameColumns(grid, header) {
  return matchColumns(grid, header, function (cell) { return NAME_HEADER.test(cell.textContent); });
}

// Columns whose header, in any header row, names a role.
function roleColumns(grid, header) {
  const cols = new Set();
  header.forEach(function (h) {
    grid[h].forEach(function (cell, c) { if (cell && ROLE_HEADER.test(headerText(cell))) cols.add(c); });
  });
  return cols;
}

// The column holding each row's first article link in most rows, so one unlinked row cannot borrow a neighbor.
// Columns in `skip` are passed over.
function linkColumn(layout, start, table, skip) {
  const counts = [];
  for (let r = start; r < layout.rows.length; r++) {
    if (isHeaderRow(layout.rows[r])) continue;
    const cells = layout.grid[r];
    for (let c = 0; c < cells.length; c++) {
      if (skip.has(c)) continue;
      if (cells[c] && articleLinks(cells[c], table).length) {
        counts[c] = (counts[c] || 0) + 1;
        break;
      }
    }
  }
  let best = -1;
  counts.forEach(function (n, c) {
    if (best === -1 || n > counts[best]) best = c;
  });
  return best === -1 ? [] : [best];
}

// Visible text of `entry` before and after `link`, skipping hidden markup, nested lists or tables, and elements
// matching `skip` that do not hold the link, and the number of other links on the way. A <br> or a nested list item
// breaks the line.
function textAround(entry, link, skip = null) {
  let before = '';
  let after = '';
  let seen = false;
  let otherLinks = 0;
  function add(text) {
    if (seen) after += text;
    else before += text;
  }
  function walk(node) {
    if (node === link) {
      seen = true;
      return;
    }
    if (node.nodeType === Node.TEXT_NODE) {
      add(node.data);
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    if (node !== entry && !node.contains(link) &&
      (node.matches(HIDDEN) || node.matches(NESTED) || (skip !== null && node.matches(skip)))) return;
    if (node.tagName === 'BR') {
      add('\n');
      return;
    }
    if (node.tagName === 'LI' && node !== entry) add('\n');
    if (node.tagName === 'A' && node !== link && titleFromHref(node.getAttribute('href') || '')) otherLinks++;
    for (let child = node.firstChild; child; child = child.nextSibling) walk(child);
  }
  walk(entry);
  return { before: before, after: after, otherLinks: otherLinks };
}

// Whether `link` comes after a local name and "or" on its line, outside any formatting that also holds the name.
function aliasLead(entry, link, line) {
  if (!ALIAS_LEAD.test(line)) return false;
  const run = link.closest(RUN);
  return run === null || !entry.contains(run) || textAround(run, link).before.trim() === '';
}

// The link that names an entry: its first article link, when the link starts its line and a separator or nothing
// follows, or plain words follow and the entry holds no other link. A link in the parenthetical after a plain name
// also counts when it is italic, a scientific name, or quoted after a quoted name, a translated title. So does a link
// after a local name and "or", as in "Doctor bird or [[Red-billed streamertail]]", when nothing but italic notes such
// as "established 2012" follows it on its line.
function leadLink(entry, links) {
  const link = links[0];
  const around = textAround(entry, link);
  const line = around.before.slice(around.before.lastIndexOf('\n') + 1);
  if (aliasLead(entry, link, line)) {
    // Anything else after the link makes it a phrase, not a name: "Compact pickup truck or [[chassis cab]]." in a
    // description column, "Main group or [[Galilean moons]]: [[Io (moon)|Io]], …", "Chicken or [[Turkey]] sandwich".
    return textAround(entry, link, 'i').after.split('\n')[0].trim() === '' ? link : null;
  }
  const italic = link.closest('i');
  const paren = (SCI_LEAD.test(line) && italic !== null && entry.contains(italic)) || QUOTED_LEAD.test(line);
  if (!LEAD_OK.test(line) && !paren) return null;
  if (TRAIL_OK.test(around.after)) return link;
  if (paren && /^[^()\n]*\)/.test(around.after)) return link;
  return around.otherLinks === 0 ? link : null;
}

// The row's lead link from its cells in `cols`, given as `cells` and `links`: the lead link of the first cell that
// holds any of the links, or null.
function rowLead(cells, links) {
  const cell = cells.find(function (c) { return links.some(function (a) { return c.contains(a); }); });
  return leadLink(cell, links.filter(function (a) { return cell.contains(a); }));
}

// Each data row's cells in `cols` and their article links, skipping cells a rowspan or colspan already gave an
// earlier row, so a spanning cell counts once.
function columnRows(layout, lastHeader, table, cols) {
  const seenCells = new Set();
  const out = [];
  layout.rows.forEach(function (row, r) {
    if (r <= lastHeader || isHeaderRow(row)) return;
    const cells = [];
    let links = [];
    cols.forEach(function (c) {
      const cell = layout.grid[r][c];
      if (!cell || seenCells.has(cell)) return;
      seenCells.add(cell);
      cells.push(cell);
      links = links.concat(articleLinks(cell, table));
    });
    out.push({ cells: cells, links: links });
  });
  return out;
}

// Data rows whose cells in `cols` give a lead link.
function leadCount(layout, lastHeader, table, cols) {
  return columnRows(layout, lastHeader, table, cols).filter(function (row) {
    return row.links.length > 0 && rowLead(row.cells, row.links) !== null;
  }).length;
}

// A table's item columns: those headed with a list noun, unless a different column headed with a name or title gives
// at least NAME_MIN_LEADS lead links and NAME_LEAD_RATIO times as many; else the name columns; else the column that
// holds most rows' first link outside role columns. The link fallback never competes.
function itemColumns(layout, header, table, nouns) {
  const lastHeader = header.length ? header[header.length - 1] : -1;
  const noun = nounColumns(layout.grid, header, nouns);
  const name = nameColumns(layout.grid, header);
  if (noun.length && name.length && name.join() !== noun.join()) {
    const nameLeads = leadCount(layout, lastHeader, table, name);
    if (nameLeads >= NAME_MIN_LEADS && nameLeads >= NAME_LEAD_RATIO * leadCount(layout, lastHeader, table, noun)) {
      return name;
    }
  }
  if (noun.length) return noun;
  if (name.length) return name;
  return linkColumn(layout, lastHeader + 1, table, roleColumns(layout.grid, header));
}

// Maps each candidate link to its group, one table row or list item, or to -1. Only a group's lead link joins it,
// and after resolution that link becomes the group's default-valid item when it is an article.
function itemGroups(doc, title) {
  const groups = new Map();
  const nouns = headNouns(title);
  let next = 0;

  // The lead link of the first cell that has links joins a new group; the others are marked -1 so a later list
  // item cannot claim them.
  function addGroup(cells, links) {
    if (!links.length) return;
    const group = next++;
    const lead = rowLead(cells, links);
    if (lead && !groups.has(lead)) groups.set(lead, group);
    links.forEach(function (a) { if (!groups.has(a)) groups.set(a, -1); });
  }

  doc.querySelectorAll('table').forEach(function (table) {
    if (table.closest(SKIP) || table.closest(NOT_ITEMS)) return;
    if (!table.querySelector('th')) return;
    const layout = tableGrid(table);
    const header = headerRows(layout.rows);
    const lastHeader = header.length ? header[header.length - 1] : -1;
    const itemCols = itemColumns(layout, header, table, nouns);
    columnRows(layout, lastHeader, table, itemCols).forEach(function (row) { addGroup(row.cells, row.links); });
  });

  doc.querySelectorAll('li').forEach(function (li) {
    if (li.closest(SKIP) || li.closest(NOT_ITEMS)) return;
    const cell = li.closest('td, th');
    if (cell && cell.closest('table').querySelector('th')) return;
    addGroup([li], articleLinks(li, li));
  });

  return groups;
}

// Text collapsed to single spaces and trimmed.
function collapse(text) {
  return text.replace(/\s+/g, ' ').trim();
}

// The links that sit under a non-entry heading: the nearest h2 before the link, the nearest h3 since that h2, or the
// nearest h4 since that h3. With edit links disabled, a heading's text is its textContent.
function asideLinks(doc) {
  const aside = new Set();
  let under = [false, false, false];
  doc.querySelectorAll('h2, h3, h4, ' + LINK).forEach(function (el) {
    const level = ['H2', 'H3', 'H4'].indexOf(el.tagName);
    if (level === -1) {
      if (under.includes(true)) aside.add(el);
      return;
    }
    // A heading resets the levels below it; h5 and h6 never count.
    under = under.slice(0, level).concat(NON_ENTRY_HEADING.test(collapse(el.textContent)), false, false).slice(0, 3);
  });
  return aside;
}

/**
 * Article-namespace candidate links from a list page's HTML, in document order.
 * @param {string} html parse.text from the Action API
 * @param {string} title the list page's title, whose head nouns pick table columns
 * @returns {Array<{title: string, group: number, text: string, fragment: boolean, aside: boolean}>} group is the row
 *   or list item the link leads, or -1 for non-item links; text is the link's visible text with whitespace collapsed;
 *   fragment is true when the href names a section of its target; aside is true when the link sits under a non-entry
 *   heading, which leaves its group as it is
 */
function extractLinks(html, title) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cutoff = findCutoff(doc);
  const groups = itemGroups(doc, title);
  const aside = asideLinks(doc);
  const links = [];
  doc.querySelectorAll(LINK).forEach(function (a) {
    if (a.closest(SKIP)) return;
    if (cutoff && (cutoff.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const target = hrefTarget(a.getAttribute('href'));
    if (!target) return;
    links.push({
      title: target.title,
      group: groups.has(a) ? groups.get(a) : -1,
      text: collapse(a.textContent),
      fragment: target.fragment,
      aside: aside.has(a)
    });
  });
  return links;
}

/**
 * Resolve titles to canonical article titles in batches of 50, following normalization and redirects.
 * @param {Array<string>} titles
 * @param {function(number, number)} [onProgress] called with (batches done, total batches)
 * @param {AbortSignal} [signal]
 * @returns {Promise<Map<string, {title: string, pageid: number, description: string, disambig: boolean,
 *   wikibase: string|undefined, categories: Array<string>, section: boolean}|null>>}
 *   null for missing pages and non-article namespaces; wikibase is the page's Wikidata item ID; categories exclude
 *   hidden maintenance categories; section is true when the asked title is a redirect whose last hop lands on a
 *   section of its target
 */
async function resolveTitles(titles, onProgress, signal) {
  // inBatches reports before each batch, and this reports after each.
  function afterEach(label, done, total) {
    if (onProgress && done > 0) onProgress(done, total);
  }
  return inBatches(Array.from(new Set(titles)), '', afterEach, async function (batch) {
    const normalized = new Map();
    const redirects = new Map();
    const pages = new Map();
    const params = {
      action: 'query',
      titles: batch.join('|'),
      redirects: '1',
      prop: 'description|pageprops|categories',
      ppprop: 'disambiguation|wikibase_item',
      clshow: '!hidden',
      cllimit: 'max'
    };
    for await (const q of queryParts(params, signal)) {
      (q.normalized || []).forEach(function (n) { normalized.set(n.from, n.to); });
      (q.redirects || []).forEach(function (r) { redirects.set(r.from, r); });
      (q.pages || []).forEach(function (p) {
        const prev = pages.get(p.title) || { categories: [] };
        pages.set(p.title, Object.assign(prev, p, {
          pageprops: Object.assign({}, prev.pageprops, p.pageprops),
          categories: prev.categories.concat((p.categories || []).map(function (c) { return c.title; }))
        }));
      });
    }
    const result = new Map();
    batch.forEach(function (title) {
      let name = normalized.get(title) || title;
      let section = false;
      for (let hops = 0; redirects.has(name) && hops < 5; hops++) {
        const hop = redirects.get(name);
        section = Boolean(hop.tofragment);
        name = hop.to;
      }
      const page = pages.get(name);
      if (!page || page.missing || page.invalid || page.ns !== 0) {
        result.set(title, null);
        return;
      }
      result.set(title, {
        title: page.title,
        pageid: page.pageid,
        description: page.description ?? '',
        disambig: Object.hasOwn(page.pageprops, 'disambiguation'),
        wikibase: page.pageprops.wikibase_item,
        categories: page.categories,
        section: section
      });
    });
    return result;
  });
}

/**
 * User pageviews for one canonical article, summed over a period of whole months. A 404 means no data: 0 views.
 * @param {string} title canonical title
 * @param {{from: string, to: string}} period inclusive 'YYYY-MM' bounds
 * @param {AbortSignal} [signal]
 * @returns {Promise<{views: number, noData: boolean}>}
 */
async function fetchViews(title, period, signal) {
  const end = period.to.split('-').map(Number);
  const lastDay = new Date(Date.UTC(end[0], end[1], 0)).getUTCDate();
  // The API has no yearly granularity, so one monthly request spans the period and its months are summed.
  // The end timestamp is inclusive of days, not whole months, so it must be the final month's last day.
  const url = PAGEVIEWS + encodeURIComponent(title.replace(/ /g, '_')) + '/monthly/' +
    period.from.replace('-', '') + '0100/' + period.to.replace('-', '') + String(lastDay).padStart(2, '0') + '00';
  // wikimedia.org rejects CORS preflight (HTTP 405), so this request sends no Api-User-Agent header.
  const res = await fetchRetry(url, { signal: signal });
  if (res.status === 404) return { views: 0, noData: true };
  if (!res.ok) throw new Error('Pageviews HTTP ' + res.status + ' for ' + title);
  const data = await res.json();
  const months = data.items || [];
  if (!months.length) return { views: 0, noData: true };
  return { views: months.reduce(function (sum, m) { return sum + m.views; }, 0), noData: false };
}

function normKey(text) {
  return text.toLocaleLowerCase('en');
}

function addAlias(entry, alias) {
  if (!alias) return;
  const key = normKey(alias);
  if (key === normKey(entry.title)) return;
  if (entry.aliases.some(function (a) { return normKey(a) === key; })) return;
  entry.aliases.push(alias);
}

/**
 * Board entry for a resolved article.
 * @param {{title: string, description: string, disambig: boolean}} page
 * @returns {object}
 */
function newItem(page) {
  return {
    title: page.title,
    description: page.description,
    aliases: [],
    views: 0,
    noData: false,
    disambig: page.disambig,
    item: false,
    outlier: false,
    valid: false,
    offList: false,
    reason: null
  };
}

// Words that start a category's qualifier: "Cocktails with beer", "Films directed by …", "Musicals set in …".
const QUALIFIER = /\s(of|in|by|from|with|for|on|about|at|to|based|set|featuring|starring|written|directed|produced|composed|released|published|established|disestablished|named|adapted|made)\s.*$/;

// A category's head noun, so "French desserts", "Cocktails with beer", and "1957 musicals" reduce to their type.
function categoryKey(name) {
  const words = name.replace(/^Category:/, '').toLowerCase().replace(QUALIFIER, '').trim().split(/\s+/);
  return words[words.length - 1];
}

// Singular of a lowercased word, as far as English plurals go: words of three letters or fewer stay as they are.
function singular(word) {
  if (word.length <= 3) return word;
  if (/(x|ch|sh|ss|z)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith('ies')) return word.slice(0, -3) + 'y';
  if (word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

// Lowercased words of a text, without accents, minor words or plurals, split at anything not a letter or digit.
function contentWords(text) {
  return text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').split(/[^\p{L}\p{N}]+/u).filter(function (w) {
    return w && !MINOR_WORDS.has(w);
  }).map(singular);
}

// A title without one trailing parenthetical: Diamond for Diamond (gemstone).
function bareTitle(title) {
  return title.replace(/\s*\([^()]*\)\s*$/, '');
}

// Whether a link's text and a title name the same thing as far as their words go: one word set holds the other. One
// trailing parenthetical drops from each first, and an empty set nests with anything.
function wordsNest(text, title) {
  const a = contentWords(bareTitle(text));
  const b = contentWords(bareTitle(title));
  function within(words, others) { return words.every(function (w) { return others.includes(w); }); }
  return within(a, b) || within(b, a);
}

/**
 * Why a lead link does not make its target an item, or null when it does. A section link whose text and target title
 * do not nest names something inside the target ('section link'); a link under a non-entry heading names something
 * beside the list ('side section').
 * @param {{text: string, fragment: boolean, aside: boolean}} link from extractLinks
 * @param {{title: string, section: boolean}} target the link's resolution
 * @returns {string|null}
 */
function setAside(link, target) {
  if ((link.fragment || target.section) && !wordsNest(link.text, target.title)) return 'section link';
  return link.aside ? 'side section' : null;
}

// Sorted unique content words of a whole text, parentheticals included, joined by spaces.
function topicWords(text) {
  return Array.from(new Set(contentWords(text))).sort().join(' ');
}

// The category among `categories` named after a title: the first whose topic words equal the whole title's, else the
// first whose topic words equal the title's without its trailing parenthetical, or null.
function categoryNamedFor(categories, title) {
  const topics = [topicWords(title)];
  if (bareTitle(title) !== title) topics.push(topicWords(bareTitle(title)));
  for (const topic of topics) {
    const found = categories.find(function (c) { return topicWords(c.replace(/^Category:/, '')) === topic; });
    if (found) return found;
  }
  return null;
}

// The category named after an entry, or null: Category:Roller coasters for Roller coaster, Category:Gemini in
// astrology for Gemini (astrology), Category:Diamond for Diamond (gemstone).
function ownCategory(entry) {
  return categoryNamedFor(entry.categories, entry.title);
}

/**
 * The categories named after the outliers among a list's candidates, whose parents can lift them.
 * @param {Array<object>} items from candidatesFromLinks
 * @returns {Array<string>} unique category titles, in item order
 */
function ownCategories(items) {
  const found = new Set();
  items.forEach(function (e) {
    if (!e.outlier) return;
    const own = ownCategory(e);
    if (own) found.add(own);
  });
  return Array.from(found);
}

/**
 * The visible parent categories of categories, 50 a request, following continue.
 * @param {Array<string>} categories canonical category titles; none makes no request
 * @param {function(string, number, number)} onProgress (step label, batches done, total batches), as 'Category
 *   parents'
 * @param {AbortSignal} [signal]
 * @returns {Promise<Map<string, Array<string>>>} every title asked for to its parent category titles, none when the
 *   page is missing; hidden maintenance categories are left out
 */
async function categoryParents(categories, onProgress, signal) {
  return inBatches(Array.from(new Set(categories)), 'Category parents', onProgress, async function (batch) {
    const parents = new Map(batch.map(function (c) { return [c, []]; }));
    const asked = new Map(batch.map(function (c) { return [c, c]; }));
    const params = { action: 'query', titles: batch.join('|'), prop: 'categories', clshow: '!hidden', cllimit: 'max' };
    for await (const q of queryParts(params, signal)) {
      (q.normalized || []).forEach(function (n) { if (asked.has(n.from)) asked.set(n.to, asked.get(n.from)); });
      (q.pages || []).forEach(function (p) {
        const key = asked.get(p.title);
        if (key === undefined) return;
        parents.get(key).push(...(p.categories || []).map(function (c) { return c.title; }));
      });
    }
    return parents;
  });
}

/**
 * Performer and parent taxon claims from a wbgetentities response with props=claims. Missing items, deprecated
 * statements, and novalue or somevalue snaks give nothing.
 * @param {{entities?: object}} response
 * @returns {Map<string, Array<{property: string, id: string}>>} keyed by the requested item ID, which a redirected
 *   item also answers to
 */
function claimTargets(response) {
  const targets = new Map();
  Object.entries(response.entities ?? {}).forEach(function ([key, entity]) {
    if (Object.hasOwn(entity, 'missing')) return;
    const found = [];
    [PERFORMER, PARENT_TAXON].forEach(function (property) {
      (entity.claims?.[property] ?? []).forEach(function (statement) {
        const snak = statement.mainsnak;
        const id = snak?.datavalue?.value?.id;
        if (statement.rank === 'deprecated' || snak?.snaktype !== 'value' || typeof id !== 'string') return;
        found.push({ property: property, id: id });
      });
    });
    targets.set(key, found);
  });
  return targets;
}

/**
 * The performer and parent taxon claims of Wikidata items, 50 a wbgetentities request.
 * @param {Array<string>} ids item IDs; none makes no request
 * @param {function(string, number, number)} onProgress (step label, batches done, total batches), as 'Wikidata
 *   claims'
 * @param {AbortSignal} [signal]
 * @returns {Promise<Map<string, Array<{property: string, id: string}>>>} every ID asked for to its targets, none for
 *   an item Wikidata leaves out or reports missing
 */
async function entryClaims(ids, onProgress, signal) {
  const found = new Map(ids.map(function (id) { return [id, []]; }));
  const fetched = await inBatches(ids, 'Wikidata claims', onProgress, async function (batch) {
    return claimTargets(await wikidata({ action: 'wbgetentities', ids: batch.join('|'), props: 'claims' }, signal));
  });
  fetched.forEach(function (targets, id) { found.set(id, targets); });
  return found;
}

// Whether a title names another list or the list's own subject, which are never its entries.
function foreignTitle(entryTitle, title) {
  const name = entryTitle.toLowerCase().replace(/\s*\(.*\)$/, '');
  return /^Lists? of /.test(entryTitle) || sameNoun(titleSubject(title), name) ||
    headNouns(title).some(function (noun) { return sameNoun(noun, name); });
}

// The KINDS patterns that any of the categories match.
function kindsOf(categories) {
  return KINDS.filter(function (kind) { return categories.some(function (c) { return kind.test(c); }); });
}

// Clears `item` on entries that cannot be the list's own entries: other lists, the list's own subject, and people,
// countries or US states on a list mostly of something else. An entry refused by its title also loses its reason.
function dropForeignItems(entries, title) {
  entries.forEach(function (e) {
    if (foreignTitle(e.title, title)) {
      e.item = false;
      e.reason = null;
    }
  });
  const seeds = entries.filter(function (e) { return e.item && !e.disambig; });
  if (seeds.length < PROFILE_MIN_ITEMS) return;
  KINDS.forEach(function (kind) {
    function isKind(e) { return kindsOf(e.categories).includes(kind); }
    if (seeds.filter(isKind).length / seeds.length >= KIND_MIN_SHARE) return;
    entries.forEach(function (e) { if (e.item && isKind(e)) e.item = false; });
  });
}

/**
 * The list's typicality profile, from its items. A page's typicality sums, over its unique category heads, the share
 * of items carrying each head that at least two items carry.
 * @param {Array<object>} entries board entries with `item`, `disambig` and `categories`
 * @returns {{score: function(Array<string>): number, median: number, carriers: function(string): number,
 *   size: number}|null} `score` takes category titles, `carriers` gives how many items carry a category, and `size`
 *   is the count of items; null when the list has under PROFILE_MIN_ITEMS items or its median item's typicality is 0
 */
function typicalityProfile(entries) {
  const seeds = entries.filter(function (e) { return e.item && !e.disambig; });
  if (seeds.length < PROFILE_MIN_ITEMS) return null;
  const counts = new Map();
  const carried = new Map();
  seeds.forEach(function (e) {
    new Set(e.categories.map(categoryKey)).forEach(function (key) { counts.set(key, (counts.get(key) ?? 0) + 1); });
    new Set(e.categories).forEach(function (c) { carried.set(c, (carried.get(c) ?? 0) + 1); });
  });
  function score(categories) {
    return Array.from(new Set(categories.map(categoryKey))).reduce(function (sum, key) {
      const n = counts.get(key) ?? 0;
      return n >= 2 ? sum + n / seeds.length : sum;
    }, 0);
  }
  const scores = seeds.map(function (e) { return score(e.categories); }).sort(function (a, b) { return a - b; });
  const median = scores[Math.floor(scores.length / 2)];
  function carriers(category) { return carried.get(category) ?? 0; }
  return median ? { score: score, median: median, carriers: carriers, size: seeds.length } : null;
}

/**
 * Keep the links that resemble the list's own items. Items whose typicality is under OUTLIER_SCORE of the median
 * item's start unchecked as outliers, unless the category named after them has parents whose heads, added to their
 * own, lift them to the cut. Entries with a reason are kept; other links under EXTRA_SCORE of the median are dropped.
 * @param {Array<object>} entries board entries with `item` flags, `reason` and `categories`
 * @param {object|null} profile from typicalityProfile
 * @param {Map<string, Array<string>>} [parents] category title to its parent category titles, from categoryParents
 * @returns {Array<object>} entries to keep; all of them when there is no profile
 */
function fitToItems(entries, profile, parents = new Map()) {
  if (!profile) return entries;
  // The parents only lift an outlier; the seeds' counts and the median never see them.
  function inherits(e) {
    const own = ownCategory(e);
    if (!own || !parents.has(own)) return false;
    return profile.score(e.categories.concat(parents.get(own))) / profile.median >= OUTLIER_SCORE;
  }
  return entries.filter(function (e) {
    const ratio = profile.score(e.categories) / profile.median;
    if (e.item) {
      e.outlier = ratio < OUTLIER_SCORE && !inherits(e);
      return true;
    }
    return e.reason !== null || ratio >= EXTRA_SCORE;
  });
}

// Titles that may name an item's main article: its title without its trailing parenthetical, then the texts of the
// lead links that made it an item, unique and in that order. A title with a dated parenthetical names none.
function mainNames(entry, texts) {
  if (DATED_QUALIFIER.test(entry.title)) return [];
  const names = [];
  if (bareTitle(entry.title) !== entry.title) names.push(bareTitle(entry.title));
  (texts.get(entry) ?? []).forEach(function (text) {
    if (text.toLowerCase() !== entry.title.toLowerCase() && !names.includes(text)) names.push(text);
  });
  return names;
}

// How an item's title already names the list's kind of thing, which a main article it names may not be: 'qualifier'
// when a word of its trailing parenthetical is a word of the list's title, as Curious George (TV series) on List of
// American animated television series; 'rest' when the words its title holds beyond the main article's end in one of
// the list's head nouns, as Meatball sandwich on List of sandwiches; else null.
function listKindIn(entryTitle, mainTitle, title) {
  const listWords = contentWords(title);
  const qualifier = /\(([^()]*)\)\s*$/.exec(entryTitle);
  if (qualifier && contentWords(qualifier[1]).some(function (w) { return listWords.includes(w); })) return 'qualifier';
  const mainWords = contentWords(mainTitle);
  const rest = contentWords(bareTitle(entryTitle)).filter(function (w) { return !mainWords.includes(w); });
  const heads = headNouns(title).flatMap(contentWords);
  return rest.length > 0 && heads.includes(rest[rest.length - 1]) ? 'rest' : null;
}

// Whether a title appears in another as whole words, in any case: The Sims in List of The Sims video games.
function namedIn(name, title) {
  const at = title.toLowerCase().indexOf(name.toLowerCase());
  const word = /[\p{L}\p{N}]/u;
  return at >= 0 && !word.test(title.charAt(at - 1)) && !word.test(title.charAt(at + name.length));
}

/**
 * Main articles: an item filed under the category named after another article it names stands for that article. The
 * item names it by its title without its parenthetical or by its lead link's text: Diamond for Diamond (gemstone) in
 * Category:Diamond. The main article must be an article with no parenthetical, not be another list, the list's
 * subject, named in the list's title, or another item, and be named so by this item alone. It must also reach
 * OUTLIER_SCORE of the median by its own categories, carry a category other than its own that MAIN_SHARED_ITEMS items
 * and MAIN_SHARED_SHARE of them carry, and be of no KINDS the item is not, while the item must not be a taxon by its
 * Wikidata parent taxon or name the list's kind by listKindIn: by the words beyond the main article's, never; by its
 * parenthetical, only for a main article no less typical than the item. The item then takes its title, page ID,
 * description, Wikidata item and categories, keeps its own as `via` to restore with restoreLinked, and is not an
 * outlier. An item with a reason, or with a dated parenthetical such as (2019 film), is left as it is.
 * @param {Array<object>} items from fitToItems, changed in place
 * @param {Map<object, Array<string>>} texts each item's lead link texts
 * @param {Map<string, object|null>} mains resolutions of mainNames' titles, from resolveTitles
 * @param {object|null} profile from typicalityProfile
 * @param {string} title the list page's canonical title
 * @param {Map<string, Array<{property: string, id: string}>>} claims from entryClaims, for the taxon test
 * @returns {Array<object>} the items, without other links to a main article an item now stands for
 */
function promoteMains(items, texts, mains, profile, title, claims) {
  if (!profile) return items;
  const taken = new Set(items.filter(function (e) { return e.item; }).map(function (e) { return e.pageid; }));
  // Typicality reads only category heads, so a namesake can match on one as broad as "games".
  function sharesCategory(main) {
    const own = categoryNamedFor(main.categories, main.title);
    return main.categories.some(function (c) {
      const n = profile.carriers(c);
      return c !== own && n >= MAIN_SHARED_ITEMS && n >= MAIN_SHARED_SHARE * profile.size;
    });
  }
  function taxon(e) {
    return (claims.get(e.wikibase) ?? []).some(function (c) { return c.property === PARENT_TAXON; });
  }
  // An item named as the list's kind keeps its place unless its main article is as much the list's kind.
  function kindAllows(e, main) {
    const named = listKindIn(e.title, main.title, title);
    return named === null || (named === 'qualifier' && profile.score(main.categories) >= profile.score(e.categories));
  }
  function qualifies(e, main) {
    if (!main || main.disambig || main.pageid === e.pageid || main.title === title ||
      bareTitle(main.title) !== main.title || namedIn(main.title, title) || taken.has(main.pageid) ||
      foreignTitle(main.title, title) || !categoryNamedFor(e.categories, main.title)) return false;
    return profile.score(main.categories) / profile.median >= OUTLIER_SCORE && sharesCategory(main) &&
      kindsOf(main.categories).every(function (kind) { return kindsOf(e.categories).includes(kind); }) &&
      !taxon(e) && kindAllows(e, main);
  }
  const claimed = new Map();
  items.forEach(function (e) {
    if (!e.item || e.disambig || e.reason !== null) return;
    const main = mainNames(e, texts).map(function (name) { return mains.get(name); })
      .find(function (m) { return qualifies(e, m); });
    if (!main) return;
    if (!claimed.has(main.pageid)) claimed.set(main.pageid, []);
    claimed.get(main.pageid).push({ entry: e, main: main });
  });
  const merged = new Set();
  claimed.forEach(function (found, pageid) {
    // An article two items name covers more than one entry.
    if (found.length !== 1) return;
    const { entry, main } = found[0];
    entry.via = { title: entry.title, pageid: entry.pageid, wikibase: entry.wikibase, description: entry.description,
      categories: entry.categories, outlier: entry.outlier };
    Object.assign(entry, { title: main.title, pageid: main.pageid, description: main.description,
      wikibase: main.wikibase, categories: main.categories, outlier: false });
    merged.add(pageid);
  });
  return items.filter(function (e) { return e.via || !merged.has(e.pageid); });
}

/**
 * Undo a main article move for one item: it takes back the linked article's title, page ID, description, Wikidata
 * item, categories and outlier flag, and loses `via`.
 * @param {object} item a candidate with `via` from candidatesFromLinks, changed in place
 */
function restoreLinked(item) {
  const { title, pageid, wikibase, description, categories, outlier } = item.via;
  Object.assign(item, { title, pageid, wikibase, description, categories, outlier });
  delete item.via;
}

/**
 * Dominant performer: on a list where most items with Wikidata performers share one, an item with only rare other
 * performers is someone else's work, a cover or a guest spot, and becomes an outlier with the reason 'other
 * performer'. Items that are disambiguation pages never count; outliers count toward the shares but are left as they
 * are.
 * @param {Array<object>} entries board entries with `item`, `outlier`, `disambig` and `wikibase`, changed in place; an
 *   item moved to its main article counts the performers of its `via` article
 * @param {Map<string, Array<{property: string, id: string}>>} claims from entryClaims; an item it lacks has no
 *   performers
 */
function demoteOtherPerformers(entries, claims) {
  function performers(e) {
    const item = e.via ? e.via.wikibase : e.wikibase;
    const found = (item && claims.get(item)) || [];
    return Array.from(new Set(found.filter(function (c) { return c.property === PERFORMER; }).map(function (c) {
      return c.id;
    })));
  }
  const seeds = entries.filter(function (e) { return e.item && !e.disambig; });
  const have = seeds.filter(function (e) { return performers(e).length > 0; });
  if (!have.length || have.length < PERFORMER_MIN_SHARE * seeds.length) return;
  const counts = new Map();
  have.forEach(function (e) {
    performers(e).forEach(function (id) { counts.set(id, (counts.get(id) ?? 0) + 1); });
  });
  // Two performers can tie only at DOMINANT_SHARE or more each, where either one keeps the same items.
  let top = null;
  counts.forEach(function (n, id) { if (top === null || n > counts.get(top)) top = id; });
  if (counts.get(top) / have.length < DOMINANT_SHARE) return;
  entries.forEach(function (e) {
    if (!e.item || e.outlier || e.disambig) return;
    const own = performers(e);
    if (!own.length || own.includes(top)) return;
    if (own.some(function (id) { return counts.get(id) / have.length >= PERFORMER_ALLOW_SHARE; })) return;
    e.outlier = true;
    e.reason = 'other performer';
  });
}

/**
 * Board candidates from a list page's links and their resolutions: deduped, flagged as items, and fitted to the list.
 * A group's lead link makes its target an item unless it is a section link naming something inside its target or sits
 * under a non-entry heading; the entry then keeps that `reason` unless another lead link makes it an item. Outliers
 * are lifted by their own category's parents, items move to their main articles, then other performers' works are
 * demoted. Each candidate keeps its resolution's `pageid`, `wikibase` and `categories` until finishEntry drops them.
 * @param {string} title the list page's canonical title
 * @param {Array<{title: string, group: number, text: string, fragment: boolean, aside: boolean}>} links from
 *   extractLinks
 * @param {Map<string, object|null>} resolved from resolveTitles
 * @param {{parents?: Map<string, Array<string>>, claims?: Map<string, Array<{property: string, id: string}>>,
 *   mains?: Map<string, object|null>}} [known] parents from categoryParents, claims from entryClaims, and mains from
 *   resolveTitles on a previous run's `mainTitles`; the rule that reads each map does nothing without it, and main
 *   articles need claims too
 * @returns {{items: Array<object>, dropped: number, mainTitles: Array<string>}} each item has a `reason`: 'section
 *   link', 'side section' or 'other performer' when a rule left it unchecked, else null; entries with a reason are
 *   always kept; an item moved to its main article has `via`, the linked article's title, page ID, Wikidata item,
 *   description, categories and outlier flag; mainTitles are the titles that may name main articles
 */
function candidatesFromLinks(title, links, resolved, known = {}) {
  const byTitle = new Map();
  const claimedGroups = new Set();
  const texts = new Map();
  links.forEach(function (link) {
    const target = resolved.get(link.title);
    if (!target || target.title === title) return;
    let entry = byTitle.get(target.title);
    if (!entry) {
      entry = Object.assign(newItem(target), {
        pageid: target.pageid, wikibase: target.wikibase, categories: target.categories
      });
      byTitle.set(target.title, entry);
    }
    addAlias(entry, link.title);
    addAlias(entry, link.text);
    if (link.group === -1 || claimedGroups.has(link.group)) return;
    claimedGroups.add(link.group);
    const reason = setAside(link, target);
    if (reason === null) {
      entry.item = true;
      entry.reason = null;
      // Only text that can be a page title.
      if (link.text && link.text.length <= MAX_MAIN_TEXT && !/[#<>[\]{}|]/.test(link.text)) {
        if (!texts.has(entry)) texts.set(entry, []);
        texts.get(entry).push(link.text);
      }
    } else if (!entry.item && entry.reason === null) {
      entry.reason = reason;
    }
  });

  const all = Array.from(byTitle.values());
  dropForeignItems(all, title);
  const profile = typicalityProfile(all);
  let items = fitToItems(all, profile, known.parents);
  const mainTitles = Array.from(new Set(items.filter(function (e) {
    return e.item && !e.disambig && e.reason === null;
  }).flatMap(function (e) { return mainNames(e, texts); })));
  if (known.mains && known.claims) items = promoteMains(items, texts, known.mains, profile, title, known.claims);
  if (known.claims) demoteOtherPerformers(items, known.claims);
  return { items: items, dropped: all.length - items.length, mainTitles: mainTitles };
}

/**
 * What the entry rules read beyond the list page and its links: the parents of the outliers' own categories, the
 * items' Wikidata claims, and the resolutions of the titles that may name main articles. When Wikidata fails, the
 * board builds without `claims` and `mains`, so without the rules that read them.
 * @param {{items: Array<object>, mainTitles: Array<string>}} first from candidatesFromLinks without `known`
 * @param {function(string, number, number)} onProgress (step label, done, total)
 * @param {AbortSignal} [signal]
 * @returns {Promise<{parents: Map, claims?: Map, mains?: Map}>} `known` for candidatesFromLinks
 */
async function fetchKnown(first, onProgress, signal) {
  const known = { parents: await categoryParents(ownCategories(first.items), onProgress, signal) };
  const ids = Array.from(new Set(first.items.filter(function (e) { return e.item && !e.disambig && e.wikibase; })
    .map(function (e) { return e.wikibase; })));
  try {
    known.claims = await entryClaims(ids, onProgress, signal);
  } catch (err) {
    if (signal && signal.aborted) throw err;
    console.log('Wikidata claims failed; skipping the performer and main article rules', err);
    return known;
  }
  known.mains = await resolveTitles(first.mainTitles, function (done, total) {
    onProgress('Resolving main articles', done, total);
  }, signal);
  return known;
}

/**
 * Board candidates before pageviews, for a fetched list page. Candidates are decided twice: once to find the outliers'
 * own categories, the items' Wikidata items and the titles that may name main articles, and again with what
 * fetchKnown learned about them.
 * @param {{title: string, html: string}} page from fetchPage
 * @param {function(string, number, number)} onProgress (step label, done, total)
 * @param {AbortSignal} [signal]
 * @returns {Promise<{items: Array<object>, dropped: number}>}
 */
async function collectCandidates(page, onProgress, signal) {
  const links = extractLinks(page.html, page.title);
  console.log('Extracted ' + links.length + ' links from ' + page.title);
  const resolved = await resolveTitles(links.map(function (l) { return l.title; }), function (done, total) {
    onProgress('Resolving titles', done, total);
  }, signal);
  const first = candidatesFromLinks(page.title, links, resolved);
  const known = await fetchKnown(first, onProgress, signal);
  const candidates = candidatesFromLinks(page.title, links, resolved, known);
  const all = candidates.items.length + candidates.dropped;
  console.log('Kept ' + candidates.items.length + ' of ' + all + ' candidates');
  return candidates;
}

/**
 * Turn a candidate into a board entry: an item that stands for its main article names the linked article in `also`
 * and its aliases, and the fields only the entry rules read are dropped.
 * @param {object} item a candidate from candidatesFromLinks, changed in place
 */
function finishEntry(item) {
  if (item.via) {
    item.also = item.via.title;
    const own = normKey(item.title);
    item.aliases = item.aliases.filter(function (a) { return normKey(a) !== own; });
    addAlias(item, item.also);
  }
  delete item.via;
  delete item.pageid;
  delete item.wikibase;
  delete item.categories;
}

/**
 * Build a board: page HTML → links → canonical titles → candidates → pageviews (one request at a time). An item that
 * stands for its main article takes that article's views, unless the linked article has more, when the item goes back
 * to its linked article and that article's views. A `signal` marked with setBackground leaves RATE_RESERVE requests a
 * minute free for other work. The last step reports as 'Pageviews' with `done` and `total` counting entries, which the
 * host's time estimate reads.
 * @param {string} title page to build from
 * @param {{from: string, to: string}} period pageview months, inclusive
 * @param {function(string, number, number)} onProgress (step label, done, total)
 * @param {AbortSignal} [signal]
 * @param {function(string): object|null} [cached] returns a cached board for a canonical title, or null
 * @returns {Promise<{title: string, period: object, items: Array, dropped: number}>} the cached board on a hit; an
 *   item's `reason` is 'section link', 'side section' or 'other performer' when a rule left it unchecked, else null,
 *   and its `also` is the title of the article the list links when the item stands for that article's main article
 */
export async function buildBoard(title, period, onProgress, signal, cached) {
  onProgress('Fetching page', 0, 0);
  const page = await fetchPage(title, signal);
  const hit = cached ? cached(page.title) : null;
  if (hit) return hit;

  const candidates = await collectCandidates(page, onProgress, signal);
  const items = candidates.items;
  for (let i = 0; i < items.length; i++) {
    onProgress('Pageviews', i, items.length);
    try {
      const views = await fetchViews(items[i].title, period, signal);
      const linked = items[i].via ? await fetchViews(items[i].via.title, period, signal) : null;
      // A main article with fewer views than the linked one is not where the interest is.
      if (linked && views.views < linked.views) restoreLinked(items[i]);
      Object.assign(items[i], linked && !items[i].via ? linked : views);
    } catch (err) {
      if (signal && signal.aborted) throw err;
      console.log('Pageviews failed for ' + items[i].title, err);
      items[i].error = true;
      items[i].noData = true;
    }
  }
  onProgress('Pageviews', items.length, items.length);
  items.forEach(finishEntry);
  // Items whose views failed to load start unchecked so a false 0 cannot score.
  items.forEach(function (item) { item.valid = item.item && !item.outlier && !item.disambig && !item.error; });
  return { title: page.title, period: period, items: items, dropped: candidates.dropped };
}

/**
 * Resolve one title and fetch its pageviews, for live rulings during play.
 * @param {string} title
 * @param {{from: string, to: string}} period pageview months, inclusive
 * @param {AbortSignal} [signal]
 * @returns {Promise<object|null>} board entry, or null when it is not an article
 */
export async function lookup(title, period, signal) {
  const resolved = await resolveTitles([title], null, signal);
  const page = resolved.get(title);
  if (!page) return null;
  const entry = newItem(page);
  addAlias(entry, title);
  Object.assign(entry, await fetchViews(page.title, period, signal));
  return entry;
}
