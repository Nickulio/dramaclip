const GLIDE_MS = 320;
const running = new WeakMap();

/** Scrolls a shelf or carousel sideways. The browser's own smooth scrolling takes as long as it likes. */
export function glideTo(el, left) {
  const to = Math.max(0, Math.min(left, el.scrollWidth - el.clientWidth));
  cancelAnimationFrame(running.get(el)?.frame);
  if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.scrollTo({ left: to, behavior: 'instant' });
    return;
  }
  const from = el.scrollLeft;
  const startedAt = performance.now();
  const move = { to };
  running.set(el, move);
  el.style.scrollSnapType = 'none'; // it would pull every frame back to the nearest card
  const step = (now) => {
    const done = Math.min(1, Math.max(0, (now - startedAt) / GLIDE_MS));
    el.scrollTo({ left: from + (to - from) * (1 - (1 - done) ** 3), behavior: 'instant' });
    if (done < 1) {
      move.frame = requestAnimationFrame(step);
      return;
    }
    running.delete(el);
    el.style.scrollSnapType = '';
  };
  move.frame = requestAnimationFrame(step);
}

/** Where it is, or where it is on its way to: quick clicks add up instead of fighting each other. */
export const glideTarget = (el) => running.get(el)?.to ?? el.scrollLeft;
