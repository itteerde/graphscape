import type { SavedView, Vec3 } from './types';

const isNum = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n);
const isVec3 = (v: unknown): v is Vec3 => Array.isArray(v) && v.length === 3 && v.every(isNum);
const round = (n: number): number => Math.round(n * 1000) / 1000;
const roundVec = (v: Vec3): Vec3 => [round(v[0]), round(v[1]), round(v[2])];

/** Validates a view read from a file; returns undefined (and so no start view) for anything malformed. */
export function parseSavedView(raw: unknown): SavedView | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const r = raw as Record<string, unknown>;
  if (r.dimension !== '2d' && r.dimension !== '3d') return undefined;
  if (!isVec3(r.target) || !isNum(r.halfHeight) || r.halfHeight <= 0 || !isNum(r.aspect) || r.aspect <= 0) return undefined;
  const view: SavedView = { dimension: r.dimension, target: roundVec(r.target), halfHeight: round(r.halfHeight), aspect: round(r.aspect) };
  if (r.dimension === '3d') {
    if (!isVec3(r.direction) || Math.hypot(...r.direction) < 1e-6) return undefined;
    view.direction = r.direction;
    if (isVec3(r.up)) view.up = r.up;
  }
  return view;
}

/** Tidy numbers for the file (three decimals). */
export function roundSavedView(v: SavedView): SavedView {
  return { ...v, target: roundVec(v.target), halfHeight: round(v.halfHeight), aspect: round(v.aspect), ...(v.direction ? { direction: roundVec(v.direction) } : {}), ...(v.up ? { up: roundVec(v.up) } : {}) };
}

/**
 * Half height to show so that everything that was visible when the view was saved stays visible in a window with
 * another shape ("contain"): a window that is relatively narrower than the saved one has to show more height.
 */
export function framedHalfHeight(v: SavedView, aspect: number): number {
  return Math.max(v.halfHeight, (v.halfHeight * v.aspect) / Math.max(aspect, 1e-6));
}
