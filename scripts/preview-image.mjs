// Draws public/preview.png, the picture shown when the site's link is shared:
// the name beside the real map (src/lib/system-map.ts). Needs Google Chrome.
//   node scripts/preview-image.mjs
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { LINES } from '../src/lib/metro-data.ts';
import { dotRadiusPx, lineWidthPx, offsetPath, pillLengthPx, pillThicknessPx, pitchPx, ringRadiusPx } from '../src/lib/map-geometry.ts';
import { MARKERS, ROUTES } from '../src/lib/system-map.ts';

const CHROME = process.env.CHROME ?? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const W = 1200, H = 630, INK = '#f4f0e4', PAPER = '#100f0b';
const K = 0.62, BOLD = 1.9;                      // px per map unit; lines and stations drawn heavier than in the app
const X = 850, Y = 290;                          // where Metro Center goes
const at = (x, y) => `${(X + x * K).toFixed(1)},${(Y + y * K).toFixed(1)}`;

const lines = ROUTES.map((r) =>
  `<polyline points="${offsetPath(r, (pitchPx(K) * BOLD) / K).map(([x, y]) => at(x, y)).join(' ')}" stroke="${LINES[r.line].color}"/>`).join('');
const stations = MARKERS.map((m) => {
  const [x, y] = at(m.x, m.y).split(',');
  if (m.kind === 'dot') return `<circle cx="${x}" cy="${y}" r="${dotRadiusPx(K) * BOLD}"/>`;
  if (m.kind === 'ring') return `<circle cx="${x}" cy="${y}" r="${ringRadiusPx(m, K) * BOLD}"/>`;
  const l = pillLengthPx(m, K) * BOLD, t = pillThicknessPx(K) * BOLD;
  return `<rect x="${x - l / 2}" y="${y - t / 2}" width="${l}" height="${t}" rx="${t / 2}" transform="rotate(${m.ang} ${x} ${y})"/>`;
}).join('');
const tiles = Object.values(LINES).map((l) => `<i style="background:${l.color}"></i>`).join('');

const html = `<!doctype html><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@600;800&display=block" rel="stylesheet">
<style>
  body { margin: 0; width: ${W}px; height: ${H}px; overflow: hidden; background: ${PAPER}; color: ${INK}; font-family: 'JetBrains Mono', monospace; }
  svg { position: absolute; inset: 0; }
  polyline { fill: none; stroke-width: ${lineWidthPx(K) * BOLD}; stroke-linecap: round; stroke-linejoin: round; }
  .st { fill: ${PAPER}; stroke: ${INK}; stroke-width: 3; }
  .shade { position: absolute; inset: 0; background: linear-gradient(90deg, ${PAPER} 38%, transparent 56%); }
  .text { position: absolute; left: 72px; top: 0; height: 100%; display: flex; flex-direction: column; justify-content: center; }
  h1 { margin: 0; font-size: 92px; line-height: 1; font-weight: 800; letter-spacing: -0.03em; }
  p { margin: 30px 0 38px; font-size: 31px; line-height: 1.4; font-weight: 600; opacity: 0.8; }
  .tiles { display: flex; gap: 12px; } i { width: 40px; height: 40px; border-radius: 9px; }
</style>
<svg width="${W}" height="${H}">${lines}<g class="st">${stations}</g></svg><div class="shade"></div>
<div class="text"><h1>Simple<br>Metro</h1><p>Live DC Metro<br>arrivals and map</p><div class="tiles">${tiles}</div></div>`;

const dir = mkdtempSync(join(tmpdir(), 'preview-'));
try {
  writeFileSync(join(dir, 'p.html'), html);
  execFileSync(CHROME, ['--headless=new', '--hide-scrollbars', '--force-device-scale-factor=1', `--window-size=${W},${H}`,
    '--virtual-time-budget=5000', `--user-data-dir=${join(dir, 'chrome')}`,
    `--screenshot=${fileURLToPath(new URL('../public/preview.png', import.meta.url))}`, join(dir, 'p.html')], { stdio: 'ignore', timeout: 40_000 });
} finally {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
console.log('wrote public/preview.png');
