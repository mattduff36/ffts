'use client';
import { PanelLoader } from '@/components/ui/panel-loader';
import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { uploadWorkbookPhoto as uploadPhoto } from '@/lib/client/workbook-photos';
import { createPortal } from 'react-dom';
import type { GalleryPhoto } from '@/lib/workbooks/validation';
export const PhotoRun = createContext('');
type Pt = { x: number; y: number };
type Shape = { tool: string; color: string; size: number; points: Pt[]; text?: string };
type Version = { version: number; author: string; created: string; url: string };
const distance = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
function draw(ctx: CanvasRenderingContext2D, s: Shape) {
  const [a] = s.points,
    b = s.points.at(-1)!,
    w = b.x - a.x,
    h = b.y - a.y;
  ctx.save();
  ctx.strokeStyle = ctx.fillStyle = s.color;
  ctx.lineWidth = s.size;
  ctx.lineJoin = ctx.lineCap = 'round';
  ctx.beginPath();
  if (s.tool === 'Rectangle' || s.tool === 'Crop') ctx.rect(a.x, a.y, w, h);
  else if (s.tool === 'Circle')
    ctx.ellipse(a.x + w / 2, a.y + h / 2, Math.abs(w / 2), Math.abs(h / 2), 0, 0, Math.PI * 2);
  else if (s.tool === 'Text') {
    ctx.font = 'bold ' + Math.max(22, s.size * 5) + 'px sans-serif';
    ctx.fillText(s.text || '', a.x, a.y);
  } else {
    ctx.moveTo(a.x, a.y);
    if (s.tool === 'Highlight') {
      ctx.globalAlpha = 0.38;
      ctx.lineWidth = s.size * 5;
    }
    if (['Line', 'Arrow'].includes(s.tool)) ctx.lineTo(b.x, b.y);
    else s.points.forEach((p) => ctx.lineTo(p.x, p.y));
    if (s.tool === 'Arrow')
      for (const d of [-0.5, 0.5]) {
        const t = Math.atan2(h, w) + d;
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - 5 * s.size * Math.cos(t), b.y - 5 * s.size * Math.sin(t));
      }
  }
  ctx.stroke();
  ctx.restore();
}
const button =
  'min-h-11 rounded-lg bg-slate-800 px-3 text-sm font-medium hover:bg-slate-700 disabled:opacity-40 focus-visible:ring-2 focus-visible:ring-yellow-400';
export function PhotoButton({
  photos,
  index,
  small = false,
}: {
  photos: GalleryPhoto[];
  index: number;
  small?: boolean;
}) {
  const [current, set] = useState<number | null>(null),
    p = photos[index],
    run = useContext(PhotoRun);
  const [thumb, update] = useState('');
  useEffect(() => {
    const refresh = (e: Event) => {
      const d = (e as CustomEvent).detail;
      if (d.id === p.id) update(d.src);
    };
    window.addEventListener('ffts-photo', refresh);
    return () => window.removeEventListener('ffts-photo', refresh);
  }, [p.id]);
  return (
    <>
      <button
        type="button"
        className="relative block w-full bg-black/30 rounded-lg"
        aria-label={'View photo ' + (index + 1)}
        onClick={() => set(index)}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={thumb || p.src}
          alt={p.caption || p.name}
          className={small ? 'h-20 max-w-32 object-contain' : 'h-36 w-full object-contain'}
        />
        <span className="absolute bottom-1 right-1 rounded bg-black/70 px-2 py-1 text-xs text-white">
          View
        </span>
      </button>
      {current !== null &&
        photos[current] &&
        createPortal(
          <Viewer
            key={photos[current].id}
            run={run}
            photo={photos[current]}
            index={current}
            count={photos.length}
            set={set}
          />,
          document.body
        )}
    </>
  );
}
function Viewer({
  photo,
  run,
  index,
  count,
  set,
}: {
  photo: GalleryPhoto;
  run: string;
  index: number;
  count: number;
  set: (n: number | null) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    canvas = useRef<HTMLCanvasElement>(null),
    base = useRef<HTMLCanvasElement>(null);
  const [tool, choose] = useState('Pan'),
    [color, paint] = useState('#ff3333'),
    [size, weight] = useState(5),
    [zoom, scale] = useState(1),
    [offset, pan] = useState({ x: 0, y: 0 }),
    [label, write] = useState(''),
    [error, fail] = useState(''),
    [busy, wait] = useState(false),
    [ready, loaded] = useState(false);
  const [versions, historyList] = useState<Version[]>([]),
    [src, show] = useState(run ? '' : photo.src),
    [marks, change] = useState<Shape[]>([]),
    [redo, future] = useState<Shape[][]>([]),
    [past, prev] = useState<Shape[][]>([]);
  const pointers = useRef(new Map<number, Pt>()),
    start = useRef<Pt | null>(null),
    draft = useRef<Shape | null>(null),
    moving = useRef(-1);
  const endpoint =
    '/api/workbooks/photos?run=' +
    encodeURIComponent(run) +
    '&photo=' +
    encodeURIComponent(photo.id);
  function reset() {
    scale(1);
    pan({ x: 0, y: 0 });
  }
  function leave(n: number | null) {
    if (!busy && (!past.length || confirm('Discard unsaved photo edits?'))) set(n);
  }
  function go(d: number) {
    if (count > 1) leave((index + count + d) % count);
  }
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    const old = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      el.close();
      document.body.style.overflow = old;
    };
  }, []);
  useEffect(() => {
    if (!run) return;
    let active = true;
    fetch(endpoint, { cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : null))
      .then((x) => {
        if (active && !x?.versions?.length) show(photo.src);
        if (active && x?.versions?.length) {
          historyList(x.versions);
          show(x.versions[0].url);
        }
      })
      .catch(() => {
        if (active) show(photo.src);
      });
    return () => {
      active = false;
    };
  }, [endpoint, run, photo.src]);
  useEffect(() => {
    let active = true;
    if (!src) return;
    const img = new Image();
    loaded(false);
    img.onload = () => {
      if (!active) return;
      const c = base.current!,
        k = Math.min(1, 4096 / Math.max(img.width, img.height));
      c.width = img.width * k;
      c.height = img.height * k;
      c.getContext('2d')!.drawImage(img, 0, 0, c.width, c.height);
      change([]);
      future([]);
      prev([]);
      reset();
      loaded(true);
    };
    img.onerror = () => {
      if (active) fail('Photo unavailable. Try reopening it.');
    };
    img.src = src;
    return () => {
      active = false;
    };
  }, [src]);
  function render(shapes: Shape[]) {
    const c = canvas.current!,
      b = base.current!;
    c.width = b.width;
    c.height = b.height;
    let ctx = c.getContext('2d')!;
    ctx.drawImage(b, 0, 0);
    for (const s of shapes) {
      if (s.tool === 'Rotate' || s.tool === 'Trim') {
        const copy = document.createElement('canvas');
        copy.width = c.width;
        copy.height = c.height;
        copy.getContext('2d')!.drawImage(c, 0, 0);
        if (s.tool === 'Rotate') {
          c.width = copy.height;
          c.height = copy.width;
          ctx = c.getContext('2d')!;
          ctx.translate(c.width, 0);
          ctx.rotate(Math.PI / 2);
          ctx.drawImage(copy, 0, 0);
          ctx.resetTransform();
        } else {
          const [a, z] = s.points;
          c.width = Math.abs(a.x - z.x);
          c.height = Math.abs(a.y - z.y);
          ctx = c.getContext('2d')!;
          ctx.drawImage(copy, -Math.min(a.x, z.x), -Math.min(a.y, z.y));
        }
      } else draw(ctx, s);
    }
  }
  useEffect(() => {
    if (ready) render(marks);
  }, [marks, ready]);
  function commit(next: Shape[]) {
    prev([...past, marks]);
    change(next);
    future([]);
  }
  function point(e: React.PointerEvent) {
    const c = canvas.current!,
      r = c.getBoundingClientRect();
    return {
      x: Math.min(c.width, Math.max(0, ((e.clientX - r.left) * c.width) / r.width)),
      y: Math.min(c.height, Math.max(0, ((e.clientY - r.top) * c.height) / r.height)),
    };
  }
  function down(e: React.PointerEvent) {
    if (!ready || busy) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const pos = { x: e.clientX, y: e.clientY };
    pointers.current.set(e.pointerId, pos);
    if (pointers.current.size > 1) {
      draft.current = null;
      start.current = null;
      render(marks);
      return;
    }
    start.current = pos;
    if (tool === 'Pan') return;
    const p = point(e);
    if (tool === 'Text' && !label) {
      fail('Type a label first.');
      return;
    }
    if (tool === 'Move' || tool === 'Erase') {
      let best = Infinity;
      moving.current = -1;
      marks.forEach((s, i) => {
        if (['Trim', 'Rotate'].includes(s.tool)) {
          moving.current = -1;
          best = Infinity;
          return;
        }
        for (const pt of s.points) {
          const d = distance(pt, p);
          if (d < best) {
            best = d;
            moving.current = i;
          }
        }
      });
      if (moving.current < 0) return;
      if (tool === 'Erase') {
        commit(marks.filter((_, i) => i !== moving.current));
        return;
      }
    }
    draft.current = {
      tool,
      color,
      size: size * Math.max(1, canvas.current!.width / 850),
      points: [p],
      text: label,
    };
  }
  function drag(e: React.PointerEvent) {
    const map = pointers.current,
      old = map.get(e.pointerId);
    if (!old) return;
    const pos = { x: e.clientX, y: e.clientY };
    map.set(e.pointerId, pos);
    if (map.size > 1) {
      const other = [...map].find(([id]) => id !== e.pointerId)![1];
      scale(
        Math.max(1, Math.min(8, (zoom * distance(pos, other)) / Math.max(1, distance(old, other))))
      );
      return;
    }
    if (tool === 'Pan' && zoom > 1)
      pan((o) => ({ x: o.x + pos.x - old.x, y: o.y + pos.y - old.y }));
    const s = draft.current;
    if (!s) return;
    const p = point(e);
    if (['Pen', 'Highlight'].includes(s.tool)) s.points.push(p);
    else s.points = [s.points[0], p];
    if (s.tool === 'Move') render(moved(s));
    else render([...marks, s]);
  }
  function moved(s: Shape) {
    const [a, b = a] = s.points;
    return marks.map((m, i) =>
      i === moving.current
        ? { ...m, points: m.points.map((p) => ({ x: p.x + b.x - a.x, y: p.y + b.y - a.y })) }
        : m
    );
  }
  function up(e: React.PointerEvent) {
    pointers.current.delete(e.pointerId);
    const s = draft.current;
    draft.current = null;
    if (s) {
      if (s.tool === 'Crop') {
        const [a, b] = s.points;
        if (!b || Math.min(Math.abs(a.x - b.x), Math.abs(a.y - b.y)) < 10) {
          render(marks);
          return;
        }
        s.tool = 'Trim';
        choose('Pan');
        reset();
      }
      commit(s.tool === 'Move' ? moved(s) : [...marks, s]);
    } else if (
      start.current &&
      tool === 'Pan' &&
      zoom === 1 &&
      Math.abs(e.clientX - start.current.x) > 65
    )
      go(e.clientX > start.current.x ? -1 : 1);
    start.current = null;
  }

  async function action(kind: string) {
    fail('');
    wait(true);
    try {
      const c = canvas.current!;
      const blob = (type: string) =>
        new Promise<Blob>((resolve, reject) =>
          c.toBlob((b) => (b ? resolve(b) : reject(Error('Image export failed.'))), type, 0.93)
        );
      if (kind === 'Copy' && navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob('image/png') })]);
        fail('Photo copied.');
        return;
      }
      const file = new File([await blob('image/jpeg')], 'workbook-photo.jpg', {
        type: 'image/jpeg',
      });
      if (kind === 'Save') {
        const t = document.createElement('canvas'),
          k = Math.min(1, 1200 / Math.max(c.width, c.height));
        t.width = Math.max(1, c.width * k);
        t.height = Math.max(1, c.height * k);
        t.getContext('2d')!.drawImage(c, 0, 0, t.width, t.height);
        let thumb = t.toDataURL('image/jpeg', 0.76);
        if (thumb.length > 560000) thumb = t.toDataURL('image/jpeg', 0.45);
        if (thumb.length > 560000) throw Error('Image too large. Crop it or download a copy.');
        const x = await uploadPhoto(run, photo.id, file, thumb, versions[0]?.version || 0);
        if (!x) throw Error('Photo storage is not configured yet.');
        // The save has completed even if the updated full-size image is still loading.
        prev([]);
        future([]);
        historyList(x.versions);
        show(x.versions[0].url);
        window.dispatchEvent(
          new CustomEvent('ffts-photo', { detail: { id: photo.id, src: x.thumbnail } })
        );
        fail('Saved to Workbook.');
        return;
      }
      if (kind === 'Share' && navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file] });
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(file);
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
      if (kind !== 'Download') fail(kind + ' unavailable here. Downloaded a copy instead.');
    } catch (e) {
      if (e instanceof Error && e.name !== 'AbortError')
        fail(e.message + ' Try Download to keep a copy.');
    } finally {
      wait(false);
    }
  }
  function btn(name: string, fn: () => void, disabled = false) {
    return (
      <button
        key={name}
        type="button"
        className={button + ' shrink-0'}
        disabled={busy || disabled}
        onClick={fn}
      >
        {name}
      </button>
    );
  }
  return (
    <dialog
      ref={dialog}
      aria-label="Workbook photo"
      onCancel={(e) => {
        e.preventDefault();
        leave(null);
      }}
      onKeyDown={(e) => {
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
        if (e.key === 'ArrowLeft') go(-1);
        if (e.key === 'ArrowRight') go(1);
      }}
      className="fixed inset-0 m-0 h-[100dvh] max-h-none w-full max-w-none bg-slate-950 p-0 text-white backdrop:bg-black"
    >
      <div className="flex h-full flex-col gap-1 px-2 pb-[max(8px,env(safe-area-inset-bottom))] pt-[max(8px,env(safe-area-inset-top))]">
        <div className="flex items-center gap-2">
          {count > 1 && btn('‹', () => go(-1))}
          <span className="min-w-0 flex-1 truncate">
            {index + 1} / {count} · {photo.caption || photo.name}
          </span>
          {count > 1 && btn('›', () => go(1))}
          {btn('Close', () => leave(null))}
        </div>
        {versions.length > 0 && (
          <select
            aria-label="Photo history"
            className="min-h-10 w-full rounded bg-slate-900 p-2 text-sm"
            value={src}
            disabled={busy}
            onChange={(e) => {
              if (!past.length || confirm('Discard unsaved edits?')) show(e.target.value);
            }}
          >
            {versions.map((v, i) => (
              <option key={v.version} value={v.url}>
                {i === 0 ? 'Latest · ' : ''}
                {v.author} · {new Date(v.created).toLocaleString('en-GB')}
              </option>
            ))}
          </select>
        )}
        <div
          className="flex min-h-0 flex-1 touch-none items-center justify-center overflow-hidden bg-black"
          onPointerDown={down}
          onPointerMove={drag}
          onPointerUp={up}
          onPointerCancel={() => {
            draft.current = null;
            pointers.current.clear();
            start.current = null;
            render(marks);
          }}
          onDoubleClick={() => {
            if (tool === 'Pan') {
              if (zoom === 1) scale(2);
              else reset();
            }
          }}
          onWheel={(e) => scale(Math.min(8, Math.max(1, zoom - e.deltaY * 0.003)))}
        >
          {!ready && !error && <PanelLoader message="Opening photo…" />}
          <canvas hidden ref={base} />
          <canvas
            ref={canvas}
            hidden={!ready && error !== 'Saved to Workbook.'}
            className="max-h-full max-w-full"
            style={{
              transform: 'translate(' + offset.x + 'px,' + offset.y + 'px) scale(' + zoom + ')',
              cursor: tool === 'Pan' ? 'grab' : 'crosshair',
            }}
          />
        </div>
        {error && (
          <div role="status" className="text-sm text-yellow-200">
            {error}
          </div>
        )}
        {tool === 'Text' && (
          <input
            className="rounded bg-slate-800 p-2"
            placeholder="Type label then tap photo"
            value={label}
            onChange={(e) => write(e.target.value)}
          />
        )}
        <div className="flex shrink-0 items-center gap-1 overflow-x-auto">
          <select
            aria-label="Markup tool"
            className="h-11 rounded bg-slate-800 px-2"
            value={tool}
            onChange={(e) => choose(e.target.value)}
          >
            {[
              'Pan',
              'Pen',
              'Highlight',
              'Line',
              'Arrow',
              'Rectangle',
              'Circle',
              'Text',
              'Move',
              'Erase',
              'Crop',
            ].map((t) => (
              <option key={t}>{t}</option>
            ))}
          </select>
          <input
            aria-label="Colour"
            className="h-10 w-10 shrink-0"
            type="color"
            value={color}
            onChange={(e) => paint(e.target.value)}
          />
          <input
            aria-label="Thickness"
            className="w-20 shrink-0"
            type="range"
            min={1}
            max={18}
            value={size}
            onChange={(e) => weight(+e.target.value)}
          />
          {btn(
            'Undo',
            () => {
              future([...redo, marks]);
              change(past.at(-1)!);
              prev(past.slice(0, -1));
            },
            !past.length
          )}
          {btn(
            'Redo',
            () => {
              prev([...past, marks]);
              change(redo.at(-1)!);
              future(redo.slice(0, -1));
            },
            !redo.length
          )}
          {btn(
            'Rotate',
            () => commit([...marks, { tool: 'Rotate', points: [], color, size }]),
            !ready
          )}
          {btn('Clear', () => commit([]), !marks.length)}
          {btn('Fit', reset)}
          {btn('Zoom +', () => scale(Math.min(8, zoom + 1)))}
        </div>
        <div className="flex shrink-0 gap-1 overflow-x-auto">
          {run && (
            <button
              type="button"
              className="min-h-11 shrink-0 rounded-lg bg-brand-yellow px-4 font-bold text-slate-950 disabled:opacity-50"
              disabled={busy || !ready || !past.length}
              onClick={() => void action('Save')}
            >
              {busy ? 'Working…' : 'Save'}
            </button>
          )}
          {['Copy', 'Share', 'Download'].map((t) => btn(t, () => void action(t), !ready))}
        </div>
      </div>
    </dialog>
  );
}

// Render outside disabled form controls so signed stages still have a usable viewer.
export function WorkbookPhotos({run,answers}:{run:string;answers:unknown}) {
  const byId=new Map<string,GalleryPhoto>()
  function visit(value:unknown) {
    if(!value||typeof value!=='object')return
    if('id' in value && typeof value.id==='string' && 'src' in value &&
       typeof value.src==='string' && value.src.startsWith('data:image/jpeg;base64,')){
      byId.set(value.id,value as GalleryPhoto)
      return
    }
    Object.values(value).forEach(visit)
  }
  visit(answers)
  const photos=[...byId.values()]
  if(!photos.length)return null
  return <PhotoRun.Provider value={run}>
    <details className="rounded-lg border border-slate-700 bg-slate-900">
      <summary className="min-h-11 cursor-pointer p-3 text-sm font-semibold">Workbook photos ({photos.length})</summary>
      <div className="grid grid-cols-2 gap-2 p-3 sm:grid-cols-4 lg:grid-cols-6">
        {photos.map((p,i)=><figure key={p.id} className="min-w-0">
          <PhotoButton photos={photos} index={i} small />
          {p.caption&&<figcaption className="break-words text-xs">{p.caption}</figcaption>}
        </figure>)}
      </div>
    </details>
  </PhotoRun.Provider>
}
