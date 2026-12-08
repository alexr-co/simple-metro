import { describe, expect, it } from 'vitest';
import {
  mapId, placeVehicle, stopsBefore, whereText, matchRows, incidentStations, isTerminal,
} from './train-position';
import { LATLON, ROUTES } from './system-map';
import { STATIONS, type Train, type Vehicle } from './metro-data';

const veh = (o: Partial<Vehicle>): Vehicle => ({
  id: 'T', line: 'RD', dir: 0, stop: 'A01', at: false, lat: null, lon: null, cars: 8, dest: null, ...o,
});
const redXY = (code: string) => {
  const p = ROUTES.find((r) => r.line === 'RD')!.path.find((q) => q[2] === code)!;
  return { x: p[0], y: p[1] };
};
const mid = (a: string, b: string, f: number) => ({
  lat: LATLON[a][0] + (LATLON[b][0] - LATLON[a][0]) * f,
  lon: LATLON[a][1] + (LATLON[b][1] - LATLON[a][1]) * f,
});
const train = (o: Partial<Train>): Train => ({
  line: 'RD', dest: 'Glenmont', destCode: 'B11', cars: '8', min: '3', group: '1', loc: 'A01', ...o,
});

describe('mapId', () => {
  it('maps a transfer station\'s second code to its first', () => {
    expect(mapId('C01')).toBe('A01');
    expect(mapId('F03')).toBe('D03');
    expect(mapId('A02')).toBe('A02');
  });
});

describe('placeVehicle', () => {
  it('puts a stopped train on its station', () => {
    const p = placeVehicle(veh({ at: true }))!;
    expect(p).toMatchObject({ ...redXY('A01'), at: 'A01', next: 'A01' });
  });

  it('places a moving train by GPS between its previous and next stations', () => {
    const p = placeVehicle(veh({ ...mid('A02', 'A01', 0.5) }))!;
    const a = redXY('A02'), b = redXY('A01');
    expect(p.at).toBeNull();
    expect(p.x).toBeCloseTo((a.x + b.x) / 2, 0);
    expect(p.y).toBeCloseTo((a.y + b.y) / 2, 0);
    expect(p.angle).toBeCloseTo(45, 0);             // Farragut North → Metro Center runs down-right
  });

  it('uses the midpoint without GPS and keeps trains off station markers', () => {
    const a = redXY('A02'), b = redXY('A01');
    expect(placeVehicle(veh({}))!.x).toBeCloseTo((a.x + b.x) / 2, 0);
    const past = placeVehicle(veh({ ...mid('A02', 'A01', 1.4) }))!;
    expect(past.x).toBeCloseTo(a.x + (b.x - a.x) * 0.85, 0);
  });

  it('points trains in direction 1 the other way', () => {
    expect(placeVehicle(veh({ dir: 1, stop: 'A02' }))!.angle).toBeCloseTo(-135, 0);
  });

  it('follows the Silver line to whichever end the trip goes to', () => {
    expect(placeVehicle(veh({ line: 'SV', stop: 'D10', dest: 'D13' }))).not.toBeNull();
    expect(placeVehicle(veh({ line: 'SV', stop: 'G02', dest: 'G05' }))).not.toBeNull();
  });

  it('handles a transfer station\'s second code', () => {
    expect(placeVehicle(veh({ line: 'YL', stop: 'F03', at: true }))!.at).toBe('D03');
  });

  it('gives up on a stop that isn\'t on the line', () => {
    expect(placeVehicle(veh({ stop: 'K01' }))).toBeNull();
  });
});

describe('stopsBefore / whereText', () => {
  const name = (id: string) => ({ A03: 'Dupont Circle', A02: 'Farragut North' }[id] ?? id);
  const p = placeVehicle(veh({ stop: 'A02' }))!;   // between Dupont Circle and Farragut North

  it('counts the stations in between', () => {
    expect(stopsBefore(p, 'A02')).toBe(0);
    expect(stopsBefore(p, 'A01')).toBe(1);
    expect(stopsBefore(p, 'A03')).toBeNull();      // already passed
    expect(stopsBefore(p, 'K01')).toBeNull();      // not on its route
  });

  it('describes where the train is', () => {
    expect(whereText(p, 'A02', name)).toBe('next stop');
    expect(whereText(p, 'B01', name)).toBe('2 stops away');
    expect(whereText(placeVehicle(veh({ stop: 'A03', at: true }))!, 'A01', name)).toBe('at Dupont Circle');
  });
});

describe('matchRows', () => {
  it('pairs rows with trains heading there, soonest row to nearest train', () => {
    const near = placeVehicle(veh({ id: 'near', stop: 'A01', dest: 'B11' }))!;
    const far = placeVehicle(veh({ id: 'far', stop: 'A03', dest: 'B11' }))!;
    const other = placeVehicle(veh({ id: 'other', dir: 1, stop: 'A02', dest: 'A15' }))!;
    const r2 = train({ min: '2' }), r6 = train({ min: '6' }), r9 = train({ min: '9' });
    const m = matchRows([r6, r2, r9], [far, other, near]);
    expect(m.get(r2)?.v.id).toBe('near');
    expect(m.get(r6)?.v.id).toBe('far');
    expect(m.has(r9)).toBe(false);
  });

  it('doesn\'t pair a train going somewhere else', () => {
    const shortTurn = placeVehicle(veh({ id: 's', stop: 'A01', dest: 'B35' }))!;
    expect(matchRows([train({})], [shortTurn]).size).toBe(0);
  });
});

describe('incidentStations', () => {
  it('finds stations named in an alert on their own lines', () => {
    const ids = incidentStations([{ lines: ['RD'], type: 'Delay',
      text: 'Red Line: Trains single tracking between Dupont Circle & Farragut North due to a track problem.' }], STATIONS);
    expect([...ids].sort()).toEqual(['A02', 'A03']);
  });

  it('reads "Pentagon City" as one station, not Pentagon too', () => {
    const ids = incidentStations([{ lines: ['BL', 'YL'], type: 'Alert',
      text: 'Elevator outage at Pentagon City.' }], STATIONS);
    expect([...ids]).toEqual(['C08']);
  });

  it('ignores stations not on the alert\'s lines', () => {
    expect(incidentStations([{ lines: ['GR'], type: 'Alert', text: 'Delays near Metro Center.' }], STATIONS).size).toBe(0);
  });
});

describe('isTerminal', () => {
  it('knows the ends of the lines', () => {
    expect(isTerminal('A15')).toBe(true);
    expect(isTerminal('E01')).toBe(false);
    expect(isTerminal('A01')).toBe(false);
  });
});
