import { getSetting, setSetting } from './db.js';

const THEME_STORAGE_KEY = 'dramaclip-theme';
let currentTheme = 'light';
const listeners = new Set();

function readCachedTheme() {
  try {
    return localStorage.getItem(THEME_STORAGE_KEY) === 'dark' ? 'dark' : 'light';
  } catch {
    return 'light';
  }
}

function writeCachedTheme(theme) {
  try {
    localStorage.setItem(THEME_STORAGE_KEY, theme);
  } catch {
    // Non-fatal
  }
}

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
  const cached = readCachedTheme();
  applyThemeToDOM(cached);
  try {
    const saved = await getSetting('theme', cached);
    const resolved = saved === 'dark' ? 'dark' : 'light';
    applyThemeToDOM(resolved);
    writeCachedTheme(resolved);
  } catch {
    // Keep cached theme
  }
  return currentTheme;
}

export function getTheme() {
  return currentTheme;
}

export async function toggleTheme() {
  const next = currentTheme === 'light' ? 'dark' : 'light';
  applyThemeToDOM(next);
  writeCachedTheme(next);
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
