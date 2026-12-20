import type { NamedView, SavedView, Vec3 } from './types';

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
  if (Array.isArray(r.hiddenGroups)) view.hiddenGroups = r.hiddenGroups.filter((g): g is string | null => g === null || typeof g === 'string');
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

/** The named views of a file. Entries without a usable name or view, and repeated names, are dropped and counted. */
export function parseNamedViews(raw: unknown): { views: NamedView[]; dropped: number } {
  const views: NamedView[] = [];
  let dropped = 0;
  if (!Array.isArray(raw)) return { views, dropped: raw === undefined ? 0 : 1 };
  for (const item of raw) {
    const name = typeof item?.name === 'string' ? item.name.trim().slice(0, 80) : '';
    const view = parseSavedView(item?.view);
    if (!name || !view || views.some((v) => v.name === name)) dropped++;
    else views.push({ name, view });
  }
  return { views, dropped };
}

/** True when two views describe the same camera (compared at the stored precision). */
export function sameSavedView(a: SavedView | undefined, b: SavedView | undefined): boolean {
  return !!a && !!b && JSON.stringify(roundSavedView(a)) === JSON.stringify(roundSavedView(b));
}

/** URL friendly form of a view name: "Café Overview" becomes "cafe-overview". */
export function viewSlug(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The view a page address asks for (the text after `#`): the exact name, the name
 * ignoring case, or its URL friendly form, in that order of preference.
 */
export function findViewByUrlName(views: NamedView[], text: string): NamedView | undefined {
  const t = text.trim();
  if (!t) return undefined;
  const slug = viewSlug(t);
  return views.find((v) => v.name === t) ?? views.find((v) => v.name.toLowerCase() === t.toLowerCase()) ?? (slug ? views.find((v) => viewSlug(v.name) === slug) : undefined);
}

export interface ViewMenuEntry {
  label: string;
  view: SavedView;
  /** The entry is the start view of the graph. */
  start: boolean;
}

/** What the views menu of a viewer lists: the start view first (so there is always a way back to it), then the named views. */
export function viewMenuEntries(meta: { view?: SavedView; views?: NamedView[] } | undefined): ViewMenuEntry[] {
  const out: ViewMenuEntry[] = [];
  if (meta?.view) out.push({ label: 'Start view', view: meta.view, start: true });
  for (const nv of meta?.views ?? []) out.push({ label: nv.name, view: nv.view, start: false });
  return out;
}
