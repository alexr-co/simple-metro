import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import App from './App';
import { applyShellTheme, initialDark } from './lib/shell-theme';

// Before the first paint, so the page around the app starts in the right theme.
applyShellTheme(initialDark());

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
