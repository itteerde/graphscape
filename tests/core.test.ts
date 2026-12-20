import classesGraphml from '../public/samples/classes.graphml?raw';
import { describe, expect, it } from 'vitest';
import {
  Graph, computeLayout, generateMixedNetwork, viewMenuEntries, viewSlug, findViewByUrlName, parseNamedViews, sameSavedView, parseSavedView, framedHalfHeight, sanitizeConfig, describeUnknownKeys, suggest, minimalUserConfig, normalizeColor, rgbToHex, hexToRgb, describeLinkGesture, NodeSearchIndex, parseQuery, helpLines, CONFIG_DOCS, configToJsonc, diffConfig, findUnknownKeys, parseJsonc, createConfig, detectFormat, generateClustered, geometry, mergeConfig, parseGraph, resolveEdgeStyle,
  resolveNodeStyle, buildGroupIndex, resolveUrl, serializeGraph, ForceSimulation, undocumentedConfigPaths,
  type GraphData, type GraphFormat,
} from '../src/core/index';

const sample = (): GraphData => ({
  directed: true,
  meta: { title: 'Test' },
  nodes: [
    { id: 'a', label: 'Alpha', sublabel: 'first line\nsecond', x: 10, y: 20, group: 'g1', url: 'pages/a.html', color: '#112233', shape: 'diamond', size: 20 },
    { id: 'b', label: 'Beta', x: -5, y: 8, group: 'g2' },
    { id: 'c', x: 0, y: 0 },
  ],
  edges: [
    { id: 'e1', source: 'a', target: 'b', weight: 2.5, label: 'knows', url: 'x.html' },
    { id: 'e2', source: 'a', target: 'b' },
    { id: 'e3', source: 'b', target: 'b', weight: 3 },
    { id: 'e4', source: 'c', target: 'a', directed: false },
  ],
});

describe('Graph model', () => {
  it('supports multi edges, self loops and cascading removal', () => {
    const g = new Graph(sample());
    expect(g.nodes).toHaveLength(3);
    expect(g.edges).toHaveLength(4);
    expect(g.weightOf(g.getEdge('e2')!)).toBe(1);
    expect(g.isDirected(g.getEdge('e4')!)).toBe(false);
    expect(g.removeNode('b').sort()).toEqual(['e1', 'e2', 'e3']);
    expect(g.edges).toHaveLength(1);
  });

  it('emits change events and validates edges', () => {
    const g = new Graph();
    const kinds: string[] = [];
    g.events.on('change', (e) => kinds.push(e.kind));
    g.addNode({ id: 'x' });
    g.addNode({ id: 'y' });
    g.addEdge({ source: 'x', target: 'y' });
    g.setPositions([['x', [1, 2, 3]]]);
    expect(kinds).toEqual(['structure', 'structure', 'structure', 'position']);
    expect(() => g.addEdge({ source: 'x', target: 'nope' })).toThrow();
    expect(() => g.addNode({ id: 'x' })).toThrow();
  });

  it('updateNode removes fields set to undefined', () => {
    const g = new Graph(sample());
    g.updateNode('a', { color: undefined, label: 'New' });
    expect(g.getNode('a')!.color).toBeUndefined();
    expect(g.getNode('a')!.label).toBe('New');
  });
});

describe('format round trips', () => {
  const formats: GraphFormat[] = ['json', 'graphml', 'gml', 'dot'];
  for (const f of formats) {
    it(`keeps nodes, edges, weights, urls and directions (${f})`, () => {
      const text = serializeGraph(sample(), f);
      expect(detectFormat(text)).toBe(f);
      const { graph } = parseGraph(text);
      const g = new Graph(graph);
      expect(g.directed).toBe(true);
      expect(g.nodes.map((n) => n.id).sort()).toEqual(['a', 'b', 'c']);
      expect(g.edges).toHaveLength(4);
      const ab = g.edges.filter((e) => e.source === 'a' && e.target === 'b');
      expect(ab).toHaveLength(2);
      expect(ab.map((e) => g.weightOf(e)).sort()).toEqual([1, 2.5]);
      expect(g.edges.some((e) => e.source === 'b' && e.target === 'b')).toBe(true);
      expect(g.getNode('a')!.url).toBe('pages/a.html');
      expect(g.getNode('a')!.group).toBe('g1');
      expect(g.getNode('a')!.sublabel).toBe('first line\nsecond');
      expect(g.edges.find((e) => e.source === 'c')!.directed).toBe(false);
      expect(g.edges.find((e) => e.url === 'x.html')!.label).toBe('knows');
    });
  }

  it('keeps coordinates in json, gml and graphml', () => {
    for (const f of ['json', 'gml', 'graphml'] as GraphFormat[]) {
      const g = new Graph(parseGraph(serializeGraph(sample(), f)).graph);
      expect(g.getNode('a')!.x).toBeCloseTo(10, 1);
      expect(g.getNode('a')!.y).toBeCloseTo(20, 1);
    }
  });

  it('parses csv edge lists with and without header', () => {
    const a = parseGraph('source,target,weight\nx,y,2\ny,z\n', { format: 'csv', directed: true }).graph;
    expect(a.nodes).toHaveLength(3);
    expect(a.edges[0].weight).toBe(2);
    expect(a.directed).toBe(true);
    const b = parseGraph('x;y;3;friends\n"p ""q""";r\n', { format: 'csv' }).graph;
    expect(b.edges[0].weight).toBe(3);
    expect(b.edges[0].label).toBe('friends');
    expect(b.nodes.map((n) => n.id)).toContain('p "q"');
    const round = parseGraph(serializeGraph(sample(), 'csv'), { format: 'csv', directed: true }).graph;
    expect(round.edges).toHaveLength(4);
  });

  it('accepts d3 node-link and cytoscape json', () => {
    const d3 = parseGraph('{"nodes":[{"id":"a"},{"id":"b","group":"x"}],"links":[{"source":0,"target":1,"value":4}]}').graph;
    expect(d3.edges[0]).toMatchObject({ source: 'a', target: 'b', weight: 4 });
    const cy = parseGraph('{"elements":{"nodes":[{"data":{"id":"p"}},{"data":{"id":"q"}}],"edges":[{"data":{"source":"p","target":"q"}}]}}').graph;
    expect(cy.edges).toHaveLength(1);
  });

  it('parses DOT with chains, clusters and defaults', () => {
    const dot = `digraph G {
      rankdir=LR; node [shape=box];
      subgraph cluster_x { label="Team X"; a; b; }
      a -> b -> c [weight=3, label="go"];
      c -- d [dir=none];
      d [URL="pages/d.html", fillcolor="#ff0000"];
    }`;
    const g = new Graph(parseGraph(dot).graph);
    expect(g.directed).toBe(true);
    expect(g.nodes).toHaveLength(4);
    expect(g.getNode('a')!.group).toBe('Team X');
    expect(g.getNode('a')!.shape).toBe('rectangle');
    expect(g.edges).toHaveLength(3);
    expect(g.edges[1].weight).toBe(3);
    expect(g.edges[2].directed).toBe(false);
    expect(g.getNode('d')!.url).toBe('pages/d.html');
  });

  it('imports a yEd GraphML file with UML class nodes, arrows and self loops', () => {
    const text = classesGraphml;
    expect(detectFormat(text, 'classes.graphml')).toBe('graphml');
    const { graph } = parseGraph(text);
    const g = new Graph(graph);
    expect(g.directed).toBe(true);
    expect(g.nodes).toHaveLength(4);
    const shape = g.getNode('n0')!;
    expect(shape.shape).toBe('card');
    expect(shape.label).toBe('Shape');
    expect(shape.url).toBe('docs/shape.html');
    expect(shape.body).toContain('---');
    expect(shape.body).toContain('+ area(): double');
    expect(shape.x).toBeCloseTo((150 + 65) * 0.5, 1);
    expect(shape.y).toBeCloseTo(-(30 + 45) * 0.5, 1);
    expect(g.getNode('n3')!.shape).toBe('circle');
    expect(g.getNode('n3')!.color).toBe('#FF9999');
    expect(g.edges).toHaveLength(4);
    expect(g.getEdge('e0')!.label).toBe('extends');
    expect(g.getEdge('e2')!.dashed).toBe(true);
    expect(g.getEdge('e3')!.directed).toBe(false);
    expect(g.getEdge('e3')!.source).toBe('n3');
  });

  it('rejects malformed input with a clear error', () => {
    expect(() => parseGraph('<graphml><graph>', { format: 'graphml' })).toThrow();
    expect(() => parseGraph('graph [ node [ id 1 ', { format: 'gml' })).toThrow();
    expect(() => parseGraph('digraph { a -> ', { format: 'dot' })).toThrow();
  });
});

describe('urls', () => {
  const policy = { baseUrl: '', allowAbsolute: false };
  it('allows relative paths and blocks scripts and absolute urls by default', () => {
    expect(resolveUrl('pages/a.html', policy)).toBe('pages/a.html');
    expect(resolveUrl('javascript:alert(1)', policy)).toBeNull();
    expect(resolveUrl('java\tscript:alert(1)', { ...policy, allowAbsolute: true })).toBeNull();
    expect(resolveUrl('https://example.com', policy)).toBeNull();
    expect(resolveUrl('https://example.com', { ...policy, allowAbsolute: true })).toBe('https://example.com');
    expect(resolveUrl('data:text/html,x', { ...policy, allowAbsolute: true })).toBeNull();
    expect(resolveUrl('./a.html', { baseUrl: 'content/', allowAbsolute: false })).toBe('content/a.html');
  });
});

describe('edge geometry', () => {
  const body = (x: number, y: number, r = 7): geometry.Body => ({ pos: [x, y, 0], hw: r, hh: r, ellipse: true });
  const opts = { spacing: 16, segments: 16, dim3: false, loopScale: 0.9 };

  it('clips straight edges to the node boundaries', () => {
    const p = geometry.edgePath(body(0, 0), body(100, 0), 0, 1, false, false, opts);
    expect(p).toHaveLength(2);
    expect(p[0][0]).toBeCloseTo(7, 1);
    expect(p[1][0]).toBeCloseTo(93, 1);
  });

  it('spreads parallel edges symmetrically', () => {
    const mid = (i: number): number => geometry.pointAtFraction(geometry.edgePath(body(0, 0), body(100, 0), i, 3, false, false, opts), 0.5)[1];
    expect(mid(1)).toBeCloseTo(0, 3);
    expect(mid(0)).toBeCloseTo(-mid(2), 3);
    expect(Math.abs(mid(0))).toBeGreaterThan(5);
  });

  it('draws self loops outside the node', () => {
    const b = body(0, 0);
    const p = geometry.edgePath(b, b, 0, 1, false, true, opts);
    expect(p.length).toBeGreaterThan(8);
    for (const q of p) expect(geometry.inside(q, b, false)).toBe(false);
  });

  it('shortens the end of a path for arrow heads', () => {
    const s = geometry.shortenEnd([[0, 0, 0], [10, 0, 0], [20, 0, 0]], 5);
    expect(s[s.length - 1][0]).toBeCloseTo(15, 5);
    expect(geometry.tipOf([[0, 0, 0], [0, 4, 0]]).dir).toEqual([0, 1, 0]);
  });
});

describe('layouts', () => {
  it('force layout pulls neighbours together and separates components', () => {
    const g = new Graph({
      nodes: ['a', 'b', 'c', 'x', 'y'].map((id) => ({ id })),
      edges: [{ id: '1', source: 'a', target: 'b' }, { id: '2', source: 'b', target: 'c' }, { id: '3', source: 'x', target: 'y' }],
    });
    const p = computeLayout(g, 'force', { dimension: '2d', idealLength: 50, iterations: 400 });
    const d = (u: string, v: string): number => geometry.dist3(p.get(u)!, p.get(v)!);
    for (const v of p.values()) expect(v.every(Number.isFinite)).toBe(true);
    expect(d('a', 'b')).toBeLessThan(d('a', 'x'));
    expect(p.get('a')![2]).toBe(0);
    const p3 = computeLayout(g, 'force', { dimension: '3d', iterations: 100 });
    expect(Math.abs(p3.get('a')![2]) + Math.abs(p3.get('b')![2]) + Math.abs(p3.get('c')![2])).toBeGreaterThan(0);
  });

  it('force layout scales to thousands of nodes (grid repulsion)', () => {
    const g = new Graph(generateClustered({ nodes: 2000, avgDegree: 3, seed: 3 }));
    const sim = new ForceSimulation(g, { dimension: '2d', idealLength: 40, gravity: 0.05, weightMode: 'ignore', seed: 1 });
    for (let i = 0; i < 5; i++) sim.step();
    expect(sim.entries().every(([, v]) => v.every(Number.isFinite))).toBe(true);
  });

  it('layered layout orders edges downwards, even with cycles', () => {
    const g = new Graph({
      directed: true,
      nodes: ['r', 'a', 'b', 'c', 'd'].map((id) => ({ id })),
      edges: [['r', 'a'], ['r', 'b'], ['a', 'c'], ['b', 'c'], ['c', 'd'], ['d', 'a']].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t })),
    });
    const p = computeLayout(g, 'layered', { spacing: 40 });
    expect(p.get('r')![1]).toBeGreaterThan(p.get('a')![1]);
    expect(p.get('a')![1]).toBeGreaterThan(p.get('c')![1]);
    expect(p.get('c')![1]).toBeGreaterThan(p.get('d')![1]);
  });

  it('circle, grid, sphere and random place every node', () => {
    const g = new Graph(generateClustered({ nodes: 30, seed: 2 }));
    for (const name of ['circle', 'grid', 'sphere', 'random'] as const) expect(computeLayout(g, name, { dimension: '3d' }).size).toBe(30);
  });
});

describe('configuration and styling', () => {
  it('merges defaults, theme and user patch in that order', () => {
    const c = createConfig({ theme: 'dark', node: { size: 30 } });
    expect(c.background.color).toBe('#14181d');
    expect(c.node.size).toBe(30);
    expect(c.node.shape).toBe('circle');
    expect(mergeConfig({ a: { b: 1, c: 2 } }, { a: { b: 5 } })).toEqual({ a: { b: 5, c: 2 } });
    expect(createConfig().interaction.gizmo).toBe(false);
    expect(createConfig({ interaction: { gizmo: true }, gizmo: { snapRotate: 5 } }).gizmo).toEqual({ size: 0.9, space: 'world', snapTranslate: 10, snapRotate: 5, snapScale: 0.1 });
  });

  it('resolves styles: palette < rules < element values', () => {
    const cfg = createConfig({
      groups: { colors: { g2: '#00ff00' } },
      rules: [{ target: 'node', match: { group: 'g1' }, style: { shape: 'hexagon' } }, { target: 'edge', match: (e) => (e as { weight?: number }).weight === 2.5, style: { dashed: true } }],
    });
    const g = new Graph(sample());
    const idx = buildGroupIndex(g);
    const a = resolveNodeStyle(g.getNode('a')!, cfg, idx);
    expect(a.shape).toBe('diamond');
    expect(a.color).toBe('#112233');
    expect(a.size).toBe(20);
    expect(resolveNodeStyle(g.getNode('b')!, cfg, idx).color).toBe('#00ff00');
    expect(resolveEdgeStyle(g.getEdge('e1')!, 2.5, cfg, { min: 1, max: 3 }).dashed).toBe(true);
    const w = createConfig({ edge: { widthByWeight: { enabled: true, min: 1, max: 5 } } });
    expect(resolveEdgeStyle(g.getEdge('e2')!, 1, w, { min: 1, max: 3 }).width).toBe(1);
    expect(resolveEdgeStyle(g.getEdge('e3')!, 3, w, { min: 1, max: 3 }).width).toBe(5);
  });
});

describe('placement layouts respect node boxes', () => {
  const boxes = (g: Graph): Map<string, { w: number; h: number }> => new Map(g.nodes.map((n) => [n.id, { w: 60, h: 40 }]));
  const minDist = (p: Map<string, [number, number, number]>): number => {
    const v = [...p.values()];
    let m = Infinity;
    for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) m = Math.min(m, geometry.dist3(v[i], v[j]));
    return m;
  };

  it('circle and grid keep neighbours apart by at least the box size', () => {
    const g = new Graph(generateClustered({ nodes: 30, seed: 4 }));
    expect(minDist(computeLayout(g, 'circle', { boxes: boxes(g), gap: 12 }))).toBeGreaterThan(58);
    expect(minDist(computeLayout(g, 'grid', { boxes: boxes(g), gap: 12 }))).toBeGreaterThan(50);
  });

  it('layered layout leaves room between wide boxes in the same layer', () => {
    const g = new Graph({
      directed: true,
      nodes: ['r', 'a', 'b', 'c'].map((id) => ({ id })),
      edges: [['r', 'a'], ['r', 'b'], ['r', 'c']].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t })),
    });
    const p = computeLayout(g, 'layered', { boxes: new Map(g.nodes.map((n) => [n.id, { w: 100, h: 30 }])), gap: 10 });
    expect(Math.abs(p.get('a')![0] - p.get('b')![0])).toBeGreaterThan(109);
  });
});

describe('tree layout', () => {
  it('centers parents over their children and never overlaps subtrees', () => {
    const g = new Graph({
      directed: true,
      nodes: ['root', 'a', 'b', 'a1', 'a2', 'a3', 'b1', 'x'].map((id) => ({ id })),
      edges: [['root', 'a'], ['root', 'b'], ['a', 'a1'], ['a', 'a2'], ['a', 'a3'], ['b', 'b1'], ['b1', 'x'], ['x', 'root']].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t })),
    });
    const boxes = new Map(g.nodes.map((n) => [n.id, { w: 50, h: 30 }]));
    const p = computeLayout(g, 'tree', { boxes, gap: 10 });
    const x = (id: string): number => p.get(id)![0];
    const y = (id: string): number => p.get(id)![1];
    expect(x('a')).toBeCloseTo((x('a1') + x('a3')) / 2, 5);
    expect(x('root')).toBeCloseTo((x('a') + x('b')) / 2, 5);
    expect(y('root')).toBeGreaterThan(y('a'));
    expect(y('a')).toBeGreaterThan(y('a1'));
    expect(y('a1')).toBe(y('b1'));
    expect(x('a3')).toBeLessThan(x('b1'));
    expect(x('a2') - x('a1')).toBeGreaterThan(59);
    const lr = computeLayout(g, 'tree', { boxes, gap: 10, direction: 'LR' });
    expect(lr.get('root')![0]).toBeLessThan(lr.get('a')![0]);
  });

  it('handles forests, cycles without entry and undirected graphs', () => {
    const cyc = new Graph({ directed: true, nodes: ['a', 'b', 'c'].map((id) => ({ id })), edges: [['a', 'b'], ['b', 'c'], ['c', 'a']].map(([s, t], i) => ({ id: `e${i}`, source: s, target: t })) });
    expect(computeLayout(cyc, 'tree').size).toBe(3);
    const star = new Graph({ nodes: ['hub', 's1', 's2', 's3'].map((id) => ({ id })), edges: ['s1', 's2', 's3'].map((t, i) => ({ id: `e${i}`, source: t, target: 'hub' })) });
    const p = computeLayout(star, 'tree');
    expect(p.get('hub')![1]).toBeGreaterThan(p.get('s1')![1]);
    const big = new Graph(generateClustered({ nodes: 800, directed: true, seed: 5 }));
    expect([...computeLayout(big, 'tree').values()].every((v) => v.every(Number.isFinite))).toBe(true);
  });
});

describe('mixed network generator', () => {
  it('creates the requested node count with very different degrees', () => {
    const data = generateMixedNetwork({ nodes: 1200, seed: 7 });
    expect(data.nodes).toHaveLength(1200);
    const g = new Graph(data);
    const deg = new Map(g.nodes.map((n) => [n.id, 0]));
    for (const e of g.edges) {
      deg.set(e.source, deg.get(e.source)! + 1);
      deg.set(e.target, deg.get(e.target)! + 1);
    }
    const degrees = [...deg.values()];
    expect(Math.max(...degrees)).toBeGreaterThan(15);
    expect(degrees.filter((d) => d === 0).length).toBeGreaterThan(20);
    expect(g.nodes.filter((n) => n.group === 'Cliques' && deg.get(n.id)! >= 2).length).toBeGreaterThan(200);
    expect(g.edges.some((e) => e.source === e.target)).toBe(true);
    const pairs = new Set<string>();
    let parallel = 0;
    for (const e of g.edges) {
      const k = e.source < e.target ? `${e.source}|${e.target}` : `${e.target}|${e.source}`;
      if (pairs.has(k)) parallel++;
      pairs.add(k);
    }
    expect(parallel).toBeGreaterThan(2);
    expect(JSON.stringify(generateMixedNetwork({ nodes: 1200, seed: 7 }))).toBe(JSON.stringify(data));
    expect(generateMixedNetwork({ nodes: 60, seed: 1 }).nodes).toHaveLength(60);
  });
});

describe('commented configuration (JSON with comments)', () => {
  it('documents every option of the defaults', () => {
    expect(undocumentedConfigPaths()).toEqual([]);
    expect(Object.keys(CONFIG_DOCS).length).toBeGreaterThan(100);
  });

  it('writes the full configuration with explanations and reads it back unchanged', () => {
    const cfg = createConfig({ theme: 'dark', groups: { colors: { Sales: '#e0b872' } }, rules: [{ target: 'node', match: { group: 'x' }, style: { shape: 'diamond' } }] });
    const text = configToJsonc(cfg);
    expect(text).toContain('// Diameter in world units.');
    expect(text).toContain('// Full screen / back button');
    expect(JSON.stringify(parseJsonc(text))).toBe(JSON.stringify(cfg));
  });

  it('strips comments and trailing commas but keeps strings intact', () => {
    const v = parseJsonc('{ "a": "http://x // not a comment", // c\n "b": [1, 2,], /* block */ "c": { "d": 1, }, }') as { a: string; b: number[]; c: { d: number } };
    expect(v.a).toBe('http://x // not a comment');
    expect(v.b).toEqual([1, 2]);
    expect(v.c.d).toBe(1);
    expect(() => parseJsonc('{ "a": }')).toThrow();
  });

  it('reduces a full configuration to what differs from defaults and theme', () => {
    const base = createConfig({ theme: 'dark' });
    const edited = JSON.parse(JSON.stringify(base));
    edited.node.size = 20;
    edited.ui.fullscreen = false;
    edited.groups.colors.Sales = '#fff';
    expect(diffConfig(base, edited)).toEqual({ node: { size: 20 }, groups: { colors: { Sales: '#fff' } }, ui: { fullscreen: false } });
    expect(diffConfig(base, JSON.parse(JSON.stringify(base)))).toEqual({});
  });

  it('finds typos but allows user chosen keys', () => {
    expect(findUnknownKeys({ node: { sizee: 1, size: 2 }, foo: 2, groups: { colors: { Anything: '#fff' } }, ui: { cssVars: { custom: 'x' } } })).toEqual(['node.sizee', 'foo']);
  });

  it('shows the full screen button by default and lets it be removed', () => {
    expect(createConfig().ui.fullscreen).toBe(true);
    expect(createConfig({ ui: { fullscreen: false } }).ui.fullscreen).toBe(false);
  });
});

describe('link discoverability', () => {
  it('opens links with Ctrl-click by default and offers badge, hint and chip', () => {
    const c = createConfig();
    expect(c.interaction.openLinks).toBe('ctrl-click');
    expect(c.links.badge).toBe(true);
    expect(c.links.hint).toBe(true);
    expect(c.links.chip).toBe(true);
    expect(c.links.chipLabel).toBe('Open page');
  });

  it('names the gesture for tooltips', () => {
    expect(describeLinkGesture('ctrl-click')).toBe('Ctrl+click');
    expect(describeLinkGesture('ctrl-click', true)).toBe('Cmd+click');
    expect(describeLinkGesture('click')).toBe('Click');
    expect(describeLinkGesture('dblclick')).toBe('Double-click');
    expect(describeLinkGesture('never')).toBe('');
  });
});

describe('edge weights in the force layout', () => {
  const path = (): Graph =>
    new Graph({
      nodes: ['a', 'b', 'c'].map((id) => ({ id })),
      edges: [{ id: 'e1', source: 'a', target: 'b', weight: 1 }, { id: 'e2', source: 'b', target: 'c', weight: 4 }],
    });
  const lengths = (mode: 'ignore' | 'closer' | 'longer'): [number, number] => {
    const p = computeLayout(path(), 'force', { dimension: '2d', idealLength: 50, iterations: 800, weightMode: mode });
    return [geometry.dist3(p.get('a')!, p.get('b')!), geometry.dist3(p.get('b')!, p.get('c')!)];
  };

  it('ignores weights by default', () => {
    const [ab, bc] = lengths('ignore');
    expect(Math.abs(ab - bc)).toBeLessThan(Math.min(ab, bc) * 0.15);
  });

  it('"longer" makes heavy edges long (distance semantics)', () => {
    const [ab, bc] = lengths('longer');
    expect(bc / ab).toBeGreaterThan(2);
  });

  it('"closer" makes heavy edges short (similarity semantics)', () => {
    const [ab, bc] = lengths('closer');
    expect(ab / bc).toBeGreaterThan(2);
  });
});

describe('node search', () => {
  const g = new Graph({
    nodes: [
      { id: 'n1', label: 'Ada Lovelace', group: 'Engineering', tags: ['math'], props: { year: 1815 } },
      { id: 'n2', label: 'Grace Hopper', sublabel: 'Compiler pioneer', group: 'Engineering', url: 'pages/grace.html' },
      { id: 'n3', label: 'Eva', group: 'Design Team' },
      { id: 'n4', label: 'Adam', group: 'Sales' },
    ],
    edges: [],
  });
  const index = new NodeSearchIndex(g);

  it('finds substrings in labels, sublabels, ids and groups, ignoring case', () => {
    expect(index.search('ada').ids).toEqual(['n1', 'n4']);
    expect(index.search('PIONEER').ids).toEqual(['n2']);
    expect(index.search('n3').ids).toEqual(['n3']);
    expect(index.search('engineer').ids).toEqual(['n1', 'n2']);
  });

  it('selects whole groups with a field prefix, quotes and several terms', () => {
    expect(index.search('group:sales').ids).toEqual(['n4']);
    expect(index.search('group:"design team"').ids).toEqual(['n3']);
    expect(index.search('group:engineering grace').ids).toEqual(['n2']);
    expect(index.search('tag:math').ids).toEqual(['n1']);
    expect(index.search('1815').ids).toEqual(['n1']);
    expect(index.search('pages/').ids).toEqual([]);
    expect(index.search('url:pages/').ids).toEqual(['n2']);
  });

  it('ignores terms shorter than minChars and reports it', () => {
    const r = index.search('a');
    expect(r.ids).toEqual([]);
    expect(r.tooShort).toBe(true);
    expect(index.search('a', { minChars: 1 }).ids.length).toBeGreaterThan(0);
    expect(index.search('').tooShort).toBe(false);
    expect(parseQuery('http://x a:b')).toEqual([{ field: undefined, term: 'http://x' }, { field: undefined, term: 'a:b' }]);
  });

  it('stays fast for 10000 nodes', () => {
    const big = new Graph(generateClustered({ nodes: 10000, seed: 3 }));
    const idx = new NodeSearchIndex(big);
    const t0 = Date.now();
    for (let i = 0; i < 20; i++) idx.search('group 7 n12');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(idx.search('group:"group 1"').ids.length).toBeGreaterThan(100);
  });
});

describe('help lines', () => {
  it('lists only controls that exist', () => {
    const text = (c = createConfig()): string => helpLines(c).map((l) => `${l.keys} ${l.text}`).join('\n');
    expect(text()).toContain('Ctrl+click');
    expect(text()).toContain('Open page');
    expect(text()).toContain('Search box');
    expect(text()).toContain('Esc');
    expect(text()).toContain('Pan');
    expect(text(createConfig({ dimension: '3d' }))).toContain('Rotate');
    expect(text(createConfig({ interaction: { openLinks: 'never' } }))).not.toContain('Open the linked page');
    expect(text(createConfig({ ui: { search: false, fullscreen: false } }))).not.toContain('Search box');
    expect(text(createConfig({ interaction: { gizmo: true } }))).toContain('handles');
    expect(text()).toContain('Group legend');
    expect(text(createConfig({ ui: { legend: false } }))).not.toContain('Group legend');
    expect(text(createConfig())).not.toContain('handles');
  });
});

describe('legend and stats options', () => {
  it('shows the legend by default and keeps the stats overlay off', () => {
    const c = createConfig();
    expect(c.ui.legend).toBe(true);
    expect(c.ui.stats).toBe(false);
    expect(createConfig({ ui: { stats: true } }).ui.stats).toBe(true);
  });
});

describe('colors as #RRGGBB', () => {
  it('reads what people paste and type', () => {
    expect(normalizeColor('#4e79a7')).toBe('#4E79A7');
    expect(normalizeColor('4e79a7')).toBe('#4E79A7');
    expect(normalizeColor('  #abc ')).toBe('#AABBCC');
    expect(normalizeColor('#4e79a7cc')).toBe('#4E79A7');
    expect(normalizeColor('rgb(78, 121, 167)')).toBe('#4E79A7');
    expect(normalizeColor('rgb(78 121 167)')).toBe('#4E79A7');
    expect(normalizeColor('rgba(78,121,167,0.5)')).toBe('#4E79A7');
    expect(normalizeColor('rgb(300, 0, 0)')).toBe('#FF0000');
    expect(normalizeColor('red')).toBeNull();
    expect(normalizeColor('#12')).toBeNull();
    expect(normalizeColor('')).toBeNull();
  });

  it('converts between components and the hex string', () => {
    expect(rgbToHex(78, 121, 167)).toBe('#4E79A7');
    expect(rgbToHex(-5, 255.4, 0.6)).toBe('#00FF01');
    expect(hexToRgb('#4E79A7')).toEqual([78, 121, 167]);
    expect(hexToRgb('4E79A7')).toBeNull();
    expect(createConfig().render.trueColors).toBe(false);
  });
});

describe('automatic outline color', () => {
  it('defaults to "auto" in the light and dark themes and stays settable', () => {
    expect(createConfig().node.borderColor).toBe('auto');
    expect(createConfig({ theme: 'dark' }).node.borderColor).toBe('auto');
    expect(createConfig({ theme: 'blueprint' }).node.borderColor).toBe('#f4d35e');
    expect(createConfig({ node: { borderColor: '#000000' } }).node.borderColor).toBe('#000000');
    const g = new Graph(sample());
    const style = resolveNodeStyle(g.getNode('b')!, createConfig(), buildGroupIndex(g));
    expect(style.borderColor).toBe('auto');
  });
});

describe('applying a skin file keeps its theme', () => {
  it('keeps "dark" from a partial skin and drops values equal to the defaults', () => {
    const skin = { theme: 'dark', node: { borderWidth: 0.3, size: 14 }, interaction: { openLinks: 'ctrl-click' }, camera: { rotation: 'free' } };
    const user = minimalUserConfig(skin as never);
    expect(user.theme).toBe('dark');
    expect(createConfig(user).background.color).toBe('#14181d');
    expect(user.node).toEqual({ borderWidth: 0.3 });
    expect(user.camera).toEqual({ rotation: 'free' });
  });

  it('survives a round trip of the full configuration text of a non-default theme', () => {
    const full = createConfig({ theme: 'blueprint', edge: { width: 3 } });
    const user = minimalUserConfig(JSON.parse(JSON.stringify(full)));
    expect(user.theme).toBe('blueprint');
    expect(JSON.stringify(createConfig(user))).toBe(JSON.stringify(full));
  });

  it('merges presets underneath, and lets the file override them', () => {
    const presets = { interaction: { gizmo: true }, ui: { fullscreen: false } };
    const kept = minimalUserConfig({ theme: 'dark' } as never, presets as never);
    expect(createConfig(kept).interaction.gizmo).toBe(true);
    expect(createConfig(kept).ui.fullscreen).toBe(false);
    const off = minimalUserConfig({ interaction: { gizmo: false } } as never, presets as never);
    expect(createConfig(off).interaction.gizmo).toBe(false);
    expect(minimalUserConfig({} as never).theme).toBeUndefined();
  });
});

describe('configuration value checks', () => {
  it('accepts the complete default configuration and every built-in theme without complaint', () => {
    expect(sanitizeConfig(createConfig()).problems).toEqual([]);
    for (const name of ['light', 'dark', 'blueprint']) expect(sanitizeConfig(createConfig({ theme: name })).problems).toEqual([]);
    expect(sanitizeConfig({ rules: [{ target: 'node', match: () => true, style: { color: '#fff' } }] }).problems).toEqual([]);
  });

  it('flags "_self" with a suggestion and drops it', () => {
    const r = sanitizeConfig({ links: { target: '_self', allowAbsolute: true }, theme: 'dark' });
    expect(r.problems).toHaveLength(1);
    expect(r.problems[0].path).toBe('links.target');
    expect(r.problems[0].message).toContain('Did you mean "self"?');
    expect(r.problems[0].message).toContain('self, blank, panel, event');
    expect(r.config).toEqual({ links: { allowAbsolute: true }, theme: 'dark' });
  });

  it('flags wrong types, unknown names and bad rules, and keeps everything valid', () => {
    const r = sanitizeConfig({
      node: { size: 'big', shape: 'hexagon', borderWidth: 0.3 },
      layout: { name: 'Tree' },
      theme: 'drak',
      label: { show: 'yes' },
      search: { fields: ['label', 'colour'] },
      rules: [{ target: 'nodes', match: {}, style: {} }, { target: 'edge', match: {}, style: { colour: 'x', dashed: true } }],
    });
    const messages = r.problems.map((p) => p.message).join('\n');
    expect(messages).toContain('node.size: expected a number');
    expect(messages).toContain('layout.name: "Tree" is not valid. Did you mean "tree"?');
    expect(messages).toContain('Did you mean "dark"?');
    expect(messages).toContain('label.show: expected true or false');
    expect(messages).toContain('"colour" is not a field');
    expect(messages).toContain('rules[0]: target "nodes" is not valid');
    expect(messages).toContain('style key "colour" does not exist for edges');
    const c = r.config as { node: object; search: { fields: string[] }; rules: unknown[] };
    expect(c.node).toEqual({ shape: 'hexagon', borderWidth: 0.3 });
    expect(c.search.fields).toEqual(['label']);
    expect(c.rules).toHaveLength(1);
  });

  it('suggests close option names for typos and for unknown keys', () => {
    expect(suggest('_self', ['self', 'blank'])).toBe('self');
    expect(suggest('dblClick', ['click', 'dblclick'])).toBe('dblclick');
    expect(suggest('zzzzzz', ['self', 'blank'])).toBeUndefined();
    expect(describeUnknownKeys({ node: { sizee: 1 }, foo: 2 })).toEqual([
      'node.sizee is not an option. Did you mean "node.size"? Ignored.',
      'foo is not an option. Ignored.',
    ]);
  });

  it('accepts the skin from the bug report apart from the invalid link target', () => {
    const skin = { theme: 'dark', node: { borderWidth: 0.3 }, interaction: { openLinks: 'ctrl-click' }, links: { target: '_self', allowAbsolute: true }, camera: { rotation: 'free' }, dimension: '3d' };
    const r = sanitizeConfig(skin);
    expect(r.problems.map((p) => p.path)).toEqual(['links.target']);
    expect(describeUnknownKeys(skin)).toEqual([]);
  });
});

describe('saved start view', () => {
  const v3 = { dimension: '3d', target: [10.123456, -20, 5], halfHeight: 120.5, aspect: 1.5, direction: [0, 0.6, 0.8], up: [0, 1, 0] };

  it('survives a round trip through the JSON format and is ignored by the others', () => {
    const data = sample();
    data.meta = { title: 'With view', dimension: '3d', view: parseSavedView(v3)! };
    const back = parseGraph(serializeGraph(data, 'json')).graph;
    expect(back.meta?.view).toEqual({ dimension: '3d', target: [10.123, -20, 5], halfHeight: 120.5, aspect: 1.5, direction: [0, 0.6, 0.8], up: [0, 1, 0] });
    expect(parseGraph(serializeGraph(data, 'graphml')).graph.meta?.view).toBeUndefined();
  });

  it('rejects malformed views instead of breaking the import', () => {
    expect(parseSavedView(null)).toBeUndefined();
    expect(parseSavedView({ ...v3, dimension: '4d' })).toBeUndefined();
    expect(parseSavedView({ ...v3, halfHeight: -1 })).toBeUndefined();
    expect(parseSavedView({ ...v3, direction: undefined })).toBeUndefined();
    expect(parseSavedView({ ...v3, target: [1, 2] })).toBeUndefined();
    expect(parseSavedView({ dimension: '2d', target: [1, 2, 0], halfHeight: 50, aspect: 2 })).toEqual({ dimension: '2d', target: [1, 2, 0], halfHeight: 50, aspect: 2 });
    const bad = parseGraph(JSON.stringify({ nodes: [{ id: 'a' }], edges: [], meta: { view: { dimension: '3d' } } }));
    expect(bad.graph.meta?.view).toBeUndefined();
    expect(bad.warnings.join(' ')).toContain('meta.view');
  });

  it('keeps everything that was visible when the window gets another shape', () => {
    const v = parseSavedView(v3)!;
    expect(framedHalfHeight(v, 1.5)).toBeCloseTo(120.5, 3);
    expect(framedHalfHeight(v, 3)).toBeCloseTo(120.5, 3);
    expect(framedHalfHeight(v, 0.75)).toBeCloseTo(241, 3);
    expect(framedHalfHeight(v, 0.75) * 0.75).toBeGreaterThan(120.5 * 1.5 - 1e-9);
  });

  it('is used by default and can be switched off', () => {
    expect(createConfig().camera.useSavedView).toBe(true);
    expect(createConfig({ camera: { useSavedView: false } }).camera.useSavedView).toBe(false);
  });
});

describe('named views', () => {
  const view = (x: number) => ({ dimension: '2d', target: [x, 0, 0], halfHeight: 100, aspect: 1.6 });

  it('keeps valid entries, drops broken or repeated ones and reports how many', () => {
    const r = parseNamedViews([{ name: ' Overview ', view: view(0) }, { name: 'Overview', view: view(1) }, { name: '', view: view(2) }, { name: 'Bad', view: { dimension: '2d' } }, null, { name: 'Detail', view: view(3) }]);
    expect(r.views.map((v) => v.name)).toEqual(['Overview', 'Detail']);
    expect(r.views[0].view.target).toEqual([0, 0, 0]);
    expect(r.dropped).toBe(4);
    expect(parseNamedViews(undefined)).toEqual({ views: [], dropped: 0 });
    expect(parseNamedViews('x').dropped).toBe(1);
  });

  it('round-trips through the JSON format together with the start view and warns about dropped ones', () => {
    const data = sample();
    data.meta = { title: 'T', view: parseNamedViews([{ name: 'A', view: view(5) }]).views[0].view, views: parseNamedViews([{ name: 'A', view: view(5) }, { name: 'B', view: view(6) }]).views };
    const back = parseGraph(serializeGraph(data, 'json')).graph;
    expect(back.meta?.views?.map((v) => v.name)).toEqual(['A', 'B']);
    expect(sameSavedView(back.meta?.view, back.meta?.views?.[0].view)).toBe(true);
    expect(sameSavedView(back.meta?.view, back.meta?.views?.[1].view)).toBe(false);
    const bad = parseGraph(JSON.stringify({ nodes: [], edges: [], meta: { views: [{ name: 'ok', view: view(0) }, { nope: true }] } }));
    expect(bad.graph.meta?.views).toHaveLength(1);
    expect(bad.warnings.join(' ')).toContain('meta.views');
  });

  it('compares views at the stored precision', () => {
    expect(sameSavedView(view(1) as never, { ...view(1), target: [1.0001, 0, 0] } as never)).toBe(true);
    expect(sameSavedView(view(1) as never, view(2) as never)).toBe(false);
    expect(sameSavedView(undefined, view(1) as never)).toBe(false);
  });
});

describe('camera keys and views menu options', () => {
  it('are on by default and show up in the help', () => {
    const c = createConfig();
    expect(c.interaction.cameraKeys).toBe(true);
    expect(c.ui.views).toBe(true);
    const text = (o?: object): string => helpLines(createConfig(), false, o).map((l) => `${l.keys} ${l.text}`).join('\n');
    expect(text()).toContain('Hold Space');
    expect(text()).not.toContain('Views button');
    expect(text({ hasViews: true })).toContain('Views button');
    const off = helpLines(createConfig({ interaction: { cameraKeys: false } })).map((l) => l.keys).join('|');
    expect(off).not.toContain('Hold Space');
  });
});

describe('self loop size', () => {
  const body = (r = 7): geometry.Body => ({ pos: [0, 0, 0], hw: r, hh: r, ellipse: true });
  const opts = { spacing: 16, segments: 16, dim3: false, loopScale: 2 };
  const widest = (pts: [number, number, number][]): number => {
    let m = 0;
    for (const a of pts) for (const b of pts) m = Math.max(m, geometry.dist3(a, b));
    return m;
  };

  it('is twice as wide as a round node with the default and reaches a bounded distance', () => {
    expect(createConfig().edge.loopSize).toBe(2);
    const b = body();
    const p = geometry.edgePath(b, b, 0, 1, false, true, opts);
    expect(widest(p)).toBeGreaterThan(24);
    expect(widest(p)).toBeLessThan(28.01);
    const reach = Math.max(...p.map((q) => Math.hypot(q[0], q[1])));
    expect(reach).toBeCloseTo(30.45, 0); // diameter 28 + 0.35 * node radius from the node center
    for (const q of p) expect(geometry.inside(q, b, false)).toBe(false);
  });

  it('scales with the setting and the node size, and further loops grow', () => {
    const small = geometry.edgePath(body(), body(), 0, 1, false, true, { ...opts, loopScale: 1 });
    const big = geometry.edgePath(body(), body(), 0, 1, false, true, { ...opts, loopScale: 3 });
    expect(widest(big)).toBeGreaterThan(widest(small) * 2.5);
    const node20 = geometry.edgePath(body(10), body(10), 0, 1, false, true, opts);
    expect(widest(node20)).toBeGreaterThan(widest(geometry.edgePath(body(), body(), 0, 1, false, true, opts)) * 1.3);
    const second = geometry.edgePath(body(), body(), 1, 2, false, true, opts);
    expect(widest(second)).toBeGreaterThan(widest(geometry.edgePath(body(), body(), 0, 2, false, true, opts)));
  });

  it('puts the text beyond the far point of the loop, outside the loop and the node', () => {
    const b = body();
    const p = geometry.edgePath(b, b, 0, 1, false, true, opts);
    const label = geometry.loopLabelPoint(p, b.pos, 30, 6);
    const reach = Math.max(...p.map((q) => Math.hypot(q[0], q[1])));
    expect(Math.hypot(label[0], label[1])).toBeGreaterThan(reach + 2);
    const w = geometry.loopLabelPoint(p, b.pos, 30, 6);
    const tall = geometry.loopLabelPoint(p, b.pos, 6, 30);
    expect(Math.hypot(tall[0] - w[0], tall[1] - w[1])).toBeGreaterThan(0);
  });
});

describe('force layout leaves a flat start in 3D', () => {
  const k6 = (z: number): Graph => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
    const nodes = ids.map((id, i) => ({ id, x: 60 * Math.cos((i / 6) * Math.PI * 2), y: 60 * Math.sin((i / 6) * Math.PI * 2), z }));
    const edges: { id: string; source: string; target: string }[] = [];
    for (let i = 0; i < 6; i++) for (let j = i + 1; j < 6; j++) edges.push({ id: `e${i}${j}`, source: ids[i], target: ids[j] });
    return new Graph({ nodes, edges });
  };
  const zExtent = (p: Map<string, [number, number, number]>): number => {
    const z = [...p.values()].map((v) => v[2]);
    return Math.max(...z) - Math.min(...z);
  };

  it('uses the third dimension when all nodes start in a plane', () => {
    const p = computeLayout(k6(0), 'force', { dimension: '3d', idealLength: 50, iterations: 400 });
    expect(zExtent(p)).toBeGreaterThan(20);
    const again = computeLayout(k6(0), 'force', { dimension: '3d', idealLength: 50, iterations: 400 });
    expect(JSON.stringify([...again])).toBe(JSON.stringify([...p])); // seeded: the same result every time
  });

  it('stays flat in 2D, keeps a start that is already spread out, and does not move pinned nodes', () => {
    expect(zExtent(computeLayout(k6(0), 'force', { dimension: '2d', iterations: 200 }))).toBe(0);
    const g = k6(0);
    g.getNode('a')!.z = 40;
    g.getNode('b')!.z = -40;
    const sim = new ForceSimulation(g, { dimension: '3d', idealLength: 50, gravity: 0.05, weightMode: 'ignore', seed: 1 });
    expect(sim.pos[2]).toBe(40);
    expect(sim.pos[5]).toBe(-40);
    expect(sim.pos[8]).toBe(0); // c was not touched: the start was not flat
    const pinned = k6(0);
    pinned.getNode('a')!.pinned = true;
    const sim2 = new ForceSimulation(pinned, { dimension: '3d', idealLength: 50, gravity: 0.05, weightMode: 'ignore', seed: 1 });
    expect(sim2.pos[2]).toBe(0);
    expect(Math.abs(sim2.pos[5]) + Math.abs(sim2.pos[8])).toBeGreaterThan(0);
  });
});

describe('views from the page address and hidden groups', () => {
  const views = parseNamedViews([
    { name: 'Overview', view: { dimension: '2d', target: [0, 0, 0], halfHeight: 100, aspect: 1.6 } },
    { name: 'Café Detail', view: { dimension: '2d', target: [5, 5, 0], halfHeight: 20, aspect: 1.6 } },
  ]).views;

  it('finds a view by exact name, ignoring case, or in URL form', () => {
    expect(findViewByUrlName(views, 'Overview')?.name).toBe('Overview');
    expect(findViewByUrlName(views, 'overview')?.name).toBe('Overview');
    expect(findViewByUrlName(views, 'cafe-detail')?.name).toBe('Café Detail');
    expect(findViewByUrlName(views, 'Café Detail')?.name).toBe('Café Detail');
    expect(findViewByUrlName(views, 'section-3')).toBeUndefined();
    expect(findViewByUrlName(views, '  ')).toBeUndefined();
    expect(viewSlug('  Café -- Detail! ')).toBe('cafe-detail');
  });

  it('keeps the hidden groups of a saved view and ignores nonsense in that list', () => {
    const v = parseSavedView({ dimension: '2d', target: [0, 0, 0], halfHeight: 10, aspect: 1, hiddenGroups: ['Sales', null, 5, 'Design'] })!;
    expect(v.hiddenGroups).toEqual(['Sales', null, 'Design']);
    expect(parseSavedView({ dimension: '2d', target: [0, 0, 0], halfHeight: 10, aspect: 1 })!.hiddenGroups).toBeUndefined();
    const g = sample();
    g.meta = { views: [{ name: 'Only A', view: v }] };
    expect(parseGraph(serializeGraph(g, 'json')).graph.meta?.views?.[0].view.hiddenGroups).toEqual(['Sales', null, 'Design']);
  });

  it('has the new options on by default', () => {
    expect(createConfig().ui.viewHash).toBe(true);
    expect(createConfig().layout.animate).toBe(true);
    expect(createConfig().edge.arrowSize).toBe(7);
    expect(createConfig({ weight: { show: 'never' } }).weight.show).toBe('never');
  });
});

describe('views menu entries', () => {
  const v = (x: number) => ({ dimension: '2d' as const, target: [x, 0, 0] as [number, number, number], halfHeight: 50, aspect: 1.5 });

  it('lists the start view first, then the named views', () => {
    const e = viewMenuEntries({ view: v(1), views: [{ name: 'Overview', view: v(2) }, { name: 'Detail', view: v(3) }] });
    expect(e.map((x) => x.label)).toEqual(['Start view', 'Overview', 'Detail']);
    expect(e.map((x) => x.start)).toEqual([true, false, false]);
    expect(e[0].view.target[0]).toBe(1);
  });

  it('has a way back to the start view even without named views, and is empty without any view', () => {
    expect(viewMenuEntries({ view: v(1) }).map((x) => x.label)).toEqual(['Start view']);
    expect(viewMenuEntries({ views: [{ name: 'A', view: v(1) }] }).map((x) => x.label)).toEqual(['A']);
    expect(viewMenuEntries({})).toEqual([]);
    expect(viewMenuEntries(undefined)).toEqual([]);
  });
});
