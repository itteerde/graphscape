// Packs an example folder plus the standalone viewer into one self-contained zip (no dependencies).
//
// Usage:  node scripts/pack-example.mjs molecule [--viewer path/to/graphscape.standalone.js] [--out file.zip]
// Needs the built viewer: run "npm run build:standalone" first (npm run pack:molecule does both).
// The page's script tag "../../dist/standalone/graphscape.standalone.js" is rewritten to the file next to it.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const example = args.find((a, i) => !a.startsWith('--') && !args[i - 1]?.startsWith('--')) ?? 'molecule';
const dir = join(root, 'examples', example);
const viewer = resolve(flag('--viewer') ?? join(root, 'dist', 'standalone', 'graphscape.standalone.js'));
const folder = `graphscape-${example}-example`;
const outFile = resolve(flag('--out') ?? join(root, 'dist', 'examples', `${folder}.zip`));

const fail = (msg) => {
  console.error(msg);
  process.exit(1);
};
if (!existsSync(dir)) fail(`No such example folder: ${dir}`);
if (!existsSync(viewer)) fail(`Viewer not found: ${viewer}\nRun "npm run build:standalone" first (npm run pack:${example} does both).`);

const entries = [];
for (const name of readdirSync(dir).sort()) {
  const p = join(dir, name);
  if (!statSync(p).isFile()) continue;
  let data = readFileSync(p);
  if (name.endsWith('.html')) data = Buffer.from(data.toString('utf8').replaceAll('../../dist/standalone/graphscape.standalone.js', 'graphscape.standalone.js'));
  entries.push({ name: `${folder}/${name}`, data });
}
entries.push({ name: `${folder}/graphscape.standalone.js`, data: readFileSync(viewer) });

// ---- minimal zip writer (deflate, UTF-8 names, unix permissions)
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 = (buf) => {
  let c = 0xffffffff;
  for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const now = new Date();
const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();

const parts = [];
const central = [];
let offset = 0;
for (const e of entries) {
  const name = Buffer.from(e.name, 'utf8');
  const deflated = deflateRawSync(e.data, { level: 9 });
  const useDeflate = deflated.length < e.data.length;
  const body = useDeflate ? deflated : e.data;
  const crc = crc32(e.data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(useDeflate ? 8 : 0, 8);
  local.writeUInt16LE(dosTime, 10);
  local.writeUInt16LE(dosDate, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(body.length, 18);
  local.writeUInt32LE(e.data.length, 22);
  local.writeUInt16LE(name.length, 26);
  parts.push(local, name, body);
  const cd = Buffer.alloc(46);
  cd.writeUInt32LE(0x02014b50, 0);
  cd.writeUInt16LE(0x031e, 4); // made by: unix, 3.0
  cd.writeUInt16LE(20, 6);
  cd.writeUInt16LE(0x0800, 8);
  cd.writeUInt16LE(useDeflate ? 8 : 0, 10);
  cd.writeUInt16LE(dosTime, 12);
  cd.writeUInt16LE(dosDate, 14);
  cd.writeUInt32LE(crc, 16);
  cd.writeUInt32LE(body.length, 20);
  cd.writeUInt32LE(e.data.length, 24);
  cd.writeUInt16LE(name.length, 28);
  cd.writeUInt32LE((0o100644 << 16) >>> 0, 38);
  cd.writeUInt32LE(offset, 42);
  central.push(cd, name);
  offset += local.length + name.length + body.length;
}
const centralSize = central.reduce((s, b) => s + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(entries.length, 8);
end.writeUInt16LE(entries.length, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);
mkdirSync(dirname(outFile), { recursive: true });
writeFileSync(outFile, Buffer.concat([...parts, ...central, end]));
console.log(`${outFile}\n  ${entries.length} files, ${(statSync(outFile).size / 1024).toFixed(0)} KB: ${entries.map((e) => basename(e.name)).join(', ')}`);
