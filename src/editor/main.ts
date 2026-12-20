import './editor.css';
import {
  FORMATS, Graph, GraphView, mergeConfig, describeUnknownKeys, hexToRgb, minimalUserConfig, sameSavedView, viewSlug, sanitizeConfig, normalizeColor, rgbToHex, type Rgb, LAYOUT_NAMES, NODE_SHAPES, configToJsonc, createConfig, detectFormat, diffConfig, findUnknownKeys,
  generateClustered, parseGraph, parseJsonc, serializeGraph, themes, type ViewName,
  type DeepPartial, type EdgeData, type GraphData, type GraphFormat, type GraphscapeConfig, type LayoutName, type NodeData, type NodeShape,
} from '../lib/index';

// ------------------------------------------------------------------ tiny DOM helpers

const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Record<string, unknown> = {},
  ...kids: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  const { class: cls, ...rest } = props;
  if (typeof cls === 'string') el.className = cls;
  Object.assign(el, rest);
  el.append(...kids);
  return el;
}

const colorCtx = document.createElement('canvas').getContext('2d')!;
function cssToHex(c: string | undefined): string {
  if (!c) return '#888888';
  colorCtx.fillStyle = '#000000';
  colorCtx.fillStyle = c;
  return /^#[0-9a-f]{6}$/i.test(colorCtx.fillStyle) ? colorCtx.fillStyle : '#888888';
}

function download(name: string, text: string, mime: string): void {
  const a = h('a', { href: URL.createObjectURL(new Blob([text], { type: mime })), download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ------------------------------------------------------------------ state

class History {
  private stack: string[] = [];
  private i = -1;
  push(s: string): void {
    if (this.stack[this.i] === s) return;
    this.stack.length = this.i + 1;
    this.stack.push(s);
    if (this.stack.length > 100) this.stack.shift();
    this.i = this.stack.length - 1;
  }
  reset(): void {
    this.stack = [];
    this.i = -1;
  }
  get current(): string | null { return this.stack[this.i] ?? null; }
  get canUndo(): boolean { return this.i > 0; }
  get canRedo(): boolean { return this.i < this.stack.length - 1; }
  undo(): string | null { return this.canUndo ? this.stack[--this.i] : null; }
  redo(): string | null { return this.canRedo ? this.stack[++this.i] : null; }
}

type EditorTool = 'select' | 'add' | 'connect';

const THEME_KEY = 'graphscape.theme';
function savedTheme(): string {
  try { return localStorage.getItem(THEME_KEY) ?? 'light'; } catch { return 'light'; }
}

const graph = new Graph();
const history = new History();

// ------------------------------------------------------------------ file state (Open, Save, Save as)

interface FsWritable { write(data: string): Promise<void>; close(): Promise<void> }
interface FsFileHandle { name: string; getFile(): Promise<File>; createWritable(): Promise<FsWritable> }
interface FsPicker {
  showOpenFilePicker?: (options?: object) => Promise<FsFileHandle[]>;
  showSaveFilePicker?: (options?: object) => Promise<FsFileHandle>;
}
const fsApi = window as unknown as FsPicker;
/** Chrome, Edge and Opera can open and overwrite files; other browsers can only download copies. */
const canOverwrite = typeof fsApi.showOpenFilePicker === 'function' && typeof fsApi.showSaveFilePicker === 'function';

interface OpenFile {
  name: string;
  format: GraphFormat;
  /** Present when the browser allows writing back to the file. */
  handle?: FsFileHandle;
  /** Opened from disk (not created by Save as in this session). */
  fromDisk: boolean;
  /** The user already agreed to overwrite this file in this session. */
  confirmed: boolean;
}
let currentFile: OpenFile | null = null;
let savedSnapshot: string | null = null;
const isDirty = (): boolean => history.current !== savedSnapshot;
const fileName = (): string => currentFile?.name ?? 'Untitled graph';
/** Settings the editor needs for itself. They are not part of a skin and are neither saved with it nor lost when a skin is loaded. */
const EDITOR_PRESETS: DeepPartial<GraphscapeConfig> = {
  interaction: { openLinks: 'ctrl-click', gizmo: true },
  links: { target: 'blank', allowAbsolute: true },
  ui: { fullscreen: false, viewHash: false }, // full screen would hide the editor toolbar; the editor's own address is not a viewer page
};
const baseConfig: DeepPartial<GraphscapeConfig> = { ...EDITOR_PRESETS, theme: savedTheme() };
const view = new GraphView($('stage'), baseConfig, graph);
let tool: EditorTool = 'select';
let message = '';
let warning = '';

const SAMPLES: [string, string][] = [
  ['Social network (JSON)', 'social.json'],
  ['Evolution, directed (JSON)', 'evolution.json'],
  ['Class diagram (yEd GraphML)', 'classes.graphml'],
];

// ------------------------------------------------------------------ editing actions

function commit(): void {
  graph.meta.dimension = view.getDimension();
  history.push(JSON.stringify(graph.toData()));
  refreshChrome();
}

function loadGraphData(data: GraphData, note = '', file: OpenFile | null = null): void {
  history.reset();
  view.load(data);
  warning = '';
  message = note;
  currentFile = file;
  commit();
  savedSnapshot = history.current;
  refreshChrome();
  renderInspector();
}

function restore(json: string | null): void {
  if (!json) return;
  graph.load(JSON.parse(json) as GraphData);
  view.clearSelection();
  refreshChrome();
  renderInspector();
}

function addNodeAt(position: [number, number, number]): void {
  const n = graph.nodes.length + 1;
  const node = graph.addNode({ label: `Node ${n}`, x: position[0], y: position[1], z: view.getDimension() === '3d' ? position[2] : 0 });
  view.setSelection({ nodes: [node.id] });
  commit();
}

function deleteSelection(): void {
  const sel = view.getSelection();
  if (!sel.nodes.length && !sel.edges.length) return;
  for (const id of sel.edges) graph.removeEdge(id);
  for (const id of sel.nodes) graph.removeNode(id);
  view.clearSelection();
  commit();
  renderInspector();
}

function connect(source: string, target: string): void {
  const edge = graph.addEdge({ source, target });
  view.setSelection({ edges: [edge.id] });
  commit();
}

function setTool(t: EditorTool): void {
  tool = t;
  view.setTool(t === 'connect' ? 'connect' : 'select');
  for (const b of document.querySelectorAll<HTMLButtonElement>('button.tool[data-tool]')) b.setAttribute('aria-pressed', String(b.dataset.tool === t));
  refreshChrome();
}

const TOOL_HINT: Record<EditorTool, string> = {
  select: 'Drag nodes freely, or use the gizmo of the selection: M move, R rotate, S scale (Ctrl snaps). Hold X, Y or Z while dragging to lock an axis. Shift selects several.',
  add: 'Click on the canvas to add a node.',
  connect: 'Drag from one node to another to add an edge. Release on the same node for a self loop.',
};

// ------------------------------------------------------------------ top bar and tools

const undoBtn = h('button', { textContent: 'Undo', title: 'Undo (Ctrl+Z)', onclick: () => restore(history.undo()) });
const redoBtn = h('button', { textContent: 'Redo', title: 'Redo (Ctrl+Y)', onclick: () => restore(history.redo()) });
const layoutSel = h('select', { title: 'Layout algorithm', 'aria-label': 'Layout algorithm' }, ...LAYOUT_NAMES.map((n) => h('option', { value: n, textContent: n })));
const animateCheck = h('input', { type: 'checkbox', checked: true, onchange: () => view.setConfig({ layout: { animate: animateCheck.checked } }) });
const animateLabel = h('label', { class: 'ed-inline', title: 'Show the force layout while it is calculated. Off: the graph appears when the layout is finished (Esc stops it).' }, animateCheck, 'Animate');
const stopBtn = h('button', { textContent: 'Stop', title: 'Stop the running layout', disabled: true, onclick: () => view.stopLayout() });
const dimBtn = h('button', { title: 'Switch between 2D and 3D', onclick: () => view.setDimension(view.getDimension() === '2d' ? '3d' : '2d') });
const themeSel = h('select', { title: 'Theme', 'aria-label': 'Theme', onchange: () => {
  view.setConfig({ theme: themeSel.value });
  try { localStorage.setItem(THEME_KEY, themeSel.value); } catch { /* ignore */ }
  refreshChrome();
  renderInspector();
} }, ...Object.keys(themes).map((n) => h('option', { value: n, textContent: n })));
themeSel.value = view.getConfig().theme;
const fileLabel = h('span', { class: 'ed-file' });
const formatSel = h('select', { title: 'File format for new files' + (canOverwrite ? ' (you can also pick it in the Save as dialog)' : ' and downloads'), 'aria-label': 'File format' }, ...FORMATS.map((f) => h('option', { value: f.id, textContent: f.label })));
const sampleSel = h('select', { title: 'Load a sample', 'aria-label': 'Samples', onchange: () => {
  const file = sampleSel.value;
  sampleSel.value = '';
  if (file) void loadSample(file);
} }, h('option', { value: '', textContent: 'Samples\u2026' }), ...SAMPLES.map(([l, f]) => h('option', { value: f, textContent: l })));

$('top').append(
  h('span', { class: 'ed-brand', textContent: 'Graphscape' }),
  h('div', { class: 'ed-group' },
    h('button', { textContent: 'New', title: 'New empty graph', onclick: () => void newGraph() }),
    h('button', { textContent: 'Open\u2026', title: 'Open a graph file (Ctrl+O)', onclick: () => void openFile() }),
    sampleSel,
    h('button', { textContent: 'Generate\u2026', title: 'Random clustered graph', onclick: () => void generate() }),
  ),
  h('div', { class: 'ed-group' },
    h('button', { textContent: 'Save', title: 'Save to the open file (Ctrl+S)', onclick: () => void saveFile() }),
    h('button', { textContent: 'Save as\u2026', title: 'Save under a new name (Ctrl+Shift+S)', onclick: () => void saveFileAs() }),
    formatSel,
    h('button', { textContent: 'PNG', title: 'Export the current view as image', onclick: () => {
      const a = h('a', { href: view.exportImage(), download: `${graph.meta.title || 'graph'}.png` });
      a.click();
    } }),
    fileLabel,
  ),
  h('div', { class: 'ed-group' }, undoBtn, redoBtn),
  h('div', { class: 'ed-group' },
    layoutSel,
    h('button', { textContent: 'Run layout', onclick: () => { void view.runLayout(layoutSel.value as LayoutName).then(commit); } }),
    stopBtn,
    animateLabel,
  ),
  h('div', { class: 'ed-group' }, dimBtn, h('button', { textContent: 'Fit', title: 'Fit graph to view (F)', onclick: () => view.fit() }), themeSel),
);

function toolButton(t: EditorTool, glyph: string, label: string, title: string): HTMLButtonElement {
  return h('button', { class: 'tool', title, 'aria-pressed': t === 'select', onclick: () => setTool(t) }, h('span', { class: 'glyph', textContent: glyph }), label) as HTMLButtonElement;
}
const toolBtns = [
  toolButton('select', '\u2196', 'Select', 'Select and move (V)'),
  toolButton('add', '\u25cb', 'Node', 'Add nodes (N)'),
  toolButton('connect', '\u2197', 'Edge', 'Connect nodes (E)'),
];
toolBtns.forEach((b, i) => (b.dataset.tool = (['select', 'add', 'connect'] as const)[i]));
const gizmoBtns = (['translate', 'rotate', 'scale'] as const).map((m) => {
  const glyph = { translate: '\u2725', rotate: '\u21bb', scale: '\u2922' }[m];
  const label = { translate: 'Move', rotate: 'Rotate', scale: 'Scale' }[m];
  const key = { translate: 'M', rotate: 'R', scale: 'S' }[m];
  const b = h('button', { class: 'tool', title: `${label} gizmo (${key}); Ctrl snaps. Rotate and scale need two or more selected nodes.`, 'aria-pressed': m === 'translate', onclick: () => view.setGizmoMode(m) }, h('span', { class: 'glyph', textContent: glyph }), label);
  b.dataset.gizmo = m;
  return b;
});
$('tools').append(...toolBtns, h('hr', { class: 'ed-sep' }), ...gizmoBtns, h('button', { class: 'tool danger', title: 'Delete selection (Del)', onclick: deleteSelection }, h('span', { class: 'glyph', textContent: '\u2715' }), 'Delete'));

function refreshChrome(): void {
  const vars = view.getConfig().ui.cssVars;
  const root = document.documentElement.style;
  root.setProperty('--ed-panel-bg', (vars['panel-bg'] ?? '#fff').replace(/rgba\(([^)]+),\s*[\d.]+\)/, 'rgb($1)'));
  root.setProperty('--ed-panel-fg', vars['panel-fg'] ?? '#1f2933');
  root.setProperty('--ed-panel-border', vars['panel-border'] ?? '#cfd6de');
  root.setProperty('--ed-accent', vars.accent ?? '#e8590c');
  dimBtn.textContent = view.getDimension() === '2d' ? 'Switch to 3D' : 'Switch to 2D';
  undoBtn.disabled = !history.canUndo;
  redoBtn.disabled = !history.canRedo;
  stopBtn.disabled = !view.isLayoutRunning;
  syncViewsPanel();
  animateCheck.checked = view.getConfig().layout.animate;
  const dirty = isDirty();
  fileLabel.textContent = `${fileName()}${dirty ? ' \u2022' : ''}`;
  fileLabel.title = dirty ? 'Unsaved changes' : currentFile?.handle ? 'Saved; Save overwrites this file' : 'No unsaved changes';
  document.title = `${dirty ? '\u2022 ' : ''}${fileName()} \u2013 Graphscape`;
  const sel = view.getSelection();
  $('status').replaceChildren(
    h('span', { textContent: `${graph.nodes.length} nodes, ${graph.edges.length} edges, ${graph.directed ? 'directed' : 'undirected'}, ${view.getDimension().toUpperCase()}` }),
    h('span', { textContent: sel.nodes.length + sel.edges.length ? `${sel.nodes.length} nodes and ${sel.edges.length} edges selected` : '' }),
    h('span', { textContent: message || TOOL_HINT[tool] }),
    h('span', { class: 'warn', textContent: warning }),
  );
}

// ------------------------------------------------------------------ files

const LOSSY: Record<GraphFormat, string> = {
  json: '',
  graphml: 'Graphscape writes its own GraphML. Positions, colors, shapes, labels, URLs and weights are kept, but anything it does not model is lost, for example yEd bend points, ports, nested group containers, table nodes and custom node graphics.',
  gml: 'Graphscape writes its own GML. Attributes it does not model are lost.',
  dot: 'Graphscape writes its own DOT. Graphviz attributes it does not model (ranks, ports, most styles) are lost.',
  csv: 'A CSV edge list only stores edges: node colors, shapes, groups, positions and other node details are not saved.',
};

/** Small modal question with custom buttons; Esc and the backdrop answer "cancel". */
function ask(title: string, body: string, buttons: { label: string; value: string; primary?: boolean }[]): Promise<string> {
  return new Promise((resolve) => {
    const dlg = h('dialog', { class: 'ed-dialog ed-small', 'aria-label': title });
    const row = h('div', { class: 'ed-actions' }, ...buttons.map((b) => h('button', { class: b.primary ? 'primary' : '', textContent: b.label, onclick: () => dlg.close(b.value) })));
    dlg.append(h('div', { class: 'ed-dialog-body' }, h('h2', { class: 'ed-title', textContent: title }), h('p', { class: 'ed-pre', textContent: body }), row));
    dlg.addEventListener('close', () => {
      const v = dlg.returnValue || 'cancel';
      dlg.remove();
      resolve(v);
    });
    document.body.append(dlg);
    dlg.showModal();
    row.querySelector<HTMLElement>('button.primary')?.focus();
  });
}

const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';
const formatOf = (name: string): GraphFormat | undefined => {
  const ext = name.split('.').pop()?.toLowerCase() ?? '';
  return FORMATS.find((f) => f.extensions.includes(ext))?.id;
};
const pickerTypes = (first?: GraphFormat): { description: string; accept: Record<string, string[]> }[] =>
  [...FORMATS].sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0)).map((f) => ({ description: f.label, accept: { [f.mime]: f.extensions.map((e) => `.${e}`) } }));

function serializeCurrent(format: GraphFormat): string {
  const data = graph.toData();
  data.meta = { ...data.meta, dimension: view.getDimension() };
  return serializeGraph(data, format);
}

/** True when it is fine to replace the current graph: nothing unsaved, or the user saved or discarded it. */
async function guardDirty(): Promise<boolean> {
  if (!isDirty()) return true;
  const answer = await ask('Unsaved changes', `Do you want to save the changes to "${fileName()}" first?`, [
    { label: 'Save', value: 'save', primary: true },
    { label: "Don't save", value: 'discard' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (answer === 'save') return saveFile();
  return answer === 'discard';
}

async function writeTo(file: OpenFile): Promise<boolean> {
  if (!file.handle) return false;
  try {
    const writable = await file.handle.createWritable();
    await writable.write(serializeCurrent(file.format));
    await writable.close();
    savedSnapshot = history.current;
    warning = '';
    message = `Saved ${file.name}`;
    refreshChrome();
    return true;
  } catch (err) {
    warning = `Could not save ${file.name}: ${(err as Error).message}`;
    refreshChrome();
    return false;
  }
}

/** Save: writes to the file that was opened or saved before, otherwise behaves like Save as. */
async function saveFile(): Promise<boolean> {
  const f = currentFile;
  if (!f?.handle) return saveFileAs();
  if (!isDirty()) {
    message = 'No changes to save.';
    refreshChrome();
    return true;
  }
  if (f.fromDisk && !f.confirmed) {
    const answer = await ask(`Overwrite ${f.name}?`, `${f.format === 'json' ? '' : LOSSY[f.format] + '\n\n'}This replaces the file on disk with the current graph. You will not be asked again for this file during this session.`, [
      { label: 'Overwrite', value: 'ok', primary: true },
      { label: 'Save as\u2026', value: 'as' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (answer === 'as') return saveFileAs();
    if (answer !== 'ok') return false;
    f.confirmed = true;
  }
  return writeTo(f);
}

/** Save as: the system dialog chooses folder, name and format and asks before replacing an existing file. */
async function saveFileAs(): Promise<boolean> {
  const preferred = currentFile?.format ?? (formatSel.value as GraphFormat);
  if (canOverwrite && fsApi.showSaveFilePicker) {
    try {
      const ext = FORMATS.find((f) => f.id === preferred)!.extensions[0];
      const handle = await fsApi.showSaveFilePicker({ suggestedName: currentFile?.name ?? `${graph.meta.title || 'graph'}.${ext}`, types: pickerTypes(preferred) });
      const file: OpenFile = { name: handle.name, format: formatOf(handle.name) ?? preferred, handle, fromDisk: false, confirmed: true };
      currentFile = file;
      return writeTo(file);
    } catch (err) {
      if (!isAbort(err)) {
        warning = `Could not save: ${(err as Error).message}`;
        refreshChrome();
      }
      return false;
    }
  }
  // no file access in this browser: hand out a copy
  const info = FORMATS.find((f) => f.id === preferred)!;
  const name = currentFile?.name ?? `${graph.meta.title || 'graph'}.${info.extensions[0]}`;
  download(name, serializeCurrent(preferred), info.mime);
  currentFile = { name, format: preferred, fromDisk: false, confirmed: true };
  savedSnapshot = history.current;
  message = `Downloaded ${name}. This browser cannot overwrite files; Chrome and Edge can.`;
  refreshChrome();
  return true;
}

async function newGraph(): Promise<void> {
  if (!(await guardDirty())) return;
  loadGraphData({ directed: false, nodes: [], edges: [] });
}

async function openFile(): Promise<void> {
  if (canOverwrite && fsApi.showOpenFilePicker) {
    try {
      const [handle] = await fsApi.showOpenFilePicker({ multiple: false, mode: 'readwrite', types: pickerTypes() });
      await importFile(await handle.getFile(), handle);
    } catch (err) {
      if (!isAbort(err)) {
        warning = `Could not open: ${(err as Error).message}`;
        refreshChrome();
      }
    }
  } else $<HTMLInputElement>('file').click();
}

async function loadSample(file: string): Promise<void> {
  if (!(await guardDirty())) return;
  try {
    const res = await fetch(`samples/${file}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const { graph: data, warnings } = parseGraph(await res.text(), { filename: file });
    loadGraphData(data, `Loaded sample ${file}`);
    if (warnings.length) warning = `${warnings.length} import warning(s): ${warnings[0]}`;
    refreshChrome();
  } catch (err) {
    warning = `Could not load sample: ${(err as Error).message}`;
    refreshChrome();
  }
}

async function importFile(file: File, handle?: FsFileHandle): Promise<void> {
  if (!(await guardDirty())) return;
  try {
    const text = await file.text();
    const format = detectFormat(text, file.name);
    const directed = format === 'csv' ? confirm('This is an edge list. Treat edges as directed?') : false;
    const result = parseGraph(text, { filename: file.name, directed });
    loadGraphData(result.graph, `Opened ${file.name} (${result.format})`, {
      name: file.name,
      format: result.format as GraphFormat,
      handle,
      fromDisk: true,
      confirmed: false,
    });
    if (result.warnings.length) warning = `${result.warnings.length} import warning(s): ${result.warnings[0]}`;
    refreshChrome();
  } catch (err) {
    warning = `Import failed: ${(err as Error).message}`;
    refreshChrome();
  }
}

async function generate(): Promise<void> {
  if (!(await guardDirty())) return;
  const n = Number(prompt('Number of nodes (1 to 10000)', '200'));
  if (!Number.isFinite(n) || n < 1) return;
  const nodes = Math.min(10000, Math.floor(n));
  loadGraphData(generateClustered({ nodes, clusters: Math.max(2, Math.round(Math.sqrt(nodes) / 3)), avgDegree: 4, seed: Date.now() % 1e6 }), `Generated ${nodes} nodes`);
}

window.addEventListener('beforeunload', (e) => {
  if (isDirty() || cfgDirty()) {
    e.preventDefault();
    e.returnValue = '';
  }
});

$<HTMLInputElement>('file').addEventListener('change', (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (f) void importFile(f);
});
const stage = $('stage');
stage.addEventListener('dragover', (e) => { e.preventDefault(); stage.classList.add('drop'); });
stage.addEventListener('dragleave', () => stage.classList.remove('drop'));
stage.addEventListener('drop', (e) => {
  e.preventDefault();
  stage.classList.remove('drop');
  const f = e.dataTransfer?.files[0];
  if (!f) return;
  // Chrome and Edge hand out a file handle on drop; it must be requested during the event
  const item = e.dataTransfer?.items?.[0] as unknown as { getAsFileSystemHandle?: () => Promise<FsFileHandle | null> } | undefined;
  const pending = item?.getAsFileSystemHandle?.();
  void (async () => {
    let handle: FsFileHandle | undefined;
    try {
      const h2 = await pending;
      if (h2 && typeof h2.createWritable === 'function') handle = h2;
    } catch { /* no handle: opened read-only */ }
    await importFile(f, handle);
  })();
});

// ------------------------------------------------------------------ inspector

function field(label: string, control: HTMLElement): HTMLElement {
  return h('label', { class: 'ed-field' }, h('span', { textContent: label }), control);
}
function text(label: string, value: string | undefined, onChange: (v: string | undefined) => void, placeholder = ''): HTMLElement {
  const input = h('input', { type: 'text', value: value ?? '', placeholder, onchange: () => onChange(input.value === '' ? undefined : input.value) });
  return field(label, input);
}
function area(label: string, value: string | undefined, onChange: (v: string | undefined) => void, placeholder = '', rows = 2): HTMLElement {
  const ta = h('textarea', { value: value ?? '', placeholder, rows, onchange: () => onChange(ta.value === '' ? undefined : ta.value) });
  return field(label, ta);
}
function num(label: string, value: number | undefined, onChange: (v: number | undefined) => void, placeholder = ''): HTMLElement {
  const input = h('input', { type: 'number', value: value === undefined ? '' : String(value), placeholder, step: 'any', onchange: () => onChange(input.value === '' || !Number.isFinite(Number(input.value)) ? undefined : Number(input.value)) });
  return field(label, input);
}
function select(label: string, value: string, options: [string, string][], onChange: (v: string) => void): HTMLElement {
  const s = h('select', { onchange: () => onChange(s.value) }, ...options.map(([v, l]) => h('option', { value: v, textContent: l })));
  s.value = value;
  return field(label, s);
}
function check(label: string, value: boolean, onChange: (v: boolean) => void): HTMLElement {
  const i = h('input', { type: 'checkbox', checked: value, onchange: () => onChange(i.checked) });
  return field(label, i);
}
/** CSS color (also names such as "red") to `#RRGGBB`, or null. Hex and rgb() are handled without the browser. */
function toHexOrNull(text: string): string | null {
  const direct = normalizeColor(text);
  if (direct) return direct;
  // color names: let the browser decide; two different start values reveal an invalid name
  const probe = (start: string): string => {
    colorCtx.fillStyle = start;
    colorCtx.fillStyle = text;
    return colorCtx.fillStyle;
  };
  const a = probe('#010203');
  if (a !== probe('#fdfcfb')) return null;
  return normalizeColor(a);
}

/**
 * Color control: the native picker (kept), the color as one `#RRGGBB` string that can be copied and pasted,
 * the three components, a copy button and a button back to the theme color. All of them show the same value,
 * the stored color, not the shaded color of a lit 3D view.
 */
function color(label: string, value: string | undefined, shown: string | undefined, onChange: (v: string | undefined) => void): HTMLElement {
  const effective = cssToHex(value ?? shown).toUpperCase();
  const swatch = h('input', { type: 'color', value: effective.toLowerCase(), 'aria-label': `${label} picker`, title: 'Pick a color' });
  const hex = h('input', { type: 'text', class: 'ed-hex', value: effective, spellcheck: false, maxLength: 32, 'aria-label': `${label} as #RRGGBB`, title: 'The color as HTML/CSS hex string. Copy it, or paste or type one here (#RGB, #RRGGBB, rgb(r, g, b) or a color name).' });
  const comps = (['R', 'G', 'B'] as const).map((c, i) => {
    const input = h('input', { type: 'number', min: '0', max: '255', step: '1', class: 'ed-rgb', 'aria-label': `${label} ${c} (0 to 255)`, title: `${c} component, 0 to 255` });
    input.addEventListener('change', () => commit(rgbToHex(...(readComponents(i, Number(input.value))))));
    return input;
  });
  const readComponents = (index: number, v: number): Rgb => {
    const cur = hexToRgb(hex.value) ?? [0, 0, 0];
    cur[index] = Number.isFinite(v) ? v : cur[index];
    return cur;
  };
  const show = (hexString: string): void => {
    const up = hexString.toUpperCase();
    hex.value = up;
    swatch.value = up.toLowerCase();
    const rgb = hexToRgb(up) ?? [0, 0, 0];
    comps.forEach((c, i) => (c.value = String(rgb[i])));
    hex.classList.remove('bad');
  };
  const commit = (hexString: string): void => {
    show(hexString);
    onChange(hexString.toUpperCase());
  };
  show(effective);
  swatch.addEventListener('input', () => show(swatch.value));
  swatch.addEventListener('change', () => commit(swatch.value));
  hex.addEventListener('focus', () => hex.select());
  hex.addEventListener('change', () => {
    const parsed = toHexOrNull(hex.value);
    if (parsed) commit(parsed);
    else hex.classList.add('bad');
  });
  hex.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') hex.blur();
    if (e.key === 'Escape') {
      show(swatch.value);
      hex.blur();
    }
  });
  const copy = h('button', { textContent: 'Copy', title: 'Copy the color as #RRGGBB', onclick: async () => {
    try {
      await navigator.clipboard.writeText(hex.value);
      copy.textContent = 'Copied';
    } catch {
      hex.focus();
      hex.select();
      copy.textContent = 'Press Ctrl+C';
    }
    setTimeout(() => (copy.textContent = 'Copy'), 1400);
  } });
  const reset = h('button', { textContent: 'Default', title: 'Use the color from the theme or group', onclick: () => { onChange(undefined); show(cssToHex(shown)); } });
  const labels = ['R', 'G', 'B'];
  return h('div', { class: 'ed-field ed-field-top' },
    h('span', { textContent: label }),
    h('div', { class: 'ed-color' },
      h('div', { class: 'ed-row' }, swatch, hex, copy),
      h('div', { class: 'ed-row' }, ...comps.flatMap((c, i) => [h('span', { class: 'ed-rgb-label', textContent: labels[i] }), c])),
      h('div', { class: 'ed-row' }, reset),
    ),
  );
}
const same = <T>(items: T[]): T | undefined => (items.every((v) => v === items[0]) ? items[0] : undefined);

function renderNodes(ids: string[]): void {
  const nodes = ids.map((id) => graph.getNode(id)).filter((n): n is NodeData => !!n);
  if (!nodes.length) return;
  const one = nodes.length === 1 ? nodes[0] : null;
  const apply = (patch: Partial<Omit<NodeData, 'id'>>): void => {
    for (const n of nodes) graph.updateNode(n.id, patch);
    commit();
  };
  const el = $('inspector');
  el.replaceChildren(h('h2', { class: 'ed-title', textContent: one ? `Node ${one.id}` : `${nodes.length} nodes` }));
  if (one) {
    el.append(
      area('Label', one.label, (v) => apply({ label: v }), one.id),
      area('Subline', one.sublabel, (v) => apply({ sublabel: v }), 'second, smaller line'),
      h('p', { class: 'ed-hint', textContent: 'Press Enter for a line break inside the label.' }),
    );
  }
  el.append(
    text('Group', same(nodes.map((n) => n.group)), (v) => apply({ group: v }), nodes.length > 1 ? 'mixed' : ''),
    text('URL', same(nodes.map((n) => n.url)), (v) => apply({ url: v }), 'relative path, e.g. pages/a.html'),
    color('Color', same(nodes.map((n) => n.color)), view.getNodeStyle(nodes[0].id)?.color, (v) => apply({ color: v })),
    select('Shape', same(nodes.map((n) => n.shape)) ?? '', [['', 'default'], ...NODE_SHAPES.map((s) => [s, s] as [string, string])], (v) => apply({ shape: (v || undefined) as NodeShape | undefined })),
    num('Size', same(nodes.map((n) => n.size)), (v) => apply({ size: v }), String(view.getConfig().node.size)),
    check('Pinned', nodes.every((n) => n.pinned), (v) => apply({ pinned: v || undefined })),
  );
  if (one && one.shape === 'card') {
    const ta = h('textarea', { rows: 6, value: (one.body ?? []).join('\n'), onchange: () => apply({ body: ta.value === '' ? undefined : ta.value.split('\n') }) });
    el.append(field('Body', ta), h('p', { class: 'ed-hint', textContent: 'One line per row. A row with --- draws a separator.' }));
  }
  if (one) el.append(h('p', { class: 'ed-muted', textContent: `${graph.degree(one.id)} edge ends, position ${Math.round(one.x ?? 0)}, ${Math.round(one.y ?? 0)}` }));
  el.append(h('div', { class: 'ed-actions' },
    ...(one?.url ? [h('button', { textContent: 'Open link', onclick: () => view.openLink('node', one.id) })] : []),
    ...(nodes.length === 2 ? [h('button', { textContent: 'Connect', onclick: () => connect(nodes[0].id, nodes[1].id) })] : []),
    h('button', { class: 'danger', textContent: 'Delete', onclick: deleteSelection }),
  ));
}

function renderEdges(ids: string[]): void {
  const edges = ids.map((id) => graph.getEdge(id)).filter((e): e is EdgeData => !!e);
  if (!edges.length) return;
  const one = edges.length === 1 ? edges[0] : null;
  const apply = (patch: Partial<Omit<EdgeData, 'id'>>): void => {
    for (const e of edges) graph.updateEdge(e.id, patch);
    commit();
  };
  const el = $('inspector');
  const name = (id: string): string => graph.getNode(id)?.label ?? id;
  el.replaceChildren(h('h2', { class: 'ed-title', textContent: one ? `Edge ${name(one.source)} ${graph.isDirected(one) ? '\u2192' : '\u2014'} ${name(one.target)}` : `${edges.length} edges` }));
  const dirValue = (e: EdgeData): string => (e.directed === undefined ? 'inherit' : e.directed ? 'yes' : 'no');
  el.append(
    num('Weight', same(edges.map((e) => e.weight)), (v) => apply({ weight: v }), '1 (default)'),
    text('Label', same(edges.map((e) => e.label)), (v) => apply({ label: v })),
    text('URL', same(edges.map((e) => e.url)), (v) => apply({ url: v }), 'relative path'),
    color('Color', same(edges.map((e) => e.color)), view.getEdgeStyle(edges[0].id)?.color, (v) => apply({ color: v })),
    select('Direction', same(edges.map(dirValue)) ?? 'inherit', [['inherit', `graph default (${graph.directed ? 'directed' : 'undirected'})`], ['yes', 'directed'], ['no', 'undirected']], (v) => apply({ directed: v === 'inherit' ? undefined : v === 'yes' })),
    check('Dashed', edges.every((e) => e.dashed), (v) => apply({ dashed: v || undefined })),
    num('Width', same(edges.map((e) => e.width)), (v) => apply({ width: v }), String(view.getConfig().edge.width)),
  );
  el.append(h('div', { class: 'ed-actions' },
    ...(one ? [h('button', { textContent: 'Reverse', title: 'Swap source and target', onclick: () => { apply({ source: one.target, target: one.source }); renderInspector(); } })] : []),
    ...(one?.url ? [h('button', { textContent: 'Open link', onclick: () => view.openLink('edge', one.id) })] : []),
    h('button', { class: 'danger', textContent: 'Delete', onclick: deleteSelection }),
  ));
}

function renderGraphPanel(): void {
  const el = $('inspector');
  el.replaceChildren(
    h('h2', { class: 'ed-title', textContent: 'Graph' }),
    text('Title', graph.meta.title, (v) => { graph.meta.title = v; commit(); }, 'untitled'),
    check('Directed', graph.directed, (v) => { graph.setDirected(v); commit(); }),
    h('p', { class: 'ed-hint', textContent: 'Directed is the default for all edges; individual edges can override it.' }),
    select('3D rotation', view.getConfig().camera.rotation, [['orbit', 'Orbit (horizon stays level)'], ['free', 'Free (trackball)']], (v) => view.setConfig({ camera: { rotation: v as 'orbit' | 'free' } })),
    select('Force weights', view.getConfig().layout.weightMode, [['ignore', 'Ignore weights'], ['closer', 'Heavier = shorter'], ['longer', 'Heavier = longer']], (v) => view.setConfig({ layout: { weightMode: v as 'ignore' | 'closer' | 'longer' } })),
    h('p', { class: 'ed-hint', textContent: 'Edge weights as lengths in the force layout: similarity (heavier = shorter) or distance (heavier = longer). Applies the next time the force layout runs.' }),
    check('Weights', view.getConfig().weight.show !== 'never', (v) => { view.setConfig({ weight: { show: v ? 'auto' : 'never' } }); }),
    check('3D true colors', view.getConfig().render.trueColors, (v) => { view.setConfig({ render: { trueColors: v } }); }),
    h('p', { class: 'ed-hint', textContent: 'True colors draw 3D nodes without shading, so the colors on screen equal the node colors.' }),
    num('Arrow size', view.getConfig().edge.arrowSize, (v) => view.setConfig({ edge: { arrowSize: v ?? 7 } }), '7'),
    check('Group legend', view.getConfig().ui.legend, (v) => { view.setConfig({ ui: { legend: v } }); }),
    check('Perf. stats', view.getConfig().ui.stats, (v) => { view.setConfig({ ui: { stats: v } }); }),
    check('Width by weight', view.getConfig().edge.widthByWeight.enabled, (v) => { view.setConfig({ edge: { widthByWeight: { enabled: v } } }); }),
    h('h3', { class: 'ed-section', textContent: 'Skin and configuration' }),
    h('p', { class: 'ed-hint', textContent: 'Every option with an explanation, as JSON with comments. Edit and apply it, or save it as the skin file of your website.' }),
    h('div', { class: 'ed-actions' },
      h('button', { textContent: 'Edit configuration\u2026', onclick: openConfigDialog }),
      h('button', { textContent: 'Open\u2026', title: 'Open a configuration file', onclick: () => void openConfigFile() }),
    ),
    h('p', { class: 'ed-hint', textContent: 'Select a node or edge to edit it. The README lists every option as well.' }),
  );
}

// ------------------------------------------------------------------ configuration dialog (JSON with comments)

interface CfgFile {
  name: string;
  format: 'json' | 'jsonc';
  handle?: FsFileHandle;
  fromDisk: boolean;
  confirmed: boolean;
}
let cfgFile: CfgFile | null = null;
let cfgSaved: string | null = null;
let cfgTextEdited = false;

/** The configuration as a skin file contains it: only what differs from defaults and theme, without editor-only settings. */
function skinConfig(): Record<string, unknown> {
  const full = view.getConfig();
  const base = createConfig(mergeConfig(EDITOR_PRESETS, { theme: full.theme }));
  const skin = diffConfig(base, full);
  delete skin.dimension; // belongs to the graph (meta.dimension), not to the skin
  return full.theme !== 'light' ? { theme: full.theme, ...skin } : skin;
}
const skinJson = (): string => JSON.stringify(skinConfig());
const cfgDirty = (): boolean => cfgFile !== null && (cfgTextEdited || skinJson() !== cfgSaved);
const serializeSkin = (format: 'json' | 'jsonc'): string => (format === 'jsonc' ? configToJsonc(skinConfig()) : JSON.stringify(skinConfig(), null, 2) + '\n');

const cfgText = h('textarea', { class: 'ed-code ed-code-big', spellcheck: false, wrap: 'off', 'aria-label': 'Configuration', oninput: () => { cfgTextEdited = true; updateCfgLabel(); } });
const cfgMsg = h('p', { class: 'ed-hint ed-pre-line' });
const cfgFileLabel = h('span', { class: 'ed-file ed-file-grow' });
const cfgFormatSel = h('select', { title: 'File format for new files and downloads', 'aria-label': 'Configuration file format' },
  h('option', { value: 'jsonc', textContent: 'JSON with comments (.jsonc)' }), h('option', { value: 'json', textContent: 'JSON (.json)' }));
const cfgAll = h('input', { type: 'checkbox', checked: true, onchange: () => { applyConfigText(cfgText.value, true); fillConfig(); } });
const cfgDialog = h('dialog', { class: 'ed-dialog', 'aria-label': 'Configuration' },
  h('div', { class: 'ed-dialog-body' },
    h('h2', { class: 'ed-title', textContent: 'Configuration' }),
    h('p', { class: 'ed-muted', textContent: 'JSON with comments: // and /* */ are allowed, so is a trailing comma. Only values that differ from the defaults and the theme are kept when you apply or save. Settings the editor needs for itself (gizmo, links, no full screen button) are not part of a skin.' }),
    h('div', { class: 'ed-row' },
      cfgFileLabel,
      h('button', { textContent: 'Open\u2026', title: 'Open a configuration file', onclick: () => void openConfigFile() }),
      h('button', { textContent: 'Save', title: 'Save to the open file (Ctrl+S)', onclick: () => void saveConfig() }),
      h('button', { textContent: 'Save as\u2026', title: 'Save under a new name (Ctrl+Shift+S)', onclick: () => void saveConfigAs() }),
      cfgFormatSel,
    ),
    h('label', { class: 'ed-row' }, cfgAll, 'Show all options with explanations (otherwise only what you changed)'),
    cfgText,
    cfgMsg,
    h('div', { class: 'ed-actions' },
      h('button', { class: 'primary', textContent: 'Apply', onclick: () => { cfgMsg.textContent = applyConfigText(cfgText.value); cfgTextEdited = false; updateCfgLabel(); } }),
      h('button', { textContent: 'Reset to theme', title: 'Remove all your changes except the theme', onclick: () => { view.setUserConfig(mergeConfig(EDITOR_PRESETS, { theme: view.getConfig().theme }) as DeepPartial<GraphscapeConfig>); fillConfig(); cfgMsg.textContent = 'Reset.'; refreshChrome(); } }),
      h('button', { textContent: 'Close', onclick: () => void closeConfigDialog() }),
    ),
  ),
);
cfgDialog.addEventListener('cancel', (e) => {
  if (cfgTextEdited) {
    e.preventDefault();
    void closeConfigDialog();
  }
});
document.body.append(cfgDialog);

function updateCfgLabel(): void {
  cfgFileLabel.textContent = cfgFile ? `${cfgFile.name}${cfgDirty() ? ' \u2022' : ''}` : 'Not saved to a file';
  cfgFileLabel.title = cfgFile ? (cfgDirty() ? 'Unsaved changes' : 'Saved') : 'Use Save as to keep this configuration in a file';
}

function fillConfig(): void {
  cfgText.value = configToJsonc(cfgAll.checked ? view.getConfig() : view.getUserConfig());
  cfgTextEdited = false;
  updateCfgLabel();
}

/** Parses JSON with comments and applies it as the complete user configuration. Returns a message for the user. */
function applyConfigText(source: string, quiet = false): string {
  try {
    const parsed = parseJsonc(source) as DeepPartial<GraphscapeConfig>;
    const { config: clean, problems } = sanitizeConfig(parsed);
    const notes = [...describeUnknownKeys(parsed), ...problems.map((p) => p.message)];
    view.setUserConfig(minimalUserConfig(clean, EDITOR_PRESETS));
    themeSel.value = view.getConfig().theme;
    refreshChrome();
    updateCfgLabel();
    return notes.length ? `Applied, but:\n${notes.join('\n')}` : quiet ? '' : 'Applied.';
  } catch (err) {
    return `Not applied: ${(err as Error).message}`;
  }
}

/** Applies what was typed into the text; false (with a message) when it is not valid. */
function applyPending(): boolean {
  if (!cfgTextEdited) return true;
  const msg = applyConfigText(cfgText.value);
  cfgMsg.textContent = msg;
  if (msg.startsWith('Not applied')) return false;
  cfgTextEdited = false;
  return true;
}

async function closeConfigDialog(): Promise<void> {
  if (cfgTextEdited) {
    const answer = await ask('Apply your changes?', 'The configuration text has changes that were not applied.', [
      { label: 'Apply', value: 'apply', primary: true },
      { label: "Don't apply", value: 'discard' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (answer === 'cancel') return;
    if (answer === 'apply' && !applyPending()) return;
  }
  cfgTextEdited = false;
  cfgDialog.close();
}

const formatOfCfg = (name: string): 'json' | 'jsonc' => (/\.json$/i.test(name) ? 'json' : 'jsonc');
const cfgPickerTypes = (first: 'json' | 'jsonc'): { description: string; accept: Record<string, string[]> }[] => {
  const types = [
    { id: 'jsonc', description: 'Graphscape configuration (JSON with comments)', accept: { 'application/json': ['.jsonc'] } },
    { id: 'json', description: 'JSON', accept: { 'application/json': ['.json'] } },
  ];
  return types.sort((a, b) => (a.id === first ? -1 : b.id === first ? 1 : 0)).map(({ description, accept }) => ({ description, accept }));
};

async function writeConfig(f: CfgFile): Promise<boolean> {
  if (!f.handle) return false;
  try {
    const w = await f.handle.createWritable();
    await w.write(serializeSkin(f.format));
    await w.close();
    cfgSaved = skinJson();
    cfgMsg.textContent = `Saved ${f.name}`;
    updateCfgLabel();
    return true;
  } catch (err) {
    cfgMsg.textContent = `Could not save ${f.name}: ${(err as Error).message}`;
    return false;
  }
}

/** Save: writes to the configuration file opened or saved before; otherwise behaves like Save as. */
async function saveConfig(): Promise<boolean> {
  if (!applyPending()) return false;
  const f = cfgFile;
  if (!f?.handle) return saveConfigAs();
  if (skinJson() === cfgSaved) {
    cfgMsg.textContent = 'No changes to save.';
    return true;
  }
  if (f.fromDisk && !f.confirmed) {
    const answer = await ask(`Overwrite ${f.name}?`, 'This replaces the file with the current configuration. Comments you wrote yourself are replaced by the standard explanations, and values that equal the defaults are left out. You will not be asked again for this file during this session.', [
      { label: 'Overwrite', value: 'ok', primary: true },
      { label: 'Save as\u2026', value: 'as' },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (answer === 'as') return saveConfigAs();
    if (answer !== 'ok') return false;
    f.confirmed = true;
  }
  return writeConfig(f);
}

async function saveConfigAs(): Promise<boolean> {
  if (!applyPending()) return false;
  const preferred = cfgFile?.format ?? (cfgFormatSel.value as 'json' | 'jsonc');
  if (canOverwrite && fsApi.showSaveFilePicker) {
    try {
      const handle = await fsApi.showSaveFilePicker({ suggestedName: cfgFile?.name ?? `graphscape.config.${preferred}`, types: cfgPickerTypes(preferred) });
      const f: CfgFile = { name: handle.name, format: formatOfCfg(handle.name), handle, fromDisk: false, confirmed: true };
      cfgFile = f;
      return writeConfig(f);
    } catch (err) {
      if (!isAbort(err)) cfgMsg.textContent = `Could not save: ${(err as Error).message}`;
      return false;
    }
  }
  const name = cfgFile?.name ?? `graphscape.config.${preferred}`;
  download(name, serializeSkin(preferred), 'application/json');
  cfgFile = { name, format: preferred, fromDisk: false, confirmed: true };
  cfgSaved = skinJson();
  cfgMsg.textContent = `Downloaded ${name}. This browser cannot overwrite files; Chrome and Edge can.`;
  updateCfgLabel();
  return true;
}

async function loadConfigText(text: string, name: string, handle?: FsFileHandle): Promise<void> {
  const msg = applyConfigText(text);
  if (msg.startsWith('Not applied')) {
    cfgMsg.textContent = msg;
    warning = msg;
    refreshChrome();
    return;
  }
  cfgFile = { name, format: formatOfCfg(name), handle, fromDisk: true, confirmed: false };
  cfgSaved = skinJson();
  fillConfig();
  cfgMsg.textContent = msg === 'Applied.' ? `Opened ${name}` : `Opened ${name}. ${msg}`;
  warning = msg.startsWith('Applied, but') ? `${name}: some values were ignored, open Edit configuration to see which` : '';
  renderInspector();
}

async function guardConfigDirty(): Promise<boolean> {
  if (!cfgDirty()) return true;
  const answer = await ask('Unsaved configuration changes', `Do you want to save the changes to "${cfgFile?.name}" first?`, [
    { label: 'Save', value: 'save', primary: true },
    { label: "Don't save", value: 'discard' },
    { label: 'Cancel', value: 'cancel' },
  ]);
  if (answer === 'save') return saveConfig();
  return answer === 'discard';
}

async function openConfigFile(): Promise<void> {
  if (!(await guardConfigDirty())) return;
  if (canOverwrite && fsApi.showOpenFilePicker) {
    try {
      const [handle] = await fsApi.showOpenFilePicker({ multiple: false, mode: 'readwrite', types: cfgPickerTypes('jsonc') });
      await loadConfigText(await (await handle.getFile()).text(), handle.name, handle);
    } catch (err) {
      if (!isAbort(err)) cfgMsg.textContent = `Could not open: ${(err as Error).message}`;
    }
  } else $<HTMLInputElement>('cfgfile').click();
}

function openConfigDialog(): void {
  fillConfig();
  cfgMsg.textContent = '';
  if (!cfgDialog.open) cfgDialog.showModal();
}

function renderInspector(): void {
  const sel = view.getSelection();
  if (sel.nodes.length) renderNodes(sel.nodes);
  else if (sel.edges.length) renderEdges(sel.edges);
  else renderGraphPanel();
  refreshChrome();
}

$<HTMLInputElement>('cfgfile').addEventListener('change', async (e) => {
  const input = e.target as HTMLInputElement;
  const f = input.files?.[0];
  input.value = '';
  if (f) await loadConfigText(await f.text(), f.name);
});

// ------------------------------------------------------------------ wiring

view.on('selection', renderInspector);
view.on('gizmomode', ({ mode }) => { for (const b of gizmoBtns) b.setAttribute('aria-pressed', String(b.dataset.gizmo === mode)); });
view.on('backgroundclick', ({ position }) => { if (tool === 'add') addNodeAt(position); });
view.on('backgrounddblclick', ({ position }) => addNodeAt(position));
view.on('connect', ({ source, target }) => connect(source, target));
view.on('nodedragend', commit);
view.on('layoutstart', () => { stopBtn.disabled = false; });
view.on('layoutend', () => { stopBtn.disabled = true; refreshChrome(); });
view.on('dimensionchange', ({ dimension }) => {
  if (dimension === '3d' && view.isFlat() && graph.nodes.length > 1) void view.runLayout('force').then(commit);
  commit();
});
graph.events.on('change', () => { message = ''; refreshChrome(); });

window.addEventListener('keydown', (e) => {
  const t = e.target as HTMLElement;
  const mod = e.ctrlKey || e.metaKey;
  const key = e.key.toLowerCase();
  if (mod && !e.altKey && key === 's') {
    e.preventDefault();
    if (cfgDialog.open) void (e.shiftKey ? saveConfigAs() : saveConfig());
    else void (e.shiftKey ? saveFileAs() : saveFile());
    return;
  }
  if (mod && !e.altKey && key === 'o') { e.preventDefault(); void openFile(); return; }
  if (mod && !e.altKey && key === 'f') { e.preventDefault(); view.focusSearch(); return; }
  if (t.matches('input, textarea, select')) return;
  if (mod && key === 'z') { e.preventDefault(); restore(e.shiftKey ? history.redo() : history.undo()); }
  else if (mod && key === 'y') { e.preventDefault(); restore(history.redo()); }
  else if (mod && key === 'a') { e.preventDefault(); view.selectAll(); }
  else if (!mod && (key === 'delete' || key === 'backspace')) { e.preventDefault(); deleteSelection(); }
  else if (e.code === 'Numpad1') view.setViewDirection(mod ? 'back' : 'front');
  else if (e.code === 'Numpad3') view.setViewDirection(mod ? 'left' : 'right');
  else if (e.code === 'Numpad7') view.setViewDirection(mod ? 'bottom' : 'top');
  else if (!mod && key === 'v') setTool('select');
  else if (!mod && key === 'm') view.setGizmoMode('translate');
  else if (!mod && key === 'r') view.setGizmoMode('rotate');
  else if (!mod && key === 's') view.setGizmoMode('scale');
  else if (!mod && key === 'n') setTool('add');
  else if (!mod && key === 'e') setTool('connect');
  else if (!mod && key === 'f') view.fit();
  else if (key === 'escape') { setTool('select'); view.clearSelection(); }
});

// ------------------------------------------------------------------ views panel and start view

const AXIS_VIEWS: { name: ViewName; opposite: ViewName; label: string; key: string }[] = [
  { name: 'front', opposite: 'back', label: 'Front', key: 'Numpad 1' },
  { name: 'right', opposite: 'left', label: 'Right', key: 'Numpad 3' },
  { name: 'top', opposite: 'bottom', label: 'Top', key: 'Numpad 7' },
];
const cap = (s: string): string => s[0].toUpperCase() + s.slice(1);
const axisButtons = AXIS_VIEWS.map((v) =>
  h('button', {
    class: 'ed-view-btn',
    textContent: v.label,
    title: `${v.label} view, looking straight along an axis (${v.key}). Ctrl+click or Ctrl+${v.key}: ${cap(v.opposite)} view.`,
    onclick: (e: MouseEvent) => view.setViewDirection(e.ctrlKey || e.metaKey ? v.opposite : v.name),
  }),
);
const freeButton = h('button', { class: 'ed-view-btn', textContent: 'Free', title: 'Free view: back to the camera you had before choosing a fixed view. Drag the background to turn the view freely.', onclick: () => view.restoreFreeView() });
const axisGroup = h('div', { class: 'ed-views-group' }, ...axisButtons, freeButton);
const setStartButton = h('button', { class: 'ed-view-btn', textContent: 'Set start view', title: 'Store the current camera position with the graph. Viewers and the editor start with it when this graph is opened (JSON files only).', onclick: () => {
  graph.meta.view = view.getSavedView();
  commit();
  view.updateViewsMenu();
  message = 'Start view saved with the graph. Only the JSON format keeps it.';
  refreshChrome();
} });
const goStartButton = h('button', { class: 'ed-view-btn', textContent: 'Go to start', title: 'Move the camera back to the stored start view', onclick: () => { if (graph.meta.view) view.applySavedView(graph.meta.view, true); } });
const clearStartButton = h('button', { class: 'ed-view-btn', textContent: 'Remove', title: 'Remove the stored start view; the whole graph is fitted on opening again', onclick: () => {
  delete graph.meta.view;
  commit();
  view.updateViewsMenu();
} });
const viewSelect = h('select', { class: 'ed-view-select', title: 'Go to a saved view', 'aria-label': 'Saved views', onchange: () => {
  const name = viewSelect.value;
  viewSelect.value = '';
  if (name) view.goToNamedView(name);
} });
const saveViewButton = h('button', { class: 'ed-view-btn', textContent: 'Save view\u2026', title: 'Save the current camera position under a name. Viewers get a button with a menu of the saved views (JSON files only).', onclick: () => void saveViewAs() });
const manageViewsButton = h('button', { class: 'ed-view-btn', textContent: 'Manage\u2026', title: 'Rename, update or delete saved views and choose the start view', onclick: () => openViewsDialog() });

/** Small modal asking for one line of text. Resolves to the trimmed text, or null when cancelled or empty. */
function askText(title: string, label: string, initial: string, okLabel = 'OK'): Promise<string | null> {
  return new Promise((resolve) => {
    const input = h('input', { type: 'text', value: initial, maxLength: 80, 'aria-label': label });
    const dlg = h('dialog', { class: 'ed-dialog ed-small', 'aria-label': title });
    const ok = h('button', { class: 'primary', textContent: okLabel, onclick: () => dlg.close('ok') });
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        ok.click();
      }
    });
    dlg.append(h('div', { class: 'ed-dialog-body' },
      h('h2', { class: 'ed-title', textContent: title }),
      h('label', { class: 'ed-field' }, h('span', { textContent: label }), input),
      h('div', { class: 'ed-actions' }, ok, h('button', { textContent: 'Cancel', onclick: () => dlg.close('cancel') })),
    ));
    dlg.addEventListener('close', () => {
      const value = dlg.returnValue === 'ok' ? input.value.trim() : '';
      dlg.remove();
      resolve(value || null);
    });
    document.body.append(dlg);
    dlg.showModal();
    input.focus();
    input.select();
  });
}

function viewsChanged(note: string): void {
  commit();
  view.updateViewsMenu();
  message = note;
  refreshChrome();
}

/** Stores the current camera as a named view; an existing name is replaced after asking. */
async function saveViewAs(): Promise<void> {
  const list = [...(graph.meta.views ?? [])];
  const name = await askText('Save view', 'Name', `View ${list.length + 1}`, 'Save');
  if (!name) return;
  const at = list.findIndex((v) => v.name === name);
  if (at >= 0) {
    const answer = await ask(`Replace "${name}"?`, 'A saved view with this name exists. Replace it with the current camera position?', [
      { label: 'Replace', value: 'ok', primary: true },
      { label: 'Cancel', value: 'cancel' },
    ]);
    if (answer !== 'ok') return;
  }
  const saved = view.getSavedView();
  if (at >= 0) {
    if (sameSavedView(graph.meta.view, list[at].view)) graph.meta.view = saved; // the start view follows its entry
    list[at] = { name, view: saved };
  } else list.push({ name, view: saved });
  graph.meta.views = list;
  viewsChanged(`Saved view "${name}". Only the JSON format keeps saved views.`);
}

const viewsDialogList = h('div', { class: 'ed-views-list' });
const viewsDialog = h('dialog', { class: 'ed-dialog', 'aria-label': 'Saved views' },
  h('div', { class: 'ed-dialog-body' },
    h('h2', { class: 'ed-title', textContent: 'Saved views' }),
    h('p', { class: 'ed-muted', textContent: 'Viewers show these in a menu. The start view (marked with a dot) is where a viewer or the editor begins when this graph is opened. A page opens a view directly when its address ends in #name, for example graph.html#overview; hover a name to see its link ending. A view also remembers which groups were hidden.' }),
    viewsDialogList,
    h('div', { class: 'ed-actions' },
      h('button', { textContent: 'Save current view as new\u2026', onclick: async () => { await saveViewAs(); renderViewsDialog(); } }),
      h('button', { textContent: 'Close', onclick: () => viewsDialog.close() }),
    ),
  ),
);
document.body.append(viewsDialog);

function renderViewsDialog(): void {
  const list = graph.meta.views ?? [];
  const start = graph.meta.view;
  const row = (radio: HTMLElement, name: HTMLElement, buttons: HTMLElement[]): HTMLElement => h('div', { class: 'ed-views-row' }, radio, name, h('div', { class: 'ed-row' }, ...buttons));
  const radio = (checked: boolean, label: string, onPick: () => void): HTMLInputElement => h('input', { type: 'radio', name: 'startview', checked, title: label, 'aria-label': label, onchange: onPick });
  const rows: HTMLElement[] = [
    row(radio(!start, 'No start view', () => { delete graph.meta.view; viewsChanged('Start view removed.'); renderViewsDialog(); }), h('span', { class: 'ed-muted', textContent: 'No start view: the whole graph is fitted on opening' }), []),
  ];
  list.forEach((nv, i) => {
    const nameInput = h('input', { type: 'text', value: nv.name, maxLength: 80, 'aria-label': `Name of ${nv.name}`, title: `Link ending: #${viewSlug(nv.name)}` });
    nameInput.addEventListener('change', () => {
      const next = nameInput.value.trim();
      if (!next || list.some((v, j) => j !== i && v.name === next)) {
        nameInput.value = nv.name; // empty or already used
        return;
      }
      graph.meta.views = list.map((v, j) => (j === i ? { ...v, name: next } : v));
      viewsChanged(`Renamed to "${next}".`);
      renderViewsDialog();
    });
    rows.push(row(
      radio(sameSavedView(start, nv.view), `Use "${nv.name}" as the start view`, () => { graph.meta.view = { ...nv.view }; viewsChanged(`"${nv.name}" is the start view.`); renderViewsDialog(); }),
      nameInput,
      [
        h('button', { textContent: 'Go', title: 'Move the camera to this view', onclick: () => view.applySavedView(nv.view, true) }),
        h('button', { textContent: 'Update', title: 'Replace this view with the current camera position', onclick: () => {
          const saved = view.getSavedView();
          if (sameSavedView(graph.meta.view, nv.view)) graph.meta.view = saved;
          graph.meta.views = list.map((v, j) => (j === i ? { ...v, view: saved } : v));
          viewsChanged(`Updated "${nv.name}".`);
          renderViewsDialog();
        } }),
        h('button', { class: 'danger', textContent: 'Delete', onclick: () => {
          graph.meta.views = list.filter((_, j) => j !== i);
          if (!graph.meta.views.length) delete graph.meta.views;
          viewsChanged(`Deleted "${nv.name}".`);
          renderViewsDialog();
        } }),
      ],
    ));
  });
  if (!list.length) rows.push(h('p', { class: 'ed-muted', textContent: 'No saved views yet. Move the camera where you want it and use "Save current view as new".' }));
  viewsDialogList.replaceChildren(...rows);
}

function openViewsDialog(): void {
  renderViewsDialog();
  if (!viewsDialog.open) viewsDialog.showModal();
}

const viewsPanel = h('div', { class: 'ed-views', role: 'group', 'aria-label': 'Views' },
  axisGroup,
  h('div', { class: 'ed-views-group' }, setStartButton, goStartButton, clearStartButton),
  h('div', { class: 'ed-views-group' }, viewSelect, saveViewButton, manageViewsButton),
);
$('stage').append(viewsPanel);

function syncViewsPanel(): void {
  axisGroup.hidden = view.getDimension() !== '3d';
  const current = view.getViewDirection();
  AXIS_VIEWS.forEach((v, i) => {
    const b = axisButtons[i];
    b.textContent = current === v.opposite ? cap(v.opposite) : v.label;
    b.setAttribute('aria-pressed', String(current === v.name || current === v.opposite));
  });
  freeButton.setAttribute('aria-pressed', String(current === null));
  const has = !!graph.meta.view;
  goStartButton.disabled = !has;
  clearStartButton.disabled = !has;
  const names = (graph.meta.views ?? []).map((v) => v.name);
  const key = names.join('\u0000');
  if (viewSelect.dataset.names !== key) {
    viewSelect.dataset.names = key;
    viewSelect.replaceChildren(h('option', { value: '', textContent: names.length ? 'Saved views\u2026' : 'No saved views' }), ...names.map((n) => h('option', { value: n, textContent: n })));
    viewSelect.value = '';
  }
  viewSelect.disabled = names.length === 0;
}
view.on('camerachange', syncViewsPanel);
view.on('dimensionchange', syncViewsPanel);

void loadSample('social.json');
setTool('select');
renderInspector();
