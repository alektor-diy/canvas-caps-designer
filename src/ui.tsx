import { MAX_PROJECT_NAME, MAX_DISTANCE_MM, MAX_ROTATION, recoverDesign, validArtworkGeometry, validRotation } from './model';
import { encodeProject, readCcap, readArtworkFile, writeCcap } from './ccap';
import {checkSaveResolution,ResolutionWarning,SaveWarningDialog} from './save-warning';
import {ShareDialog} from './share';
import React,{useEffect,useRef,useState}from'react';import{Artwork,ArtworkMoveSnap,artworkCorners,moveArtworkWithSnap,ArtworkSlot,artworkOrder,artworkSlots,setArtwork,Design,Key,KeyType,KEY_TYPES,UNIT_MM,PITCHES,changePitch,manufacturingSizeGuide,WORK_AREA_WIDTH_U,WORK_AREA_HEIGHT_U,bounds,canPlace,keyCenter,keyTransform,KeyCornerSnap,moveKeysWithSnap,clampKeyGroupDelta,effectivePpi,manufacturableSize,newDesign,nextKeyPosition,keyPath,resizeArtworkWithSnap,snapMm}from'./model';import templates from'./templates.json';import {createPreviewPng,PreviewScene} from './preview';
const uid=()=>crypto.randomUUID();const dbOpen=()=>new Promise<IDBDatabase>((res,rej)=>{const r=indexedDB.open('canvas-caps-designer',1);r.onupgradeneeded=()=>r.result.createObjectStore('autosave');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)});
async function dbSet(value: unknown, key: IDBValidKey = 'current') {
  const db = await dbOpen();
  try {
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction('autosave', 'readwrite');
      tx.objectStore('autosave').put(value, key);
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error);
    });
  } finally { db.close(); }
}
function approveRepair(changes: string[]) {
  return confirm(['次の調整を行ったコピーを開きますか？ 元データは保持します。', ...changes].join('\n'));
}
async function dbGet():Promise<any>{const d=await dbOpen();const v=await new Promise((r,j)=>{const t=d.transaction('autosave');const q=t.objectStore('autosave').get('current');q.onsuccess=()=>r(q.result);q.onerror=()=>j(q.error)});d.close();return v}
const extMime:Record<string,string>={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',webp:'image/webp'};
function Icon({name}:{name:string}){const paths:Record<string,React.ReactNode>={plus:<path d="M12 5v14M5 12h14"/>,arrow:<path d="M5 12h14m-6-6 6 6-6 6"/>,upload:<><path d="M12 16V4m-5 5 5-5 5 5M4 16v4h16v-4"/></>,save:<><path d="M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5"/></>,folder:<path d="M3 7V5h7l2 3h9v12H3Z"/>,eye:<><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></>,key:<><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M8 9h8M8 13h4"/></>,undo:<path d="m8 4-5 5 5 5M3 9h10a7 7 0 0 1 7 7v3"/>,redo:<path d="m16 4 5 5-5 5m5-5H11a7 7 0 0 0-7 7v3"/>,fit:<path d="M9 3H3v6m12-6h6v6M3 15v6h6m12-6v6h-6"/>};return <svg className="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name]??paths.key}</svg>}
function KeySilhouette({type}:{type:KeyType}){if(type==='ISO Enter')return <svg className="iso-key-icon" viewBox="0 0 30 38" fill="none" aria-hidden="true"><path d="M3 3H27V35H7V19H3Z" fill="#e8ecda" stroke="#aeb69b" strokeLinejoin="round"/><path d="M7 7H23V31H11V15H7Z" fill="#f7f9ee" stroke="#d0d8bd" strokeLinejoin="round"/></svg>;return <span className="key-silhouette" style={{width:24*parseFloat(type)}} aria-hidden="true"/>}

function KeyboardStudy(){return <svg className="keyboard-study" viewBox="0 0 520 190" fill="none" aria-hidden="true"><defs><linearGradient id="study-paper" x2="1" y2="1"><stop stopColor="#faf9f5"/><stop offset="1" stopColor="#e6e4d9"/></linearGradient></defs><rect x="6" y="14" width="506" height="168" rx="15" fill="#d3d1c5"/><rect x="6" y="6" width="506" height="168" rx="15" fill="url(#study-paper)" stroke="#aaa99c"/>{Array.from({length:4},(_,r)=>Array.from({length:14},(_,c)=><g key={`${r}-${c}`}><rect x={18+c*34.5} y={18+r*34.5} width="30" height="30" rx="5" fill={r===0&&c===0?'var(--accent)':c>10?'#deded4':'#f9f8f1'} stroke="#bbbcb0"/><path d={`M ${24+c*34.5} ${24+r*34.5} h 18 v 13 h -18 Z`} stroke="#e0e0d5" strokeWidth=".6"/>{r===0&&c===0&&<path d="m29 30 6-6m-6 0h6v6" stroke="#34372a"/>}</g>))}<rect x="155" y="156" width="205" height="6" rx="3" fill="#bcbeb0"/></svg>}
export default function App(){
  const [saveWarning, setSaveWarning] = useState<{
    warnings: ResolutionWarning[];
    resolve: (confirmed: boolean) => void;
  } | null>(null);
  const [shareFilename, setShareFilename] = useState(''),
    [isSharing, setIsSharing] = useState(false),
    sharing = useRef(false),
    shareButton = useRef<HTMLButtonElement>(null);
  const [keyGuide, setKeyGuide] = useState<{
    corner: KeyCornerSnap | null;
    center: { x: number; y: number } | null;
  } | null>(null);
  const [snapGuides, setSnapGuides] = useState<{
      slot: ArtworkSlot;
      corners: Partial<ArtworkMoveSnap>;
    } | null>(null),
    [isSaving, setIsSaving] = useState(false),
    saving = useRef(false);
  const [design, setDesign] = useState<Design>(newDesign()),
    [blobs, setBlobs] = useState<(Blob | null)[]>([null, null]),
    [activeArt, setActiveArt] = useState<ArtworkSlot>(0),
    [pixelWidths, setPixelWidths] = useState<number[]>([0, 0]),
    [urls, setUrls] = useState<string[]>(['', '']),
    [selected, setSelected] = useState<string | null>(null),
    [selectedIds, setSelectedIds] = useState<string[]>([]),
    [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null),
    [pastePreview, setPastePreview] = useState<Key[] | null>(null),
    [activeTarget, setActiveTarget] = useState<'keys' | 'artwork'>('keys'),
    [artSnap, setArtSnap] = useState(true),
    [artTransparent, setArtTransparent] = useState(false),
    [preview, setPreview] = useState(false),
    [aspect, setAspect] = useState(22 / 17),
    [viewport, setViewport] = useState({
      minX: -UNIT_MM * 2,
      minY: -UNIT_MM * 2,
      width: UNIT_MM * 22,
      height: UNIT_MM * 17,
    }),
    [error, setError] = useState(''),
    [autosaved, setAutosaved] = useState(''),
    [storageReady, setStorageReady] = useState(false),
    [saveError, setSaveError] = useState(''),
    [recovery, setRecovery] = useState<any>(null),
    [hist, setHist] = useState<Design[]>([]),
    [future, setFuture] = useState<Design[]>([]),
    [histBlob, setHistBlob] = useState<(Blob | null)[][]>([]),
    [futureBlob, setFutureBlob] = useState<(Blob | null)[][]>([]);
  const svg = useRef<SVGSVGElement>(null),
    fileRef = useRef<HTMLInputElement>(null),
    imageRef = useRef<HTMLInputElement>(null),
    drag = useRef<any>(null),
    paste = useRef<{ keys: Key[]; unitMm: number } | null>(null),
    lastPointerClient = useRef<{ x: number; y: number } | null>(null),
    artInputStart = useRef<Design | null>(null),
    spacePan = useRef(false);
  const unitMm = design.layout.unitMm,
    sizeGuide = manufacturingSizeGuide(unitMm);
  const art = artworkSlots(design)[activeArt],
    blob = blobs[activeArt],
    pixelWidth = pixelWidths[activeArt];
  const selectArtwork = (slot: ArtworkSlot) => {
    setActiveArt(slot);
    setSelected(artworkSlots(design)[slot] ? 'artwork' : null);
    setSelectedIds([]);
  };
  useEffect(() => {
    let cancelled = false;
    dbGet().then((value) => {
      if (cancelled) return;
      if (value) setRecovery(value);
      setStorageReady(true);
    }).catch(() => {
      if (!cancelled) setSaveError('前回の作業を読み取れないため、自動保存を停止しました。CCAPで保存してください。');
    });
    return () => { cancelled = true; };
  }, []);
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      const r = entries[0]?.contentRect;
      if (!r || !r.height) return;
      const next = r.width / r.height;
      setAspect(next);
      setViewport((v) => {
        const height = v.width / next,
          cy = v.minY + v.height / 2;
        return { ...v, minY: cy - height / 2, height };
      });
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('dialog')) return;
      if (
        e.code === 'Space' &&
        !(e.target instanceof HTMLInputElement) &&
        !(e.target instanceof HTMLTextAreaElement) &&
        !(e.target instanceof HTMLSelectElement)
      ) {
        spacePan.current = true;
        if (svg.current?.matches(':hover')) e.preventDefault();
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') spacePan.current = false;
    };
    const blur = () => {
      spacePan.current = false;
    };
    window.addEventListener('keydown', down);
    window.addEventListener('keyup', up);
    window.addEventListener('blur', blur);
    return () => {
      window.removeEventListener('keydown', down);
      window.removeEventListener('keyup', up);
      window.removeEventListener('blur', blur);
    };
  }, []);
  useEffect(() => {
    const track = (e: PointerEvent) => {
      lastPointerClient.current = { x: e.clientX, y: e.clientY };
    };
    window.addEventListener('pointermove', track);
    return () => window.removeEventListener('pointermove', track);
  }, []);
  useEffect(() => {
    let cancelled = false;
    const nextUrls = blobs.map((b) => (b ? URL.createObjectURL(b) : ''));
    setUrls(nextUrls);
    setPixelWidths([0, 0]);
    nextUrls.forEach((u, i) => {
      if (!u) return;
      const im = new Image();
      im.src = u;
      im.decode()
        .then(() => {
          if (!cancelled)
            setPixelWidths((widths) => widths.map((w, j) => (j === i ? im.naturalWidth : w)));
        })
        .catch(() => {});
    });
    return () => {
      cancelled = true;
      nextUrls.forEach((u) => {
        if (u) URL.revokeObjectURL(u);
      });
    };
  }, [blobs]);
  useEffect(() => {
    if (!storageReady || recovery || drag.current) return;
    let cancelled = false;
    setAutosaved('');
    const t = setTimeout(async () => {
      try {
        encodeProject(design);
        await dbSet({ design, blobs, updatedAt: new Date().toISOString() });
        if (cancelled) return;
        setSaveError('');
        setAutosaved(new Date().toLocaleTimeString('ja-JP', {
          timeZone: 'Asia/Tokyo', hour: '2-digit', minute: '2-digit',
        }));
      } catch (e) {
        if (!cancelled) setSaveError('自動保存できませんでした。' + (e instanceof Error ? e.message : 'CCAPで保存してください。'));
      }
    }, 1000);
    return () => { cancelled = true; clearTimeout(t); };
  }, [design, blobs, recovery, storageReady]);
  const changeArtwork = (slot: ArtworkSlot, next: Artwork) => {
    if (!validArtworkGeometry(next)) {
      setError(`画像の位置と寸法は ±${MAX_DISTANCE_MM} mm 以内、幅・高さは正の値、回転は ±${MAX_ROTATION}° 以内にしてください。`);
      return;
    }
    setError('');
    setDesign((d) => setArtwork(d, slot, next));
  };
  const change = (fn: (d: Design) => Design) => {
    setHist((h) => [...h.slice(-79), design]);
    setHistBlob((h) => [...h.slice(-79), blobs]);
    setFuture([]);
    setFutureBlob([]);
    setDesign((d) => {
      const n = fn(d);
      return { ...n, project: { ...n.project, modifiedAt: new Date().toISOString() } };
    });
  };
  const patchKey = (id: string, p: Partial<Key>) =>
    change((d) => ({ ...d, keys: d.keys.map((k) => (k.id === id ? { ...k, ...p } : k)) }));
  const add = (type: KeyType, x?: number, y?: number) => {
    const position =
      x !== undefined && y !== undefined
        ? { xMm: snapMm(x, design.layout.unitMm), yMm: snapMm(y, design.layout.unitMm) }
        : nextKeyPosition(type, design.keys, selected ?? undefined, design.layout.unitMm);
    if (!position) {
      setError('近くにキーを配置できる空きがありません');
      return;
    }
    const k: Key = { id: uid(), type, ...position, rotation: 0 };
    if (!canPlace(k, design.keys, design.layout.unitMm)) {
      setError('キーが重なる位置には配置できません');
      return;
    }
    change((d) => ({ ...d, keys: [...d.keys, k] }));
    setPreview(false);
    setActiveTarget('keys');
    setSelected(k.id);
    setSelectedIds([k.id]);
  };
  const selectedKey = design.keys.find((k) => k.id === selected);
  const isArtwork = selected === 'artwork' && art;
  const updateArtworkField = (field: keyof Artwork, value: string) => {
    if (!art) return;
    const raw = Number(value);
    if (!Number.isFinite(raw) || ((field === 'widthMm' || field === 'heightMm') && raw <= 0)) return;
    const n = artSnap && (field === 'xMm' || field === 'yMm') ? snapMm(raw, design.layout.unitMm) : raw,
      a = { ...art, [field]: n };
    if (field === 'widthMm') a.heightMm = (n * art.heightMm) / art.widthMm;
    if (field === 'heightMm') a.widthMm = (n * art.widthMm) / art.heightMm;
    changeArtwork(activeArt, a);
  };
  const choosePhase = (phase: 'keys' | 'artwork' | 'preview') => {
    setKeyGuide(null);
    setSnapGuides(null);
    setPastePreview(null);
    setMarquee(null);
    setError('');
    if (phase === 'preview') {
      setPreview(true);
      setSelected(null);
      setSelectedIds([]);
      setViewport(fitKeys(design.keys));
    } else {
      setPreview(false);
      chooseTarget(phase);
    }
  };
  const chooseTarget = (target: 'keys' | 'artwork') => {
    setActiveTarget(target);
    setSelectedIds([]);
    setSelected(target === 'artwork' && art ? 'artwork' : null);
  };
  const world = (e: React.PointerEvent, inverse?: DOMMatrix) => {
    const el = svg.current!,
      p = el.createSVGPoint();
    p.x = e.clientX;
    p.y = e.clientY;
    const q = p.matrixTransform(inverse ?? el.getScreenCTM()!.inverse());
    return { x: q.x, y: q.y };
  };
  const worldAt = (clientX: number, clientY: number) => {
    const el = svg.current!,
      p = el.createSVGPoint();
    p.x = clientX;
    p.y = clientY;
    const q = p.matrixTransform(el.getScreenCTM()!.inverse());
    return { x: q.x, y: q.y };
  };
  const positionPaste = (source: Key[], point: { x: number; y: number }) => {
    const extent = bounds(source, design.layout.unitMm),
      delta = clampKeyGroupDelta(
        source,
        point.x - (extent.minX + extent.maxX) / 2,
        point.y - (extent.minY + extent.maxY) / 2,
        design.layout.unitMm,
      );
    return source.map((k) => ({ ...k, xMm: k.xMm + delta.xMm, yMm: k.yMm + delta.yMm }));
  };
  const canPaste = (keys: Key[]) =>
    keys.every((k, i) => canPlace(k, [...design.keys, ...keys.slice(0, i)], design.layout.unitMm));
  const commitPaste = (e: React.PointerEvent) => {
    if (!pastePreview) return;
    e.preventDefault();
    e.stopPropagation();
    const targets = positionPaste(pastePreview, world(e));
    setPastePreview(targets);
    if (!canPaste(targets)) {
      setError('その位置には貼り付けできません。空いている場所をクリックしてください');
      return;
    }
    change((d) => ({ ...d, keys: [...d.keys, ...targets] }));
    setSelected(targets.length === 1 ? targets[0].id : null);
    setSelectedIds(targets.map((k) => k.id));
    setPastePreview(null);
    setError('');
  };
  const frame = (unit = unitMm) => ({
    minX: -unit * 2,
    minY: -unit * 2,
    width: unit * (WORK_AREA_WIDTH_U + 2),
    height: unit * (WORK_AREA_HEIGHT_U + 2),
  });
  const viewFrame = (f: ReturnType<typeof frame>, scale: number) => {
    const width = Math.max(f.width, f.height * aspect) / scale,
      height = width / aspect,
      cx = f.minX + f.width / 2,
      cy = f.minY + f.height / 2;
    return { minX: cx - width / 2, minY: cy - height / 2, width, height };
  };
  const fitKeys = (keys: Key[], unit = unitMm) => {
    if (!keys.length) return viewFrame(frame(unit), 1);
    const b = bounds(keys, unit),
      pad = unit * 1.5;
    return viewFrame(
      { minX: b.minX - pad, minY: b.minY - pad, width: b.width + pad * 2, height: b.height + pad * 2 },
      1,
    );
  };
  const zoomAt = (clientX: number, clientY: number, factor: number) => {
    const el = svg.current;
    if (!el) return;
    const ctm = el.getScreenCTM();
    if (!ctm) return;
    const p = el.createSVGPoint();
    p.x = clientX;
    p.y = clientY;
    const anchor = p.matrixTransform(ctm.inverse()),
      width = Math.max(unitMm * 5, Math.min(unitMm * 60, viewport.width / factor)),
      height = width / aspect,
      rx = (anchor.x - viewport.minX) / viewport.width,
      ry = (anchor.y - viewport.minY) / viewport.height;
    setViewport({ minX: anchor.x - rx * width, minY: anchor.y - ry * height, width, height });
  };
  const zoomCenter = (factor: number) => {
    const r = svg.current?.getBoundingClientRect();
    if (r) zoomAt(r.left + r.width / 2, r.top + r.height / 2, factor);
  };
  const onWheel = (e: React.WheelEvent<SVGSVGElement>) => {
    e.preventDefault();
    zoomAt(e.clientX, e.clientY, Math.exp(-e.deltaY * 0.0015));
  };
  const onPointerDown = (e: React.PointerEvent, node: string, slot: ArtworkSlot = activeArt) => {
    if (e.button === 2 || (e.button === 0 && spacePan.current)) {
      e.preventDefault();
      e.stopPropagation();
      const el = svg.current!,
        ctm = el.getScreenCTM();
      el.setPointerCapture(e.pointerId);
      drag.current = {
        node: 'pan',
        clientX: e.clientX,
        clientY: e.clientY,
        viewport,
        scaleX: ctm?.a || 1,
        scaleY: ctm?.d || 1,
      };
      return;
    }
    if (preview) return;
    if (pastePreview && e.button === 0) {
      commitPaste(e);
      return;
    }
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as Element).setPointerCapture(e.pointerId);
    const inverse = svg.current!.getScreenCTM()!.inverse(),
      w = world(e, inverse),
      a = artworkSlots(design)[slot],
      isKey = design.keys.some((k) => k.id === node),
      moveIds = isKey && selectedIds.length > 1 && selectedIds.includes(node) ? selectedIds : [node];
    drag.current = {
      node: isKey && moveIds.length > 1 ? 'keys' : node,
      start: w,
      inverse,
      design: structuredClone(design),
      blobs,
      slot,
      ids: moveIds,
      keys: design.keys.filter((k) => moveIds.includes(k.id)),
      orig: design.keys.find((k) => k.id === node),
      art: a,
      angle: a
        ? (Math.atan2(w.y - (a.yMm + a.heightMm / 2), w.x - (a.xMm + a.widthMm / 2)) * 180) / Math.PI
        : 0,
    };
    if (isKey) {
      if (moveIds.length === 1) {
        setSelected(node);
        setSelectedIds([node]);
      }
    } else {
      setActiveArt(slot);
      setSelected(node.startsWith('art-') ? 'artwork' : node);
      setSelectedIds([]);
    }
  };
  const onCanvasPointerDown = (e: React.PointerEvent<SVGSVGElement>) => {
    if (e.button === 2 || (e.button === 0 && spacePan.current)) {
      e.preventDefault();
      const ctm = e.currentTarget.getScreenCTM();
      e.currentTarget.setPointerCapture(e.pointerId);
      drag.current = {
        node: 'pan',
        clientX: e.clientX,
        clientY: e.clientY,
        viewport,
        scaleX: ctm?.a || 1,
        scaleY: ctm?.d || 1,
      };
      return;
    }
    if (preview) return;
    if (pastePreview && e.button === 0) {
      commitPaste(e);
      return;
    }
    if (e.button !== 0) return;
    if (activeTarget === 'artwork') {
      if (art) setSelected('artwork');
      return;
    }
    const inverse = svg.current!.getScreenCTM()!.inverse(),
      start = world(e, inverse);
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { node: 'marquee', start, inverse, design, blobs };
    setSelected(null);
    setSelectedIds([]);
    setMarquee({ x1: start.x, y1: start.y, x2: start.x, y2: start.y });
  };
  const onMove = (e: React.PointerEvent) => {
    if (!drag.current) {
      if (pastePreview) {
        const next = positionPaste(pastePreview, world(e));
        setPastePreview((current) =>
          current &&
          current.length === next.length &&
          current.every((k, i) => k.xMm === next[i].xMm && k.yMm === next[i].yMm)
            ? current
            : next,
        );
      }
      return;
    }
    const q = drag.current;
    if (q.node === 'pan') {
      const dx = (e.clientX - q.clientX) / q.scaleX,
        dy = (e.clientY - q.clientY) / q.scaleY;
      setViewport({ ...q.viewport, minX: q.viewport.minX - dx, minY: q.viewport.minY - dy });
      return;
    }
    const w = world(e, q.inverse),
      dx = w.x - q.start.x,
      dy = w.y - q.start.y;
    if (q.node === 'marquee') {
      setMarquee({ x1: q.start.x, y1: q.start.y, x2: w.x, y2: w.y });
      return;
    }
    if (q.node === 'artwork' && q.art) {
      const result = moveArtworkWithSnap(
        q.art,
        dx,
        dy,
        design.layout.unitMm,
        q.snap ?? null,
        artSnap && !e.shiftKey,
      );
      q.snap = result.snap;
      setSnapGuides(result.snap ? { slot: q.slot, corners: result.snap } : null);
      changeArtwork(q.slot, result.artwork);
      return;
    }
    if (q.node.startsWith('art-resize-') && q.art) {
      const corner = Number(q.node.slice(-1)) as 0 | 1 | 2 | 3,
        result = resizeArtworkWithSnap(q.art, corner, w, design.layout.unitMm, artSnap && !e.shiftKey);
      setSnapGuides(
        result.snap ? { slot: q.slot, corners: { [result.snap.axis]: result.snap.corner } } : null,
      );
      changeArtwork(q.slot, result.artwork);
      return;
    }
    if (q.node === 'art-rotate' && q.art) {
      const angle =
        (Math.atan2(w.y - (q.art.yMm + q.art.heightMm / 2), w.x - (q.art.xMm + q.art.widthMm / 2)) *
          180) /
        Math.PI;
      changeArtwork(q.slot, { ...q.art, rotation: q.art.rotation + angle - q.angle });
      return;
    }
    if (q.node === 'keys' || q.orig) {
      const source = q.node === 'keys' ? q.keys : [q.orig],
        outside = q.design.keys.filter((k: Key) => !q.ids.includes(k.id)),
        scale = svg.current?.getScreenCTM()?.a ?? 1;
      const result = moveKeysWithSnap(
        source,
        outside,
        dx,
        dy,
        design.layout.unitMm,
        10 / Math.max(0.001, scale),
        !e.shiftKey,
        q.corner ?? null,
      );
      q.corner = result.corner;
      if (!result.placed) {
        setKeyGuide(null);
        return;
      }
      const byId = new Map<string, Key>(result.keys.map((k: Key): [string, Key] => [k.id, k]));
      setDesign((d) => ({ ...d, keys: d.keys.map((k) => byId.get(k.id) ?? k) }));
      setKeyGuide(
        result.corner
          ? { corner: result.corner, center: null }
          : result.grid && result.keys.length === 1
            ? { corner: null, center: keyCenter(result.keys[0], design.layout.unitMm) }
            : null,
      );
    }
  };
  const onUp = (e: React.PointerEvent) => {
    setKeyGuide(null);
    setSnapGuides(null);
    if (!drag.current) return;
    const completed = drag.current;
    if (completed.node === 'pan') {
      drag.current = null;
      return;
    }
    if (completed.node === 'marquee') {
      const w = world(e, completed.inverse),
        ids = completed.design.keys
          .filter((k: Key) => {
            const b = bounds([k], design.layout.unitMm);
            return (
              b.minX <= Math.max(completed.start.x, w.x) &&
              b.maxX >= Math.min(completed.start.x, w.x) &&
              b.minY <= Math.max(completed.start.y, w.y) &&
              b.maxY >= Math.min(completed.start.y, w.y)
            );
          })
          .map((k: Key) => k.id);
      setSelectedIds(ids);
      setSelected(ids.length === 1 ? ids[0] : null);
      setMarquee(null);
      drag.current = null;
      return;
    }
    setHist((h) => [...h.slice(-79), completed.design]);
    setHistBlob((h) => [...h.slice(-79), completed.blobs]);
    setFuture([]);
    setFutureBlob([]);
    drag.current = null;
    setDesign((d) => ({ ...d, project: { ...d.project, modifiedAt: new Date().toISOString() } }));
  };
  const loadImage = async (f?: File) => {
    if (!f) return;
    const slot = activeArt,
      mime = f.type || extMime[f.name.split('.').pop()?.toLowerCase() || ''];
    if (!Object.values(extMime).includes(mime)) {
      setError('PNG、JPEG、WebP画像を選択してください');
      return;
    }
    let u = '';
    try {
      const checked = await readArtworkFile(f, f.name);
      u = URL.createObjectURL(checked);
      const im = new Image();
      im.src = u;
      await im.decode();
      const b = bounds(design.keys, design.layout.unitMm),
        w = (im.naturalWidth / 300) * 25.4,
        h = (im.naturalHeight / 300) * 25.4,
        other = artworkSlots(design)[slot === 0 ? 1 : 0];
      const artwork: Artwork = {
        file: `artwork${slot === 0 ? '' : '-2'}.${mime === 'image/jpeg' ? 'jpg' : mime === 'image/png' ? 'png' : 'webp'}`,
        xMm: other ? (slot === 1 ? b.maxX - w : b.minX) : (b.minX + b.maxX - w) / 2,
        yMm: (b.minY + b.maxY - h) / 2,
        widthMm: w,
        heightMm: h,
        rotation: 0,
      };
      if (other?.file === artwork.file)
        artwork.file = `artwork-${uid()}.${artwork.file.split('.').pop()}`;
      change((d) => setArtwork(d, slot, artwork));
      setBlobs((bs) => bs.map((b, i) => (i === slot ? checked : b)));
      setActiveArt(slot);
      setSelected('artwork');
      setSelectedIds([]);
      setPreview(false);
      setActiveTarget('artwork');
    } catch (e) {
      setError(e instanceof Error ? e.message : '画像を読み込めませんでした');
    } finally {
      if (u) URL.revokeObjectURL(u);
    }
  };
  const share = async () => {
    if (sharing.current || !design.keys.length) return;
    sharing.current = true;
    setIsSharing(true);
    setError('');
    try {
      const snapshot = structuredClone(design),
        artwork = [...blobs];
      const png = await createPreviewPng(snapshot, artwork, 1200);
      const filename =
        (snapshot.project.name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'CanvasCapsDesigner') +
        '-preview.png';
      const downloadUrl = URL.createObjectURL(png);
      try {
        const a = document.createElement('a');
        a.href = downloadUrl;
        a.download = filename;
        document.body.appendChild(a);
        try {
          a.click();
        } finally {
          a.remove();
        }
      } finally {
        setTimeout(() => URL.revokeObjectURL(downloadUrl), 10000);
      }
      setShareFilename(filename);
    } catch (e) {
      setError(
        e instanceof Error
          ? 'プレビュー画像をダウンロードできませんでした: ' + e.message
          : 'プレビュー画像をダウンロードできませんでした',
      );
    } finally {
      sharing.current = false;
      setIsSharing(false);
    }
  };
  const save = async () => {
    if (saving.current) return;
    const previousFocus = document.activeElement as HTMLElement;
    let prompted = false;
    saving.current = true;
    setIsSaving(true);
    setError('');
    try {
      const snapshot = structuredClone(design),
        artwork = [...blobs];
      encodeProject(snapshot);
      const warnings = await checkSaveResolution(snapshot, artwork);
      if (warnings.length) {
        prompted = true;
        const confirmed = await new Promise<boolean>((resolve) => setSaveWarning({ warnings, resolve }));
        if (!confirmed) return;
      }
      snapshot.project.name = snapshot.project.name || 'My CanvasCapsDesigner';
      artworkSlots(snapshot).forEach((a, i) => {
        if (a) a.file = `artwork${i === 0 ? '' : '-2'}.${a.file.split('.').pop()!.toLowerCase()}`;
      });
      const png = await createPreviewPng(snapshot, artwork);
      const out = await writeCcap(snapshot, artwork, png);
      const a = document.createElement('a'),
        downloadUrl = URL.createObjectURL(out);
      a.href = downloadUrl;
      a.download = `${snapshot.project.name.replace(/[\\/:*?"<>|]/g, '-') || 'CanvasCapsDesigner'}.ccap`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(downloadUrl), 10000);
    } catch (e) {
      setError(
        e instanceof Error ? `CCAPを保存できませんでした: ${e.message}` : 'CCAPを保存できませんでした',
      );
    } finally {
      saving.current = false;
      setIsSaving(false);
      if (prompted)
        requestAnimationFrame(() => {
          if (previousFocus?.isConnected) previousFocus.focus();
        });
    }
  };
  const open = async (f?: File) => {
    if (!f) return;
    try {
      const { design: d, images } = await readCcap(f, approveRepair);
      // Validate decoded raster images before changing the current project.
      for (const image of images) {
        if (!image) continue;
        const im = new Image(), url = URL.createObjectURL(image);
        try { im.src = url; await im.decode(); }
        finally { URL.revokeObjectURL(url); }
      }
      const slot = d.artwork2 && !d.artwork ? 1 : 0;
      setDesign(d);
      setBlobs(images);
      setActiveArt(slot);
      setPreview(false);
      setViewport(fitKeys(d.keys, d.layout.unitMm));
      setActiveTarget(artworkSlots(d).some(Boolean) ? 'artwork' : 'keys');
      setSelected(artworkSlots(d).some(Boolean) ? 'artwork' : null);
      setSelectedIds([]);
      setHist([]);
      setFuture([]);
      setHistBlob([]);
      setFutureBlob([]);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : '壊れたCCAPです');
    }
  };
  const scaleViewport = (v: typeof viewport, ratio: number) => ({
    minX: v.minX * ratio,
    minY: v.minY * ratio,
    width: v.width * ratio,
    height: v.height * ratio,
  });
  const applyPitch = (pitch: number) => {
    if (pitch === unitMm || drag.current) return;
    const next = changePitch(design, pitch);
    if (artworkSlots(next).some(a => a && !validArtworkGeometry(a))) {
      setError('ピッチ変更後の画像サイズまたは位置が上限を超えます。先に画像を調整してください。');
      return;
    }
    change(() => next);
    setViewport((v) => scaleViewport(v, pitch / unitMm));
    setPastePreview(null);
    setMarquee(null);
    setKeyGuide(null);
    setSnapGuides(null);
    setError('');
  };
  const undo = () => {
      if (!hist.length) return;
      setFuture((f) => [design, ...f]);
      setFutureBlob((f) => [blobs, ...f]);
      setViewport((v) => scaleViewport(v, hist[hist.length - 1].layout.unitMm / unitMm));
      setDesign(hist[hist.length - 1]);
      setPastePreview(null);
      setKeyGuide(null);
      setSnapGuides(null);
      setBlobs(histBlob[histBlob.length - 1] ?? [null, null]);
      setHist(hist.slice(0, -1));
      setHistBlob(histBlob.slice(0, -1));
    },
    redo = () => {
      if (!future.length) return;
      setHist((h) => [...h, design]);
      setHistBlob((h) => [...h, blobs]);
      setViewport((v) => scaleViewport(v, future[0].layout.unitMm / unitMm));
      setDesign(future[0]);
      setPastePreview(null);
      setKeyGuide(null);
      setSnapGuides(null);
      setBlobs(futureBlob[0] ?? [null, null]);
      setFuture(future.slice(1));
      setFutureBlob(futureBlob.slice(1));
    };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement).closest('dialog')) return;
      const target = e.target as HTMLElement,
        editing = ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (preview && !editing && !((e.ctrlKey || e.metaKey) && ['s', 'o'].includes(e.key.toLowerCase())))
        return;
      if (e.key === 'Escape' && pastePreview) {
        setPastePreview(null);
        setError('');
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void save();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'o') {
        e.preventDefault();
        fileRef.current?.click();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
      } else if (
        !editing &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'c' &&
        (selectedIds.length > 0 || selectedKey)
      ) {
        paste.current = {
          keys:
            selectedIds.length > 1
              ? design.keys.filter((k) => selectedIds.includes(k.id))
              : selectedKey
                ? [selectedKey]
                : [],
          unitMm,
        };
        if (paste.current) e.preventDefault();
      } else if (
        !editing &&
        (e.ctrlKey || e.metaKey) &&
        e.key.toLowerCase() === 'v' &&
        paste.current?.keys.length
      ) {
        const ratio = unitMm / paste.current.unitMm,
          source = paste.current.keys.map((k) => ({
            ...k,
            id: uid(),
            xMm: k.xMm * ratio,
            yMm: k.yMm * ratio,
          })),
          pointer = lastPointerClient.current;
        setPastePreview(
          pointer && svg.current?.matches(':hover')
            ? positionPaste(source, worldAt(pointer.x, pointer.y))
            : source,
        );
        setError('');
        e.preventDefault();
      } else if (!editing && selectedIds.length && ['Delete', 'Backspace'].includes(e.key)) {
        const ids = selectedIds;
        change((d) => ({ ...d, keys: d.keys.filter((k) => !ids.includes(k.id)) }));
        setSelected(null);
        setSelectedIds([]);
      } else if (!editing && selectedKey && e.key.startsWith('Arrow')) {
        e.preventDefault();
        const dx = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0,
          dy = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
        const n = {
          ...selectedKey,
          xMm: selectedKey.xMm + dx * design.layout.unitMm * 0.25,
          yMm: selectedKey.yMm + dy * design.layout.unitMm * 0.25,
        };
        if (canPlace(n, design.keys, design.layout.unitMm)) patchKey(n.id, { xMm: n.xMm, yMm: n.yMm });
      }
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [selectedKey, selectedIds, design, blobs, activeArt, hist, future, pastePreview, preview]);
  const fr = frame(),
    fitFrame = viewFrame(fr, 1),
    displayFrame = viewport,
    zoomPercent = Math.round((fitFrame.width / viewport.width) * 100),
    canvasHeight = svg.current?.getBoundingClientRect().height || Math.max(1, window.innerHeight * 0.6),
    pixelsPerMm = canvasHeight / viewport.height,
    keyLabelFont = Math.min(unitMm * 0.31, 12 / Math.max(0.001, pixelsPerMm)),
    pasteValid = pastePreview ? canPaste(pastePreview) : false,
    size = manufacturableSize(design.keys, unitMm),
    ppi =
      blob && art && pixelWidth
        ? effectivePpi(pixelWidth, drag.current?.art?.widthMm ?? art.widthMm)
        : null;
  const applyTemplate = (id: string) => {
    const t = templates.find((t) => t.id === id);
    if (!t) return;
    change((d) => ({
      ...d,
      keys: t.keys.map((k) => ({
        id: uid(),
        type: k.type as KeyType,
        xMm: k.xU * unitMm,
        yMm: k.yU * unitMm,
        rotation: 0,
      })),
    }));
    setPreview(false);
    setActiveTarget('keys');
    setSelected(null);
    setSelectedIds([]);
    setViewport(viewFrame({ minX: -unitMm, minY: -unitMm, width: unitMm * 17, height: unitMm * 7 }, 1));
  };
  const artworkLayer = (slot: ArtworkSlot) => {
    const art = artworkSlots(design)[slot],
      url = urls[slot];
    return url && art ? (
      <g
        transform={`rotate(${art.rotation} ${art.xMm + art.widthMm / 2} ${art.yMm + art.heightMm / 2})`}
        onPointerDown={(e) => onPointerDown(e, 'artwork', slot)}
        pointerEvents={!preview && activeTarget === 'artwork' ? 'auto' : 'none'}
        style={{ cursor: 'move' }}
      >
        <image
          href={url}
          x={art.xMm}
          y={art.yMm}
          width={art.widthMm}
          height={art.heightMm}
          preserveAspectRatio="none"
          opacity={!preview && artTransparent ? 0.45 : 1}
        />
        <rect
          x={art.xMm}
          y={art.yMm}
          width={art.widthMm}
          height={art.heightMm}
          fill="transparent"
          stroke={
            slot === activeArt && selected === 'artwork' && !preview && activeTarget === 'artwork'
              ? '#795b00'
              : 'transparent'
          }
          strokeWidth=".6"
          vectorEffect="non-scaling-stroke"
        />
        {slot === activeArt && selected === 'artwork' && !preview && activeTarget === 'artwork' && (
          <>
            <line
              x1={art.xMm + art.widthMm / 2}
              y1={art.yMm}
              x2={art.xMm + art.widthMm / 2}
              y2={art.yMm - 8}
              stroke="#795b00"
              strokeWidth=".5"
            />
            <circle
              cx={art.xMm + art.widthMm / 2}
              cy={art.yMm - 8}
              r="2"
              fill="#fff"
              stroke="#795b00"
              strokeWidth=".7"
              onPointerDown={(e) => onPointerDown(e, 'art-rotate', slot)}
              style={{ cursor: 'grab' }}
            />
            {[
              [art.xMm, art.yMm],
              [art.xMm + art.widthMm, art.yMm],
              [art.xMm + art.widthMm, art.yMm + art.heightMm],
              [art.xMm, art.yMm + art.heightMm],
            ].map(([x, y], i) => (
              <circle
                key={i}
                cx={x}
                cy={y}
                r="2"
                fill="#fff"
                stroke="#795b00"
                strokeWidth=".7"
                onPointerDown={(e) => onPointerDown(e, `art-resize-${i}`, slot)}
                style={{ cursor: 'nwse-resize' }}
              />
            ))}
          </>
        )}
      </g>
    ) : null;
  };
  const [panel, setPanel] = useState<'tools' | 'properties'>('tools');
  return (
    <div className={preview ? 'app reviewing' : 'app'}>
      <header>
        <a className="brand" href="./" aria-label="CanvasCapsDesigner ホーム">
          <span className="logo">
            <Icon name="key" />
          </span>
          <span>
            <b>
              Canvas<span className="brand-serif">Caps</span>Designer<sup>®</sup>
            </b>
            <small>v0.6.0</small>
          </span>
        </a>
        <div className="project">
          <input
            className="project-name"
            aria-label="プロジェクト名"
            maxLength={MAX_PROJECT_NAME}
            value={design.project.name}
            onChange={(e) => {
              const name = e.target.value;
              if (name.length <= MAX_PROJECT_NAME) change((d) => ({ ...d, project: { ...d.project, name } }));
            }}
          />
          <small title="作業内容はこのブラウザに保存されます">
            {saveError ? <span role="alert">{saveError}</span> : autosaved ? `自動保存済み ${autosaved}` : '自動保存待機中'}
          </small>
        </div>
        <div className="actions">
          <button
            className="quiet"
            onClick={() => {
              if (confirm('新規プロジェクトを作成しますか？')) {
                setDesign(newDesign());
                setViewport(viewFrame(frame(UNIT_MM), 1));
                setPreview(false);
                setBlobs([null, null]);
                setActiveArt(0);
                setSelected(null);
                setSelectedIds([]);
                setActiveTarget('keys');
                setPastePreview(null);
                setMarquee(null);
                setHist([]);
                setFuture([]);
                setHistBlob([]);
                setFutureBlob([]);
              }
            }}
          >
            <Icon name="plus" />
            新規
          </button>
          <button className="quiet" onClick={() => fileRef.current?.click()}>
            <Icon name="folder" />
            開く
          </button>
          <button
            className="share-button"
            ref={shareButton}
            onClick={() => void share()}
            disabled={isSharing || !design.keys.length}
            aria-busy={isSharing}
            title={design.keys.length ? 'プレビューPNGを保存してXで共有' : 'キーを配置すると共有できます'}
          >
            <span aria-hidden="true">𝕏</span>
            {isSharing ? '画像を生成中…' : 'Xで共有'}
          </button>
          <button
            className="primary"
            onClick={() => void save()}
            disabled={isSaving}
            aria-busy={isSaving}
          >
            <Icon name="save" />
            {isSaving ? '保存中…' : 'CCAPを保存'}
          </button>
          <input
            hidden
            ref={fileRef}
            type="file"
            accept=".ccap,application/zip"
            onChange={(e) => {
              void open(e.target.files?.[0]);
              e.currentTarget.value = '';
            }}
          />
        </div>
      </header>
      <section className="studio-heading">
        <nav className="workflow" aria-label="編集フェーズ">
          {(
            [
              { id: 'keys', number: '01', label: '配列' },
              { id: 'artwork', number: '02', label: 'イラスト' },
              { id: 'preview', number: '03', label: 'プレビュー' },
            ] as const
          ).map((phase) => {
            const current = phase.id === 'preview' ? preview : !preview && activeTarget === phase.id;
            return (
              <button
                key={phase.id}
                className={current ? 'current' : ''}
                aria-current={current ? 'step' : undefined}
                onClick={() => {
                  setPanel('tools');
                  choosePhase(phase.id);
                }}
              >
                <i>{phase.number}</i>
                {phase.label}
              </button>
            );
          })}
        </nav>
        <div className="history-tools">
          <button
            aria-label="元に戻す"
            title="元に戻す (Ctrl+Z)"
            onClick={undo}
            disabled={!hist.length || preview}
          >
            <Icon name="undo" />
          </button>
          <button
            aria-label="やり直す"
            title="やり直す (Ctrl+Y)"
            onClick={redo}
            disabled={!future.length || preview}
          >
            <Icon name="redo" />
          </button>
        </div>
        <div className="zoom-dock">
          <button aria-label="縮小" onClick={() => zoomCenter(1 / 1.2)}>
            −
          </button>
          <span>{zoomPercent}%</span>
          <button aria-label="拡大" onClick={() => zoomCenter(1.2)}>
            ＋
          </button>
          <span className="tool-divider" />
          <button aria-label="全体表示" title="全体表示" onClick={() => setViewport(fitFrame)}>
            <Icon name="fit" />
          </button>
        </div>
      </section>
      <div className="workspace" data-panel={panel}>
        <nav className="panel-switch" aria-label="操作パネル">
          <button aria-pressed={panel === 'tools'} onClick={() => setPanel('tools')}>
            {activeTarget === 'keys' ? 'キーの追加' : '画像の管理'}
          </button>
          <button aria-pressed={panel === 'properties'} onClick={() => setPanel('properties')}>
            詳細設定
          </button>
        </nav>
        <aside className="left">
          <div className="phase-panel" hidden={preview || activeTarget !== 'keys'}>
            <label className="template-label">
              テンプレート
              <select
                className="template-select"
                defaultValue=""
                onChange={(e) => {
                  applyTemplate(e.target.value);
                  e.currentTarget.value = '';
                }}
              >
                <option value="" disabled>
                  配列を選択
                </option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="palette-heading">
              <span>キーを追加</span>
            </div>
            <div className="palette">
              {KEY_TYPES.map((t) => (
                <button key={t} className="key-option" onClick={() => add(t)} title={t + 'キーを追加'}>
                  <KeySilhouette type={t} />
                  <span>{t}</span>
                  <Icon name="plus" />
                </button>
              ))}
            </div>
            <p className="tiny">選択キーの右隣に追加されます。</p>
          </div>
          <div className="phase-panel" hidden={preview || activeTarget !== 'artwork'}>
            <div className="artwork-slots" role="group" aria-label="編集する画像">
              {([0, 1] as const).map((slot) => (
                <button
                  key={slot}
                  aria-pressed={activeArt === slot}
                  className={activeArt === slot ? 'current' : ''}
                  onClick={() => selectArtwork(slot)}
                >
                  画像{slot + 1}
                  <small>{artworkSlots(design)[slot] ? '配置済み' : '未配置'}</small>
                </button>
              ))}
            </div>
            <label>
              前面にする画像
              <select
                aria-label="前面にする画像"
                value={design.frontArtwork ?? 1}
                onChange={(e) =>
                  change((d) => ({ ...d, frontArtwork: Number(e.target.value) as ArtworkSlot }))
                }
              >
                <option value="0">画像1</option>
                <option value="1">画像2</option>
              </select>
            </label>
            <button className="upload" onClick={() => imageRef.current?.click()}>
              <Icon name="upload" />
              <b>{art ? '画像を入れ替える' : '画像を読み込む'}</b>
              <span>PNG / JPEG / WebP</span>
            </button>
            <input
              hidden
              ref={imageRef}
              type="file"
              accept="image/png,image/jpeg,image/webp"
              onChange={(e) => {
                void loadImage(e.target.files?.[0]);
                e.currentTarget.value = '';
              }}
            />
            <p className="tiny">
              最大2枚 · 各画像を選んで読み込み・配置
              <br />
              推奨 300 PPI · 画像はブラウザ内で処理
            </p>
          </div>
          <div className="help" hidden={preview}>
            <details>
              <summary>
                キーボードショートカット <span>＋</span>
              </summary>
              <p>
                <kbd>Ctrl Z / Y</kbd>元に戻す / やり直す
              </p>
              <p>
                <kbd>Ctrl C / V</kbd>コピー / 貼り付け
              </p>
              <p>
                <kbd>Esc</kbd>貼り付け取消
              </p>
              <p>
                <kbd>↑ ↓ ← →</kbd>0.25u移動
              </p>
              <p>
                <kbd>Delete</kbd>選択キーを削除
              </p>
              <p>
                <kbd>Space + ドラッグ</kbd>キャンバス移動
              </p>
            </details>
          </div>
        </aside>
        <main className={'canvas-shell ' + (preview ? 'preview' : '')}>
          <div className="canvas-stage">
            {!design.keys.length &&
              !artworkSlots(design).some(Boolean) &&
              !preview &&
              activeTarget === 'keys' && (
                <div className="empty-state">
                  <KeyboardStudy />
                  <p>テンプレートを選択するか、キーを追加してください。</p>
                  <button className="primary" onClick={() => applyTemplate(templates[0].id)}>
                    JIS 60% からはじめる
                    <Icon name="arrow" />
                  </button>
                  <button className="empty-secondary" onClick={() => add('1u')}>
                    自由にキーを配置する{' '}
                  </button>
                </div>
              )}
            {!artworkSlots(design).some(Boolean) && !preview && activeTarget === 'artwork' && (
              <div className="phase-empty">
                <p>画像{activeArt + 1}はまだ読み込まれていません。</p>
              </div>
            )}
            {preview && !design.keys.length && (
              <div className="phase-empty">
                <p>プレビューするキーがありません。</p>
              </div>
            )}
            <svg
              ref={svg}
              role="img"
              aria-label="デザイン編集キャンバス"
              className="canvas"
              viewBox={`${displayFrame.minX} ${displayFrame.minY} ${displayFrame.width} ${displayFrame.height}`}
              onWheel={onWheel}
              onContextMenu={(e) => e.preventDefault()}
              onPointerMove={onMove}
              onPointerUp={onUp}
              onPointerCancel={onUp}
              onPointerDown={onCanvasPointerDown}
            >
              {preview ? (
                <PreviewScene
                  design={design}
                  imageUrls={urls}
                  frame={displayFrame}
                  pixelWidth={canvasHeight * aspect}
                />
              ) : (
                <>
                  <defs>
                    <linearGradient id="key-surface" x2="0" y2="1">
                      <stop stopColor="#fffffb" />
                      <stop offset="1" stopColor="#f2f4e8" />
                    </linearGradient>
                    <pattern
                      id="minor-grid"
                      width={unitMm * 0.25}
                      height={unitMm * 0.25}
                      patternUnits="userSpaceOnUse"
                    >
                      <path
                        d={`M ${unitMm * 0.25} 0 L 0 0 0 ${unitMm * 0.25}`}
                        fill="none"
                        stroke="#e9e8de"
                        strokeWidth=".35"
                      />
                    </pattern>
                    <pattern id="major-grid" width={unitMm} height={unitMm} patternUnits="userSpaceOnUse">
                      <path
                        d={`M ${unitMm} 0 L 0 0 0 ${unitMm}`}
                        fill="none"
                        stroke="#dadbcd"
                        strokeWidth=".65"
                      />
                    </pattern>
                  </defs>
                  {!preview && (
                    <>
                      <rect
                        x={displayFrame.minX}
                        y={displayFrame.minY}
                        width={displayFrame.width}
                        height={displayFrame.height}
                        fill="url(#minor-grid)"
                      />
                      <rect
                        x={displayFrame.minX}
                        y={displayFrame.minY}
                        width={displayFrame.width}
                        height={displayFrame.height}
                        fill="url(#major-grid)"
                      />
                      <rect
                        x="0"
                        y="0"
                        width={unitMm * WORK_AREA_WIDTH_U}
                        height={unitMm * WORK_AREA_HEIGHT_U}
                        className="workspace-border"
                      />
                    </>
                  )}
                  {activeTarget === 'keys' &&
                    artworkOrder(design).map((slot) => <g key={slot}>{artworkLayer(slot)}</g>)}
                  {design.keys.map((k) => (
                    <g
                      transform={keyTransform(k, design.layout.unitMm)}
                      className={selectedIds.includes(k.id) ? 'key-selected' : ''}
                      key={k.id}
                      onPointerDown={(e) => {
                        e.stopPropagation();
                        onPointerDown(e, k.id);
                      }}
                      pointerEvents={!preview && activeTarget === 'keys' ? 'auto' : 'none'}
                      style={{ cursor: preview ? 'default' : 'move' }}
                    >
                      <path
                        className="key-body"
                        d={keyPath({ ...k, rotation: 0 }, design.layout.unitMm)}
                        fill={preview ? 'none' : selectedIds.includes(k.id) ? '#ffec98' : '#e7ebdb'}
                        stroke={preview ? '#20272c' : selectedIds.includes(k.id) ? '#795b00' : '#9a9d89'}
                        strokeWidth={preview ? '2.8' : selectedIds.includes(k.id) ? '.8' : '.55'}
                        vectorEffect="non-scaling-stroke"
                      />
                      {!preview &&
                        (k.type === 'ISO Enter' ? (
                          <path
                            className="key-top"
                            d={keyPath({ ...k, rotation: 0 }, design.layout.unitMm)}
                            transform={`translate(${k.xMm + design.layout.unitMm * 0.75} ${k.yMm + design.layout.unitMm}) scale(.81 .88) translate(${-k.xMm - design.layout.unitMm * 0.75} ${-k.yMm - design.layout.unitMm})`}
                          />
                        ) : (
                          <rect
                            className="key-top"
                            x={k.xMm + 2}
                            y={k.yMm + 1.5}
                            width={parseFloat(k.type) * design.layout.unitMm - 4}
                            height={design.layout.unitMm - 4}
                            rx="1.4"
                          />
                        ))}
                      <text
                        x={
                          k.xMm +
                          ((k.type === 'ISO Enter' ? 1.5 : parseFloat(k.type)) * design.layout.unitMm) / 2
                        }
                        y={k.yMm + design.layout.unitMm * 0.55}
                        fontSize={keyLabelFont}
                        textAnchor="middle"
                        fill="#444b37"
                        pointerEvents="none"
                        opacity={preview ? 0 : 1}
                      >
                        {k.type === 'ISO Enter' ? 'ISO' : k.type}
                      </text>
                    </g>
                  ))}
                  {pastePreview && !preview && (
                    <g pointerEvents="none">
                      {pastePreview.map((k) => (
                        <g key={k.id} transform={keyTransform(k, design.layout.unitMm)}>
                          <path
                            d={keyPath({ ...k, rotation: 0 }, design.layout.unitMm)}
                            fill={pasteValid ? '#ccebd7' : '#f5d4d4'}
                            fillOpacity=".8"
                            stroke={pasteValid ? '#29834a' : '#bd4545'}
                            strokeWidth="1.2"
                            strokeDasharray="3 2"
                            vectorEffect="non-scaling-stroke"
                          />
                          <text
                            x={k.xMm + design.layout.unitMm * 0.5}
                            y={k.yMm + design.layout.unitMm * 0.58}
                            fontSize={keyLabelFont}
                            textAnchor="middle"
                            fill={pasteValid ? '#236a3c' : '#a03535'}
                          >
                            {k.type === 'ISO Enter' ? 'ISO' : k.type}
                          </text>
                        </g>
                      ))}
                    </g>
                  )}
                  {activeTarget === 'artwork' &&
                    !preview &&
                    artworkOrder(design).map((slot) => <g key={slot}>{artworkLayer(slot)}</g>)}
                  {snapGuides &&
                    !preview &&
                    activeTarget === 'artwork' &&
                    (() => {
                      const artwork = artworkSlots(design)[snapGuides.slot];
                      if (!artwork) return null;
                      const corners = artworkCorners(artwork),
                        radius = 5 / Math.max(0.001, pixelsPerMm);
                      return (
                        <g
                          className="artwork-snap-guides"
                          pointerEvents="none"
                          aria-label="画像のスナップ位置"
                        >
                          {(['x', 'y'] as const).map((axis) => {
                            const corner = snapGuides.corners[axis];
                            if (corner === undefined) return null;
                            const p = corners[corner],
                              color = axis === 'x' ? '#176fbb' : '#a44279';
                            return (
                              <g
                                key={axis}
                                data-snap-axis={axis}
                                data-snap-corner={snapGuides.corners[axis]}
                              >
                                <line
                                  x1={axis === 'x' ? p.x : p.x - radius * 3}
                                  y1={axis === 'x' ? p.y - radius * 3 : p.y}
                                  x2={axis === 'x' ? p.x : p.x + radius * 3}
                                  y2={axis === 'x' ? p.y + radius * 3 : p.y}
                                  stroke={color}
                                  strokeWidth="1.5"
                                  vectorEffect="non-scaling-stroke"
                                />
                                <circle
                                  cx={p.x}
                                  cy={p.y}
                                  r={radius}
                                  fill="white"
                                  stroke={color}
                                  strokeWidth="2"
                                  vectorEffect="non-scaling-stroke"
                                />
                                <text
                                  x={p.x + radius * (axis === 'x' ? 1.8 : -1.8)}
                                  y={p.y - radius * 1.8}
                                  textAnchor={axis === 'x' ? 'start' : 'end'}
                                  fontSize={keyLabelFont}
                                  fill={color}
                                  stroke="white"
                                  strokeWidth={2 / Math.max(0.001, pixelsPerMm)}
                                  paintOrder="stroke"
                                >
                                  {axis.toUpperCase()}
                                </text>
                              </g>
                            );
                          })}
                        </g>
                      );
                    })()}
                  {keyGuide && !preview && activeTarget === 'keys' && (
                    <g pointerEvents="none" className="key-snap-guides">
                      {keyGuide.corner ? (
                        <g data-key-snap="corner">
                          <circle
                            cx={keyGuide.corner.point[0]}
                            cy={keyGuide.corner.point[1]}
                            r={6 / Math.max(0.001, pixelsPerMm)}
                            fill="white"
                            stroke="#a44279"
                            strokeWidth="2"
                            vectorEffect="non-scaling-stroke"
                          />
                          <text
                            x={keyGuide.corner.point[0] + 9 / Math.max(0.001, pixelsPerMm)}
                            y={keyGuide.corner.point[1] - 9 / Math.max(0.001, pixelsPerMm)}
                            fontSize={keyLabelFont}
                            fill="#a44279"
                            stroke="white"
                            strokeWidth={2 / Math.max(0.001, pixelsPerMm)}
                            paintOrder="stroke"
                          >
                            角
                          </text>
                        </g>
                      ) : (
                        keyGuide.center && (
                          <g data-key-snap="center">
                            {(['x', 'y'] as const).map((axis) => (
                              <g key={axis}>
                                <line
                                  x1={
                                    keyGuide.center!.x -
                                    (axis === 'y' ? 8 / Math.max(0.001, pixelsPerMm) : 0)
                                  }
                                  y1={
                                    keyGuide.center!.y -
                                    (axis === 'x' ? 8 / Math.max(0.001, pixelsPerMm) : 0)
                                  }
                                  x2={
                                    keyGuide.center!.x +
                                    (axis === 'y' ? 8 / Math.max(0.001, pixelsPerMm) : 0)
                                  }
                                  y2={
                                    keyGuide.center!.y +
                                    (axis === 'x' ? 8 / Math.max(0.001, pixelsPerMm) : 0)
                                  }
                                  stroke={axis === 'x' ? '#176fbb' : '#a44279'}
                                  strokeWidth="1.5"
                                  vectorEffect="non-scaling-stroke"
                                />
                                <text
                                  x={
                                    keyGuide.center!.x +
                                    (axis === 'x' ? 10 : -10) / Math.max(0.001, pixelsPerMm)
                                  }
                                  y={keyGuide.center!.y - 10 / Math.max(0.001, pixelsPerMm)}
                                  textAnchor={axis === 'x' ? 'start' : 'end'}
                                  fontSize={keyLabelFont}
                                  fill={axis === 'x' ? '#176fbb' : '#a44279'}
                                >
                                  {axis.toUpperCase()}
                                </text>
                              </g>
                            ))}
                          </g>
                        )
                      )}
                    </g>
                  )}
                  {marquee && !preview && (
                    <rect
                      x={Math.min(marquee.x1, marquee.x2)}
                      y={Math.min(marquee.y1, marquee.y2)}
                      width={Math.abs(marquee.x2 - marquee.x1)}
                      height={Math.abs(marquee.y2 - marquee.y1)}
                      className="marquee-box"
                      pointerEvents="none"
                    />
                  )}
                </>
              )}{' '}
            </svg>
          </div>
          <div className="canvas-foot">
            <span>
              {preview
                ? 'プレビュー: ホイールでズーム / 右ドラッグまたはSpace+左ドラッグで移動'
                : pastePreview
                  ? '貼り付け位置でクリック / Esc: キャンセル'
                  : activeTarget === 'artwork'
                    ? 'アートワークをドラッグして配置 / 吸着は詳細設定で切替'
                    : 'ホイール: ズーム / 右ドラッグ・Space+左ドラッグ: 移動 / 左ドラッグ: 範囲選択'}
            </span>
          </div>
          {preview && (
            <p className="preview-disclaimer">
              画像はイメージです。実物の色味・質感・仕上がりとは異なる場合があります。
            </p>
          )}
        </main>
        <aside className="right">
          <label>
            キーピッチ
            <select
              aria-label="キーピッチ"
              value={unitMm}
              disabled={preview || isSaving || isSharing}
              onChange={(e) => applyPitch(Number(e.target.value))}
            >
              {!PITCHES.some((p) => p === unitMm) && <option value={unitMm}>{unitMm} mm / 1u</option>}
              {PITCHES.map((p) => (
                <option key={p} value={p}>
                  {p === 17 ? '17 mm / 1u' : '通常ピッチ · 19.05 mm / 1u'}
                </option>
              ))}
            </select>
          </label>
          <p className="tiny">変更時はキーと画像の配置・サイズを換算します。</p>
          {!preview && selectedIds.length > 1 ? (
            <>
              <div className="property-title">{selectedIds.length}個のキーを選択中</div>
              <p className="muted">選択したキーをドラッグするとまとめて移動できます。</p>
              <button
                className="danger full"
                onClick={() => {
                  const ids = selectedIds;
                  change((d) => ({ ...d, keys: d.keys.filter((k) => !ids.includes(k.id)) }));
                  setSelected(null);
                  setSelectedIds([]);
                }}
              >
                選択キーを削除
              </button>
            </>
          ) : !preview && selectedKey ? (
            <>
              <div className="property-title">
                <span className="dot" />
                選択キー
              </div>
              <label>
                キータイプ
                <select
                  value={selectedKey.type}
                  onChange={(e) => {
                    const type = e.target.value as KeyType;
                    const n = { ...selectedKey, type };
                    if (canPlace(n, design.keys, design.layout.unitMm)) patchKey(n.id, { type });
                    else setError('変更後のキー形状が他のキーと重なります');
                  }}
                >
                  {KEY_TYPES.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>
              </label>
              <div className="field-grid">
                {(['xMm', 'yMm'] as const).map((f) => (
                  <label key={f}>
                    {f === 'xMm' ? '中心X' : '中心Y'} <small>mm</small>
                    <input
                      type="number"
                      step={design.layout.unitMm * 0.25}
                      value={Number(
                        keyCenter(selectedKey, design.layout.unitMm)[f === 'xMm' ? 'x' : 'y'].toFixed(3),
                      )}
                      onChange={(e) => {
                        const center = keyCenter(selectedKey, design.layout.unitMm)[
                            f === 'xMm' ? 'x' : 'y'
                          ],
                          raw = Number(e.target.value);
                        if (!Number.isFinite(raw)) return;
                        const n = selectedKey[f] + raw - center,
                          k = { ...selectedKey, [f]: n };
                        if (canPlace(k, design.keys, design.layout.unitMm))
                          patchKey(selectedKey.id, { [f]: n });
                        else setError('重複する位置には移動できません');
                      }}
                    />
                  </label>
                ))}
              </div>
              <label>
                回転 <small>°</small>
                <input
                  aria-label="キーの回転角度"
                  key={selectedKey.id + ':' + selectedKey.rotation}
                  type="number"
                  step="any"
                  defaultValue={selectedKey.rotation}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  onBlur={(e) => {
                    const rotation = Number(e.currentTarget.value),
                      k = { ...selectedKey, rotation };
                    if (
                      e.currentTarget.value.trim() &&
                      validRotation(rotation) &&
                      canPlace(k, design.keys, design.layout.unitMm)
                    ) {
                      if (rotation !== selectedKey.rotation) patchKey(k.id, { rotation });
                      setError('');
                    } else {
                      e.currentTarget.value = String(selectedKey.rotation);
                      setError(validRotation(rotation) ? '回転後のキーが他のキーと重なるか、作業領域をはみ出します' : `回転は ±${MAX_ROTATION}° 以内にしてください。`);
                    }
                  }}
                />
              </label>
              <p className="tiny">
                中心を固定して回転 · 角度は入力後に確定
                <br />
                移動は0.25u刻み · 近くのキーの角に吸着
                <br />
                Shiftを押しながら移動するとスナップ解除
              </p>
              <button
                className="danger full"
                onClick={() => {
                  change((d) => ({ ...d, keys: d.keys.filter((k) => k.id !== selectedKey.id) }));
                  setSelected(null);
                  setSelectedIds([]);
                }}
              >
                キーを削除
              </button>
            </>
          ) : !preview && isArtwork ? (
            <>
              <div className="property-title">
                <span className="dot purple" />
                画像{activeArt + 1}
              </div>
              <p className="muted">画像をドラッグして配置</p>
              <label className="toggle-field">
                <input
                  type="checkbox"
                  checked={artTransparent}
                  onChange={(e) => setArtTransparent(e.target.checked)}
                />
                透過モード
              </label>
              <label className="toggle-field">
                <input type="checkbox" checked={artSnap} onChange={(e) => setArtSnap(e.target.checked)} />
                位置・拡大縮小を0.25uグリッドにスナップ
              </label>
              <p className="tiny">
                移動は4つの角からX・Yごとに吸着先を選択。Shiftを押しながら移動・拡大縮小するとスナップを一時解除
              </p>
              <div className="field-grid">
                {(['xMm', 'yMm', 'widthMm', 'heightMm', 'rotation'] as const).map((f) => (
                  <label key={f}>
                    {{ xMm: 'X', yMm: 'Y', widthMm: '幅', heightMm: '高さ', rotation: '回転' }[f]}{' '}
                    <small>{f === 'rotation' ? '°' : 'mm'}</small>
                    <input
                      type="number"
                      step={f === 'rotation' ? 1 : 0.25}
                      value={Number(art![f].toFixed(3))}
                      onChange={(e) => updateArtworkField(f, e.target.value)}
                      onFocus={() => {
                        artInputStart.current = structuredClone(design);
                      }}
                      onBlur={() => {
                        if (artInputStart.current) {
                          setHist((h) => [...h.slice(-79), artInputStart.current!]);
                          setHistBlob((h) => [...h.slice(-79), blobs]);
                          setFuture([]);
                          setFutureBlob([]);
                          artInputStart.current = null;
                        }
                      }}
                    />
                  </label>
                ))}
              </div>
              <p className={'ppi ' + ((ppi ?? 300) < 300 ? 'warn' : '')}>
                {ppi ? `画像解像度：約${Math.round(ppi)} PPI` : ''}
                {ppi && ppi < 300 && <small>推奨解像度（300 PPI）を下回っています</small>}
              </p>
              <button
                className="danger full"
                onClick={() => {
                  change((d) => setArtwork(d, activeArt, null));
                  setBlobs((bs) => bs.map((b, i) => (i === activeArt ? null : b)));
                  setActiveArt(activeArt === 0 ? 1 : 0);
                  setSelected(artworkSlots(design)[activeArt === 0 ? 1 : 0] ? 'artwork' : null);
                  setSelectedIds([]);
                }}
              >
                画像を削除
              </button>
            </>
          ) : (
            <>
              <p className="muted">
                {preview
                  ? '01・02のフェーズに戻って編集できます。'
                  : activeTarget === 'artwork'
                    ? '画像を選んで読み込んでください。'
                    : 'キャンバスのキーを選ぶと、形状や位置を細かく調整できます。'}
              </p>
            </>
          )}
          <div className="production-guide">
            <div>
              <Icon name="key" />
              <b>つくれるサイズ</b>
            </div>
            <p>{sizeGuide}</p>
            <small>1u = {design.layout.unitMm} mm · 画像は300 PPI推奨</small>
          </div>
        </aside>
      </div>
      <footer className={!size.ok && design.keys.length > 0 ? 'has-warning' : ''}>
        <strong>
          {design.keys.length} キー ・ {unitMm} mm / 1u
        </strong>
        {!size.ok && design.keys.length > 0 ? (
          <span className="warning" role="status">
            ⚠ 製造可能サイズを超えています（{sizeGuide}） · {size.widthU.toFixed(2)}u ×{' '}
            {size.heightU.toFixed(2)}u · 保存は可能です
          </span>
        ) : (
          <span>
            サイズガイド内 · {size.widthU.toFixed(2)}u × {size.heightU.toFixed(2)}u
          </span>
        )}
      </footer>
      {saveWarning && (
        <SaveWarningDialog
          warnings={saveWarning.warnings}
          onDecision={(confirmed) => {
            setSaveWarning(null);
            saveWarning.resolve(confirmed);
          }}
        />
      )}
      {shareFilename && (
        <ShareDialog
          filename={shareFilename}
          onClose={() => {
            setShareFilename('');
            requestAnimationFrame(() => shareButton.current?.focus());
          }}
        />
      )}{' '}
      {error && (
        <div className="toast" role="alert">
          {error}
          <button onClick={() => setError('')}>閉じる</button>
        </div>
      )}
      {recovery && (
        <div className="modal-back">
          <div className="modal" role="dialog" aria-modal="true" aria-labelledby="recovery-title">
            <h2 id="recovery-title">前回の作業データがあります</h2>
            {error && <p role="alert">{error}</p>}
            <p>
              自動保存: {new Date(recovery.updatedAt).toLocaleString('ja-JP', { timeZone: 'Asia/Tokyo' })}
            </p>
            <div>
              <button
                onClick={async () => {
                  try {
                    const restored = recoverDesign(recovery.design, approveRepair);
                    encodeProject(restored);
                    const saved = recovery.blobs ?? [recovery.blob ?? null, null];
                    if (!Array.isArray(saved) || saved.length > 2) throw Error('自動保存データが不正です');
                    const images = await Promise.all(artworkSlots(restored).map(async (art, i) => {
                      if (!art) return null;
                      const image = saved[i];
                      if (!(image instanceof Blob)) throw Error('自動保存の画像がありません');
                      return readArtworkFile(image, art.file);
                    }));
                    if (restored !== recovery.design) {
                      // Keep the complete original, including both image blobs, before resuming autosave.
                      await dbSet(recovery, ['before-limit-repair', crypto.randomUUID()]);
                    }
                    setDesign(restored);
                    setPreview(false);
                    setViewport(fitKeys(restored.keys, restored.layout.unitMm));
                    setBlobs(images);
                    setActiveArt(restored.artwork2 && !restored.artwork ? 1 : 0);
                    setActiveTarget(artworkSlots(restored).some(Boolean) ? 'artwork' : 'keys');
                    setSelected(artworkSlots(restored).some(Boolean) ? 'artwork' : null);
                    setError('');
                    setRecovery(null);
                  } catch (e) {
                    setError(e instanceof Error ? e.message : '自動保存データが不正です');
                  }
                }}
                className="primary"
              >
                作業を再開
              </button>
              <button
                onClick={() => {
                  if (!confirm('前回の作業を破棄して新規作成しますか？')) return;
                  setDesign(newDesign());
                  setViewport(viewFrame(frame(UNIT_MM), 1));
                  setPreview(false);
                  setBlobs([null, null]);
                  setActiveArt(0);
                  setActiveTarget('keys');
                  setSelected(null);
                  setSelectedIds([]);
                  setRecovery(null);
                }}
              >
                新規作成
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
