/** Parsing and formatting of colors as `#RRGGBB`, the notation used in HTML and CSS. */

export type Rgb = [number, number, number];

const clamp255 = (n: number): number => Math.max(0, Math.min(255, Math.round(n)));

export function rgbToHex(r: number, g: number, b: number): string {
  return '#' + [r, g, b].map((v) => clamp255(v).toString(16).padStart(2, '0')).join('').toUpperCase();
}

export function hexToRgb(hex: string): Rgb | null {
  const m = /^#([0-9a-f]{6})$/i.exec(hex.trim());
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

/**
 * Reads what people paste or type: `#abc`, `#aabbcc`, `aabbcc`, `#aabbccdd` (alpha is dropped), `rgb(10, 20, 30)`,
 * `rgb(10 20 30)`, `rgba(10,20,30,0.5)` (alpha dropped). Returns `#RRGGBB` in upper case, or null if it is not a color.
 * Color names such as "red" are not handled here (they need a browser).
 */
export function normalizeColor(text: string): string | null {
  const t = text.trim();
  let m = /^#?([0-9a-f]{3})$/i.exec(t);
  if (m) return '#' + [...m[1]].map((c) => c + c).join('').toUpperCase();
  m = /^#?([0-9a-f]{6})(?:[0-9a-f]{2})?$/i.exec(t);
  if (m) return '#' + m[1].toUpperCase();
  m = /^rgba?\(\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*[,\s]\s*(\d{1,3})\s*(?:[,/]\s*[\d.]+%?\s*)?\)$/i.exec(t);
  if (m) return rgbToHex(Number(m[1]), Number(m[2]), Number(m[3]));
  return null;
}
