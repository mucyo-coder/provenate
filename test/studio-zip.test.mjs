// Tests the ZIP writer that Provenate Studio uses to hand a batch back.
//
//   node test/studio-zip.test.mjs
//
// Why this is tested at all: it is a hand-written container format, and a ZIP
// that is subtly wrong does not fail loudly. It opens, shows the right names
// and sizes, and yields corrupt or truncated images -- so a customer would
// discover it by publishing a broken file, which is the worst possible place
// to find out. The archive is therefore checked against an independent
// implementation (Node's own zlib-free reader is not available, so the entries
// are parsed here from the bytes) rather than against the writer's own idea of
// what it wrote.
//
// The code under test is sliced out of the shipped file instead of being
// copied, so this cannot drift from what customers run.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const SHIPPED = join(here, '../site/studio/studio.js');

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass++; console.log(`  ok   ${name}`); }
  else { fail++; console.log(`  FAIL ${name}${detail !== undefined ? ` — ${detail}` : ''}`); }
};

/* ------------------------------------------------- load the shipped writer */

const src = readFileSync(SHIPPED, 'utf8');
const start = src.indexOf('const CRC_TABLE');
const end = src.indexOf('function saveBlob');
if (start < 0 || end < 0) {
  console.error('could not find the zip section in site/studio/studio.js.');
  console.error('If it was renamed, update the markers in this test.');
  process.exit(2);
}
const enc = new TextEncoder();
const { buildZip, crc32 } = new Function(
  'enc',
  `${src.slice(start, end)}\nreturn { buildZip, crc32 };`
)(enc);

/* --------------------------------------------------------------- crc32 */

console.log('\ncrc32 against known values');

// The canonical check value for CRC-32/ISO-HDLC.
check('"123456789" hashes to 0xcbf43926',
  crc32(enc.encode('123456789')) === 0xcbf43926,
  `0x${crc32(enc.encode('123456789')).toString(16)}`);
check('the empty input hashes to 0', crc32(new Uint8Array(0)) === 0);
check('"a" hashes to 0xe8b7be43',
  crc32(enc.encode('a')) === 0xe8b7be43,
  `0x${crc32(enc.encode('a')).toString(16)}`);

/* ----------------------------------------------------- an independent reader */

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const EOCD = 0x06054b50;

/** Parse an archive from its central directory, the way a real reader does. */
function readZip(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // The end-of-central-directory record is found by scanning back for its
  // signature, which is what every ZIP reader does.
  let eocd = -1;
  for (let i = bytes.length - 22; i >= 0; i--) {
    if (dv.getUint32(i, true) === EOCD) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('no end-of-central-directory record');

  const count = dv.getUint16(eocd + 10, true);
  const cdSize = dv.getUint32(eocd + 12, true);
  const cdOffset = dv.getUint32(eocd + 16, true);

  const entries = [];
  let p = cdOffset;
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== CENTRAL) throw new Error(`bad central header at ${p}`);
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const crc = dv.getUint32(p + 16, true);
    const csize = dv.getUint32(p + 20, true);
    const usize = dv.getUint32(p + 24, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const offset = dv.getUint32(p + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(p + 46, p + 46 + nameLen));

    // Follow the offset into the local header and take the data from there,
    // which is the only way to catch an offset that points at the wrong place.
    if (dv.getUint32(offset, true) !== LOCAL) {
      throw new Error(`central entry "${name}" points at ${offset}, which is not a local header`);
    }
    const lNameLen = dv.getUint16(offset + 26, true);
    const lExtraLen = dv.getUint16(offset + 28, true);
    const dataAt = offset + 30 + lNameLen + lExtraLen;

    entries.push({
      name, flags, method, crc, csize, usize, offset,
      data: bytes.subarray(dataAt, dataAt + csize),
      localCrc: dv.getUint32(offset + 14, true),
      localUsize: dv.getUint32(offset + 22, true),
    });
    p += 46 + nameLen + extraLen + commentLen;
  }

  return { entries, cdSize, cdOffset, eocd, declaredCount: count };
}

/* ------------------------------------------------------------- the archive */

console.log('\na multi-entry archive');

const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);

// Big enough that offsets pass 64 KiB, which is where a 16-bit field would
// have silently wrapped.
const big = new Uint8Array(200000);
for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff;
const small = enc.encode('{"schema":"provenate.receipt/0.1"}');
const unicode = enc.encode('unicode payload');

const sources = [
  { name: 'first.marked.png', bytes: big },
  { name: 'second.marked.png', bytes: big.slice(0, 150000) },
  { name: 'ünïcode näme.png', bytes: unicode },
  { name: 'provenate-receipt.json', bytes: small },
  { name: 'empty.bin', bytes: new Uint8Array(0) },
];

const blob = buildZip(sources);
const bytes = new Uint8Array(await blob.arrayBuffer());
const zip = readZip(bytes);

check('the blob is declared a zip', blob.type === 'application/zip', blob.type);
check('every entry is in the central directory',
  zip.declaredCount === sources.length && zip.entries.length === sources.length,
  `${zip.declaredCount} declared, ${zip.entries.length} parsed`);
check('the central directory size is right',
  zip.cdOffset + zip.cdSize === zip.eocd,
  `${zip.cdOffset} + ${zip.cdSize} != ${zip.eocd}`);
check('nothing is appended past the end record',
  zip.eocd + 22 === bytes.length,
  `${zip.eocd + 22} vs ${bytes.length}`);

for (let i = 0; i < sources.length; i++) {
  const want = sources[i];
  const got = zip.entries[i];
  check(`entry ${i} keeps its name`, got.name === want.name, `${got.name} != ${want.name}`);
  check(`entry ${i} is stored, not compressed`, got.method === 0, got.method);
  check(`entry ${i} declares the UTF-8 name flag`, (got.flags & 0x0800) !== 0,
    `0x${got.flags.toString(16)}`);
  check(`entry ${i} reports its real size`,
    got.usize === want.bytes.length && got.csize === want.bytes.length,
    `${got.usize}/${got.csize} vs ${want.bytes.length}`);
  check(`entry ${i} carries the correct CRC`, got.crc === crc32(want.bytes),
    `0x${got.crc.toString(16)}`);
  check(`entry ${i} agrees with its local header`,
    got.localCrc === got.crc && got.localUsize === got.usize);
  check(`entry ${i} round-trips byte for byte`, same(got.data, want.bytes));
}

console.log('\nthe pathological cases');

{
  const z = readZip(new Uint8Array(await buildZip([]).arrayBuffer()));
  check('an empty archive is still a valid archive', z.entries.length === 0);
}

{
  // A name is written once in the local header and once in the central
  // directory; a mismatch between them is the classic hand-rolled-zip bug.
  const name = 'x'.repeat(300);
  const z = readZip(new Uint8Array(await buildZip([
    { name, bytes: enc.encode('payload') },
  ]).arrayBuffer()));
  check('a long name survives both headers', z.entries[0].name === name,
    `${z.entries[0].name.length} chars`);
  check('and its data still follows', same(z.entries[0].data, enc.encode('payload')));
}

console.log(`\n${pass} passed, ${fail} failed\n`);
process.exit(fail ? 1 : 0);
