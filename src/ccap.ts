import { artworkSlots, Design, isSafeArtworkName, recoverDesign, validateDesign } from './model';

const MIB = 1024 * 1024;
export const MAX_CCAP_BYTES = 64 * MIB;
export const MAX_ARTWORK_BYTES = 24 * MIB;
const MAX_JSON_BYTES = 256 * 1024;
const MAX_PREVIEW_BYTES = 8 * MIB;
const MAX_UNCOMPRESSED_BYTES = 57 * MIB;
const MAX_PIXELS = 40_000_000;
const MAX_EDGE = 12_000;

type ImageMime = 'image/png' | 'image/jpeg' | 'image/webp';
const imageMime = (name: string): ImageMime | undefined => {
  const ext = name.split('.').pop()?.toLowerCase();
  return ext === 'png' ? 'image/png' : ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : ext === 'webp' ? 'image/webp' : undefined;
};
function fail(message = 'CCAPのZIPコンテナが不正です'): never { throw new Error(message); }
const decoder = new TextDecoder('utf-8', { fatal: true });
const str = (bytes: Uint8Array, offset: number, length: number) =>
  String.fromCharCode(...bytes.subarray(offset, offset + length));

interface Entry { name: string; method: number; flags: number; crc: number; compressed: number; size: number; start: number; end: number }
function archiveEntries(bytes: Uint8Array): Map<string, Entry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (at: number) => view.getUint16(at, true);
  const u32 = (at: number) => view.getUint32(at, true);
  const length = bytes.length;
  let eocd = -1;
  for (let at = length - 22; at >= Math.max(0, length - 22 - 65_535); at--) {
    if (u32(at) === 0x06054b50 && at + 22 + u16(at + 20) === length) { eocd = at; break; }
  }
  if (eocd < 0 || u16(eocd + 4) || u16(eocd + 6)) fail();
  const count = u16(eocd + 10), centralSize = u32(eocd + 12), central = u32(eocd + 16);
  if (count < 1 || count > 4 || u16(eocd + 8) !== count || central + centralSize !== eocd) fail();
  const entries = new Map<string, Entry>(), seen = new Set<string>();
  const ranges: [number, number][] = [];
  let total = 0, at = central;
  for (let i = 0; i < count; i++) {
    if (at + 46 > eocd || u32(at) !== 0x02014b50) fail();
    const flags = u16(at + 8), method = u16(at + 10), crc = u32(at + 16);
    const compressed = u32(at + 20), size = u32(at + 24), nameLen = u16(at + 28);
    const extraLen = u16(at + 30), commentLen = u16(at + 32), local = u32(at + 42);
    const next = at + 46 + nameLen + extraLen + commentLen;
    const attributes = u32(at + 38);
    if (!nameLen || nameLen > 128 || next > eocd || u16(at + 34) ||
        (flags & ~(0x0800 | 0x0008 | (method === 8 ? 0x0006 : 0))) ||
        (method !== 0 && method !== 8) || (method === 0 && compressed !== size) ||
        (attributes & 0x10) || ((attributes >>> 16) & 0xf000) === 0xa000) fail();
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLen));
    const lower = name.toLowerCase();
    if (seen.has(lower) || (name !== 'project.json' && name !== 'preview.png' && !isSafeArtworkName(name))) fail('CCAP内のファイル名が不正または重複しています');
    seen.add(lower);
    const limit = name === 'project.json' ? MAX_JSON_BYTES : name === 'preview.png' ? MAX_PREVIEW_BYTES : MAX_ARTWORK_BYTES;
    total += size;
    if (size < 1 || size > limit || total > MAX_UNCOMPRESSED_BYTES) fail('CCAPの展開サイズが上限を超えています');
    if (local + 30 > central || u32(local) !== 0x04034b50 || u16(local + 6) !== flags || u16(local + 8) !== method) fail();
    const localNameLen = u16(local + 26), start = local + 30 + localNameLen + u16(local + 28);
    let end = start + compressed;
    if (localNameLen !== nameLen || end > central || decoder.decode(bytes.subarray(local + 30, local + 30 + localNameLen)) !== name) fail();
    if (flags & 8) {
      if (end + 12 > central) fail();
      if (u32(end) === 0x08074b50) end += 4;
      if (end + 12 > central || u32(end) !== crc || u32(end + 4) !== compressed || u32(end + 8) !== size) fail();
      end += 12;
    } else if (u32(local + 14) !== crc || u32(local + 18) !== compressed || u32(local + 22) !== size) fail();
    ranges.push([local, end]);
    entries.set(name, { name, method, flags, crc, compressed, size, start, end });
    at = next;
  }
  if (at !== eocd) fail();
  ranges.sort((a, b) => a[0] - b[0]);
  // CCAP is an ordinary single-disk archive without hidden or overlapping data.
  if (ranges[0][0] !== 0 || ranges[ranges.length - 1][1] !== central ||
      ranges.some((range, i) => i > 0 && range[0] !== ranges[i - 1][1])) fail();
  return entries;
}

const crcTable = Uint32Array.from({ length: 256 }, (_, value) => {
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ ((value & 1) ? 0xedb88320 : 0);
  return value >>> 0;
});
function crc32(bytes: Uint8Array) {
  let crc = 0xffffffff;
  for (const value of bytes) crc = (crc >>> 8) ^ crcTable[(crc ^ value) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}
async function extract(bytes: Uint8Array, entry: Entry): Promise<Uint8Array> {
  const input = bytes.subarray(entry.start, entry.start + entry.compressed);
  if (entry.method === 0) {
    if (crc32(input) !== entry.crc) fail('CCAPのチェックサムが一致しません');
    return input;
  }
  // Browser-native streaming DEFLATE; enforce the real output byte limit, not
  // only ZIP metadata. Never pass external archive entries to JSZip.loadAsync.
  const output = new Uint8Array(entry.size);
  const reader = new Blob([input]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  let offset = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (offset + value.byteLength > output.length) fail('CCAPの実際の展開サイズが上限を超えています');
      output.set(value, offset); offset += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (offset !== entry.size || crc32(output) !== entry.crc) fail('CCAPの展開サイズまたはチェックサムが一致しません');
  return output;
}

function dimensions(bytes: Uint8Array, mime: ImageMime): [number, number] {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const len = bytes.length;
  if (mime === 'image/png' && len >= 33 && v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a &&
      v.getUint32(8) === 13 && str(bytes, 12, 4) === 'IHDR') {
    // A single still image is expected; do not decode APNG frame sequences.
    let pos = 8;
    while (pos + 12 <= len) {
      const size = v.getUint32(pos), type = str(bytes, pos + 4, 4);
      if (pos + size + 12 > len || type === 'acTL') fail('アニメーションまたは画像形式が不正です');
      if (type === 'IEND') break;
      pos += size + 12;
    }
    return [v.getUint32(16), v.getUint32(20)];
  }
  if (mime === 'image/jpeg' && len > 4 && v.getUint16(0) === 0xffd8) {
    let pos = 2;
    while (pos + 3 < len && bytes[pos] === 0xff) {
      while (pos < len && bytes[pos] === 0xff) pos++;
      const marker = bytes[pos++];
      if (marker === 0xd9 || marker === 0xda || pos + 2 > len) break;
      if (marker === 1 || (marker >= 0xd0 && marker <= 0xd7)) continue;
      const size = v.getUint16(pos);
      if (size < 2 || pos + size > len) break;
      if ([0xc0,0xc1,0xc2].includes(marker) && size >= 8) return [v.getUint16(pos + 5), v.getUint16(pos + 3)];
      pos += size;
    }
  }
  if (mime === 'image/webp' && len >= 20 && str(bytes,0,4) === 'RIFF' && str(bytes,8,4) === 'WEBP' && v.getUint32(4,true) + 8 === len) {
    let pos = 12, canvas: [number, number] | undefined, raster: [number, number] | undefined;
    while (pos + 8 <= len) {
      const chunk = str(bytes,pos,4), size = v.getUint32(pos + 4,true), start = pos + 8;
      const end = start + size;
      if (end + (size & 1) > len || chunk === 'ANIM' || chunk === 'ANMF') fail('アニメーションまたは画像形式が不正です');
      if (chunk === 'VP8X') {
        if (canvas || pos !== 12 || size !== 10 || (bytes[start] & 2)) fail('WebPのコンテナが不正です');
        canvas = [1 + bytes[start+4] + (bytes[start+5] << 8) + (bytes[start+6] << 16), 1 + bytes[start+7] + (bytes[start+8] << 8) + (bytes[start+9] << 16)];
      } else if (chunk === 'VP8L' && size >= 5 && bytes[start] === 0x2f) {
        if (raster) fail('WebPに複数画像が含まれています');
        const bits = v.getUint32(start+1,true);
        raster = [1 + (bits & 0x3fff), 1 + ((bits >>> 14) & 0x3fff)];
      } else if (chunk === 'VP8 ' && size >= 10 && bytes[start+3] === 0x9d && bytes[start+4] === 1 && bytes[start+5] === 0x2a) {
        if (raster) fail('WebPに複数画像が含まれています');
        raster = [v.getUint16(start+6,true) & 0x3fff, v.getUint16(start+8,true) & 0x3fff];
      }
      pos = end + (size & 1);
    }
    if (pos === len && raster && (!canvas || (canvas[0] === raster[0] && canvas[1] === raster[1]))) return raster;
  }
  return fail('画像の実際の形式がPNG、JPEG、WebPと一致しないか、画像が破損しています');
}

function checkedImage(bytes: Uint8Array, mime: ImageMime): Blob {
  if (!bytes.byteLength || bytes.byteLength > MAX_ARTWORK_BYTES) fail('画像サイズは24 MiB以下にしてください');
  const [width, height] = dimensions(bytes, mime);
  if (!width || !height || width > MAX_EDGE || height > MAX_EDGE || width * height > MAX_PIXELS) fail('画像の解像度が上限（12,000px、4,000万画素）を超えています');
  return new Blob([bytes], { type: mime });
}

export async function readArtworkFile(file: Blob, name: string): Promise<Blob> {
  const mime = imageMime(name);
  if (!mime || (file.type && file.type !== mime) || file.size < 1 || file.size > MAX_ARTWORK_BYTES)
    fail('PNG、JPEG、WebP画像（24 MiB以下）を選択してください');
  return checkedImage(new Uint8Array(await file.arrayBuffer()), mime);
}

export async function readCcap(file: Blob, approveRepair?: (changes: string[]) => boolean): Promise<{ design: Design; images: (Blob | null)[] }> {
  if (file.size < 22 || file.size > MAX_CCAP_BYTES) fail('CCAPは64 MiB以下にしてください');
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = archiveEntries(bytes), project = entries.get('project.json');
  if (!project) fail('project.jsonがありません');
  const design = recoverDesign(JSON.parse(decoder.decode(await extract(bytes, project))), approveRepair);
  const expected = new Set(['project.json', 'preview.png', ...artworkSlots(design).filter(a => a !== null).map(a => a.file)]);
  if ([...entries.keys()].some(name => !expected.has(name))) fail('CCAPに未対応のファイルが含まれています');
  const images: (Blob | null)[] = [];
  for (const art of artworkSlots(design)) {
    if (!art) { images.push(null); continue; }
    const entry = entries.get(art.file), mime = imageMime(art.file);
    if (!entry || !mime) fail('CCAP内部に画像がありません');
    images.push(checkedImage(await extract(bytes, entry), mime));
  }
  return {design, images};
}


export function encodeProject(design: Design): Blob {
  validateDesign(design);
  const project = new Blob([JSON.stringify(design, null, 2)], {type: 'application/json'});
  if (project.size > MAX_JSON_BYTES) fail('CCAPの保存サイズが上限を超えています');
  return project;
}

// Store-only ZIP writer for the CCAP v1 format. Keeping this separate from
// the reader avoids shipping JSZip's unused untrusted-archive parser.
export async function writeCcap(design: Design, images: readonly (Blob | null)[], preview: Blob): Promise<Blob> {
  const files: [string, Blob][] = [['project.json', encodeProject(design)]];
  if (preview.size > MAX_PREVIEW_BYTES) fail('CCAPの保存サイズが上限を超えています');
  for (const [i, art] of artworkSlots(design).entries()) {
    if (!art) continue;
    const image = images[i];
    if (!image) fail('保存する画像がありません');
    files.push([art.file, await readArtworkFile(image, art.file)]);
  }
  files.push(['preview.png', preview]);
  const local: BlobPart[] = [], directory: BlobPart[] = [];
  let offset = 0, centralSize = 0;
  for (const [name, file] of files) {
    if (!file.size) fail('CCAPの保存ファイルが空です');
    const filename = new TextEncoder().encode(name);
    const data = new Uint8Array(await file.arrayBuffer());
    const crc = crc32(data);
    const l = new Uint8Array(30), lv = new DataView(l.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true); lv.setUint16(12, 33, true);
    lv.setUint32(14, crc, true); lv.setUint32(18, data.length, true); lv.setUint32(22, data.length, true);
    lv.setUint16(26, filename.length, true);
    const c = new Uint8Array(46), cv = new DataView(c.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true); cv.setUint16(14, 33, true);
    cv.setUint32(16, crc, true); cv.setUint32(20, data.length, true); cv.setUint32(24, data.length, true);
    cv.setUint16(28, filename.length, true); cv.setUint32(42, offset, true);
    local.push(l, filename, data); directory.push(c, filename);
    offset += l.length + filename.length + data.length;
    centralSize += c.length + filename.length;
  }
  if (offset + centralSize + 22 > MAX_CCAP_BYTES) fail('CCAPの保存サイズが上限を超えています');
  const end = new Uint8Array(22), ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, files.length, true); ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true); ev.setUint32(16, offset, true);
  return new Blob([...local, ...directory, end], {type: 'application/zip'});
}
