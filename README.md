# The Wikiest Link

A host console and pop-out scoreboard for a Wikipedia pageviews game. Each round's category is an English Wikipedia page. Players name things that fit it, and each answer scores by its share of pageviews over the last twelve months. It is a static site with no build step and no backend.

## Running locally

Serve the folder over HTTP, because browsers refuse to load ES modules from `file://`.

```sh
uv run python -m http.server 8000
# or: python3 -m http.server 8000
```

Open http://localhost:8000/ for the host console. "Start game" opens the scoreboard in a popup named `wikiest-link-scoreboard`, which is the window to screen-share. If the browser blocks the popup, use the "Open scoreboard" button in the header.

## Deploying

Publish the repository root on any static host. On GitHub Pages, deploy from your branch's `/ (root)` folder. On Cloudflare Pages, use no framework preset, no build command, and `/` as the output directory, or run `npx wrangler pages deploy . --project-name wikiest-link`.

Cloudflare Pages applies the Content Security Policy in `_headers`. GitHub Pages and local servers ignore the file, so a violation shows up only once deployed: the policy blocks inline scripts, and any new origin must be added to it. It allows inline styles for the `<style>` element Font Awesome injects and for Wikipedia's HTML, which the parsed copy checks against the page's policy. It allows `data:` images because femto draws its checkboxes and select chevrons that way.

Link previews and search engines need absolute URLs, so the host page's canonical link, Open Graph tags and structured data, along with `robots.txt` and `sitemap.xml`, name `https://wikiestlink.spitball.show/`. Change all of them if the site moves. The structured data's `numberOfPlayers` repeats `MAX_PLAYERS` in `js/host.js`, so change them together. The scoreboard carries `noindex`, since it shows nothing without the host's game.

Cloudflare Pages serves `404.html` with a 404 status at any unknown path. Without it, Pages would answer every path with the host page and a 200. The page can appear at any depth, so its local URLs start with `/`, and it carries `noindex` too.

## How a game runs

1. Press "Begin game" on the splash screen, then "Start new game" on the welcome page, which explains the game to first-time visitors and search engines. Add up to six players, reorder them, and press "Start game".
2. Search for a category page or paste its URL in the category box, and Enter or a picked suggestion builds its board for this round. Finished boards are cached per title and twelve-month period, so rebuilding one is instant.
3. Review the board, pick Market Share or Niche Market, mark the final round, and press "Start round". It stays disabled until a checked item has pageviews.
4. Type what each player says. Enter takes the top board match, and "Search Wikipedia" looks up anything off the board for you to rule on; Enter does the same when nothing on the board matches. "Miss" records 0, "Undo last" reverses the latest pick, and a status line under the answer box reads back the last pick and who is up. Click a player's name to give them the next answer out of turn.
5. End the round, optionally show the reveal on the scoreboard, and move on. "End game" shows final standings.

The category box shares one panel with the lineup on the setup, play and round-over screens. On the setup screen the lineup's first row is this round's category, with its build's progress, and Up next follows, each row naming the round it is for. Once this round has a category, Enter or a picked suggestion adds the next one to the end of Up next, which holds three, and Shift+Enter or "Play this round" plays it this round instead. "Play now" on a row swaps it into this round, and the category it replaces leads Up next with its board but without your review edits, so the same button swaps them back. Rows move up and down, and Remove on the first row brings up the next queued category. Boards build one at a time in lineup order, this round's first, and a background build always finishes before the next one starts. During play the panel folds to one line naming the next round's category and its progress; open it to add one, and Enter puts you back in the answer box. "Next round" opens the first queued board for review, or shows the rest of its build when it has not finished, and the category leaves the lineup when its round starts. A category typed for this round that fails to build leaves the lineup, and its text returns to the box; a queued one that fails is skipped until you retry or remove it. Nothing in the lineup reaches the scoreboard.

Settings sets the picks each player makes per round and the turn order, both applying from the next round. "New game" clears rounds and scores and returns to the lobby, keeping the players and settings. "New game" and "End game" also empty the lineup. The wordmark in the header returns to the splash screen, whose button then returns to the game without changing it or the scoreboard. The theme button in the header cycles the host console through auto, light and dark, where auto follows the system setting. The scoreboard always uses femto's dark theme.

The scoreboard never shows the board or would-be points, and unpicked answers appear only in the reveal. A player's pick rows shrink to fit their card, and past a minimum size the oldest clip so the newest stay visible.

Both windows show Wikipedia's titles in title case, as in List of States and Territories of the United States, and leave any word that already has a capital alone. Builds, lookups, matching and the saved game use Wikipedia's own title, and descriptions and a miss's typed answer appear as written.

## Which links make the board

Each list item and each table row's item column supplies at most one entry: its first link to an article, when that link starts its line and ends the entry or meets a separator such as a dash, comma or parenthesis. Plain trailing words are allowed when the entry holds no other link, but "Cream of potato" never counts as Potato. A link may also follow a local name of up to three words and "or", as in "Doctor bird or Red-billed streamertail". The item column is the one headed with the list's own noun, such as Film on a list of films, then the one headed Name or Title, or else the column holding most rows' first link, passing over columns headed with a role such as Artist, Country or Director. A Name or Title column takes over from the noun column when it supplies at least three entries and at least twice as many, as on a list of Windows versions whose Version column holds numbers. Only tables with a header cell supply entries, and lists and tables inside infoboxes, galleries, and figures supply none. These rules work the same on any list page.

Some links never reach the board. Everything after the first end-matter heading, such as See also, References, or External links, is skipped, as are links in navboxes, sidebars, hatnotes, reference lists, and maintenance or portal boxes. Red links, links back to the page, and links outside the article namespace are skipped too.

Other lists never count as entries, and neither does the article on the list's own subject, such as Biscuit on a list of biscuits and cookies. People, countries and US states count only on lists where at least a quarter of the entries are the same kind.

Two kinds of entry link start unchecked instead, each with a note on the board saying why. One points into a section of another article under another name, such as "King Dedede" to a section of Kirby (series). It still counts when the link's words and the article's title hold one another, as "Mario Kart 8 Deluxe" and Mario Kart 8 do. The other sits under a heading for things beside the list: one with a word such as Proposed, Planned, Cancelled, Unreleased, Unlicensed, Finalists, Nominees, Awards or Terminology, or one that starts with Related or Similar.

The app then compares every remaining link's Wikipedia categories with the categories the page's own entries share. Entries that look out of place, such as a country in a list of physicists, start unchecked, as do disambiguation pages and entries whose pageviews failed to load. An article filed only under the category named after it, as Roller coaster is under Category:Roller coasters, is compared again with that category's parent categories added, and stays checked when they fit. Related links stay as unchecked extras. Unrelated links, such as actors on a list of musicals, are left off the board, and live lookup still finds them during play. Filtering needs at least five entries that are not disambiguation pages, and is skipped when those entries share no categories.

On a list of one performer's work, an entry by someone else is a cover or a guest spot, and starts unchecked as another performer's work. The app reads each entry's performers from Wikidata. The rule applies when at least 30% of the entries have performers and one performer is on at least half of those, and it spares any performer on at least 5% of them, so Prince and The Revolution stay on a list of Prince songs.

A list often links a narrow article where players name a broader one, such as Diamond (gemstone) for Diamond. An entry stands for that main article when its title without its parenthetical, or its link's text, names it, the entry is filed under the category named after it, and it has at least as many pageviews as the article the list links. The entry then shows the main article's title and views, with a note naming the linked article, and typing either title finds it. The main article must resemble the list's entries and share a category with at least two of them, and at least 2% of them, and no two entries may name the same one. A species never moves to its genus or family, by its Wikidata parent taxon, and neither does an entry whose title already names the list's kind, such as Meatball sandwich on a list of sandwiches, or one with a year in its parenthetical, such as Dumbo (2019 film).

The same rules build the daily boards of [Family Viewed](https://familyviewed.wiki/), and the `RULE-CHANGES.md` in its repository records the evidence behind each one.

## Scoring

Share is an answer's pageviews over the twelve full calendar months before the board was built, divided by those of the most-viewed valid board item. That item is locked when the round starts. Market Share scores `min(100, round(100 × share))` and Niche Market scores `max(0, 100 − round(100 × share))`. Misses, answers that don't fit, and repeats score 0 in both. Equal totals are split by score in the last round marked final, or in the last round played when none is.

Snake order reverses direction each pass and linear order repeats it, and both start one seat later each round. With four players and two picks each, snake runs 1-2-3-4-4-3-2-1 and linear runs 1-2-3-4-1-2-3-4, and round 2 starts with player 2. Catch-up order snakes from the lowest running total upward, with ties in seating order, so its first round matches snake.

## Data and state

All data comes from the browser: the MediaWiki Action API on en.wikipedia.org and www.wikidata.org, and the Wikimedia pageviews API on wikimedia.org. Requests to the Action APIs carry an `Api-User-Agent` header identifying the app. Requests to wikimedia.org omit it, because that host answers CORS preflight requests with HTTP 405 and a custom header would trigger one.

Every request from the host shares a budget of 180 per rolling minute, below Wikimedia's limit of 200 for unauthenticated browsers. A build spends one request per article on pageviews, and two for an entry that stands for its main article. The rest are few: one fetches the page, and a request or two per 50 titles resolves its links, reads the entries' Wikidata claims, resolves the main articles they may name, and reads the parent categories of out-of-place entries. Category searches draw on the same budget. Boards queued in Up next stop at 150 requests a minute, which leaves 30 free so searches and live lookups never wait behind them; this round's board uses all 180. When Wikidata cannot be reached, the board builds without the performer and main article rules. Builds that fit in about 180 requests finish in seconds; larger ones slow to three requests a second, so queue them in Up next or build them before recording.

Game state lives in `localStorage` under `wikiest-link:v1`, and host UI state under `wikiest-link:v1:ui` so that typing never wakes the scoreboard. Each cached board has its own key, `wikiest-link:board:r<rules>:<from>..<to>:<title>`, so bump `RULES` in `js/wiki.js` whenever the board rules change. At startup the host deletes boards from other periods or rules and game and UI keys from older versions, but keeps newer ones so a stale tab cannot wipe a newer deploy's game. When storage fills, cached boards go first. The lineup is part of the host UI state and holds titles and periods only; its boards are ordinary cache entries. A queued board that a full store dropped builds again when its round comes. The host's theme choice lives under `wikiest-link:theme`, which cleanup leaves alone. The times of the host tab's requests in the last minute live in `sessionStorage` under `wikiest-link:sent`, so a refresh carries on with the same request budget instead of starting a new one. Cleanup reads `localStorage` only, so it leaves that key alone too.

The host console is the only writer. The scoreboard re-renders on `storage` events, which browsers fire only in other windows. Refreshing either window restores the game, and the host restarts an interrupted build, lookup or Up next board from its first request. Keep one host window open: a second would build the queue again on its own request budget. A refresh keeps the budget, so a board restarted in the middle of a large build can read "Fetching page" for up to a minute, until the requests sent before the refresh leave the rolling minute.

## Files

| File | Role |
| --- | --- |
| `index.html`, `js/host.js` | Host console |
| `js/theme.js` | Theme button for the host console and 404 page; a blocking script in `<head>` so the saved theme applies before first paint |
| `scoreboard.html`, `js/scoreboard.js` | Screen-shared scoreboard |
| `js/store.js` | State, persistence, board cache, cross-window sync |
| `js/wiki.js` | Wikipedia and pageviews client, board building |
| `js/scoring.js` | Round scoring, turn order, standings |
| `js/titles.js` | Title case for the Wikipedia titles both pages show |
| `js/dom.js` | Element lookup, number formatting, icons, and round type copy shared by both pages |
| `css/app.css` | Scoreboard stage, type scaling, fonts and mark colors; the host's few rules sit in `index.html` |
| `favicon.svg` | Tab icon: Font Awesome's `link` in femto's orange-550, or orange-350 in dark mode, as literal hex because an SVG image cannot read CSS variables |
| `apple-touch-icon.png` | Home screen icon: the favicon's link on femto's dark background, opaque because iOS fills transparency with black |
| `og-image.png` | 1200×630 link preview card in the scoreboard's dark style |
| `404.html` | Not-found page Cloudflare Pages serves for unknown paths |
| `robots.txt`, `sitemap.xml` | Crawler rules and the one-page sitemap |
| `_headers` | Content Security Policy for Cloudflare Pages |

All three pages load femto 3.0.0-beta.2, `dist/femto.min.css` followed by its orange theme `css/themes/orange.css`, from jsDelivr with Subresource Integrity hashes, so a version change means updating `integrity` on both links in each. They load the Acme and Permanent Marker fonts from Fontsource on jsDelivr the same way, hashing each package's `index.css`, because jsDelivr minifies `.min.css` files on request and their hashes can change. Headings and the scoreboard's labels, names and scores use Acme, and the host's wordmark and the scoreboard's title use Permanent Marker. The scoreboard also loads femto's color palette, `femto.colors.min.css`, pinned to `3.0.0-beta.2` with no integrity hash, and takes its amber and violet mark colors from it. They also load Font Awesome Free 7 from jsDelivr. Icons are `<span class="fa-solid fa-…">` elements, built in scripts with `icon()` from `js/dom.js`, and Font Awesome's script swaps each for an inline SVG, including spans added later.

## License

The MIT License (MIT)

Copyright © 2026 Leo Herzog

Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## About Me

<a href="https://herzog.tech/" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/link-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/link.svg.png">
    <img src="https://herzog.tech/signature/link.svg.png" width="32px">
  </picture>
</a>
<a href="https://mastodon.social/@herzog" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/mastodon-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/mastodon.svg.png">
    <img src="https://herzog.tech/signature/mastodon.svg.png" width="32px">
  </picture>
</a>
<a href="https://github.com/leoherzog" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/github-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/github.svg.png">
    <img src="https://herzog.tech/signature/github.svg.png" width="32px">
  </picture>
</a>
<a href="https://keybase.io/leoherzog" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/keybase-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/keybase.svg.png">
    <img src="https://herzog.tech/signature/keybase.svg.png" width="32px">
  </picture>
</a>
<a href="https://www.linkedin.com/in/leoherzog" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/linkedin-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/linkedin.svg.png">
    <img src="https://herzog.tech/signature/linkedin.svg.png" width="32px">
  </picture>
</a>
<a href="https://hope.edu/directory/people/herzog-leo/" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/anchor-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/anchor.svg.png">
    <img src="https://herzog.tech/signature/anchor.svg.png" width="32px">
  </picture>
</a>
<br />
<a href="https://herzog.tech/$" target="_blank">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://herzog.tech/signature/mug-tea-saucer-solid-light.svg.png">
    <source media="(prefers-color-scheme: light)" srcset="https://herzog.tech/signature/mug-tea-saucer-solid.svg.png">
    <img src="https://herzog.tech/signature/mug-tea-saucer-solid.svg.png" alt="Buy Me A Tea" width="32px">
  </picture>
  Found this helpful? Buy me a tea!
</a>
