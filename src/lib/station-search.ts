/* The station picker's search: by name, by other names people use, and with
   typos. It finds landmarks too (landmarks.ts). */

import type { Station } from './metro-data';
import { LANDMARKS, type Landmark } from './landmarks';

// Other names for stations, by platform code: airport codes, universities
// // and former names. Landmarks near a station go in landmarks.ts.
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

interface Entry { name: string[]; words: string[]; runs: string[] }
function entryFor(called: string, otherwise: string): Entry {
  const name = wordsOf(called), other = wordsOf(otherwise);
  return {
    name, words: [...new Set([...name, ...other].flatMap((w) => [w, ...(SAME.find((g) => g.includes(w)) ?? [])]))],
    // The name run together from each word on, for "unionstation".
    runs: [name, other].flatMap((ws) => ws.map((_, i) => ws.slice(i).join(''))),
  };
}
const stationEntry = (s: Station) => entryFor(s.name, s.codes.map((c) => OTHER_NAMES[c] ?? '').join(' '));
const PLACES = LANDMARKS.map((item) => ({ item, e: entryFor(item.name, item.other) }));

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
function wordScore(q: string[], e: Entry): number | null {
  if (e.name.join(' ').startsWith(q.join(' '))) return 0;
  if (q.every((t) => e.name.some((w) => w.startsWith(t)))) return 1;
  if (q.every((t) => e.words.some((w) => w.startsWith(t)))) return 2;
  return null;
}
// Spaces left out ("unionstation"), or the middle of a word ("ville").
function looseScore(q: string[], e: Entry): number | null {
  const joined = q.join('');
  if (joined.length >= 3 && e.runs.some((r) => r.startsWith(joined))) return 0;
  if (joined.length >= 3 && e.words.some((w) => w.includes(joined))) return 1;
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

interface Hit<T> { item: T; n: number }
function rank<T>(entries: { item: T; e: Entry }[], score: (e: Entry) => number | null): Hit<T>[] {
  return entries.map(({ item, e }) => ({ item, n: score(e) }))
    .filter((h): h is Hit<T> => h.n !== null).sort((a, b) => a.n - b.n);
}

const MIN_PLACE_CHARS = 3;     // a letter or two would match too many places
const MAX_PLACES = 5;

export interface Results {
  stations: Station[];
  places: Landmark[];
  placesFirst: boolean;        // a place matches better than any station
}

/** Stations and landmarks matching a search, best first. Looser
    matches, then typos, are only considered when nothing matches as typed,
    so they never add noise to a good search. */
export function search(query: string, stations: Station[]): Results {
  const q = wordsOf(query);
  if (q.length === 0) return { stations: query.trim() ? [] : stations, places: [], placesFirst: false };
  const entries = stations.map((item) => ({ item, e: stationEntry(item) }));
  for (const score of [wordScore, looseScore, typoScore]) {
    const st = rank(entries, (e) => score(q, e));
    const pl = q.join('').length < MIN_PLACE_CHARS ? [] : rank(PLACES, (e) => score(q, e)).slice(0, MAX_PLACES);
    if (st.length + pl.length > 0) {
      return {
        stations: st.map((h) => h.item), places: pl.map((h) => h.item),
        placesFirst: pl.length > 0 && (st.length === 0 || pl[0].n < st[0].n),
      };
    }
  }
  return { stations: [], places: [], placesFirst: false };
}
