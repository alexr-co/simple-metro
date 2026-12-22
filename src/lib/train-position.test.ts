import { describe, expect, it } from 'vitest';
import {
  mapId, placeVehicle, stopsBefore, whereText, matchRows, incidentStations, isTerminal, trackAhead, withMapLines, jumped, STATION_XY,
} from './train-position';
import { LATLON, PROJ, ROUTES } from './system-map';
import { offsetPath } from './map-geometry';
import { STATIONS, type Station, type Train, type Vehicle } from './metro-data';

const veh = (o: Partial<Vehicle>): Vehicle => ({
  id: 'T', line: 'RD', dir: 0, stop: 'A01', at: false, lat: null, lon: null, cars: 8, dest: null, ...o,
});
const redXY = (code: string) => {
  const p = ROUTES.find((r) => r.line === 'RD')!.path.find((q) => q[2] === code)!;
  return { x: p[0], y: p[1] };
};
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

describe('withMapLines', () => {
  const lines = (name: string, codes: string[], l: Station['lines']) => withMapLines([{ name, codes, lines: l }])[0].lines;
  it('adds lines WMATA leaves out, after the ones it lists', () => {
    expect(lines('Greenbelt', ['E10'], ['GR'])).toEqual(['GR', 'YL']);
    expect(lines('New Carrollton', ['D13'], ['OR'])).toEqual(['OR', 'SV']);
  });
  it('leaves complete stations alone', () => {
    expect(lines('Metro Center', ['A01', 'C01'], ['RD', 'BL', 'OR', 'SV'])).toEqual(['RD', 'BL', 'OR', 'SV']);
    expect(lines('Branch Ave', ['F11'], ['GR'])).toEqual(['GR']);
  });
});

describe('placeVehicle', () => {
  it('puts a stopped train on its station', () => {
    const p = placeVehicle(veh({ at: true }))!;
    expect(p).toMatchObject({ at: 'A01', next: 'A01' });
    expect(p.x).toBeCloseTo(redXY('A01').x, 6);
    expect(p.y).toBeCloseTo(redXY('A01').y, 6);
  });

  it('places a moving train by GPS on the track between its previous and next stations', () => {
    // A point on the drawn track between Farragut North and Metro Center, as a GPS fix.
    const path = ROUTES.find((r) => r.line === 'RD')!.path;
    const i = path.findIndex((q) => q[2] === 'A02');
    const [x, y] = path[i + 2];
    expect(path[i + 2][2]).toBeNull();
    const lon = PROJ.lon0 + (x / (PROJ.r * PROJ.scale)) * 180 / Math.PI;
    const m0 = Math.log(Math.tan(Math.PI / 4 + (PROJ.lat0 * Math.PI) / 360));
    const lat = (2 * Math.atan(Math.exp(m0 - y / (PROJ.r * PROJ.scale))) - Math.PI / 2) * 180 / Math.PI;
    const p = placeVehicle(veh({ lat, lon }))!;
    expect(p.at).toBeNull();
    expect(Math.hypot(p.x - x, p.y - y)).toBeLessThan(1);
  });

  it('uses the midpoint without GPS and keeps trains off station markers', () => {
    const p = placeVehicle(veh({}))!;
    const s0 = p.route.at.get('A02')!, s1 = p.route.at.get('A01')!;
    expect(p.s).toBeCloseTo((s0 + s1) / 2, 3);
    const past = placeVehicle(veh({ lat: LATLON.B01[0], lon: LATLON.B01[1] }))!;   // a fix beyond Metro Center
    expect(past.s).toBeCloseTo(s0 + (s1 - s0) * 0.85, 3);
  });

  it('points trains in direction 1 the other way', () => {
    const a = placeVehicle(veh({ stop: 'A01' }))!.angle;      // Farragut North → Metro Center
    const b = placeVehicle(veh({ dir: 1, stop: 'A02' }))!.angle;   // Metro Center → Farragut North
    expect(Math.abs(((a - b + 540) % 360) - 180)).toBeGreaterThan(179);
  });

  it('puts every train on its own line, in both directions, at and between stations', () => {
    const d = 6;                                     // line spacing, map units
    const off: string[] = [];
    for (const r of ROUTES) for (const dir of [0, 1] as const) for (const at of [true, false]) for (const stop of r.stations) {
      const ends = [r.stations[r.stations.length - 1], r.stations[0]];
      const p = placeVehicle(veh({ line: r.line, dir, stop, at, dest: ends[dir] }))!;
      const x = p.x + p.side[0] * d, y = p.y + p.side[1] * d;
      const line = offsetPath(r, d);
      let min = Infinity;
      for (let i = 1; i < line.length; i++) {
        const [[ax, ay], [bx, by]] = [line[i - 1], line[i]], dx = bx - ax, dy = by - ay;
        const t = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx * dx + dy * dy || 1e-9)));
        min = Math.min(min, Math.hypot(x - ax - t * dx, y - ay - t * dy));
      }
      if (min > 1) off.push(`${r.line} ${dir} ${at ? 'at' : 'before'} ${stop}: ${min.toFixed(1)}`);
    }
    expect(off).toEqual([]);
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

describe('jumped', () => {
  const at = (id: string, stop: string) => placeVehicle(veh({ id, stop, at: true }))!;
  it('picks out trains that moved too far to have driven there', () => {
    // Metro Center to Gallery Place is a real move; Shady Grove is not.
    expect(jumped([at('a', 'A01'), at('b', 'A01')], [at('a', 'B01'), at('b', 'A15'), at('new', 'A15')])).toEqual(['b']);
  });
});

describe('trackAhead', () => {
  const ends = (o: Partial<Vehicle>) => {
    const t = trackAhead(placeVehicle(veh({ at: true, ...o }))!)!;
    return [t.path[0], t.path[t.path.length - 1]].map(([x, y]) => ({ x, y }));
  };
  const near = (p: { x: number; y: number }, id: string) => {
    expect(p.x).toBeCloseTo(STATION_XY.get(id)!.x, 0);
    expect(p.y).toBeCloseTo(STATION_XY.get(id)!.y, 0);
  };

  it('runs from the train to the end of the line', () => {
    const [a, b] = ends({ line: 'SV', dir: 0, stop: 'C05', dest: 'G05' });
    near(a, 'C05'); near(b, 'G05');
  });

  it('stops at the last stop of a train that turns back early', () => {
    const [a, b] = ends({ line: 'SV', dir: 0, stop: 'C05', dest: 'D02' });
    near(a, 'C05'); near(b, 'D02');
  });

  it('works in the other direction', () => {
    const [a, b] = ends({ line: 'BL', dir: 1, stop: 'C01', dest: 'C09' });
    near(a, 'C09'); near(b, 'A01');
  });

  it('is nothing once the train is at its last stop', () => {
    expect(trackAhead(placeVehicle(veh({ line: 'SV', at: true, stop: 'D02', dest: 'D02' }))!)).toBeNull();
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

  it('includes the stations along a stretch with a problem', () => {
    const ids = incidentStations([{ lines: ['BL', 'OR', 'SV'], type: 'Alert',
      text: 'Orange and Silver Line trains are single tracking between McPherson Square & Smithsonian due to major construction.' }], STATIONS);
    expect([...ids].sort()).toEqual(['A01', 'C02', 'D01', 'D02']);
  });

  it.each([
    ['built-in', STATIONS],
    ['live', STATIONS.map((s) => ({ ...s, name: s.name.replace(/–/g, '-') }))],
  ])('reads spelled-out station names (%s list)', (_, stations) => {
    const ids = incidentStations([{ lines: ['GR', 'YL'], type: 'Alert',
      text: 'Green Line trains are single tracking between Georgia Avenue & U Street due to major construction.' }], stations);
    expect([...ids].sort()).toEqual(['E03', 'E04', 'E05']);
  });

  it('marks only the ends of a service pattern, even next to a problem', () => {
    const ids = incidentStations([{ lines: ['SV'], type: 'Alert',
      text: 'No Blue Line service today. Between 3 pm and 4:30 pm, some Silver Line trains will operate between Ashburn and Foggy Bottom only due to Winter Construction.' }], STATIONS);
    expect([...ids].sort()).toEqual(['C04', 'N12']);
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
