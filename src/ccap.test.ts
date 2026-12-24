import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { encodeProject, MAX_CCAP_BYTES, readArtworkFile, readCcap, writeCcap } from './ccap';
import { MAX_PROJECT_NAME, MAX_ROTATION, MAX_DISTANCE_MM, recoverDesign, validArtworkGeometry, validRotation, MAX_KEYS, newDesign, validateDesign } from './model';

const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aA5sAAAAASUVORK5CYII='), c => c.charCodeAt(0));
const art = { file: 'artwork.png', xMm: 0, yMm: 0, widthMm: 40, heightMm: 20, rotation: 0 };
async function makeZip(files: Record<string, string | Uint8Array>, options: JSZip.JSZipGeneratorOptions<'uint8array'> = {}) {
  const zip = new JSZip();
  for (const [name, data] of Object.entries(files)) zip.file(name, data, {createFolders: false});
  return await zip.generateAsync({ type: 'uint8array', ...options });
}
const blob = (bytes: Uint8Array) => new Blob([bytes]);

describe('bounded CCAP input', () => {
  it('reads legacy project-only CCAP and stored/deflated files with two images', async () => {
    const legacy = newDesign();
    const restored = await readCcap(blob(await makeZip({'project.json': JSON.stringify(legacy)})));
    expect(restored.design).toEqual(legacy);
    expect(restored.images).toEqual([null, null]);
    const design = {...legacy, artwork: art, artwork2: {...art, file: 'artwork-2.png'}};
    const files = {'project.json': JSON.stringify(design), 'artwork.png': png, 'artwork-2.png': png, 'preview.png': png};
    for (const options of [{}, { compression: 'DEFLATE' as const }, { compression: 'DEFLATE' as const, streamFiles: true }]) {
      const opened = await readCcap(blob(await makeZip(files, options)));
      expect(opened.design).toEqual(design);
      expect(opened.images.map(image => image?.type)).toEqual(['image/png', 'image/png']);
      expect(new Uint8Array(await opened.images[0]!.arrayBuffer())).toEqual(png);
    }
  });
  it('writes interoperable v1 ZIPs without JSZip in the runtime', async () => {
    const design = {...newDesign(),artwork:art};
    const saved = await writeCcap(design,[blob(png),null],blob(png));
    const zip = await JSZip.loadAsync(await saved.arrayBuffer(),{checkCRC32:true});
    expect(Object.keys(zip.files).sort()).toEqual(['artwork.png','preview.png','project.json']);
    expect(JSON.parse(await zip.file('project.json')!.async('string'))).toEqual(design);
    expect((await readCcap(saved)).design).toEqual(design);
  });
  it('rejects oversized archives before reading, invalid names, duplicates and excessive entries', async () => {
    const fake = { size: MAX_CCAP_BYTES + 1, arrayBuffer: () => { throw Error('must not read'); } } as unknown as Blob;
    await expect(readCcap(fake)).rejects.toThrow('64 MiB');
    const valid = JSON.stringify(newDesign());
    for (const name of ['../artwork.png', 'artwork/child.png', 'C:\\artwork.png', '/artwork.png', 'PROJECT.JSON', 'extra.svg']) {
      await expect(readCcap(blob(await makeZip({'project.json': valid, [name]: png})))).rejects.toThrow();
    }
    await expect(readCcap(blob(await makeZip({'project.json':valid,'a.png':png,'b.png':png,'c.png':png,'d.png':png})))).rejects.toThrow();
  });
  it('rejects corrupt checksums and incorrect declared expansion before accepting data', async () => {
    const valid = JSON.stringify({...newDesign(), project:{name:'a'.repeat(800),createdAt:'x',modifiedAt:'y'}});
    const stored = await makeZip({'project.json': valid});
    const s = new DataView(stored.buffer, stored.byteOffset, stored.byteLength);
    stored[30 + s.getUint16(26, true)] ^= 1;
    await expect(readCcap(blob(stored))).rejects.toThrow('チェックサム');
    const compressed = await makeZip({'project.json': valid}, {compression:'DEFLATE'});
    const v = new DataView(compressed.buffer, compressed.byteOffset, compressed.byteLength);
    const central = v.getUint32(compressed.byteLength - 6, true);
    v.setUint32(22, 8, true);
    v.setUint32(central + 24, 8, true);
    await expect(readCcap(blob(compressed))).rejects.toThrow('展開サイズ');
  });
  it('rejects unexpected files and malicious artwork references', async () => {
    const design = {...newDesign(), artwork:{...art,file:'preview.png'}};
    await expect(readCcap(blob(await makeZip({'project.json':JSON.stringify(design),'preview.png':png})))).rejects.toThrow();
    await expect(readCcap(blob(await makeZip({'project.json':JSON.stringify(newDesign()),'unrelated.png':png})))).rejects.toThrow('未対応');
  });
  it('bounds key collection and numeric geometry, image paths and duplicate artwork', () => {
    const k = {id:'12345678-1234-4123-8123-123456789012',type:'1u',xMm:0,yMm:0,rotation:0};
    expect(() => validateDesign({...newDesign(),keys:Array(MAX_KEYS+1).fill(k)})).toThrow();
    expect(() => validateDesign({...newDesign(),keys:[{...k,xMm:1e308}]})).toThrow();
    expect(() => validateDesign({...newDesign(),layout:{unitMm:1e100}})).toThrow();
    expect(() => validateDesign({...newDesign(),artwork:{...art,file:'../artwork.png'}})).toThrow();
    expect(() => validateDesign({...newDesign(),artwork:art,artwork2:{...art,file:'ARTWORK.PNG'}})).toThrow('重複');
  });
  it('rejects unsupported raster bytes and dimensions before image decoding', async () => {
    expect((await readArtworkFile(blob(png), 'test.png')).type).toBe('image/png');
    await expect(readArtworkFile(blob(png), 'test.webp')).rejects.toThrow('形式');
    const huge = png.slice();
    new DataView(huge.buffer).setUint32(16, 50000);
    await expect(readArtworkFile(blob(huge), 'test.png')).rejects.toThrow('解像度');
    await expect(readCcap(blob(await makeZip({'project.json':JSON.stringify({...newDesign(),artwork:art}),'artwork.png':huge})))).rejects.toThrow('解像度');
  });
});

describe('editor, autosave and file limits', () => {
  it('keeps exact boundaries through export and reload', async () => {
    const design = {...newDesign('a'.repeat(MAX_PROJECT_NAME)), artwork: {
      ...art, xMm:-MAX_DISTANCE_MM, widthMm:MAX_DISTANCE_MM, rotation:MAX_ROTATION,
    }};
    expect(validArtworkGeometry(design.artwork)).toBe(true);
    expect(validRotation(-MAX_ROTATION)).toBe(true);
    expect(recoverDesign(design, () => { throw Error('unexpected repair'); })).toBe(design);
    expect(JSON.parse(await encodeProject(design).text())).toEqual(design);
    const file = await writeCcap(design, [blob(png), null], blob(png));
    expect((await readCcap(file)).design).toEqual(design);
  });
  it('rejects over-limit values before autosave or export', async () => {
    expect(validRotation(MAX_ROTATION + 1)).toBe(false);
    for (const field of ['widthMm','heightMm','xMm','yMm','rotation']) {
      const artwork = {...art, [field]:field === 'rotation' ? MAX_ROTATION + 1 : MAX_DISTANCE_MM + 1};
      expect(validArtworkGeometry(artwork)).toBe(false);
      expect(() => encodeProject({...newDesign(), artwork})).toThrow();
    }
    const design = newDesign('a'.repeat(MAX_PROJECT_NAME + 1));
    expect(() => encodeProject(design)).toThrow();
    await expect(writeCcap(design, [], blob(png))).rejects.toThrow();
  });
  it('only repairs a confirmed copy, preserving the original and the aspect ratio', () => {
    const design = {...newDesign('a'.repeat(1023) + '😀'), artwork:null,
      artwork2:{...art, widthMm:20000, heightMm:12000, xMm:-10001, rotation:360090}};
    const original = structuredClone(design);
    expect(() => recoverDesign(design, () => false)).toThrow('キャンセル');
    const restored = recoverDesign(design, changes => changes.length === 4);
    expect(design).toEqual(original);
    expect(restored.project.name).toBe('a'.repeat(1023));
    expect(restored.artwork2).toMatchObject({widthMm:10000,heightMm:6000,xMm:-10000,rotation:90});
    expect(() => encodeProject(restored)).not.toThrow();
  });
  it('keeps strict import by default and permits a confirmed legacy CCAP recovery', async () => {
    const old = newDesign('b'.repeat(1025));
    const file = blob(await makeZip({'project.json':JSON.stringify(old)}));
    await expect(readCcap(file)).rejects.toThrow();
    await expect(readCcap(file, () => false)).rejects.toThrow('キャンセル');
    const {design} = await readCcap(file, () => true);
    expect(design.project.name).toHaveLength(1024);
    expect((await readCcap(await writeCcap(design, [], blob(png)))).design).toEqual(design);
  });
  it('does not repair malformed image paths, unsupported versions, or invalid dimensions', () => {
    let prompted = false;
    const long = newDesign('c'.repeat(1025));
    for (const bad of [{...long,formatVersion:2},{...long,artwork:{...art,file:'../x.png'}},
      {...long,artwork:{...art,widthMm:-1}}]) {
      expect(() => recoverDesign(bad, () => { prompted = true; return true; })).toThrow();
    }
    expect(prompted).toBe(false);
  });
});
