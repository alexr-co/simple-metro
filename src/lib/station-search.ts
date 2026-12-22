/* The station picker's search: by name, by other names people use, and with
   typos. */

import type { Station } from './metro-data';

// Other names for stations, by platform code: airport codes, universities
// and former names. Landmarks near a station don't belong here.
const OTHER_NAMES: Record<string, string> = {
  C10: 'DCA Ronald Reagan Washington National Airport',
  N10: 'IAD Washington Dulles International Airport',
  A07: 'American University',
  A06: 'University of the District of Columbia',
  B05: 'Catholic University of America',
  B35: 'Gallaudet University New York Ave',
  C04: 'George Washington University GW',
  E02: 'Howard University',
  E09: 'University of Maryland UMD',
  K03: 'George Mason University',
  K04: 'Marymount University',
  A12: 'White Flint',
  E01: 'Convention Center',
  E08: "Prince George's Plaza PG Plaza",
  G05: 'Largo Town Center',
  N02: 'Tysons Corner',
};

// Words written more than one way. Either finds the other.
const SAME: string[][] = [
  ['st', 'street'], ['ave', 'avenue'], ['sq', 'square'], ['rd', 'road'], ['blvd', 'boulevard'],
  ['mt', 'mount'], ['ft', 'fort'], ['pl', 'place'], ['ctr', 'center', 'centre'], ['hts', 'heights'],
  ['u', 'university'], ['intl', 'international'], ['sw', 'southwest'], ['md', 'maryland'],
];

const wordsOf = (s: string): string[] => s.toLowerCase()
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/['\u2018\u2019\u02bc.]/g, '')
  .split(/[^a-z0-9]+/).filter(Boolean);

interface Entry { name: string[]; words: string[]; joined: string[] }
function entryFor(s: Station): Entry {
  const name = wordsOf(s.name);
  const other = s.codes.flatMap((c) => wordsOf(OTHER_NAMES[c] ?? ''));
  const words = [...name, ...other];
  return {
    name, words: [...new Set(words.flatMap((w) => [w, ...(SAME.find((g) => g.includes(w)) ?? [])]))],
    joined: [name.join(''), other.join('')],       // "unionstation"
  };
}

/** Edits (a letter added, dropped, changed, or two swapped) to turn `a` into the start of `b`. */
function typos(a: string, b: string): number {
  let before: number[] = [], last = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], before[j - 2] + 1);
    }
    before = last; last = row;
  }
  return Math.min(...last);
}
const allowedTypos = (word: string) => (word.length < 4 ? 0 : word.length < 8 ? 1 : 2);

// How well a station matches; lower is better, null is not at all.
function exactScore(q: string[], e: Entry): number | null {
  if (e.name.join(' ').startsWith(q.join(' '))) return 0;
  if (q.every((t) => e.name.some((w) => w.startsWith(t)))) return 1;
  if (q.every((t) => e.words.some((w) => w.startsWith(t)))) return 2;
  const joined = q.join('');
  if (joined.length >= 3 && e.joined.some((n) => n.includes(joined))) return 3;
  return null;
}
function typoScore(q: string[], e: Entry): number | null {
  let total = 0;
  for (const t of q) {
    const n = Math.min(...e.words.map((w) => typos(t, w)));
    if (n > allowedTypos(t)) return null;
    total += n;
  }
  // Between equals, the one whose name starts most like the search.
  return total + Math.min(99, typos(q.join(' '), e.name.join(' '))) / 100;
}

/** Stations matching a search, best first. Typos are only considered when
    nothing matches as typed, so they never add noise to a good search. */
export function searchStations(query: string, stations: Station[]): Station[] {
  const q = wordsOf(query);
  if (q.length === 0) return query.trim() ? [] : stations;
  const entries = stations.map((s) => ({ s, e: entryFor(s) }));
  for (const score of [exactScore, typoScore]) {
    const hits = entries.map(({ s, e }) => ({ s, n: score(q, e) }))
      .filter((h): h is { s: Station; n: number } => h.n !== null);
    if (hits.length > 0) return hits.sort((a, b) => a.n - b.n).map((h) => h.s);
  }
  return [];
}
