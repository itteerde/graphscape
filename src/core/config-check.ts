import { DEFAULT_CONFIG, themes } from './config';
import { NODE_SHAPES } from './types';

/**
 * Checks a (partial) configuration for values that cannot work, such as `"_self"` instead of `"self"`,
 * a number given as text, or a layout name that does not exist, and for keys that are not options at all.
 * `sanitizeConfig` also returns a copy without the invalid values, so they fall back to the defaults.
 */

export interface ConfigProblem {
  /** Dotted path, e.g. `links.target`. */
  path: string;
  /** Sentence for the user, including a suggestion when one is obvious. */
  message: string;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const ENUMS: Record<string, readonly string[]> = {
  dimension: ['2d', '3d'],
  'node.shape': NODE_SHAPES,
  'label.mode': ['world', 'screen'],
  'weight.show': ['auto', 'always', 'never'],
  'gizmo.space': ['world', 'local'],
  'camera.rotation': ['orbit', 'free'],
  'layout.name': ['force', 'tree', 'layered', 'circle', 'grid', 'sphere', 'random'],
  'layout.weightMode': ['ignore', 'closer', 'longer'],
  'layout.direction': ['TB', 'LR'],
  'interaction.openLinks': ['ctrl-click', 'click', 'dblclick', 'never'],
  'links.target': ['self', 'blank', 'panel', 'event'],
};
const FIELD_NAMES = ['label', 'sublabel', 'id', 'group', 'tags', 'url', 'props'];
const NULLABLE: Record<string, 'string' | 'number'> = {
  'background.gradientTo': 'string',
  'label.background': 'string',
  'weight.background': 'string',
  'card.headerBackground': 'string',
  'render.pixelRatio': 'number',
};
const TEXT_MAPS = new Set(['groups.colors', 'ui.cssVars']);
const NODE_STYLE_KEYS = ['color', 'shape', 'size', 'borderColor', 'borderWidth', 'labelColor'];
const EDGE_STYLE_KEYS = ['color', 'width', 'dashed'];

function distance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = cur;
    }
  }
  return row[b.length];
}

/** The option that was most likely meant: same letters ignoring case and punctuation, or at most two typos away. */
export function suggest(input: string, options: readonly string[]): string | undefined {
  const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9-]/g, '');
  const n = norm(input);
  const exact = options.find((o) => norm(o) === n);
  if (exact) return exact;
  let best: string | undefined;
  let bestD = 3;
  for (const o of options) {
    const d = distance(n, norm(o));
    if (d < bestD) {
      best = o;
      bestD = d;
    }
  }
  return best;
}

const show = (v: unknown): string => (typeof v === 'string' ? `"${v}"` : typeof v === 'function' ? 'a function' : JSON.stringify(v) ?? String(v));

type Result = { ok: true; value: unknown } | { ok: false };

function cleanRule(rule: unknown, path: string, problems: ConfigProblem[]): unknown | undefined {
  const bad = (message: string): undefined => {
    problems.push({ path, message: `${path}: ${message} The rule is ignored.` });
    return undefined;
  };
  if (!isObj(rule)) return bad('a rule must be an object with target, match and style.');
  if (rule.target !== 'node' && rule.target !== 'edge') return bad(`target ${show(rule.target)} is not valid, use "node" or "edge".`);
  if (!isObj(rule.match) && typeof rule.match !== 'function') return bad('match must be an object such as { "group": "Sales" } or a function.');
  if (!isObj(rule.style)) return bad('style must be an object such as { "color": "#ff0000" }.');
  const allowed = rule.target === 'node' ? NODE_STYLE_KEYS : EDGE_STYLE_KEYS;
  const unknown = Object.keys(rule.style).filter((k) => !allowed.includes(k));
  if (unknown.length) problems.push({ path, message: `${path}: style key ${unknown.map((k) => `"${k}"`).join(', ')} does not exist for ${rule.target}s (valid: ${allowed.join(', ')}).` });
  return rule;
}

function cleanValue(v: unknown, d: unknown, path: string, problems: ConfigProblem[]): Result {
  const fail = (message: string): Result => {
    problems.push({ path, message: `${path}: ${message}` });
    return { ok: false };
  };
  const options = ENUMS[path];
  if (path === 'theme') {
    const names = Object.keys(themes);
    if (typeof v === 'string' && names.includes(v)) return { ok: true, value: v };
    const hint = typeof v === 'string' ? suggest(v, names) : undefined;
    return fail(`unknown theme ${show(v)}.${hint ? ` Did you mean "${hint}"?` : ''} Available: ${names.join(', ')}. Ignored.`);
  }
  if (options) {
    if (typeof v === 'string' && options.includes(v)) return { ok: true, value: v };
    const hint = typeof v === 'string' ? suggest(v, options) : undefined;
    return fail(`${show(v)} is not valid.${hint ? ` Did you mean "${hint}"?` : ''} Valid: ${options.join(', ')}. Ignored, the default is used.`);
  }
  if (path === 'search.fields') {
    if (!Array.isArray(v)) return fail(`expected a list such as ["label", "group"]. Ignored.`);
    const good = v.filter((x) => typeof x === 'string' && FIELD_NAMES.includes(x));
    for (const x of v) if (!good.includes(x)) problems.push({ path, message: `${path}: ${show(x)} is not a field. Valid: ${FIELD_NAMES.join(', ')}. Skipped.` });
    return { ok: true, value: good };
  }
  if (path === 'groups.palette') {
    if (!Array.isArray(v)) return fail('expected a list of colors such as ["#4e79a7", "#f28e2b"]. Ignored.');
    return { ok: true, value: v.filter((x) => typeof x === 'string') };
  }
  if (path === 'rules') {
    if (!Array.isArray(v)) return fail('expected a list of rules. Ignored.');
    return { ok: true, value: v.map((r, i) => cleanRule(r, `rules[${i}]`, problems)).filter((r) => r !== undefined) };
  }
  if (TEXT_MAPS.has(path)) {
    if (!isObj(v)) return fail('expected an object of text values. Ignored.');
    const out: Record<string, unknown> = {};
    for (const [k, x] of Object.entries(v)) {
      if (typeof x === 'string') out[k] = x;
      else problems.push({ path: `${path}.${k}`, message: `${path}.${k}: expected text, got ${show(x)}. Skipped.` });
    }
    return { ok: true, value: out };
  }
  if (path in NULLABLE) {
    if (v === null || typeof v === NULLABLE[path]) return { ok: true, value: v };
    return fail(`expected ${NULLABLE[path] === 'number' ? 'a number' : 'text'} or null, got ${show(v)}. Ignored.`);
  }
  if (isObj(d)) {
    if (!isObj(v)) return fail(`expected an object with the options of this section, got ${show(v)}. Ignored.`);
    return { ok: true, value: cleanObject(v, d, path, problems) };
  }
  if (typeof d === 'boolean') return typeof v === 'boolean' ? { ok: true, value: v } : fail(`expected true or false, got ${show(v)}. Ignored.`);
  if (typeof d === 'number') return typeof v === 'number' && Number.isFinite(v) ? { ok: true, value: v } : fail(`expected a number, got ${show(v)}. Ignored.`);
  if (typeof d === 'string') return typeof v === 'string' ? { ok: true, value: v } : fail(`expected text, got ${show(v)}. Ignored.`);
  return { ok: true, value: v };
}

function cleanObject(value: Record<string, unknown>, defaults: Record<string, unknown>, path: string, problems: ConfigProblem[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) {
    if (!(k in defaults)) {
      out[k] = v; // not an option: reported by describeUnknownKeys, kept as before
      continue;
    }
    const r = cleanValue(v, defaults[k], path ? `${path}.${k}` : k, problems);
    if (r.ok) out[k] = r.value;
  }
  return out;
}

/** The configuration without invalid values, plus one message per problem. */
export function sanitizeConfig<T>(config: T): { config: T; problems: ConfigProblem[] } {
  const problems: ConfigProblem[] = [];
  if (!isObj(config)) return { config, problems };
  const cleaned = cleanObject(config, DEFAULT_CONFIG as unknown as Record<string, unknown>, '', problems);
  return { config: cleaned as T, problems };
}

export const findInvalidValues = (config: unknown): ConfigProblem[] => sanitizeConfig(config).problems;

/** Keys that are not options, each with a "did you mean" when a similar option exists. */
export function describeUnknownKeys(config: unknown, defaults: unknown = DEFAULT_CONFIG, path = ''): string[] {
  const out: string[] = [];
  if (!isObj(config) || !isObj(defaults)) return out;
  for (const [k, v] of Object.entries(config)) {
    const p = path ? `${path}.${k}` : k;
    if (!(k in defaults)) {
      const hint = suggest(k, Object.keys(defaults));
      out.push(`${p} is not an option.${hint ? ` Did you mean "${path ? `${path}.` : ''}${hint}"?` : ''} Ignored.`);
    } else if (isObj(v) && p !== 'groups.colors' && p !== 'ui.cssVars') out.push(...describeUnknownKeys(v, defaults[k], p));
  }
  return out;
}
