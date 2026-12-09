// The page outside the app (<html>'s background, the browser's colour
// scheme and theme-color) has to follow the theme the app shows, not just the
// device's setting. iOS Safari paints the status bar and the area around its
// toolbar from these, so a light app on a dark-mode phone would otherwise get
// black bars at the top and bottom.

export const THEME_KEY = 'simply-wmata.theme';
const PAPER = { light: '#efece4', dark: '#100f0b' };

export function applyShellTheme(dark: boolean) {
  const mode = dark ? 'dark' : 'light';
  const root = document.documentElement;
  root.dataset.theme = mode;
  root.style.colorScheme = mode;
  // Both theme-color tags (one per system setting) get the chosen colour, so
  // whichever one the browser uses matches the app.
  document.querySelectorAll('meta[name="theme-color"]').forEach((m) => m.setAttribute('content', PAPER[mode]));
}

// The theme to start with: the user's pick if they made one, else the device's.
export function initialDark(): boolean {
  let pick: string | null = null;
  try { pick = localStorage.getItem(THEME_KEY); } catch { /* storage blocked */ }
  if (pick === 'dark' || pick === 'light') return pick === 'dark';
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-color-scheme: dark)').matches;
}
