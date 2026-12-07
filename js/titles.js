// Display titles: Wikipedia's sentence-case titles in title case wherever the host console or the scoreboard shows one.
// Only the shown text changes, so links, lookups, matching and saved state keep Wikipedia's own title.

const MINOR = new Set(['a', 'an', 'and', 'as', 'at', 'but', 'by', 'da', 'das', 'de', 'del', 'della', 'der', 'des',
  'di', 'dos', 'du', 'for', 'from', 'in', 'into', 'la', 'le', 'nor', 'of', 'on', 'onto', 'or', 'per', 'so', 'the',
  'to', 'upon', 'v.', 'van', 'via', 'von', 'vs.', 'with', 'y', 'yet']);

/**
 * A title in title case. It only ever raises letters, and it leaves alone any word that already has a capital,
 * such as "iPhone" or "Middle-earth".
 * @param {string} title a Wikipedia title
 * @returns {string}
 */
export function titleCase(title) {
  const words = title.split(' ');
  return words.map(function (word, i) {
    if (/\p{Lu}/u.test(i === 0 ? word.slice(1) : word)) return word;
    const opens = i === 0 || word.startsWith('(') || words[i - 1].endsWith(':');
    if (!opens && i < words.length - 1 && MINOR.has(word)) return word;
    return word.split(/([-\u2013])/).map(capitalize).join('');
  }).join(' ');
}

/**
 * The segment with its first letter raised, when a letter comes before any digit.
 * @param {string} segment
 * @returns {string}
 */
function capitalize(segment) {
  return segment.replace(/^([^\p{L}\p{N}]*)(\p{Ll})/u, function (all, lead, letter) {
    return lead + letter.toUpperCase();
  });
}
