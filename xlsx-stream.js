// ── Reading very large .xlsx files row by row ──────────────────────────────
// The hospital's visits export is tens of MB (hundreds of MB once unzipped), too big to load whole
// with the spreadsheet library. This unzips the first worksheet as a stream and hands over one row
// at a time, so only what the caller keeps stays in memory. No libraries: DecompressionStream does
// the unzipping. Handles ordinary .xlsx files; .xls and .csv still go through the spreadsheet library.

const td = new TextDecoder();

// The zip's table of contents sits at the end of the file.
async function zipEntries(blob) {
  const tailStart = Math.max(0, blob.size - 70000);
  const tail = new DataView(await blob.slice(tailStart).arrayBuffer());
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0; i--) if (tail.getUint32(i, true) === 0x06054b50) { end = i; break; }
  if (end < 0) throw new Error('Not an Excel (.xlsx) file');
  let count = tail.getUint16(end + 10, true);
  let size = tail.getUint32(end + 12, true);
  let offset = tail.getUint32(end + 16, true);
  if (offset === 0xffffffff || size === 0xffffffff || count === 0xffff) { // zip64
    const locator = end - 20;
    if (locator < 0 || tail.getUint32(locator, true) !== 0x07064b50) throw new Error('Unsupported Excel file');
    const at = Number(tail.getBigUint64(locator + 8, true));
    const rec = new DataView(await blob.slice(at, at + 56).arrayBuffer());
    count = Number(rec.getBigUint64(32, true));
    size = Number(rec.getBigUint64(40, true));
    offset = Number(rec.getBigUint64(48, true));
  }
  const dir = new DataView(await blob.slice(offset, offset + size).arrayBuffer());
  const entries = new Map();
  let p = 0;
  for (let n = 0; n < count; n++) {
    const method = dir.getUint16(p + 10, true);
    let compressed = dir.getUint32(p + 20, true);
    const plain = dir.getUint32(p + 24, true);
    const nameLen = dir.getUint16(p + 28, true), extraLen = dir.getUint16(p + 30, true), commentLen = dir.getUint16(p + 32, true);
    let local = dir.getUint32(p + 42, true);
    const name = td.decode(new Uint8Array(dir.buffer, p + 46, nameLen));
    // zip64 extra field: holds, in this order, whichever of the three values overflowed
    for (let x = p + 46 + nameLen; x < p + 46 + nameLen + extraLen;) {
      const id = dir.getUint16(x, true), len = dir.getUint16(x + 2, true);
      if (id === 1) {
        let v = x + 4;
        if (plain === 0xffffffff) v += 8;
        if (compressed === 0xffffffff) { compressed = Number(dir.getBigUint64(v, true)); v += 8; }
        if (local === 0xffffffff) local = Number(dir.getBigUint64(v, true));
      }
      x += 4 + len;
    }
    entries.set(name, { method, compressed, local, plain });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

// Text of one zip entry, piece by piece.
async function* entryText(blob, entry) {
  const head = new DataView(await blob.slice(entry.local, entry.local + 30).arrayBuffer());
  const start = entry.local + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  let stream = blob.slice(start, start + entry.compressed).stream();
  if (entry.method === 8) stream = stream.pipeThrough(new DecompressionStream('deflate-raw'));
  else if (entry.method !== 0) throw new Error('Unsupported compression in the Excel file');
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      yield decoder.decode(value, { stream: true });
    }
  } finally {
    reader.cancel().catch(() => {}); // stopping early must not leave the unzipping running
  }
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const unescapeXml = s => s.indexOf('&') < 0 ? s : s.replace(/&(#x?[0-9a-f]+|amp|lt|gt|quot|apos);/gi, (_, e) =>
  e[0] !== '#' ? ENTITIES[e.toLowerCase()] : String.fromCodePoint(e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1)));

// Everything between <t> tags (a cell's text can be split into formatted runs).
function textRuns(xml) {
  let out = '';
  const re = /<(?:\w+:)?t(?:\s[^>]*)?>([^<]*)<\/(?:\w+:)?t>/g;
  let m;
  while ((m = re.exec(xml))) out += m[1];
  return unescapeXml(out);
}

// Calls onBlock for every complete <tag>…</tag> block of a streamed XML part; return false from it to stop.
async function eachBlock(chunks, tag, onBlock, onChunk) {
  const close = new RegExp(`</(?:\\w+:)?${tag}>`, 'g');
  const open = new RegExp(`<(?:\\w+:)?${tag}[\\s>/]`);
  let buf = '';
  for await (const chunk of chunks) {
    buf += chunk;
    let from = 0, m;
    close.lastIndex = 0;
    while ((m = close.exec(buf))) {
      const piece = buf.slice(from, close.lastIndex);
      from = close.lastIndex;
      const at = piece.search(open);
      if (at >= 0 && onBlock(piece.slice(at)) === false) return;
    }
    buf = buf.slice(from);
    if (onChunk) await onChunk(chunk.length);
  }
}

const columnIndex = ref => {
  let n = 0;
  for (let i = 0; i < ref.length; i++) {
    const c = ref.charCodeAt(i);
    if (c < 65 || c > 90) break;
    n = n * 26 + (c - 64);
  }
  return n - 1;
};

// onRow(cells) is called for every row of the largest worksheet: cells is an array of strings and numbers,
// '' where empty. `columns` (a Set of indexes) limits which cells are read; `limit` stops after that many
// rows; onProgress gets a 0–1 fraction.
export async function readSheetRows(file, onRow, { columns = null, limit = Infinity, onProgress } = {}) {
  const entries = await zipEntries(file);
  const sheet = [...entries].filter(([n]) => /^xl\/worksheets\/[^/]+\.xml$/.test(n)).sort((a, b) => b[1].plain - a[1].plain)[0];
  if (!sheet) throw new Error('No worksheet found in the file');

  const shared = [];
  const sharedEntry = entries.get('xl/sharedStrings.xml');
  if (sharedEntry) await eachBlock(entryText(file, sharedEntry), 'si', block => {
    shared.push(textRuns(block.replace(/<(?:\w+:)?rPh[\s\S]*?<\/(?:\w+:)?rPh>/g, ''))); // drop phonetic hints
  });

  const cellRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
  const refRe = /\br="([A-Z]+)/, typeRe = /\bt="(\w+)"/, valueRe = /<(?:\w+:)?v>([^<]*)<\/(?:\w+:)?v>/;
  let rows = 0, seen = 0, lastPause = 0;
  await eachBlock(entryText(file, sheet[1]), 'row', block => {
    const cells = [];
    let next = 0, m;
    cellRe.lastIndex = 0;
    while ((m = cellRe.exec(block))) {
      const ref = refRe.exec(m[1]);
      const col = ref ? columnIndex(ref[1]) : next;
      next = col + 1;
      if (columns && !columns.has(col)) continue;
      const inner = m[2];
      if (inner === undefined) continue;
      const type = typeRe.exec(m[1])?.[1];
      let value = '';
      if (type === 'inlineStr') value = textRuns(inner);
      else {
        const v = valueRe.exec(inner);
        if (v) value = type === 's' ? shared[+v[1]] ?? '' : (type === 'str' || type === 'e' || type === 'b') ? unescapeXml(v[1]) : +v[1];
      }
      while (cells.length < col) cells.push('');
      cells[col] = value;
    }
    onRow(cells);
    return ++rows < limit;
  }, async n => {
    seen += n;
    if (seen - lastPause < 2e6) return;
    lastPause = seen;
    if (onProgress) onProgress(Math.min(0.99, seen / (sheet[1].plain || seen)));
    await new Promise(r => setTimeout(r)); // let the page repaint
  });
  if (onProgress) onProgress(1);
  return rows;
}
