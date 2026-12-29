/**
 * Keep model-written copy free of em-dashes so it matches the rest of the app's plain style.
 */
export function withoutEmDashes(value) {
  return String(value || '')
    // Ranges and paired words keep a plain hyphen: 5–10, 3 – 4, mother–daughter
    .replace(/(\d)(?:\s?–\s?|[—―])(?=\d)/g, '$1-')
    .replace(/(\p{L})–(?=\p{L})/gu, '$1-')
    .replace(/^[\s–—―]+|[\s–—―]+$/g, '')
    .replace(/([.,!?;:…，。！？；：])\s*[–—―][\s–—―]*/g, '$1 ')
    // Drop it before closing punctuation. A straight quote only closes when no word follows it.
    .replace(/\s*[–—―][\s–—―]*(?=[.,!?;:…”’)\]，。！？」』》]|["'](?:[\s.,!?;:…)\]]|$))/g, '')
    .replace(/(\p{Script=Han})\s*[–—―][\s–—―]*(?=\p{Script=Han})/gu, '$1，')
    .replace(/\s*[–—―][\s–—―]*/g, ', ')
    .trim();
}
