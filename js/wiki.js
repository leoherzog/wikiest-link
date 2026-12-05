// Browser client for the MediaWiki Action API and the Wikimedia pageviews API:
// category search, page link extraction, title resolution, pageviews, and board building.

const API = 'https://en.wikipedia.org/w/api.php';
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

// Links inside these never become candidates.
const SKIP = '.navbox, .vertical-navbox, .sidebar, .reflist, .references, sup.reference, .hatnote, ' +
  '.shortdescription, .ambox, .metadata, .sistersitebox, .portalbox';
// Candidate links. Parsoid gives self-links an href, which legacy markup omits.
const LINK = 'a[href]:not(.mw-selflink)';
// Regions whose rows and list items are not list entries, though their links are still candidates.
const NOT_ITEMS = '.infobox, .gallery, figure, .thumb';
const END_SECTIONS = ['see also', 'notes', 'references', 'citations', 'sources', 'bibliography',
  'further reading', 'external links'];
const NAME_HEADER = /\b(name|title)s?\b/i;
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
// A kind of item from KINDS stays an item only when at least this share of the list's items are that kind.
const KIND_MIN_SHARE = 0.25;

/** Board rules version; cached boards built under other rules are rebuilt. */
export const RULES = 5;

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

const sent = [];

// Waits until one more request keeps this window under RATE_LIMIT per rolling minute, then records it.
async function throttle(signal) {
  for (;;) {
    const now = Date.now();
    while (sent.length && now - sent[0] >= RATE_WINDOW_MS) sent.shift();
    if (sent.length < RATE_LIMIT) {
      sent.push(now);
      return;
    }
    await sleep(RATE_WINDOW_MS - (now - sent[0]), signal);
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

async function api(params, signal) {
  const query = new URLSearchParams(Object.assign({}, params, { format: 'json', formatversion: '2', origin: '*' }));
  const res = await fetchRetry(API + '?' + query.toString(), {
    headers: { 'Api-User-Agent': USER_AGENT },
    signal: signal
  });
  if (!res.ok) throw new Error('Wikipedia API HTTP ' + res.status);
  const data = await res.json();
  if (data.error) throw new Error(data.error.info || data.error.code);
  return data;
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

// Page title a link in parsed HTML points to, or null for links off en.wikipedia.org/wiki/. Hrefs resolve against
// the /wiki/ base because the parsers differ: '/wiki/X', './X', and absolute URLs all occur.
function titleFromHref(href) {
  let url;
  try {
    url = new URL(href, WIKI_BASE);
  } catch (err) {
    return null;
  }
  // Red links carry ?action=edit&redlink=1, and no plain article link has a query.
  if (url.hostname !== 'en.wikipedia.org' || url.search) return null;
  return urlTitle(url);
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
    const cell = cells.find(function (c) { return links.some(function (a) { return c.contains(a); }); });
    const lead = leadLink(cell, links.filter(function (a) { return cell.contains(a); }));
    if (lead && !groups.has(lead)) groups.set(lead, group);
    links.forEach(function (a) { if (!groups.has(a)) groups.set(a, -1); });
  }

  doc.querySelectorAll('table').forEach(function (table) {
    if (table.closest(SKIP) || table.closest(NOT_ITEMS)) return;
    if (!table.querySelector('th')) return;
    const layout = tableGrid(table);
    const header = headerRows(layout.rows);
    const lastHeader = header.length ? header[header.length - 1] : -1;
    let itemCols = nounColumns(layout.grid, header, nouns);
    if (!itemCols.length) itemCols = nameColumns(layout.grid, header);
    if (!itemCols.length) itemCols = linkColumn(layout, lastHeader + 1, table, roleColumns(layout.grid, header));
    const seenCells = new Set();
    layout.rows.forEach(function (row, r) {
      if (r <= lastHeader || isHeaderRow(row)) return;
      const cells = [];
      let links = [];
      itemCols.forEach(function (c) {
        const cell = layout.grid[r][c];
        if (!cell || seenCells.has(cell)) return;
        seenCells.add(cell);
        cells.push(cell);
        links = links.concat(articleLinks(cell, table));
      });
      addGroup(cells, links);
    });
  });

  doc.querySelectorAll('li').forEach(function (li) {
    if (li.closest(SKIP) || li.closest(NOT_ITEMS)) return;
    const cell = li.closest('td, th');
    if (cell && cell.closest('table').querySelector('th')) return;
    addGroup([li], articleLinks(li, li));
  });

  return groups;
}

/**
 * Article-namespace candidate links from a list page's HTML, in document order.
 * @param {string} html parse.text from the Action API
 * @param {string} title the list page's title, whose head nouns pick table columns
 * @returns {Array<{title: string, alias: string, group: number}>} group is -1 for non-item links
 */
function extractLinks(html, title) {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const cutoff = findCutoff(doc);
  const groups = itemGroups(doc, title);
  const links = [];
  doc.querySelectorAll(LINK).forEach(function (a) {
    if (a.closest(SKIP)) return;
    if (cutoff && (cutoff.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING)) return;
    const href = titleFromHref(a.getAttribute('href'));
    if (!href) return;
    links.push({
      title: href,
      alias: a.textContent.replace(/\s+/g, ' ').trim(),
      group: groups.has(a) ? groups.get(a) : -1
    });
  });
  return links;
}

/**
 * Resolve titles to canonical article titles in batches of 50, following normalization and redirects.
 * @param {Array<string>} titles
 * @param {function(number, number)} [onProgress] called with (batches done, total batches)
 * @param {AbortSignal} [signal]
 * @returns {Promise<Map<string, {title: string, description: string, disambig: boolean, categories: Array<string>}|null>>}
 *   null for missing pages and non-article namespaces; categories exclude hidden maintenance categories
 */
async function resolveTitles(titles, onProgress, signal) {
  const unique = Array.from(new Set(titles));
  const result = new Map();
  const total = Math.ceil(unique.length / BATCH);
  for (let start = 0; start < unique.length; start += BATCH) {
    const batch = unique.slice(start, start + BATCH);
    const normalized = new Map();
    const redirects = new Map();
    const pages = new Map();
    let cont = {};
    while (cont) {
      const data = await api(Object.assign({
        action: 'query',
        titles: batch.join('|'),
        redirects: '1',
        prop: 'description|pageprops|categories',
        ppprop: 'disambiguation',
        clshow: '!hidden',
        cllimit: 'max'
      }, cont), signal);
      const q = data.query || {};
      (q.normalized || []).forEach(function (n) { normalized.set(n.from, n.to); });
      (q.redirects || []).forEach(function (r) { redirects.set(r.from, r.to); });
      (q.pages || []).forEach(function (p) {
        const prev = pages.get(p.title) || { categories: [] };
        pages.set(p.title, Object.assign(prev, p, {
          pageprops: Object.assign({}, prev.pageprops, p.pageprops),
          categories: prev.categories.concat((p.categories || []).map(function (c) { return c.title; }))
        }));
      });
      cont = data.continue || null;
    }
    batch.forEach(function (title) {
      let name = normalized.get(title) || title;
      for (let hops = 0; redirects.has(name) && hops < 5; hops++) name = redirects.get(name);
      const page = pages.get(name);
      if (!page || page.missing || page.invalid || page.ns !== 0) {
        result.set(title, null);
        return;
      }
      result.set(title, {
        title: page.title,
        description: page.description ?? '',
        disambig: Object.hasOwn(page.pageprops, 'disambiguation'),
        categories: page.categories
      });
    });
    if (onProgress) onProgress(start / BATCH + 1, total);
  }
  return result;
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
    offList: false
  };
}

// Words that start a category's qualifier: "Cocktails with beer", "Films directed by …", "Musicals set in …".
const QUALIFIER = /\s(of|in|by|from|with|for|on|about|at|to|based|set|featuring|starring|written|directed|produced|composed|released|published|established|disestablished|named|adapted|made)\s.*$/;

// A category's head noun, so "French desserts", "Cocktails with beer", and "1957 musicals" reduce to their type.
function categoryKey(name) {
  const words = name.replace(/^Category:/, '').toLowerCase().replace(QUALIFIER, '').trim().split(/\s+/);
  return words[words.length - 1];
}

// Clears `item` on entries that cannot be the list's own entries: other lists, the list's own subject, and people,
// countries or US states on a list mostly of something else.
function dropForeignItems(entries, title) {
  const nouns = headNouns(title);
  const subject = titleSubject(title);
  entries.forEach(function (e) {
    const name = e.title.toLowerCase().replace(/\s*\(.*\)$/, '');
    if (/^Lists? of /.test(e.title) || sameNoun(subject, name) ||
      nouns.some(function (noun) { return sameNoun(noun, name); })) e.item = false;
  });
  const seeds = entries.filter(function (e) { return e.item && !e.disambig; });
  if (seeds.length < PROFILE_MIN_ITEMS) return;
  KINDS.forEach(function (kind) {
    function isKind(e) { return e.categories.some(function (c) { return kind.test(c); }); }
    if (seeds.filter(isKind).length / seeds.length >= KIND_MIN_SHARE) return;
    entries.forEach(function (e) { if (e.item && isKind(e)) e.item = false; });
  });
}

/**
 * Keep the links that resemble the list's own items. A link's typicality sums, over its category heads, the share
 * of items carrying each head, and is compared with the median item's. Items far below it start unchecked as
 * outliers; other links below half of it are dropped.
 * @param {Array<object>} entries board entries with `item` flags and `categoryKeys`
 * @returns {Array<object>} entries to keep; all of them when the list is too small or its items share nothing
 */
function fitToItems(entries) {
  const seeds = entries.filter(function (e) { return e.item && !e.disambig; });
  if (seeds.length < PROFILE_MIN_ITEMS) return entries;
  const counts = new Map();
  seeds.forEach(function (e) {
    e.categoryKeys.forEach(function (key) { counts.set(key, (counts.get(key) ?? 0) + 1); });
  });
  function typicality(e) {
    return e.categoryKeys.reduce(function (sum, key) {
      const n = counts.get(key) ?? 0;
      return n >= 2 ? sum + n / seeds.length : sum;
    }, 0);
  }
  const scores = seeds.map(typicality).sort(function (a, b) { return a - b; });
  const median = scores[Math.floor(scores.length / 2)];
  if (!median) return entries;
  return entries.filter(function (e) {
    const ratio = typicality(e) / median;
    if (e.item) {
      e.outlier = ratio < OUTLIER_SCORE;
      return true;
    }
    return ratio >= EXTRA_SCORE;
  });
}

/**
 * Board candidates from a list page's links and their resolutions: deduped, flagged as items, and fitted to the list.
 * @param {string} title the list page's canonical title
 * @param {Array<{title: string, alias: string, group: number}>} links from extractLinks
 * @param {Map<string, object|null>} resolved from resolveTitles
 * @returns {{items: Array<object>, dropped: number}}
 */
function candidatesFromLinks(title, links, resolved) {
  const byTitle = new Map();
  const claimedGroups = new Set();
  links.forEach(function (link) {
    const target = resolved.get(link.title);
    if (!target || target.title === title) return;
    let entry = byTitle.get(target.title);
    if (!entry) {
      entry = newItem(target);
      entry.categories = target.categories;
      entry.categoryKeys = Array.from(new Set(target.categories.map(categoryKey)));
      byTitle.set(target.title, entry);
    }
    addAlias(entry, link.title);
    addAlias(entry, link.alias);
    if (link.group !== -1 && !claimedGroups.has(link.group)) {
      claimedGroups.add(link.group);
      entry.item = true;
    }
  });

  const all = Array.from(byTitle.values());
  dropForeignItems(all, title);
  const items = fitToItems(all);
  all.forEach(function (e) {
    delete e.categories;
    delete e.categoryKeys;
  });
  return { items: items, dropped: all.length - items.length };
}

/**
 * Board candidates before pageviews, for a fetched list page.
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
  const candidates = candidatesFromLinks(page.title, links, resolved);
  const all = candidates.items.length + candidates.dropped;
  console.log('Kept ' + candidates.items.length + ' of ' + all + ' candidates');
  return candidates;
}

/**
 * Build a board: page HTML → links → canonical titles → pageviews (one request at a time).
 * @param {string} title page to build from
 * @param {{from: string, to: string}} period pageview months, inclusive
 * @param {function(string, number, number)} onProgress (step label, done, total)
 * @param {AbortSignal} [signal]
 * @param {function(string): object|null} [cached] returns a cached board for a canonical title, or null
 * @returns {Promise<{title: string, period: object, items: Array, dropped: number}>} the cached board on a hit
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
      Object.assign(items[i], await fetchViews(items[i].title, period, signal));
    } catch (err) {
      if (signal && signal.aborted) throw err;
      console.log('Pageviews failed for ' + items[i].title, err);
      items[i].error = true;
      items[i].noData = true;
    }
  }
  onProgress('Pageviews', items.length, items.length);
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
