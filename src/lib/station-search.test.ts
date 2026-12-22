import { describe, expect, it } from 'vitest';
import { STATIONS } from './metro-data';
import { searchStations } from './station-search';

const find = (q: string) => searchStations(q, STATIONS).map((s) => s.name);
const DULLES = 'Dulles International Airport', REAGAN = STATIONS.find((s) => s.codes[0] === 'C10')!.name;

describe('searchStations', () => {
  it('lists every station for an empty search', () => {
    expect(searchStations('  ', STATIONS)).toBe(STATIONS);
  });

  it.each([
    ['roslyn', 'Rosslyn'], ['rosslin', 'Rosslyn'], ['ros', 'Rosslyn'], ['betheda', 'Bethesda'],
    ['smithsonain', 'Smithsonian'], ['anacosta', 'Anacostia'], ['farragutt west', 'Farragut West'],
    ['franconia springfeild', 'Franconia–Springfield'], ['lenfant', "L'Enfant Plaza"],
    ["l’enfant", "L'Enfant Plaza"], ['unionstation', 'Union Station'], ['georgia avenue', 'Georgia Ave–Petworth'],
    ['iad', DULLES], ['dullas', DULLES], ['dca', REAGAN], ['national airport', REAGAN],
    ['white flint', 'North Bethesda'], ['umd', 'College Park–U of Md'], ['court', 'Court House'],
  ])('finds "%s"', (q, name) => { expect(find(q)[0]).toBe(name); });

  it.each(['airport', 'airprt'])('finds both airports for "%s"', (q) => {
    expect(find(q).sort()).toEqual([DULLES, REAGAN].sort());
  });

  it('puts the station that starts with the search first', () => {
    expect(find('pentagon')).toEqual(['Pentagon', 'Pentagon City']);
    expect(find('farragut')).toEqual(['Farragut North', 'Farragut West']);
  });

  it('does not guess when nothing is close', () => {
    expect(find('zzzzz')).toEqual([]);
    expect(find('???')).toEqual([]);
  });
});
