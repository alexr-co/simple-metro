import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { flushSync } from 'react-dom';
import { applyShellTheme, THEME_KEY } from './lib/shell-theme';
import {
  LINES, STATIONS as FALLBACK_STATIONS,
  type LineCode, type Station, type Train, type Incident,
  type Weekday, type StationTimes, type SchedTrain, type ElevatorOutage, type Vehicle,
} from './lib/metro-data';
import * as api from './lib/metro-api';
import { parseStationSlug, stationFromSlug, stationPath } from './lib/urls';
import { search } from './lib/station-search';
import { MAX_WALK_MIN, stationsNear } from './lib/landmarks';
import { useNowSecond } from './lib/now';
import {
  withMapLines, placeVehicle, jumped, matchRows, whereText, incidentStations, isTerminal, mapId, type Placed,
} from './lib/train-position';
import SystemMap, { type MapTrain } from './SystemMap';

// Board polling. The proxy's snapshot is good for ~5s, and each response says
// when it goes stale (nextInMs). The first request after that makes the proxy
// fetch a fresh one, so polling POLL_MARGIN_MS later gets new data at one
// request per snapshot.
const POLL_MARGIN_MS = 1_000;   // slack for jitter in how long a refresh takes
const POLL_MIN_MS = 1_000;
const POLL_MAX_MS = 15_000;
const RETRY_MAX_MS = 30_000;    // failures back off 2s, 4s, 8s… up to this
// Background tabs keep a slow poll so the board isn't stale (and flashing
// "unable to load") when you come back; returning refetches immediately.
const HIDDEN_POLL_MS = 60_000;
// How old the last successful fetch may get before we stop trusting the board
// and show an "unable to load" state instead of stale arrivals.
const STALE_MS = 120_000;
// On a station switch, the old board stays up (dimmed) this long at most while
// the new one loads; after that the board shows "Loading arrivals…".
const SWITCH_HOLD_MS = 1_500;
// Trains glide from one snapshot's positions to the next. After a longer gap
// than this (the tab was in the background, say) the old positions mean
// nothing, so trains fade in at the new ones instead.
const GLIDE_MAX_GAP_MS = 20_000;
const NO_TRAINS: Train[] = [];
const NO_INCIDENTS: Incident[] = [];
const LS = { station: 'simply-wmata.station', map: 'simply-wmata.showmap', theme: THEME_KEY };
// The live map shows beside the arrivals on screens at least this big, and
// in their place on smaller ones.
const WIDE_QUERY = '(min-width: 860px) and (min-height: 460px)'; // keep in step with styles.css
// A train stopped mid-route at least this long is shown as held.
const HELD_AFTER_MIN = 2;
// Elevator outages change slowly; the map refreshes them this often.
const OUTAGES_POLL_MS = 5 * 60_000;

// Connection status shown in the header pill and the info sheet:
//   loading      — first fetch for this station still in flight, no data yet
//   live         — last fetch succeeded and the data is fresh
//   reconnecting — a refresh failed but the last good data is still recent
//   error        — no data yet, or the last good data is older than STALE_MS
type Status = 'loading' | 'live' | 'reconnecting' | 'error';
const STATUS_LABEL: Record<Status, string> = {
  loading: 'Connecting', live: 'Live', reconnecting: 'Reconnecting', error: 'Offline',
};

// ── helpers ───────────────────────────────────────────────────
const minRank = (m: string): number => {
  if (m === 'BRD') return -2;
  if (m === 'ARR') return -1;
  const n = parseInt(m, 10);
  return Number.isNaN(n) ? 999 : n;
};
const lineOf = (code: LineCode | null) =>
  code && LINES[code] ? LINES[code] : { name: String(code ?? '—'), color: '#888', ink: '#fff' };

// Whether the screen is wide enough for the map beside the arrivals, as an external store so it
// follows window resizes.
const wideStore = {
  subscribe(cb: () => void) {
    if (typeof window.matchMedia !== 'function') return () => {};
    const mq = window.matchMedia(WIDE_QUERY);
    mq.addEventListener('change', cb);
    return () => mq.removeEventListener('change', cb);
  },
  getSnapshot() {
    return typeof window.matchMedia === 'function' && window.matchMedia(WIDE_QUERY).matches;
  },
};
const useWide = () => useSyncExternalStore(wideStore.subscribe, wideStore.getSnapshot);

// The "updated Xs ago" label only appears once data is at least this old.
// The board normally polls every ~6s, so data is at most ~7s old when
// healthy, and the status label next to it ("Live") already says so.
const SHOW_AGE_AFTER_SEC = 10;

// "· updated Xs ago", shown only when updates are running late. Hidden while
// data is fresh, and before any data has loaded (the status label covers
// both). Isolated so its 1s ticker re-renders only this span, not the board.
function UpdatedAgo({ updatedAt }: { updatedAt: number | null }) {
  const nowSec = useNowSecond();
  if (updatedAt == null) return null;
  const elapsed = Math.max(0, nowSec - Math.floor(updatedAt / 1000));
  if (elapsed < SHOW_AGE_AFTER_SEC) return null;
  const text = elapsed < 60
    ? `updated ${elapsed}s ago`
    : `updated ${Math.floor(elapsed / 60)}m ago`;
  return (
    <>
      <span className="mx-livesep">·</span>
      <span className="mx-ago">{text}</span>
    </>
  );
}

// ── Info-tab time helpers ─────────────────────────────────────
// WMATA schedules run on Eastern Time; a "service day" ends after midnight (a
// last train at 00:06 belongs to the prior day). All the wrap handling below is
// in minutes-from-midnight, with after-midnight times pushed past 1440.
const WEEK: Weekday[] =
  ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const prevDay = (d: Weekday): Weekday => WEEK[(WEEK.indexOf(d) + 6) % 7];
const nextDay = (d: Weekday): Weekday => WEEK[(WEEK.indexOf(d) + 1) % 7];
const hhmmToMin = (t: string): number => {
  const [h, m] = t.split(':').map(Number);
  return h * 60 + m;
};
function fmt12(min: number): string {
  const m = ((Math.round(min) % 1440) + 1440) % 1440;
  const h = Math.floor(m / 60), mm = m % 60;
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${String(mm).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}
function nowInET(): { weekday: Weekday; minutes: number } {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/New_York', weekday: 'long',
    hour: '2-digit', minute: '2-digit', hour12: false,
  }).formatToParts(new Date());
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  let hour = Number(get('hour'));
  if (hour === 24) hour = 0;   // some runtimes emit "24" at midnight
  return { weekday: get('weekday') as Weekday, minutes: hour * 60 + Number(get('minute')) };
}

// Combined open/last-train window across a station's platforms for one day.
function stationWindow(
  codes: string[], times: StationTimes, day: Weekday,
): { open: number; last: number } | null {
  const wins = codes.flatMap((c) => {
    const d = times[c]?.[day];
    if (!d || !d.open || !d.last.length) return [];
    const open = hhmmToMin(d.open);
    const last = Math.max(...d.last.map((t) => {
      const m = hhmmToMin(t.time);
      return m < open ? m + 1440 : m;   // after-midnight → wrap
    }));
    return [{ open, last }];
  });
  if (!wins.length) return null;
  return { open: Math.min(...wins.map((w) => w.open)), last: Math.max(...wins.map((w) => w.last)) };
}

// "Open · last train 12:06 AM" / "Closed · opens 5:14 AM", best-effort.
function operatingStatus(codes: string[], times: StationTimes): { open: boolean; text: string } | null {
  const { weekday, minutes } = nowInET();
  const today = stationWindow(codes, times, weekday);
  if (!today) return null;
  if (minutes >= today.open && minutes <= today.last) {
    return { open: true, text: `Open · last train ${fmt12(today.last)}` };
  }
  if (minutes < today.open) {
    // Might still be in the after-midnight tail of yesterday's service.
    const y = stationWindow(codes, times, prevDay(weekday));
    if (y && y.last > 1440 && minutes <= y.last - 1440) {
      return { open: true, text: `Open · last train ${fmt12(y.last)}` };
    }
    return { open: false, text: `Closed · opens ${fmt12(today.open)}` };
  }
  const tomorrow = stationWindow(codes, times, nextDay(weekday));
  return { open: false, text: tomorrow ? `Closed · opens ${fmt12(tomorrow.open)}` : 'Closed' };
}

// Flatten first/last trains across platforms for a day, sorted by time
// (after-midnight last trains sort to the end).
function dayTrains(
  codes: string[], times: StationTimes, day: Weekday, which: 'first' | 'last',
): SchedTrain[] {
  const all = codes.flatMap((c) => times[c]?.[day]?.[which] ?? []);
  const key = (t: string) => {
    const m = hhmmToMin(t);
    return which === 'last' && m < 180 ? m + 1440 : m;
  };
  return [...all].sort((a, b) => key(a.time) - key(b.time));
}
function fmtReturn(iso: string | null): string | null {
  if (!iso) return null;
  const d = new Date(iso);
  return Number.isNaN(d.getTime())
    ? null
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'America/New_York' });
}

// ── presentational bits ───────────────────────────────────────
function LineTile({ code, size = 22 }: { code: LineCode | null; size?: number }) {
  const ln = lineOf(code);
  return (
    <span className="mx-tile" style={{
      width: size, height: size, lineHeight: `${size}px`,
      background: ln.color, color: ln.ink,
    }}>{ln.name[0]}</span>
  );
}

// In the station list: what's a station and what's a landmark.
const StationMark = () => <span className="mx-stationmark" aria-hidden="true">M</span>;
const PlaceMark = () => (
  <svg className="mx-placemark" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 2a7.5 7.5 0 0 0-7.5 7.5C4.5 15 12 22 12 22s7.5-7 7.5-12.5A7.5 7.5 0 0 0 12 2zm0 10.2a2.8 2.8 0 1 1 0-5.6 2.8 2.8 0 0 1 0 5.6z" fill="currentColor" />
  </svg>
);

function MinDisplay({ min }: { min: string }) {
  if (min === 'BRD' || min === 'ARR') return <span className="mx-minword">{min}</span>;
  const n = parseInt(min, 10);
  if (Number.isNaN(n)) return <span className="mx-minword dim">—</span>;
  return (
    <span className="mx-minnum">
      {n}<span className="mx-minunit">min</span>
    </span>
  );
}

// The map train an arrival row describes (desktop only), and how the row
// shares hover and selection with it.
interface RowLink {
  linkFor: (t: Train) => { id: string; where: string | null } | null;
  hovered: string | null;
  selected: string | null;
  onHover: (id: string | null) => void;
  onSelect: (id: string | null) => void;
}

function ArrivalRow({ t, lead, link }: { t: Train; lead: boolean; link?: RowLink }) {
  const l = link?.linkFor(t) ?? null;
  const sub = [t.cars && `${t.cars} car`, l?.where].filter(Boolean).join(' · ');
  const body = (
    <>
      <span className="mx-railaccent" style={{ background: lineOf(t.line).color }} />
      <LineTile code={t.line} />
      <div className="mx-rowmid">
        <div className="mx-dest">{t.dest}</div>
        {sub && <div className="mx-cars">{sub}</div>}
      </div>
      <div className="mx-min"><MinDisplay min={t.min} /></div>
    </>
  );
  if (!link || !l) return <div className={'mx-row' + (lead ? ' lead' : '')}>{body}</div>;
  const selected = link.selected === l.id;
  const toggle = () => link.onSelect(selected ? null : l.id);
  return (
    <div className={'mx-row linked' + (lead ? ' lead' : '') + (selected || link.hovered === l.id ? ' hl' : '')}
         role="button" tabIndex={0} aria-pressed={selected}
         aria-label={`${lineOf(t.line).name} line to ${t.dest}, ${t.min}${l.where ? `, ${l.where}` : ''}. Show on map`}
         onClick={toggle}
         onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggle(); } }}
         onMouseEnter={() => link.onHover(l.id)} onMouseLeave={() => link.onHover(null)}>
      {body}
    </div>
  );
}

function Platform({ trains, link }: { trains: Train[]; link?: RowLink }) {
  const sorted = [...trains].sort((a, b) => minRank(a.min) - minRank(b.min)).slice(0, 6);
  return (
    <div className="mx-plat-block">
      {sorted.length === 0
        ? <div className="mx-empty">No trains scheduled</div>
        : sorted.map((t, i) => <ArrivalRow key={i} t={t} lead={i === 0} link={link} />)}
    </div>
  );
}

// ── Info tab ──────────────────────────────────────────────────
function SchedList({ label, trains }: { label: string; trains: SchedTrain[] }) {
  if (!trains.length) return null;
  return (
    <div className="mx-sched">
      <div className="mx-sched-label">{label}</div>
      <div className="mx-sched-rows">
        {trains.map((t, i) => (
          <div className="mx-sched-row" key={i}>
            <span className="mx-sched-dest">{t.dest}</span>
            <span className="mx-sched-time">{fmt12(hhmmToMin(t.time))}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

function AlertIcon() {
  return (
    <svg className="mx-tri" width="13" height="13" viewBox="0 0 18 18" aria-hidden="true">
      <path d="M9 1.5 17 16H1L9 1.5Z" fill="var(--warn)" />
      <rect x="8.1" y="6.4" width="1.8" height="5" rx="0.9" fill="#14130E" />
      <circle cx="9" cy="13.2" r="1" fill="#14130E" />
    </svg>
  );
}

function InfoTab({ station, times, elevator, incidents, loading, error }: {
  station: Station;
  times: StationTimes | null;
  elevator: ElevatorOutage[];
  incidents: Incident[];
  loading: boolean;
  error: boolean;
}) {
  // Alerts come first, and don't wait for (or fail with) the rest of the tab.
  const alerts = incidents.length > 0 && (
    <div className="mx-infocard">
      <div className="mx-infocard-title">Service alerts</div>
      {incidents.map((inc, i) => (
        <div className="mx-info-alert" key={i}>{inc.text}</div>
      ))}
    </div>
  );
  if (!times) {
    const rest = loading ? <div className="mx-loading">Loading station info…</div> : error ? (
      <div className="mx-noarrivals">
        <div className="mx-noarrivals-title">Couldn’t load station info</div>
        <div className="mx-loaderror-sub">Switch tabs and back to retry.</div>
      </div>
    ) : null;
    return alerts ? <div className="mx-info">{alerts}{rest}</div> : rest;
  }
  const today = nowInET().weekday;
  const status = operatingStatus(station.codes, times);
  const first = dayTrains(station.codes, times, today, 'first');
  const last = dayTrains(station.codes, times, today, 'last');
  // Prefer the human address for the Maps query (opens the named place, not a
  // bare pin); fall back to coordinates, then the station name.
  const mapsQuery = station.address
    ? `${station.address.street}, ${station.address.city}, ${station.address.state} ${station.address.zip}`
    : station.lat != null ? `${station.lat},${station.lon}` : station.name;
  const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(mapsQuery)}`;

  return (
    <div className="mx-info">
      {alerts}
      {status && (
        <div className={'mx-infocard mx-opstatus ' + (status.open ? 'open' : 'closed')}>
          <span className="mx-opdot" />
          <span>{status.text}</span>
        </div>
      )}

      {station.address && (
        <div className="mx-infocard">
          <div className="mx-infocard-title">Station</div>
          <div className="mx-address">{station.address.street}</div>
          <div className="mx-address">
            {station.address.city}, {station.address.state} {station.address.zip}
          </div>
          <a className="mx-maplink" href={mapsUrl} target="_blank" rel="noreferrer">
            Open in Maps →
          </a>
        </div>
      )}

      <div className="mx-infocard">
        <div className="mx-infocard-title">Elevators &amp; escalators</div>
        {elevator.length === 0 ? (
          <div className="mx-eles-ok">All in service</div>
        ) : (
          elevator.map((e, i) => {
            const ret = fmtReturn(e.returns);
            return (
              <div className="mx-eles-row" key={i}>
                <span className="mx-eles-unit">{e.unit === 'ELEVATOR' ? 'Elevator' : 'Escalator'}</span>
                <div className="mx-eles-detail">
                  <div>{e.location}</div>
                  <div className="mx-eles-sub">{e.reason}{ret ? ` · est. return ${ret}` : ''}</div>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="mx-infocard">
        <div className="mx-infocard-title">First &amp; last trains today</div>
        <SchedList label="First" trains={first} />
        <SchedList label="Last" trains={last} />
        {first.length === 0 && last.length === 0 && (
          <div className="mx-info-empty">No scheduled times available.</div>
        )}
      </div>
    </div>
  );
}

// ── station picker (custom popover; replaces native select to bound height) ──
// Native <select> sprawls to viewport height on desktop and OS-styled in ways
// CSS can't reach. This button-anchored popover stays bounded and matches the
// rest of the board's styling. Opens upward (picker sits at card bottom).
function StationPicker({
  stations, value, onChange,
}: {
  stations: Station[];
  value: string;
  onChange: (name: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const wrapRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // True only while a finger is actually on the list, so the scroll-driven
  // keyboard dismissal can ignore the reflow/clamp scrolls that fire while
  // typing (and the programmatic scroll-into-view on open).
  const touchingRef = useRef(false);

  // Close + reset the query so the next open starts fresh. Every path that
  // dismisses the picker goes through here.
  // Focus is NOT done on open-side effects: iOS Safari only raises the
  // on-screen keyboard when focus() runs synchronously inside the tap's own
  // call stack, so it's handled in the trigger's onClick (a focus from an
  // effect/rAF gets the caret but no keyboard on iOS — though it works on
  // Android).
  const close = useCallback(() => {
    setOpen(false);
    setQuery('');
  }, []);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);

  // Only scroll the active option into view on a fresh, unfiltered open —
  // once the user is typing, the list reorders to the matches anyway.
  useEffect(() => {
    if (!open || query || !menuRef.current) return;
    const active = menuRef.current.querySelector<HTMLElement>('.mx-selectopt.active');
    active?.scrollIntoView({ block: 'nearest' });
  }, [open, query]);

  // Dismiss the keyboard once the user scrolls the list. touchmove alone (see
  // the menu below) is unreliable on iOS for a position:fixed overflow
  // container while the keyboard is up, so listen for scroll too — but only
  // while a finger is down. Typing shrinks the filtered list, which clamps the
  // scroll position and fires 'scroll' with no touch; without this gate that
  // would blur the field after a single character.
  useEffect(() => {
    const menu = menuRef.current;
    if (!open || !menu) return;
    const onScroll = () => {
      if (!touchingRef.current) return;
      if (document.activeElement === inputRef.current) inputRef.current?.blur();
    };
    menu.addEventListener('scroll', onScroll, { passive: true });
    return () => menu.removeEventListener('scroll', onScroll);
  }, [open]);

  const found = search(query, stations);
  const places = found.places.map((place) => ({ place, walks: stationsNear(place, stations) }));
  // What Enter picks: the first station on the list.
  const top = found.placesFirst ? places[0].walks[0]?.station : found.stations[0] ?? places[0]?.walks[0]?.station;
  const pick = (s: Station) => { onChange(s.name); close(); };
  // Every station looks the same, with its walk added under a landmark.
  const row = (s: Station, walkMin?: number) => (
    <button key={s.codes.join('-')} type="button" role="option" aria-selected={s.name === value}
            className={'mx-selectopt' + (walkMin != null ? ' near' : s.name === value ? ' active' : '')}
            onClick={() => pick(s)}>
      <StationMark />
      <span className="name">{s.name}</span>
      <span className="tiles">{s.lines.map((l) => <LineTile key={l} code={l} size={16} />)}</span>
      {walkMin != null && <span className="walk" title="Estimated walk">~{walkMin} min walk</span>}
    </button>
  );
  const stationRows = found.stations.map((s) => row(s));
  const placeRows = places.map(({ place, walks }) => (
    <div key={place.name} role="group" aria-label={`Stations near ${place.name}`} className="mx-place">
      <div className="mx-placehead">
        <PlaceMark />
        <span className="name">{place.name}</span>
        <span>{walks.length > 0 && walks[0].min > MAX_WALK_MIN ? 'Closest station' : 'Nearby'}</span>
      </div>
      {walks.map(({ station, min }) => row(station, min))}
    </div>
  ));

  return (
    <div ref={wrapRef} className={'mx-selectwrap' + (open ? ' open' : '')}>
      <button type="button" className="mx-select"
              onClick={() => {
                if (open) { close(); return; }
                // flushSync mounts the menu (and its input) before this handler
                // returns, so the focus() below still runs inside the tap's
                // gesture — the only way iOS Safari will raise the keyboard.
                flushSync(() => setOpen(true));
                inputRef.current?.focus();
              }}
              aria-haspopup="listbox" aria-expanded={open}>
        {value}
      </button>
      <svg className="mx-chev" width="14" height="14" viewBox="0 0 14 14">
        <path d="M3 5l4 4 4-4" stroke="currentColor" strokeWidth="2"
              fill="none" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
      {open && (
        <div ref={menuRef} className="mx-selectmenu" role="listbox"
             // Track real touches so the scroll listener can tell a finger-drag
             // apart from the reflow scroll that fires while typing.
             onTouchStart={() => { touchingRef.current = true; }}
             onTouchEnd={() => { touchingRef.current = false; }}
             onTouchCancel={() => { touchingRef.current = false; }}
             // Fast path: blur the instant the finger starts dragging, before
             // the list moves. Typing never fires touchmove, so this is safe.
             onTouchMove={() => {
               if (document.activeElement === inputRef.current) inputRef.current?.blur();
             }}>
          <div className="mx-searchwrap">
            <input
              ref={inputRef}
              type="text"
              className="mx-search"
              placeholder="Station or landmark…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                // The list opens scrolled to the current station; results start at the top.
                menuRef.current?.scrollTo(0, 0);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && top) pick(top);
              }}
              aria-label="Search stations and landmarks"
            />
            {/* Dismiss control for the mobile full-screen overlay (hidden on
                desktop, which closes via outside-click / Escape). */}
            <button type="button" className="mx-searchclose"
                    onClick={close} aria-label="Close station search">
              Done
            </button>
          </div>
          {found.stations.length + places.length === 0
            ? <div className="mx-nomatch">No stations or landmarks match “{query}”</div>
            : found.placesFirst ? <>{placeRows}{stationRows}</> : <>{stationRows}{placeRows}</>}
        </div>
      )}
    </div>
  );
}

// ── data-source / debug sheet ─────────────────────────────────
// The API key lives on the backend now, so the sheet just explains where the
// data is coming from and the current connection status. Kept as a tap target
// on the header status pill.
function InfoSheet({ open, status, onClose }: {
  open: boolean;
  status: Status;
  onClose: () => void;
}) {
  if (!open) return null;
  return (
    <div className="mx-scrim" onClick={onClose}>
      <div className="mx-sheet" onClick={(e) => e.stopPropagation()}>
        <div className="mx-sheet-grip" />
        <div className="mx-sheet-title">Data source</div>
        <div className="mx-sheet-sub">
          {status === 'live'
            ? 'Live arrivals from the WMATA Rail API, served via the metro.alexr-co.com backend.'
            : status === 'reconnecting'
            ? 'Couldn’t reach the backend on the last try — showing the most recent arrivals and retrying automatically.'
            : status === 'error'
            ? 'Can’t reach the backend, and the last arrivals are too old to trust. Retrying automatically.'
            : 'Connecting to the WMATA backend…'}
        </div>
        <div className="mx-sheet-actions">
          <button className="mx-btn solid" onClick={onClose}>Close</button>
        </div>
        <a className="mx-sheet-link" href="https://developer.wmata.com/" target="_blank" rel="noreferrer">
          About the WMATA developer API →
        </a>
      </div>
    </div>
  );
}

// Cross-fades the whole page from one theme to the other, where the browser
// supports view transitions (and the user hasn't asked for less motion);
// elsewhere the theme just switches.
function fadeTheme(change: () => void) {
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  if (!doc.startViewTransition || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    change();
    return;
  }
  // <html>'s background fades too (see .theme-fading): iOS Safari tints its
  // status bar and toolbar area from it, and those sit outside the page's
  // cross-fade. The class is only on during a switch, so loading the page in
  // a picked theme doesn't animate.
  const root = document.documentElement;
  root.classList.add('theme-fading');
  window.setTimeout(() => root.classList.remove('theme-fading'), 600);
  doc.startViewTransition(() => flushSync(change));
}

// ── pane buttons' icons ──
const ICON = { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
  strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round', 'aria-hidden': true } as const;
function SunIcon() {
  return <svg {...ICON}><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>;
}
function MoonIcon() {
  return <svg {...ICON}><path d="M20 14.5A8 8 0 1 1 9.5 4a6.5 6.5 0 0 0 10.5 10.5z" /></svg>;
}
function MapIcon() {
  return <svg {...ICON}><path d="M9 4 3 6v14l6-2 6 2 6-2V4l-6 2-6-2z" /><path d="M9 4v14M15 6v14" /></svg>;
}
function TrainIcon() {
  return <svg {...ICON}><rect x="5" y="3" width="14" height="14" rx="3" /><path d="M5 11h14M12 3v8M9 14h.01M15 14h.01M8 17l-2 4M16 17l2 4" /></svg>;
}

// ── main app ──────────────────────────────────────────────────
export default function App() {
  // Theme follows the device's setting unless the user has picked one with
  // the sun/moon button. Picking the device's own theme goes back to
  // following the device, so there's no separate "auto" setting.
  const [systemDark, setSystemDark] = useState(() =>
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-color-scheme: dark)').matches);
  const [themePick, setThemePick] = useState(() => {
    const v = localStorage.getItem(LS.theme);
    return v === 'dark' || v === 'light' ? v : null;
  });
  const dark = themePick ? themePick === 'dark' : systemDark;
  useEffect(() => { applyShellTheme(dark); }, [dark]);
  const toggleTheme = () => {
    const next = !dark;
    fadeTheme(() => {
      if (next === systemDark) { setThemePick(null); localStorage.removeItem(LS.theme); }
      else { const v = next ? 'dark' : 'light'; setThemePick(v); localStorage.setItem(LS.theme, v); }
    });
  };
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const fn = (e: MediaQueryListEvent) => fadeTheme(() => setSystemDark(e.matches));
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);

  const [stations, setStations] = useState<Station[]>(() => withMapLines(FALLBACK_STATIONS));
  // Initial station resolution: URL → localStorage → default.
  // FALLBACK_STATIONS matches the live list for slug lookup; once live data
  // arrives the same name flows through unchanged.
  const [stationName, setStationName] = useState<string>(() => {
    const slug = parseStationSlug(window.location.pathname);
    if (slug) {
      const matched = stationFromSlug(slug, FALLBACK_STATIONS);
      if (matched) return matched.name;
      console.warn('[urls] unknown station slug; falling back', { slug });
    }
    return localStorage.getItem(LS.station) || 'Metro Center';
  });
  // The last board fetched, and which station it's for (see `switching` below).
  const [boardTrains, setTrains] = useState<Train[]>([]);
  const [boardIncidents, setIncidents] = useState<Incident[]>([]);
  const [boardOf, setBoardOf] = useState<string | null>(null);
  // Live map. Train positions are system-wide, so unlike the board they're
  // kept across station switches. `stopped` remembers since when each train
  // has been stopped at its current station (snapshot time), to spot holds.
  const wide = useWide();
  // The map can be hidden, giving the arrivals the whole window (remembered).
  const [showMap, setShowMap] = useState(() => localStorage.getItem(LS.map) !== '0');
  const toggleMap = (on: boolean) => { if (on) setVehicles(null); setShowMap(on); localStorage.setItem(LS.map, on ? '1' : '0'); };
  // On a small screen the map and the arrivals take turns. It always starts on
  // the arrivals, and the map isn't loaded until it's first opened.
  const [phoneMap, setPhoneMap] = useState(false);
  const [phoneMapUsed, setPhoneMapUsed] = useState(false);
  const togglePhoneMap = () => { if (!phoneMap) setVehicles(null); setPhoneMap(!phoneMap); setPhoneMapUsed(true); };
  const mapOn = wide ? showMap : phoneMap;
  // Opening the map drops the positions from last time, so trains appear once,
  // where they are now. `trainBatch` changes when they should fade in afresh.
  const [vehicles, setVehicles] = useState<Vehicle[] | null>(null);
  const [trainBatch, setTrainBatch] = useState(0);
  const vehiclesAt = useRef(0);
  const [stopped, setStopped] = useState<Map<string, { stop: string; since: number }>>(() => new Map());
  const [allIncidents, setAllIncidents] = useState<Incident[]>([]);
  const [outages, setOutages] = useState<ElevatorOutage[]>([]);
  const [hoveredTrain, setHoveredTrain] = useState<string | null>(null);
  const [selectedTrain, setSelectedTrain] = useState<string | null>(null);
  // Timestamp of the last successful fetch for the current station (null = none
  // yet), and whether the most recent attempt failed. Status is derived from
  // these — see below. On failure we keep the last-good trains/incidents.
  const [boardUpdatedAt, setUpdatedAt] = useState<number | null>(null);
  const [failing, setFailing] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [spin, setSpin] = useState(0);
  const reqId = useRef(0);

  // Info tab: which tab is active, and its lazily-loaded (near-static) data.
  // times/elevator reset to null/[] on station change so the tab refetches.
  const [tab, setTab] = useState<'arrivals' | 'info'>('arrivals');
  const [times, setTimes] = useState<StationTimes | null>(null);
  const [elevator, setElevator] = useState<ElevatorOutage[]>([]);
  const [infoError, setInfoError] = useState(false);
  // True once the current load has been in flight past the anti-flash delay
  // (see the effect below the status derivation).
  const [slowLoad, setSlowLoad] = useState(false);

  // Scroll cue: a bottom fade + chevron shown while the board still has content
  // below the fold, so a long arrivals/info list reads as scrollable. Hidden the
  // moment you reach the bottom (or when nothing overflows).
  const boardRef = useRef<HTMLElement>(null);
  const [canScrollDown, setCanScrollDown] = useState(false);
  const recomputeCue = useCallback(() => {
    const el = boardRef.current;
    setCanScrollDown(!!el && el.scrollHeight - el.scrollTop - el.clientHeight > 8);
  }, []);

  const station = stations.find((s) => s.name === stationName) ?? stations[0];

  // Station changed → default back to Arrivals and clear the Info-tab cache.
  // The previous station's board stays on screen, dimmed, until this one's
  // arrives (see `switching` below), so a switch doesn't blank the list.
  // Done as a guarded state adjustment during render (React's sanctioned
  // "adjust state when props change" pattern).
  const [renderedStation, setRenderedStation] = useState(station?.name);
  if (station?.name !== renderedStation) {
    setRenderedStation(station?.name);
    setFailing(false);
    setTab('arrivals');
    setTimes(null);
    setElevator([]);
    setInfoError(false);
    setSlowLoad(false);
  }

  // Switching stations: until the new station's board arrives, keep showing
  // the old one, dimmed. If that takes too long or fails, give up and show
  // the loading or error state instead, so old arrivals never linger.
  const switching = boardOf !== null && boardOf !== station?.name;
  const [gaveUpOn, setGaveUpOn] = useState<string | null>(null);
  useEffect(() => {
    if (!switching || !station) return;
    // Already waited, so "Loading arrivals…" shows straight away (slowLoad).
    const t = setTimeout(() => { setGaveUpOn(station.name); setSlowLoad(true); }, SWITCH_HOLD_MS);
    return () => clearTimeout(t);
  }, [switching, station]);
  const holdOld = switching && !failing && gaveUpOn !== station?.name;
  const fresh = !switching || holdOld;
  const trains = fresh ? boardTrains : NO_TRAINS;
  const incidents = fresh ? boardIncidents : NO_INCIDENTS;
  const updatedAt = fresh ? boardUpdatedAt : null;

  // Try to upgrade the fallback list with the authoritative one from the backend.
  useEffect(() => {
    let cancelled = false;
    api.getStations()
      .then((list) => { if (!cancelled && list.length) setStations(withMapLines(list)); })
      .catch(() => { /* keep fallback */ });
    return () => { cancelled = true; };
  }, []);

  // Fetches the board once. Resolves to the snapshot's timing for the poll
  // loop to schedule from, 'failed', or null if a newer load superseded it.
  const load = useCallback(async (): Promise<api.BoardResult | 'failed' | null> => {
    if (!station) return null;
    const id = ++reqId.current;
    try {
      const board = await api.getBoard(station.codes, { vehicles: mapOn });
      if (id !== reqId.current) return null;
      setTrains(board.trains);
      setIncidents(board.incidents.filter((i) => i.lines.some((l) => station.lines.includes(l))));
      setAllIncidents(board.incidents);
      const vs = board.vehicles;
      if (vs) {
        setVehicles(vs);
        if (board.generatedAt - vehiclesAt.current > GLIDE_MAX_GAP_MS) setTrainBatch((n) => n + 1);
        vehiclesAt.current = board.generatedAt;
        setStopped((prev) => {
          const next = new Map<string, { stop: string; since: number }>();
          for (const v of vs) {
            if (!v.at) continue;
            const p = prev.get(v.id);
            next.set(v.id, { stop: v.stop, since: p && p.stop === v.stop ? p.since : board.generatedAt });
          }
          return next;
        });
      }
      // The server's snapshot-built time: "updated Xs ago" then reflects the
      // age of the data, not of the fetch — a proxy stuck re-serving an old
      // snapshot ages visibly instead of masquerading as live.
      setUpdatedAt(board.generatedAt);
      setBoardOf(station.name);
      setFailing(false);
      return board;
    } catch {
      // Keep the last-good trains/incidents on screen; just flag the failure.
      // Staleness (updatedAt aging past STALE_MS) decides when to hide them.
      if (id !== reqId.current) return null;
      setFailing(true);
      return 'failed';
    }
  }, [station, mapOn]);

  // Poll loop: each fetch schedules the next one for just after the proxy's
  // next snapshot is due, rather than on a fixed interval. `gen` retires the
  // old chain whenever a new one starts (manual refresh, tab shown again), so
  // two chains never run at once. Counters live here so they reset per station.
  const kickRef = useRef<() => void>(undefined);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    let gen = 0;
    let failures = 0;
    let lastTs: number | null = null;
    let repeats = 0;
    const delayFor = (r: api.BoardResult | 'failed'): number => {
      if (r === 'failed') {
        failures++;
        return Math.min(1_000 * 2 ** failures, RETRY_MAX_MS);
      }
      failures = 0;
      // Same snapshot as last time: the proxy's refresh is running late, so
      // back off instead of re-polling every POLL_MIN_MS.
      repeats = r.generatedAt === lastTs ? repeats + 1 : 0;
      lastTs = r.generatedAt;
      if (document.hidden) return HIDDEN_POLL_MS;
      if (repeats > 0) return Math.min(POLL_MIN_MS * 2 ** repeats, POLL_MAX_MS);
      return Math.min(Math.max(r.nextInMs + POLL_MARGIN_MS, POLL_MIN_MS), POLL_MAX_MS);
    };
    const run = async (g: number) => {
      const r = await load();
      if (g !== gen) return;
      timer = setTimeout(() => run(g), r === null ? POLL_MAX_MS : delayFor(r));
    };
    // Via a 0ms timeout: load()'s state writes all land after its awaits, but
    // scheduling it keeps this effect free of synchronous setState.
    const kick = () => {
      clearTimeout(timer);
      const g = ++gen;
      timer = setTimeout(() => run(g), 0);
    };
    const onVisibility = () => { if (!document.hidden) kick(); };
    kickRef.current = kick;
    kick();
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      gen++;
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      kickRef.current = undefined;
    };
  }, [load]);

  // Lazily load the Info tab's data the first time it's opened for a station.
  // times resets to null on station change, so this refetches per station; once
  // loaded, the effect re-runs but returns early (no loop). After a failure it
  // waits for the user to leave and re-open the tab (the tab button's onClick
  // clears infoError, which is what re-arms this fetch).
  useEffect(() => {
    if (tab !== 'info' || !station || times || infoError) return;
    let cancelled = false;
    Promise.all([
      api.getStationTimes(station.codes),
      api.getElevator(station.codes).catch(() => [] as ElevatorOutage[]),
    ])
      .then(([t, e]) => {
        if (cancelled) return;
        setTimes(t);
        setElevator(e);
      })
      .catch(() => {
        if (cancelled) return;
        setInfoError(true);
      });
    return () => { cancelled = true; };
  }, [tab, station, times, infoError]);
  // Loading = the fetch above is (or is about to be) in flight. Derived, so
  // no synchronous setState is needed when the effect starts.
  const infoLoading = tab === 'info' && !times && !infoError;

  const pickStation = (name: string) => {
    setStationName(name);
    localStorage.setItem(LS.station, name);
    const path = stationPath(name);
    if (window.location.pathname !== path) {
      window.history.pushState({}, '', path);
    }
  };
  const refresh = () => { setSpin((s) => s + 1); kickRef.current?.(); };

  // Every station's elevator outages, for the map.
  useEffect(() => {
    if (!mapOn) return;
    let cancelled = false;
    const get = () => api.getElevator(null)
      .then((all) => { if (!cancelled) setOutages(all.filter((o) => o.unit === 'ELEVATOR')); })
      .catch(() => { /* keep what we have */ });
    get();
    const iv = setInterval(get, OUTAGES_POLL_MS);
    return () => { cancelled = true; clearInterval(iv); };
  }, [mapOn]);

  // Browser back/forward → re-resolve the URL and update the active station.
  // Uses the latest `stations` list so navigation reflects live data once it
  // arrives.
  useEffect(() => {
    const onPop = () => {
      const slug = parseStationSlug(window.location.pathname);
      if (!slug) return;
      const matched = stationFromSlug(slug, stations);
      if (matched) {
        setStationName(matched.name);
        localStorage.setItem(LS.station, matched.name);
      }
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [stations]);

  // Keep the URL in sync with the displayed station. Handles three cases:
  //   - root "/" on first load → replace with /stations/<current-slug>
  //   - unknown slug landed and we fell back → URL gets corrected
  //   - any other drift between URL and resolved station
  // replaceState (not pushState) so it doesn't create a back-button entry.
  const activeName = station?.name;
  useEffect(() => {
    if (!activeName) return;
    const expected = stationPath(activeName);
    if (window.location.pathname !== expected) {
      window.history.replaceState({}, '', expected);
    }
  }, [activeName]);

  // Document title: lets iOS Add-to-Home-Screen and tab/bookmark labels show
  // the active station rather than the generic landing title.
  useEffect(() => {
    document.title = activeName ? `${activeName} | Metro` : 'Next Trains | Metro';
  }, [activeName]);

  // Group trains by physical platform = station code + WMATA Group. Transfer
  // stations (Metro Center A01+C01, L'Enfant D03+F03) get all four platforms.
  const groups: Record<string, Train[]> = {};
  trains.forEach((tr) => {
    const k = (tr.loc || '') + '|' + (tr.group || '1');
    (groups[k] = groups[k] || []).push(tr);
  });
  const groupKeys = Object.keys(groups).sort();

  // Staleness: a one-shot timer marks the current `updatedAt` as stale once it
  // ages past STALE_MS. A new successful fetch changes `updatedAt`, which both
  // re-arms the timer and (because `stale` compares against the marked value)
  // resets staleness without any synchronous state write.
  const [staleAsOf, setStaleAsOf] = useState<number | null>(null);
  useEffect(() => {
    if (updatedAt == null) return;
    const t = setTimeout(() => setStaleAsOf(updatedAt), STALE_MS);
    return () => clearTimeout(t);
  }, [updatedAt]);
  const stale = updatedAt != null && staleAsOf === updatedAt;

  // Derive the connection status from the last success + last-attempt flag.
  const status: Status =
    updatedAt == null ? (failing ? 'error' : 'loading')
    : stale             ? 'error'
    : failing           ? 'reconnecting'
    : 'live';

  // ── live map ──
  const stationId = station ? mapId(station.codes[0]) : 'A01';
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const s of stations) for (const c of s.codes) m.set(mapId(c), s.name);
    return m;
  }, [stations]);
  const nameOf = useCallback((id: string) => names.get(id) ?? id, [names]);
  const placed = useMemo(
    () => (vehicles ?? []).map(placeVehicle).filter((p): p is Placed => p !== null), [vehicles]);
  // How many times each train has jumped, so it can fade in there, not glide.
  const [lastPlaced, setLastPlaced] = useState(placed);
  const [jumps, setJumps] = useState<ReadonlyMap<string, number>>(new Map());
  if (placed !== lastPlaced) {
    setLastPlaced(placed);
    const ids = jumped(lastPlaced, placed);
    if (ids.length > 0) setJumps(new Map([...jumps, ...ids.map((id) => [id, (jumps.get(id) ?? 0) + 1] as const)]));
  }
  const matches = useMemo(
    () => (mapOn ? matchRows(trains, placed) : new Map<Train, Placed>()), [mapOn, trains, placed]);
  const etaById = new Map<string, string>();
  for (const [t, p] of matches) etaById.set(p.v.id, /^\d+$/.test(t.min) ? `${t.min} min` : t.min);
  const mapTrains: MapTrain[] = placed.map((p) => {
    // Trains wait at the end of their trip (line ends, or a short trip's last
    // stop like Mt Vernon Sq), so a long stop there isn't a hold.
    const ending = p.at != null && (isTerminal(p.at) || (p.v.dest != null && mapId(p.v.dest) === p.at));
    const since = p.at && !ending ? stopped.get(p.v.id)?.since : undefined;
    const mins = since != null && updatedAt != null ? (updatedAt - since) / 60_000 : 0;
    return { p, jumps: jumps.get(p.v.id) ?? 0, heldMin: mins >= HELD_AFTER_MIN ? Math.round(mins) : null, eta: etaById.get(p.v.id) ?? null };
  });
  const heldById = new Map(mapTrains.filter((t) => t.heldMin != null).map((t) => [t.p.v.id, t.heldMin!]));
  // Stations alerts are about, and the others on a line with an alert: together,
  // every station whose Info tab lists one.
  const alertStations = useMemo(() => incidentStations(allIncidents, stations), [allIncidents, stations]);
  const lineAlertStations = useMemo(() => new Set(stations
    .filter((s) => allIncidents.some((i) => i.lines.some((l) => s.lines.includes(l))))
    .map((s) => mapId(s.codes[0])).filter((id) => !alertStations.has(id))), [allIncidents, stations, alertStations]);
  // A followed train that has left service (or the map) is no longer selected.
  const selected = selectedTrain && placed.some((p) => p.v.id === selectedTrain) ? selectedTrain : null;
  const rowLink: RowLink | undefined = mapOn ? {
    linkFor: (t) => {
      const p = matches.get(t);
      if (!p) return null;
      const held = heldById.get(p.v.id);
      return { id: p.v.id, where: held != null && p.at
        ? `held at ${nameOf(p.at)} · ${held} min` : whereText(p, mapId(t.loc), nameOf) };
    },
    hovered: hoveredTrain, selected,
    onHover: setHoveredTrain, onSelect: setSelectedTrain,
  } : undefined;
  const pickMapStation = (id: string) => {
    const st = stations.find((s) => s.codes.some((c) => mapId(c) === id));
    if (st) pickStation(st.name);
  };

  // Anti-flash: only surface "Loading arrivals…" if loading persists past
  // 300ms. A normal station switch resolves in ~100–150ms, so the board goes
  // straight from old rows to new rows without a loading-state blink; slow
  // connections still get the indicator. slowLoad resets in the station-change
  // adjustment above (it's latched, so it can go stale once status leaves
  // 'loading' — the render condition re-checks status).
  const loading = status === 'loading';
  useEffect(() => {
    if (!loading) return;
    const t = setTimeout(() => setSlowLoad(true), 300);
    return () => clearTimeout(t);
  }, [loading]);

  // Keep the scroll cue in sync: recompute on content-height changes (tab/data/
  // status) and on viewport-height changes (resize / on-screen keyboard).
  useEffect(() => { recomputeCue(); },
    [recomputeCue, tab, trains, times, elevator, incidents, status]);
  useEffect(() => {
    const el = boardRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(recomputeCue);
    ro.observe(el);
    return () => ro.disconnect();
  }, [recomputeCue, tab]);

  const map = (
    <div className={'mx-mapslot' + (mapOn ? '' : ' out')} inert={!mapOn}>
      <SystemMap
        trains={mapTrains} batch={trainBatch} station={stationId} nameOf={nameOf} onPickStation={pickMapStation}
        alertStations={alertStations} lineAlertStations={lineAlertStations} outages={outages} status={status}
        hasData={vehicles !== null} updatedAt={updatedAt}
        hovered={hoveredTrain} selected={selected}
        onHover={setHoveredTrain} onSelect={setSelectedTrain} dark={dark}
      />
    </div>
  );

  return (
    <div className={'mx-app' + (wide && !showMap ? ' nomap' : '')} data-theme={dark ? 'dark' : 'light'}>
    <div className="mx-root">
      <section className="mx-station">
        <div className="mx-panebtns">
          <button type="button" className="mx-panebtn" onClick={toggleTheme}
                  aria-label={dark ? 'Dark theme: switch to light' : 'Light theme: switch to dark'}
                  title={dark ? 'Switch to light' : 'Switch to dark'}>
            <span className="mx-themeicon" key={dark ? 'moon' : 'sun'}>{dark ? <MoonIcon /> : <SunIcon />}</span>
          </button>
          {/* Beside the arrivals the map is on or off. On a small screen the button
              switches views, so its icon shows the one it goes to. */}
          {wide ? (
            <button type="button" className="mx-panebtn" aria-pressed={showMap} aria-label="Map"
                    onClick={() => toggleMap(!showMap)} title={showMap ? 'Hide the map' : 'Show the map'}>
              <MapIcon />
            </button>
          ) : (
            <button type="button" className="mx-panebtn" onClick={togglePhoneMap}
                    aria-label={phoneMap ? 'Show the arrivals' : 'Show the map'}
                    title={phoneMap ? 'Show the arrivals' : 'Show the map'}>
              <span className={'mx-viewicon' + (phoneMap ? ' onmap' : '')}><MapIcon /><TrainIcon /></span>
            </button>
          )}
        </div>
        <div className="mx-stationhead">
          <h1 className="mx-stationName">{station ? station.name : '—'}</h1>{' '}
          <div className="mx-tiles">
            {(station ? station.lines : []).map((l) =>
              <LineTile key={l} code={l} size={20} />)}
          </div>
        </div>
        <div className="mx-live">
          <button className="mx-srcbtn" onClick={() => setSheet(true)} title="Data source">
            <span className="mx-doticon"><span className={'mx-dot ' + status} /></span>
            <span className="mx-srclabel">{STATUS_LABEL[status]}</span>
          </button>
          <UpdatedAgo updatedAt={updatedAt} />
          <button className="mx-refresh" onClick={refresh} aria-label="Refresh now">
            <svg key={spin} width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path d="M13.5 8a5.5 5.5 0 1 1-1.7-3.95" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" />
              <path d="M13.7 2.3v3h-3" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
        </div>
      </section>

      {/* On small screens the map slides in over this part, between the station
          and the picker, as the arrivals slide out. */}
      <div className="mx-content">
      <div className={'mx-arrivals' + (!wide && phoneMap ? ' out' : '')} inert={!wide && phoneMap}>
      <nav className="mx-tabs" role="tablist">
        <button type="button" role="tab" aria-selected={tab === 'arrivals'}
                className={'mx-tab' + (tab === 'arrivals' ? ' active' : '')}
                onClick={() => setTab('arrivals')}>
          Arrivals
        </button>
        <button type="button" role="tab" aria-selected={tab === 'info'}
                className={'mx-tab' + (tab === 'info' ? ' active' : '')}
                // Clearing infoError re-arms the lazy Info fetch — this is the
                // "switch tabs and back to retry" path after a failed load.
                onClick={() => { setTab('info'); setInfoError(false); }}>
          Info
          {incidents.length > 0 && (
            <span className="mx-tabalerts" role="img"
                  aria-label={`${incidents.length} service alert${incidents.length > 1 ? 's' : ''}`}>
              <AlertIcon />{incidents.length}
            </span>
          )}
        </button>
      </nav>

      <div className="mx-boardwrap">
        <main className={'mx-board' + (holdOld ? ' switching' : '')} ref={boardRef} onScroll={recomputeCue}
              aria-busy={holdOld}>
          {tab === 'arrivals' ? (
            <>
              {status === 'loading' && slowLoad && (
                <div className="mx-loading">Loading arrivals…</div>
              )}
              {/* Too stale / never loaded: hide the arrivals (they'd be misleading)
                  and say so. The refresh loop keeps retrying, so this clears itself
                  once the backend is reachable again. */}
              {status === 'error' && (
                <div className="mx-noarrivals mx-loaderror">
                  <div className="mx-noarrivals-title">Unable to load train data</div>
                  <div className="mx-loaderror-sub">Check your connection — retrying automatically.</div>
                </div>
              )}
              {/* Empty-state: all platforms returned no trains. Could be a closure,
                  end of service hours, or a transient hiccup. If incidents apply to
                  this station's lines, render their text inline so the user sees
                  the explanation without tapping. */}
              {(status === 'live' || status === 'reconnecting') && groupKeys.length === 0 && (
                <div className="mx-noarrivals">
                  <div className="mx-noarrivals-title">No arrivals at this station</div>
                  {incidents.length > 0 && (
                    <div className="mx-noarrivals-alerts">
                      {incidents.slice(0, 4).map((inc, i) => (
                        <div className="mx-noarrivals-alert" key={i}>
                          <AlertIcon />
                          <span>{inc.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {(status === 'live' || status === 'reconnecting') &&
                groupKeys.map((g) => <Platform key={g} trains={groups[g]} link={rowLink} />)}
            </>
          ) : station ? (
            <InfoTab station={station} times={times} elevator={elevator}
                     incidents={incidents} loading={infoLoading} error={infoError} />
          ) : null}
        </main>
        {/* Scroll cue: fade + bobbing chevron, only while more content lies below.
            Non-interactive so it never blocks a tap or scroll. */}
        <div className={'mx-scrollcue' + (canScrollDown ? ' show' : '')} aria-hidden="true">
          <svg className="mx-scrollcue-chev" width="20" height="20" viewBox="0 0 24 24">
            <path d="M6 9l6 6 6-6" stroke="currentColor" strokeWidth="2.4"
                  fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
      </div>
      </div>
      {!wide && phoneMapUsed && map}
      </div>

      <footer className="mx-picker">
        <div className="mx-pickerlabel">Station</div>
        <StationPicker stations={stations} value={stationName} onChange={pickStation} />
      </footer>

      <InfoSheet open={sheet} status={status} onClose={() => setSheet(false)} />
    </div>
    {/* The map stays mounted while hidden: it slides off to the right (and
        can't be focused) while the arrivals pane slides to the centre. */}
    {wide && map}
    </div>
  );
}
