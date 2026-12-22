'use client';

import { RequiredMark } from '@/components/ui/label';
import { createContext, useContext, useId, useRef, useState, type ChangeEvent } from 'react';
import { PhotoButton, PhotoRun } from './PhotoViewer';
import { uploadWorkbookPhoto } from '@/lib/client/workbook-photos';
import { Camera, Plus, Trash2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { AnswerChoices, type AnswerOutcomes } from './AnswerChoices';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { SignaturePad } from '@/components/forms/SignaturePad';
import type { Field } from '@/lib/workbooks/template';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';
import { FieldFeedback } from './ValidationFeedback';
import {
  galleryValue,
  maxGalleryPhotos,
  maxPhotoChars,
  textValue,
  type GalleryPhoto,
} from '@/lib/workbooks/validation';

export const control =
  'min-h-11 w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-sm text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-yellow';
export const MediaPendingContext = createContext<(delta: number) => void>(() => {});
const labelClass = 'block text-sm font-medium leading-snug text-slate-100';

async function preparePhoto(file: File): Promise<GalleryPhoto> {
  if (
    !['image/jpeg', 'image/png', 'image/webp'].includes(file.type) ||
    file.size > 20 * 1024 * 1024
  ) {
    throw new Error('Choose a JPG, PNG or WebP photo under 20 MB.');
  }
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    const scale = Math.min(1, 1200 / Math.max(image.width, image.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.width * scale));
    canvas.height = Math.max(1, Math.round(image.height * scale));
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Image processing is unavailable on this device.');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    let src = canvas.toDataURL('image/jpeg', 0.76);
    if (src.length > maxPhotoChars) src = canvas.toDataURL('image/jpeg', 0.49);
    if (src.length > maxPhotoChars)
      throw new Error('This image is too large to save. Choose a smaller photograph.');
    return { id: crypto.randomUUID(), name: file.name.slice(0, 256), caption: '', src };
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function PhotoGallery({
  value,
  onChange,
  label,
  disabled = false,
}: {
  value: unknown;
  onChange: (value: GalleryPhoto[]) => void;
  label: string;
  disabled?: boolean;
}) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const photos = galleryValue(value);
  const run = useContext(PhotoRun);
  const setPending = useContext(MediaPendingContext);
  const live = useRef({ photos, onChange });
  live.current = { photos, onChange };
  async function add(event: ChangeEvent<HTMLInputElement>) {
    const files = Array.from(event.target.files ?? []);
    event.target.value = '';
    await addFiles(files);
  }
  async function addFiles(files: File[]) {
    if (!files.length || busy || disabled) return;
    trackSiteUsageAction('workbook_photo_add');
    if (files.length + photos.length > maxGalleryPhotos) {
      setError('Choose up to ' + maxGalleryPhotos + ' photos per gallery.');
      return;
    }
    setBusy(true);
    setPending(1);
    setError('');
    try {
      const added: GalleryPhoto[] = [];
      for (const file of files) {
        const p = await preparePhoto(file);
        if (run) {
          const x = await uploadWorkbookPhoto(run, p.id, file, p.src, 0);
          if (x) p.src = x.thumbnail;
        }
        added.push(p);
      }
      live.current.onChange([...live.current.photos, ...added]);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not read the photo. Please try again.');
    } finally {
      setBusy(false);
      setPending(-1);
    }
  }
  return (
    <fieldset
      onPaste={(e) => {
        const files = Array.from(e.clipboardData.files).filter((f) => f.type.startsWith('image/'));
        if (files.length && !disabled) {
          e.preventDefault();
          void addFiles(files);
        }
      }}
      className="min-w-0 space-y-3"
    >
      <legend className={labelClass}>{label}{label.endsWith(' (required)') && <RequiredMark />}</legend>
      {photos.length > 0 && (
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {photos.map((p, index) => (
            <div key={p.id} className="min-w-0 space-y-2 rounded-lg border border-slate-700 p-2">
              <PhotoButton photos={photos} index={index} />
              <label className="block text-xs font-medium" htmlFor={id + p.id}>
                Photo {index + 1} caption
              </label>
              <Input
                id={id + p.id}
                value={p.caption}
                maxLength={1000}
                disabled={disabled || busy}
                onChange={(e) =>
                  onChange(
                    photos.map((photo) =>
                      photo.id === p.id ? { ...photo, caption: e.target.value } : photo
                    )
                  )
                }
              />
              {!disabled && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  aria-label={'Remove photo ' + (index + 1)}
                  onClick={() => {
                    trackSiteUsageAction('workbook_photo_remove');
                    onChange(photos.filter((photo) => photo.id !== p.id));
                  }}
                >
                  <Trash2 />
                  Remove photo
                </Button>
              )}
            </div>
          ))}
        </div>
      )}
      {!disabled && (
        <>
          <Button
            type="button"
            variant="outline"
            className="min-h-11 mr-2"
            disabled={busy}
            onClick={async () => {
              try {
                const files: File[] = [];
                for (const item of await navigator.clipboard.read()) {
                  const type = item.types.find((k) => k.startsWith('image/'));
                  if (type)
                    files.push(new File([await item.getType(type)], 'Pasted image', { type }));
                }
                if (!files.length) throw Error();
                await addFiles(files);
              } catch {
                setError('Copy an image and paste here, or choose Add photos.');
              }
            }}
          >
            Paste image
          </Button>
          <input
            aria-label={label}
            ref={input}
            type="file"
            multiple
            accept="image/jpeg,image/png,image/webp"
            hidden
            onChange={add}
          />
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={busy || photos.length >= maxGalleryPhotos}
            onClick={() => input.current?.click()}
          >
            <Camera />
            {busy ? 'Preparing photos…' : 'Add photos'}
          </Button>
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-red-300">
          {error}
        </p>
      )}
    </fieldset>
  );
}

function Signature({ field, value, onChange }: FieldInputProps) {
  const [drawing, setDrawing] = useState(false);
  const image = textValue(value);
  return (
    <fieldset className="space-y-2">
      <legend className={labelClass}>
        {field.label}
        {field.required && <> (required)<RequiredMark /></>}
      </legend>
      {image && !drawing && (
        <>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={image} className="max-h-28 max-w-full rounded bg-white" alt={field.label} />
        </>
      )}
      {drawing ? (
        <SignaturePad
          initialValue={image || null}
          onCancel={() => setDrawing(false)}
          onSave={(s) => {
            onChange(s);
            setDrawing(false);
          }}
        />
      ) : (
        <Button type="button" variant="outline" onClick={() => setDrawing(true)}>
          <Plus />
          {image ? 'Update signature' : 'Capture signature'}
        </Button>
      )}
    </fieldset>
  );
}

interface FieldInputProps {
  field: Field;
  value: unknown;
  onChange: (value: unknown) => void;
  hospitalOptions?: string[];
  outcomes?: AnswerOutcomes;
}
function HospitalInput({
  field,
  value,
  onChange,
  options,
}: FieldInputProps & { options: string[] }) {
  const id = useId();
  const text = textValue(value);
  const other = Boolean(text) && !options.includes(text);
  return (
    <div className="min-w-0 space-y-2">
      <label className={labelClass} htmlFor={id}>
        {field.label}
        {field.required && <> (required)<RequiredMark /></>}
      </label>
      <select
        id={id}
        className={control}
        value={other ? 'Other' : text}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">Choose an answer</option>
        {options.map((option) => (
          <option key={option}>{option}</option>
        ))}
        <option value="Other">Other</option>
      </select>
      {other && (
        <>
          <label className={labelClass} htmlFor={id + '-other'}>
            Other A&E (required)<RequiredMark />
          </label>
          <Input
            id={id + '-other'}
            className="min-h-11"
            maxLength={8000}
            value={text === 'Other' ? '' : text}
            onChange={(e) => onChange(e.target.value.trim() ? e.target.value : 'Other')}
          />
        </>
      )}
    </div>
  );
}

export function FieldInput(props: FieldInputProps) {
  return (
    <FieldFeedback fieldId={props.field.id}>
      <FieldControl {...props} />
    </FieldFeedback>
  );
}
function FieldControl({ field, value, onChange, hospitalOptions, outcomes }: FieldInputProps) {
  const id = useId();
  const name = field.label + (field.required ? ' (required)' : '');
  const string = textValue(value);
  if (field.type === 'choice' || field.type === 'yesno')
    return (
      <AnswerChoices
        label={name}
        value={value}
        options={field.type === 'yesno' ? ['Yes', 'No'] : (field.options ?? [])}
        outcomes={outcomes}
        onChange={onChange}
      />
    );
  if (
    field.type === 'text' &&
    hospitalOptions?.length &&
    ['nearest-ae', 'dailyHospital'].includes(field.id)
  )
    return (
      <HospitalInput field={field} value={value} onChange={onChange} options={hospitalOptions} />
    );
  if (field.type === 'signature')
    return <Signature field={field} value={value} onChange={onChange} />;
  if (field.type === 'photo')
    return <PhotoGallery label={name} value={value} onChange={onChange} />;
  if (field.type === 'statement')
    return (
      <label className="flex items-start gap-3 rounded-md border border-slate-700 p-3 text-sm">
        <input
          type="checkbox"
          className="mt-1 size-4 shrink-0"
          checked={value === 'Acknowledged'}
          onChange={(e) => onChange(e.target.checked ? 'Acknowledged' : '')}
        />
        <span>{name}{field.required && <RequiredMark />}</span>
      </label>
    );
  if (field.type === 'multi')
    return (
      <fieldset className="space-y-2">
        <legend className={labelClass}>{name}{field.required && <RequiredMark />}</legend>
        <div className="flex flex-wrap gap-2">
          {(field.options ?? []).map((opt) => {
            const selected = Array.isArray(value)
              ? (value.filter((v) => typeof v === 'string') as string[])
              : [];
            return (
              <label
                key={opt}
                className="inline-flex min-h-11 items-center gap-2 rounded-md border border-slate-700 px-3 py-2 text-sm has-[:checked]:border-primary"
              >
                <input
                  type="checkbox"
                  checked={selected.includes(opt)}
                  onChange={(e) =>
                    onChange(
                      e.target.checked ? [...selected, opt] : selected.filter((v) => v !== opt)
                    )
                  }
                />
                {opt}
              </label>
            );
          })}
        </div>
      </fieldset>
    );
  return (
    <div className="min-w-0 space-y-2">
      <label className={labelClass} htmlFor={id}>
        {name}{field.required && <RequiredMark />}
      </label>
      {field.type === 'textarea' ? (
        <Textarea
          id={id}
          aria-required={field.required}
          rows={3}
          maxLength={8000}
          value={string}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id={id}
          aria-required={field.required}
          className="min-h-11"
          type={
            field.type === 'cost' || field.type === 'number'
              ? 'number'
              : field.type === 'date'
                ? 'date'
                : 'text'
          }
          step={field.type === 'cost' ? '0.01' : 'any'}
          min={field.type === 'cost' ? 0 : undefined}
          maxLength={8000}
          value={string}
          onChange={(e) =>
            onChange(
              (field.type === 'cost' || field.type === 'number') && e.target.value !== ''
                ? e.target.valueAsNumber
                : e.target.value
            )
          }
        />
      )}
    </div>
  );
}
