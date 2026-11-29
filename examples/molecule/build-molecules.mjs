// Turns SMILES strings into atom/bond graphs for the Graphscape molecule example.
// Usage: node build-molecules.mjs   (writes molecules.js next to this file; no dependencies)
//
// Add your own molecule: append { name, smiles, formula } to MOLECULES. The expected formula is
// checked, so a typo in a SMILES string is caught here instead of showing a wrong molecule.
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const MOLECULES = [
  { name: 'Paclitaxel (Taxol)', formula: 'C47H51NO14', note: 'Cancer drug with a taxane core, an oxetane ring, four phenyl rings and many oxygens. The most complex of the set.',
    smiles: 'CC1=C2C(C(=O)C3(C(CC4C(C3C(C(C2(C)C)(CC1OC(=O)C(C(C5=CC=CC=C5)NC(=O)C6=CC=CC=C6)O)O)OC(=O)C7=CC=CC=C7)(CO4)OC(=O)C)O)C)OC(=O)C' },
  { name: 'Cholesterol', formula: 'C27H46O', note: 'Four fused rings (the steroid core) with a branched side chain.',
    smiles: 'CC(C)CCCC(C)C1CCC2C1(CCC3C2CC=C4C3(CCC(C4)O)C)C' },
  { name: 'Morphine', formula: 'C17H19NO3', note: 'Compact, bridged five-ring system with nitrogen and three oxygens.',
    smiles: 'CN1CCC23C4C1CC5=C2C(=C(C=C5)O)OC3C(C=C4)O' },
  { name: 'ATP (adenosine triphosphate)', formula: 'C10H16N5O13P3', note: 'Purine base, ribose and a chain of three phosphates: nitrogen, oxygen and phosphorus.',
    smiles: 'C1=NC(=C2C(=N1)N(C=N2)C3C(C(C(O3)COP(=O)(O)OP(=O)(O)OP(=O)(O)O)O)O)N' },
  { name: 'Penicillin G', formula: 'C16H18N2O4S', note: 'Beta-lactam ring fused to a thiazolidine ring: the only one here with sulfur.',
    smiles: 'CC1(C(N2C(S1)C(C2=O)NC(=O)CC3=CC=CC=C3)C(=O)O)C' },
  { name: 'Caffeine', formula: 'C8H10N4O2', note: 'Classic small purine with four nitrogens.',
    smiles: 'CN1C=NC2=C1C(=O)N(C(=O)N2C)C' },
  { name: 'Aspirin', formula: 'C9H8O4', note: 'Smallest example: one benzene ring and two oxygen groups.',
    smiles: 'CC(=O)OC1=CC=CC=C1C(=O)O' },
];

const NAMES = { H: 'Hydrogen', C: 'Carbon', N: 'Nitrogen', O: 'Oxygen', S: 'Sulfur', P: 'Phosphorus', F: 'Fluorine', Cl: 'Chlorine', Br: 'Bromine', I: 'Iodine', B: 'Boron' };
const VALENCES = { B: [3], C: [4], N: [3, 5], O: [2], P: [3, 5], S: [2, 4, 6], F: [1], Cl: [1], Br: [1], I: [1, 3, 5] };
const BOND_NAMES = { 1: 'single', 1.5: 'aromatic', 2: 'double', 3: 'triple' };

/** Minimal SMILES reader: atoms, branches, ring closures, bond orders, brackets, charges. Stereo marks are ignored. */
function parseSmiles(smiles) {
  const atoms = [];
  const bonds = [];
  const stack = [];
  const rings = new Map();
  let prev = -1;
  let order = null;
  let i = 0;
  const addAtom = (atom) => {
    atoms.push(atom);
    const idx = atoms.length - 1;
    if (prev >= 0) bonds.push({ a: prev, b: idx, order: order ?? (atom.aromatic && atoms[prev].aromatic ? 1.5 : 1) });
    prev = idx;
    order = null;
  };
  const closeRing = (key) => {
    if (rings.has(key)) {
      const r = rings.get(key);
      bonds.push({ a: r.atom, b: prev, order: order ?? r.order ?? (atoms[r.atom].aromatic && atoms[prev].aromatic ? 1.5 : 1) });
      rings.delete(key);
    } else rings.set(key, { atom: prev, order });
    order = null;
  };
  while (i < smiles.length) {
    const c = smiles[i];
    if (c === '(') { stack.push(prev); i++; }
    else if (c === ')') { prev = stack.pop(); i++; }
    else if (c === '.') { prev = -1; order = null; i++; }
    else if (c === '-') { order = 1; i++; }
    else if (c === '=') { order = 2; i++; }
    else if (c === '#') { order = 3; i++; }
    else if (c === ':') { order = 1.5; i++; }
    else if (c === '/' || c === '\\') i++;
    else if (c === '%') { closeRing(smiles.slice(i + 1, i + 3)); i += 3; }
    else if (/[0-9]/.test(c)) { closeRing(c); i++; }
    else if (c === '[') {
      const end = smiles.indexOf(']', i);
      const m = /^\[(\d*)([A-Z][a-z]?|[bcnops]|se|as)(@{0,2})(?:H(\d*))?([+-]+\d*|)?(?::\d+)?\]$/.exec(smiles.slice(i, end + 1));
      if (!m) throw new Error(`Unsupported bracket atom ${smiles.slice(i, end + 1)}`);
      const aromatic = m[2] === m[2].toLowerCase();
      const el = aromatic ? m[2].toUpperCase() : m[2];
      let charge = 0;
      if (m[5]) charge = (m[5][0] === '-' ? -1 : 1) * (/\d/.test(m[5]) ? parseInt(m[5].replace(/\D/g, ''), 10) : m[5].length);
      addAtom({ el, aromatic, charge, explicitH: m[4] === undefined ? (/H/.test(smiles.slice(i, end)) ? 1 : 0) : m[4] === '' ? 1 : parseInt(m[4], 10), bracket: true });
      i = end + 1;
    } else {
      const two = smiles.slice(i, i + 2);
      if (two === 'Cl' || two === 'Br') { addAtom({ el: two, aromatic: false, charge: 0, bracket: false }); i += 2; }
      else if ('BCNOPSFI'.includes(c)) { addAtom({ el: c, aromatic: false, charge: 0, bracket: false }); i++; }
      else if ('bcnops'.includes(c)) { addAtom({ el: c.toUpperCase(), aromatic: true, charge: 0, bracket: false }); i++; }
      else throw new Error(`Unexpected "${c}" at ${i} in ${smiles}`);
    }
  }
  if (rings.size) throw new Error(`Unclosed ring in ${smiles}`);
  // implicit hydrogens
  for (let k = 0; k < atoms.length; k++) {
    const a = atoms[k];
    if (a.bracket) { a.h = a.explicitH; continue; }
    const sum = bonds.filter((b) => b.a === k || b.b === k).reduce((s, b) => s + b.order, 0);
    const valence = (VALENCES[a.el] ?? [0]).find((v) => v >= Math.ceil(sum - 1e-9)) ?? Math.ceil(sum);
    a.h = Math.max(0, valence - Math.ceil(sum - 1e-9));
  }
  return { atoms, bonds };
}

function formulaOf(atoms) {
  const count = {};
  for (const a of atoms) {
    count[a.el] = (count[a.el] ?? 0) + 1;
    if (a.h) count.H = (count.H ?? 0) + a.h;
  }
  const order = ['C', 'H', ...Object.keys(count).filter((e) => e !== 'C' && e !== 'H').sort()];
  return order.filter((e) => count[e]).map((e) => e + (count[e] > 1 ? count[e] : '')).join('');
}

function toGraph(m) {
  const { atoms, bonds } = parseSmiles(m.smiles);
  const formula = formulaOf(atoms);
  if (formula !== m.formula) throw new Error(`${m.name}: SMILES gives ${formula}, expected ${m.formula}`);
  const counters = {};
  const nodes = [];
  const edges = [];
  const add = (el, idxHeavy) => {
    counters[el] = (counters[el] ?? 0) + 1;
    const id = `${el}${counters[el]}`;
    // Only the less common elements carry a label; carbon and hydrogen would just clutter the picture.
    nodes.push({ id, label: el === 'C' || el === 'H' ? '' : el, group: NAMES[el] ?? el, props: { element: el } });
    return id;
  };
  const ids = atoms.map((a) => add(a.el));
  const bond = (a, b, order) => edges.push({ id: `b${edges.length + 1}`, source: a, target: b, weight: order, props: { bond: BOND_NAMES[order] ?? String(order) } });
  for (const b of bonds) bond(ids[b.a], ids[b.b], b.order);
  atoms.forEach((a, k) => {
    for (let h = 0; h < a.h; h++) bond(ids[k], add('H'), 1);
  });
  return {
    name: m.name,
    formula,
    smiles: m.smiles,
    note: m.note,
    atoms: nodes.length,
    bonds: edges.length,
    graph: { directed: false, meta: { title: m.name, description: `${formula}, ${nodes.length} atoms, ${edges.length} bonds`, dimension: '3d' }, nodes, edges },
  };
}

const out = MOLECULES.map(toGraph);
const target = fileURLToPath(new URL('./molecules.js', import.meta.url));
writeFileSync(target, `// Generated by build-molecules.mjs from SMILES. Do not edit; run "node build-molecules.mjs".\nwindow.MOLECULES = ${JSON.stringify(out)};\n`);
for (const m of out) console.log(`${m.name.padEnd(30)} ${m.formula.padEnd(14)} ${String(m.atoms).padStart(3)} atoms ${String(m.bonds).padStart(3)} bonds`);
