import { getSetting, setSetting } from './db.js';

let currentTheme = 'light';
const listeners = new Set();

function applyThemeToDOM(theme) {
  currentTheme = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.setAttribute('data-theme', currentTheme);
  const metaTheme = document.querySelector('meta[name="theme-color"]');
  if (metaTheme) {
    metaTheme.setAttribute('content', currentTheme === 'dark' ? '#1A1917' : '#F5F1E8');
  }
  const statusBar = document.querySelector('meta[name="apple-mobile-web-app-status-bar-style"]');
  if (statusBar) {
    statusBar.setAttribute('content', currentTheme === 'dark' ? 'black' : 'default');
  }
}

export async function initTheme() {
  applyThemeToDOM('light');
  try {
    const saved = await getSetting('theme', 'light');
    applyThemeToDOM(saved === 'dark' ? 'dark' : 'light');
  } catch {
    applyThemeToDOM('light');
  }
  return currentTheme;
}

export function getTheme() {
  return currentTheme;
}

export async function toggleTheme() {
  const next = currentTheme === 'light' ? 'dark' : 'light';
  applyThemeToDOM(next);
  try {
    await setSetting('theme', next);
  } catch {
    // Non-fatal
  }
  for (const fn of listeners) fn(next);
  return next;
}

export function onThemeChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}
