/**
 * Keep keyboard and VoiceOver focus inside an open sheet or drawer by switching off everything
 * behind it. Returns a function that switches the page back on and puts focus where it was.
 */
export function holdFocus(sheet) {
  const opener = document.activeElement;
  const behind = [...sheet.parentElement.children].filter(
    (el) => el !== sheet && !el.inert && !el.matches('.drawer-backdrop')
  );
  for (const el of behind) el.inert = true;
  sheet.tabIndex = -1;
  sheet.focus({ preventScroll: true });
  return () => {
    for (const el of behind) el.inert = false;
    // Never hand the keyboard back to the YouTube frame: Space, arrows and Esc would stop working
    if (opener?.isConnected && opener.tagName !== 'IFRAME') opener.focus({ preventScroll: true });
  };
}
