import { describe, expect, it } from 'vitest';
import { STATIONS } from './metro-data';
import { LANDMARKS, MAX_WALK_MIN, stationsNear } from './landmarks';
import { search } from './station-search';

const find = (q: string) => search(q, STATIONS).stations.map((s) => s.name);
const DULLES = 'Dulles International Airport', REAGAN = STATIONS.find((s) => s.codes[0] === 'C10')!.name;

describe('station search', () => {
  it('lists every station for an empty search', () => {
    expect(search('  ', STATIONS)).toEqual({ stations: STATIONS, places: [], placesFirst: false });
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

describe('landmark search', () => {
  const places = (q: string) => search(q, STATIONS).places.map((p) => p.name);
  const walks = (q: string) => stationsNear(search(q, STATIONS).places[0], STATIONS);

  it.each([
    ['white house', 'White House'], ['whitehouse', 'White House'], ['whte house', 'White House'],
    ['lincoln mem', 'Lincoln Memorial'], ['air and space', 'Air and Space Museum'],
    ['fords theater', "Ford's Theatre"], ['nats', 'Nationals Park'], ['mlk', 'Martin Luther King Jr. Memorial'],
  ])('finds "%s"', (q, name) => { expect(places(q)).toContain(name); });

  it('gives up to three stations within a 10-minute walk, nearest first', () => {
    const w = walks('white house');
    expect(w.map((x) => x.station.name).sort()).toEqual(['Farragut West', 'McPherson Square']);
    for (const p of LANDMARKS) {
      const near = stationsNear(p, STATIONS);
      expect(near.length).toBeGreaterThan(0);
      expect(near.length).toBeLessThanOrEqual(3);
      expect(near.map((x) => x.min)).toEqual(near.map((x) => x.min).sort((a, b) => a - b));
      if (near.length > 1) expect(near[near.length - 1].min).toBeLessThanOrEqual(MAX_WALK_MIN);
    }
  });

  it('gives just the closest station when none is that near', () => {
    const w = walks('lincoln memorial');
    expect(w.map((x) => x.station.name)).toEqual(['Foggy Bottom–GWU']);
    expect(w[0].min).toBeGreaterThan(MAX_WALK_MIN);
  });

  it('puts whichever matches better first', () => {
    expect(search('white house', STATIONS).placesFirst).toBe(true);
    expect(search('pentagon', STATIONS).placesFirst).toBe(false);
    expect(search('capitol', STATIONS).placesFirst).toBe(false);
  });

  it('does not match across the middle of words', () => {
    expect(places('nationals')).toEqual(['Nationals Park']);   // not InterNATIONAL Spy Museum
    expect(search('ville', STATIONS).stations.map((s) => s.name)).toContain('Rockville');
  });

  it('leaves places out of one- and two-letter searches', () => {
    expect(places('na')).toEqual([]);
  });
});
