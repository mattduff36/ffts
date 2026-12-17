'use client';

import { cloneElement, useEffect, useId, useRef, useState, type ReactElement } from 'react';
import {
  ArrowDown,
  ArrowUp,
  BookOpen,
  Copy,
  GitBranch,
  Pencil,
  Plus,
  Smartphone,
  Trash2,
} from 'lucide-react';
import { Button as SharedButton, type ButtonProps } from '@/components/ui/button';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { cn } from '@/lib/utils/cn';
import { recoverDesignerCursor, recoverDesignerDraft, storeDesignerDraft, type DesignerCursor } from '@/lib/workbooks/designer-draft';
import { focusWorkbookControl, restoreWorkbookScroll, workbookScrollTop } from '@/lib/client/workbook-scroll';
import { requestWorkbookNavigation, useWorkbookLeaveGuard } from './useWorkbookLeaveGuard';
import { FieldFeedback, ValidationScope, WorkbookValidation, validationTarget } from './ValidationFeedback';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { AnswerChoices } from './AnswerChoices';
import { Textarea } from '@/components/ui/textarea';
import {
  activeAnswers,
  choices,
  fieldTypes,
  isVisible,
  validateTemplate,
  type Condition,
  type Field,
  type FieldType,
  type Section,
  type WorkbookTemplate,
  type TemplateIssue,
} from '@/lib/workbooks/template';

function Button({ className, variant, ...props }: ButtonProps) {
  const style =
    variant === 'outline'
      ? schedulingControlStyles.outline
      : variant === 'ghost'
        ? schedulingControlStyles.ghost
        : schedulingControlStyles.primary;
  return <SharedButton {...props} variant={variant} className={cn(style, className)} />;
}

const control =
  'min-h-10 w-full min-w-0 max-w-full rounded-md border border-slate-700 bg-slate-950 px-3 py-2 text-sm text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300';
const panel = 'min-w-0 space-y-4 rounded-lg border border-slate-700 bg-slate-900 p-4';
const typeLabels: Record<FieldType, string> = {
  text: 'Short text',
  textarea: 'Long text',
  number: 'Number',
  cost: 'Cost (£)',
  date: 'Date',
  choice: 'Single choice',
  multi: 'Multiple choice',
  yesno: 'Yes or no',
  statement: 'Statement acknowledgement',
  photo: 'Photo gallery',
  signature: 'Signature',
};
const id = () => crypto.randomUUID();
const newField = (): Field => ({
  id: id(),
  label: 'New question',
  type: 'text',
  audience: 'internal',
});
const newSection = (): Section => ({ id: id(), title: 'New worksheet', fields: [newField()] });
const newTemplate = (): WorkbookTemplate => ({
  id: id(),
  name: 'New workbook',
  version: 1,
  sections: [newSection()],
});

function Labeled({ title, children }: { title: string; children: ReactElement<{ id?: string }> }) {
  const controlId = useId();
  return (
    <div className="grid min-w-0 gap-1.5 text-sm font-medium">
      <label htmlFor={controlId}>{title}</label>
      {cloneElement(children, { id: controlId })}
    </div>
  );
}

function Move({
  label,
  position,
  count,
  onMove,
}: {
  label: string;
  position: number;
  count: number;
  onMove: (direction: number) => void;
}) {
  return (
    <div className="flex shrink-0 gap-1">
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={'Move ' + label + ' up'}
        disabled={position === 0}
        onClick={() => onMove(-1)}
      >
        <ArrowUp />
      </Button>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={'Move ' + label + ' down'}
        disabled={position === count - 1}
        onClick={() => onMove(1)}
      >
        <ArrowDown />
      </Button>
    </div>
  );
}

function moved<T>(items: T[], at: number, direction: number) {
  const next = [...items];
  const end = at + direction;
  if (end < 0 || end >= items.length) return next;
  [next[at], next[end]] = [next[end], next[at]];
  return next;
}

function optionSources(template: WorkbookTemplate, section: Section, field: Field) {
  const result: Field[] = [];
  for (const s of template.sections) {
    for (const f of s.fields) {
      if (f.id === field.id) return result;
      if ((!s.repeatable || s.id === section.id) && choices(f).length) result.push(f);
    }
  }
  return result;
}

function BranchEditor({
  field,
  sources,
  onChange,
}: {
  field: Field;
  sources: Field[];
  onChange: (patch: Partial<Field>) => void;
}) {
  const rules = field.condition ? [field.condition, ...(field.alternatives ?? [])] : [];
  function update(next: Condition[]) {
    onChange({ condition: next[0], alternatives: next.length > 1 ? next.slice(1) : undefined });
  }
  return (
    <fieldset className="space-y-3 rounded-md border border-slate-700 p-3">
      <legend className="px-1 text-sm font-medium">Show this question</legend>
      {!rules.length && <p className="text-sm text-slate-300">Always visible</p>}
      {rules.map((rule, i) => {
        const source = sources.find((f) => f.id === rule.fieldId);
        return (
          <div key={i} className="grid min-w-0 items-end gap-2 sm:grid-cols-[1fr_1fr_auto]">
            <Labeled title={i ? 'Or when' : 'When'}>
              <select
                className={control}
                value={rule.fieldId}
                onChange={(e) => {
                  const next = sources.find((f) => f.id === e.target.value);
                  if (next)
                    update(
                      rules.map((r, j) =>
                        i === j ? { fieldId: next.id, equals: choices(next)[0] } : r
                      )
                    );
                }}
              >
                {!source && <option value={rule.fieldId}>Select an earlier question</option>}
                {sources.map((s) => (
                  <option value={s.id} key={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </Labeled>
            <Labeled title="Answer includes or equals">
              <select
                className={control}
                value={rule.equals}
                onChange={(e) =>
                  update(rules.map((r, j) => (i === j ? { ...r, equals: e.target.value } : r)))
                }
              >
                {(!source || !choices(source).includes(rule.equals)) && (
                  <option value={rule.equals}>Select an answer</option>
                )}
                {source && choices(source).map((c) => <option key={c}>{c}</option>)}
              </select>
            </Labeled>
            <Button
              type="button"
              variant="ghost"
              aria-label={'Remove branch ' + (i + 1)}
              onClick={() => update(rules.filter((_, j) => i !== j))}
            >
              <Trash2 />
              Remove
            </Button>
          </div>
        );
      })}
      {sources.length > 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() =>
            update([...rules, { fieldId: sources[0].id, equals: choices(sources[0])[0] }])
          }
        >
          <GitBranch />
          {rules.length ? 'Add alternative' : 'Add condition'}
        </Button>
      )}
    </fieldset>
  );
}

function QuestionEditor({
  field,
  sources,
  onChange,
}: {
  field: Field;
  sources: Field[];
  onChange: (patch: Partial<Field>) => void;
}) {
  return (
    <div className="grid gap-4 rounded-lg border border-slate-700 bg-slate-950/60 p-3">
      <Labeled title="Question label">
        <Textarea
          value={field.label}
          rows={2}
          onChange={(e) => onChange({ label: e.target.value })}
        />
      </Labeled>
      <div className="grid gap-3 sm:grid-cols-2">
        <Labeled title="Answer type">
          <select
            className={control}
            value={field.type}
            onChange={(e) => {
              const type = e.target.value as FieldType;
              onChange({
                type,
                options: ['choice', 'multi'].includes(type)
                  ? (field.options ?? ['Option 1'])
                  : undefined,
              });
            }}
          >
            {fieldTypes.map((t) => (
              <option value={t} key={t}>
                {typeLabels[t]}
              </option>
            ))}
          </select>
        </Labeled>
        <Labeled title="Visible to">
          <select
            className={control}
            value={field.audience ?? 'internal'}
            onChange={(e) => onChange({ audience: e.target.value as Field['audience'] })}
          >
            <option value="internal">Office only</option>
            <option value="crew">Office and crew</option>
            <option value="customer">Include in customer copy</option>
          </select>
        </Labeled>
      </div>
      {(field.type === 'multi' || field.type === 'choice') && (
        <Labeled title="Choices (one per line)">
          <Textarea
            rows={4}
            value={field.options?.join('\n') ?? ''}
            onChange={(e) => onChange({ options: e.target.value.split('\n') })}
          />
        </Labeled>
      )}
      <label className="flex min-h-10 items-center gap-2 text-sm">
        <input
          type="checkbox"
          checked={!!field.required}
          onChange={(e) => onChange({ required: e.target.checked })}
        />
        Required when visible
      </label>
      <BranchEditor field={field} sources={sources} onChange={onChange} />
    </div>
  );
}

function MapView({ template }: { template: WorkbookTemplate }) {
  const names = new Map(
    template.sections.flatMap((s) => s.fields.map((f) => [f.id, f.label] as const))
  );
  return (
    <div className={panel}>
      <h3 className="font-semibold">Question flow</h3>
      {template.sections.map((section) => (
        <div key={section.id} className="space-y-1">
          <h4 className="font-medium">
            {section.title}
            {section.repeatable ? ' · Repeatable' : ''}
          </h4>
          <ol className="ml-2 space-y-2 border-l border-slate-700 pl-4">
            {section.fields.map((f) => (
              <li
                className="relative break-words rounded-md border border-slate-700 bg-slate-950 p-2 text-sm"
                key={f.id}
              >
                <span className="absolute -left-[1.05rem] top-4 w-4 border-t border-slate-700" />
                <span>{f.label}</span>
                {f.condition && (
                  <div className="mt-1 flex items-start gap-1 text-xs text-slate-300">
                    <GitBranch className="size-3.5 shrink-0" />
                    <span>
                      {[f.condition, ...(f.alternatives ?? [])]
                        .map((c) => (names.get(c.fieldId) ?? 'Missing question') + ' → ' + c.equals)
                        .join(' or ')}
                    </span>
                  </div>
                )}
              </li>
            ))}
          </ol>
        </div>
      ))}
    </div>
  );
}

function PreviewControl({
  field,
  value,
  onChange,
}: {
  field: Field;
  value: unknown;
  onChange: (next: unknown) => void;
}) {
  const domId = useId();
  const label = field.label + (field.required ? ' *' : '');
  if (field.type === 'choice' || field.type === 'yesno')
    return <AnswerChoices label={label} value={value} options={choices(field)} onChange={onChange} />;
  if (field.type === 'multi') {
    const selected = Array.isArray(value) ? value : [];
    return (
      <fieldset>
        <legend className="mb-2 text-sm font-medium">{label}</legend>
        <div className="space-y-1">
          {choices(field).map((c) => (
            <label
              key={c}
              className="flex min-h-10 items-center gap-2 rounded-md border border-slate-700 px-3 text-sm"
            >
              <input
                type="checkbox"
                checked={selected.includes(c)}
                onChange={(e) =>
                  onChange(e.target.checked ? [...selected, c] : selected.filter((v) => v !== c))
                }
              />
              {c}
            </label>
          ))}
        </div>
      </fieldset>
    );
  }
  if (field.type === 'statement')
    return (
      <label className="flex min-h-10 items-center gap-3 text-sm">
        <input
          type="checkbox"
          checked={value === 'Acknowledged'}
          onChange={(e) => onChange(e.target.checked ? 'Acknowledged' : '')}
        />
        {label}
      </label>
    );
  return (
    <div className="grid gap-1.5">
      <label className="text-sm font-medium" htmlFor={domId}>
        {label}
      </label>
      {field.type === 'photo' ? (
        <input
          id={domId}
          type="file"
          accept="image/*"
          multiple
          className={control}
          onChange={(e) => onChange(Array.from(e.target.files ?? [], (f) => f.name))}
        />
      ) : field.type === 'signature' ? (
        <Input
          id={domId}
          placeholder="Preview signature name"
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : field.type === 'textarea' ? (
        <Textarea
          id={domId}
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id={domId}
          type={
            field.type === 'date'
              ? 'date'
              : ['cost', 'number'].includes(field.type)
                ? 'number'
                : 'text'
          }
          value={String(value ?? '')}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

function PhonePreview({ template, sectionId, onSectionChange }: { template: WorkbookTemplate; sectionId: string; onSectionChange: (id: string) => void }) {
  const [sectionIndex, setSectionIndex] = useState(Math.max(0, template.sections.findIndex((section) => section.id === sectionId)));
  const [rows, setRows] = useState<Record<string, Record<string, unknown>[]>>({});
  const top = useRef<HTMLDivElement>(null);
  const changed = useRef(false);
  useEffect(() => {
    if (!changed.current) return;
    const frame = requestAnimationFrame(() => { if (top.current) focusWorkbookControl(top.current); });
    return () => cancelAnimationFrame(frame);
  }, [sectionIndex]);
  function changeSection(index: number) {
    changed.current = true;
    setSectionIndex(index);
    onSectionChange(template.sections[index].id);
  }
  const section = template.sections[sectionIndex];
  if (!section) return <p>Add a worksheet to preview the workbook.</p>;
  const entries = rows[section.id] ?? [{}];
  let inherited: Record<string, unknown> = {};
  for (const previous of template.sections.slice(0, sectionIndex)) {
    if (!previous.repeatable)
      inherited = activeAnswers(previous.fields, rows[previous.id]?.[0] ?? {}, inherited);
  }
  function changeRow(rowIndex: number, key: string, value: unknown) {
    const updated = entries.map((r, i) => (i === rowIndex ? { ...r, [key]: value } : r));
    setRows({ ...rows, [section.id]: updated });
  }
  return (
    <div ref={top} role="region" aria-label="Mobile field preview" tabIndex={-1} className="mx-auto max-w-sm space-y-4 rounded-xl border border-slate-700 bg-slate-900 p-4 shadow-sm outline-none">
      <div className="flex items-center gap-2 text-sm text-slate-300">
        <Smartphone className="size-4" />
        Field preview · {sectionIndex + 1} of {template.sections.length}
      </div>
      <h3 className="break-words text-lg font-semibold">{section.title}</h3>
      {entries.map((row, i) => {
        const visible = activeAnswers(section.fields, row, inherited);
        const fields = section.fields.filter((f) => isVisible(f, visible));
        return (
          <div key={i} className="space-y-4">
            {section.repeatable && (
              <h4 className="border-b border-slate-700 pb-1 text-sm font-medium">Entry {i + 1}</h4>
            )}
            {fields.map((f) => (
              <PreviewControl
                key={f.id}
                field={f}
                value={row[f.id]}
                onChange={(v) => changeRow(i, f.id, v)}
              />
            ))}
            {!fields.length && (
              <p className="text-sm text-slate-300">Earlier answers skip this worksheet.</p>
            )}
          </div>
        );
      })}
      {section.repeatable && (
        <Button
          variant="outline"
          type="button"
          onClick={() => setRows({ ...rows, [section.id]: [...entries, {}] })}
        >
          <Plus />
          Add entry
        </Button>
      )}
      <div className="flex flex-wrap justify-between gap-2 border-t border-slate-700 pt-3">
        <Button
          variant="outline"
          type="button"
          disabled={!sectionIndex}
          onClick={() => changeSection(sectionIndex - 1)}
        >
          Previous
        </Button>
        {sectionIndex < template.sections.length - 1 ? (
          <Button type="button" onClick={() => changeSection(sectionIndex + 1)}>
            Next worksheet
          </Button>
        ) : (
          <Button
            type="button"
            variant="outline"
            onClick={() => {
              changeSection(0);
              setRows({});
            }}
          >
            Restart preview
          </Button>
        )}
      </div>
    </div>
  );
}

export interface DesignerProps {
  templates: WorkbookTemplate[];
  onPublish: (template: WorkbookTemplate) => Promise<void>;
  onRetire?: (templateId: string) => Promise<void>;
  onSaveDraft?: (template: WorkbookTemplate, cursor?: DesignerCursor) => Promise<void>;
  onReloadDraft?: () => Promise<{ draft: WorkbookTemplate | null; cursor: DesignerCursor | null }>;
  initialDraft?: WorkbookTemplate | null;
  initialCursor?: DesignerCursor | null;
  draftOwnerId?: string;
  onDiscardDraft?: () => Promise<void>;
}
export default function Designer({
  templates,
  onPublish,
  onRetire,
  onSaveDraft,
  initialDraft,
  initialCursor,
  draftOwnerId,
  onDiscardDraft,
  onReloadDraft,
}: DesignerProps) {
  const [localRecovery] = useState(() => {
    if (!draftOwnerId || typeof window === 'undefined') return null;
    try {
      return recoverDesignerDraft(window.sessionStorage, draftOwnerId);
    } catch {
      return null;
    }
  });
  const [serverDraft, setServerDraft] = useState(initialDraft ?? null);
  const [recoveredCursor] = useState(() => {
    try { return localRecovery && draftOwnerId ? recoverDesignerCursor(window.sessionStorage, draftOwnerId) : initialCursor; }
    catch { return null; }
  });
  const [draft, setDraft] = useState<WorkbookTemplate>(() =>
    structuredClone(localRecovery ?? initialDraft ?? templates[0] ?? newTemplate())
  );
  const [recoverable, setRecoverable] = useState(true);
  function remember(next: WorkbookTemplate | null) {
    if (!draftOwnerId) return;
    try {
      storeDesignerDraft(window.sessionStorage, draftOwnerId, next, Date.now(), cursor());
      setRecoverable(true);
    } catch {
      setRecoverable(false);
    }
  }
  const [view, setView] = useState<'edit' | 'flow' | 'preview'>('edit');
  const [sectionId, setSectionId] = useState(recoveredCursor?.sectionId ?? draft.sections[0]?.id);
  const [fieldId, setFieldId] = useState(recoveredCursor?.fieldId ?? draft.sections[0]?.fields[0]?.id);
  const [dirty, setDirty] = useState(!!localRecovery);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [privatePhase, setPrivatePhase] = useState<'pending' | 'saving' | 'saved' | 'error'>('saved');
  const [draftConflict, setDraftConflict] = useState(Boolean(localRecovery && initialDraft &&
    JSON.stringify(localRecovery) !== JSON.stringify(initialDraft)));
  const [conflictRecovery, setConflictRecovery] = useState<{ draft: WorkbookTemplate | null; cursor: DesignerCursor | null } | null>(null);
  const flight = useRef<Promise<void> | null>(null);
  const saved = useRef('');
  const savedBody = useRef('');
  const latestDraft = useRef(draft);
  latestDraft.current = draft;
  const currentServerDraft = useRef(serverDraft);
  currentServerDraft.current = serverDraft;
  const active = useRef(true);
  const editor = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLElement>(null);
  const [scrollRequest, setScrollRequest] = useState<DesignerCursor | 'top' | null>(recoveredCursor ?? null);
  function cursor(): DesignerCursor {
    return { sectionId: sectionId ?? '', fieldId: fieldId ?? '', scrollTop: root.current ? workbookScrollTop(root.current) : 0 };
  }
  const liveCursor = useRef(cursor);
  liveCursor.current = cursor;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  useEffect(() => {
    if (!scrollRequest) return;
    const frame = requestAnimationFrame(() => {
      if (scrollRequest === 'top') { if (editor.current) focusWorkbookControl(editor.current); }
      else if (root.current) restoreWorkbookScroll(root.current, scrollRequest.scrollTop);
      setScrollRequest(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [scrollRequest]);
  const [errors, setErrors] = useState<string[]>([]);
  const [validationIssues, setValidationIssues] = useState<TemplateIssue[]>([]);
  const [invalidTarget, setInvalidTarget] = useState<TemplateIssue | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const errorSummary = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!invalidTarget) return;
    const frame = requestAnimationFrame(() => {
      const target = invalidTarget.sectionId && invalidTarget.fieldId ?
        document.getElementById(validationTarget({ sectionId: invalidTarget.sectionId, fieldId: invalidTarget.fieldId })) : null;
      const control = target?.querySelector<HTMLElement>('input,textarea,select') ??
        (invalidTarget.sectionId ? editor.current?.querySelector<HTMLElement>('input,textarea,select,button') : nameInput.current);
      if (control) focusWorkbookControl(control);
      setInvalidTarget(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [invalidTarget]);
  const [status, setStatus] = useState(
    localRecovery
      ? 'Restored edits from this tab.'
      : initialDraft
        ? 'Resumed your saved draft.'
        : ''
  );
  const section = draft.sections.find((s) => s.id === sectionId) ?? draft.sections[0];
  const field = section?.fields.find((f) => f.id === fieldId);
  const published = templates
    .filter((t) => t.id === draft.id)
    .sort((a, b) => b.version - a.version)[0];
  const latest = [
    ...new Map([...templates].sort((a, b) => a.version - b.version).map((t) => [t.id, t])).values(),
  ];
  const nextVersion = published ? draft.version + 1 : draft.version;
  function change(next: WorkbookTemplate) {
    latestDraft.current = next;
    remember(next);
    setDraft(next);
    setDirty(true);
    setErrors([]);
    setValidationIssues([]);
    setStatus('');
    if (!draftConflict) setPrivatePhase('pending');
  }
  function editSection(patch: Partial<Section>) {
    change({
      ...draft,
      sections: draft.sections.map((s) => (s.id === section.id ? { ...s, ...patch } : s)),
    });
  }
  function editField(patch: Partial<Field>) {
    editSection({ fields: section.fields.map((f) => (f.id === fieldId ? { ...f, ...patch } : f)) });
  }
  function load(next: WorkbookTemplate, unsaved = false) {
    remember(unsaved ? next : null);
    setDraft(structuredClone(next));
    latestDraft.current = next;
    setSectionId(next.sections[0]?.id);
    setFieldId(next.sections[0]?.fields[0]?.id);
    setDirty(unsaved);
    setStatus('');
    setErrors([]);
    setValidationIssues([]);
    setView('edit');
    saved.current = '';
    savedBody.current = '';
    setDraftConflict(false);
    setConflictRecovery(null);
    setPrivatePhase(unsaved ? 'pending' : 'saved');
    setScrollRequest('top');
  }
  const [confirmation, setConfirmation] = useState<{
    title: string;
    detail: string;
    action: string;
    run: () => void;
  } | null>(null);
  function switchWorkbook(go: () => void) {
    requestWorkbookNavigation(go);
  }
  async function savePrivate() {
    if (!onSaveDraft) throw new Error('Private draft saving is unavailable.');
    if (busyRef.current) throw new Error('Wait for the current workbook operation.');
    if (draftConflict) throw new Error('Review the changed private draft before saving.');
    while (flight.current) await flight.current;
    if (busyRef.current || draftConflict) throw new Error('Wait for the current operation or review the changed draft.');
    const work = async () => {
      do {
        const snapshot = structuredClone(latestDraft.current);
        const position = liveCursor.current();
        const fingerprint = JSON.stringify([snapshot, position]);
        if (saved.current === fingerprint) break;
        setPrivatePhase('saving');
        await onSaveDraft(snapshot, position);
        saved.current = fingerprint;
        savedBody.current = JSON.stringify(snapshot);
        currentServerDraft.current = snapshot;
        setServerDraft(snapshot);
      } while (active.current && !busyRef.current && JSON.stringify(latestDraft.current) !== savedBody.current);
      if (active.current) {
        if (JSON.stringify(latestDraft.current) === savedBody.current) {
          setDirty(false);
          remember(null);
        }
        setPrivatePhase('saved');
        setStatus('Private draft saved to FFTS. Not published.');
        setErrors([]);
      }
    };
    const pending = work();
    flight.current = pending;
    try { await pending; }
    catch (failure) {
      if (active.current) {
        setPrivatePhase('error');
        setErrors([failure instanceof Error ? failure.message : 'Private draft could not be saved. Your edits are retained.']);
        if (failure instanceof Error && 'status' in failure && failure.status === 409) setDraftConflict(true);
      }
      throw failure;
    } finally { if (flight.current === pending) flight.current = null; }
  }
  const savePrivateRef = useRef(savePrivate);
  savePrivateRef.current = savePrivate;
  const fingerprint = JSON.stringify(draft);
  useEffect(() => {
    if (!onSaveDraft || !dirty || busy || draftConflict || privatePhase === 'saving' || privatePhase === 'error') return;
    const timeout = setTimeout(() => void savePrivateRef.current().catch(() => undefined), 1500);
    return () => clearTimeout(timeout);
  }, [onSaveDraft, dirty, busy, draftConflict, privatePhase, fingerprint]);
  const positionSave = useRef(() => {});
  positionSave.current = () => {
    if (busyRef.current || draftConflict || dirty || privatePhase === 'error' || flight.current || serverDraft?.id !== draft.id) return;
    remember(draft);
    if (onSaveDraft) void savePrivateRef.current().catch(() => undefined);
  };
  useEffect(() => {
    let timeout: ReturnType<typeof setTimeout>;
    const schedule = () => { clearTimeout(timeout); timeout = setTimeout(() => positionSave.current(), 800); };
    document.addEventListener('scroll', schedule, true);
    schedule();
    return () => { clearTimeout(timeout); document.removeEventListener('scroll', schedule, true); };
  }, [sectionId, fieldId]);
  async function save(publish: boolean) {
    if (!publish) {
      try { await savePrivate(); } catch { /* The private-save error is shown beside the action. */ }
      return;
    }
    if (busyRef.current) return;
    if (draftConflict) { setErrors(['Review the changed private draft before publishing.']); return; }
    const candidate = { ...draft, name: draft.name.trim(), version: nextVersion };
    const details: TemplateIssue[] = [];
    const problems = validateTemplate(candidate, details);
    if (publish && problems.length) {
      setStatus('');
      setErrors(problems);
      setValidationIssues(details);
      requestAnimationFrame(() => errorSummary.current?.focus());
      return;
    }
    setBusy(true);
    busyRef.current = true;
    setErrors([]);
    setStatus('');
    try {
      if (flight.current) await flight.current;
      if (publish) {
        await onPublish(candidate);
        setDraft(candidate);
        setServerDraft((current) => current?.id === candidate.id ? null : current);
        if (currentServerDraft.current?.id === candidate.id) currentServerDraft.current = null;
        setStatus('Published version ' + candidate.version + '.');
      }
      remember(null);
      setDirty(false);
    } catch (err) {
      setErrors([
        err instanceof Error ? err.message : 'Could not save the workbook. Please try again.',
      ]);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function retire() {
    if (!onRetire || !published || busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    try {
      if (flight.current) await flight.current;
      await onRetire(published.id);
      setServerDraft((current) => current?.id === published.id ? null : current);
      if (currentServerDraft.current?.id === published.id) currentServerDraft.current = null;
      load(latest.find((t) => t.id !== published.id) ?? newTemplate());
      setStatus('Workbook retired.');
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'Could not retire this workbook.']);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  async function discard(throwFailure = false) {
    if (busyRef.current) throw new Error('Wait for the current workbook operation.');
    busyRef.current = true;
    setBusy(true);
    try {
      if (flight.current) {
        try { await flight.current; } catch { /* The versioned discard still has to confirm ownership. */ }
      }
      if (currentServerDraft.current?.id === draft.id) {
        if (!onDiscardDraft) throw new Error('Private draft discard is unavailable. Stay here and retry.');
        await onDiscardDraft();
        currentServerDraft.current = null;
        setServerDraft(null);
      }
      load(published ?? latest[0] ?? newTemplate());
      setStatus('Draft discarded.');
    } catch (err) {
      setErrors([err instanceof Error ? err.message : 'Could not discard the saved draft.']);
      if (throwFailure) throw err;
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }
  const hasDraft = dirty || serverDraft?.id === draft.id;
  const leaveDialog = useWorkbookLeaveGuard({
    id: 'workbook-designer:' + (draftOwnerId ?? 'guest'),
    dirty: dirty || busy || privatePhase === 'saving',
    save: savePrivate,
    discard: () => discard(true),
  });
  const subViews = [
    { id: 'edit', label: 'Questions', icon: Pencil },
    { id: 'flow', label: 'Flow', icon: GitBranch },
    { id: 'preview', label: 'Preview', icon: Smartphone },
  ] as const;
  return (
    <WorkbookValidation.Provider value={{ issues: validationIssues.map((issue) => ({ ...issue, sectionId: issue.sectionId ?? '' })), sectionId: '' }}>
    <section ref={root} aria-label="Workbook designer" className="min-w-0 space-y-4">
      {leaveDialog}
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <div className={panel}>
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-0 grow basis-56">
              <Labeled title="Workbook library">
                <select
                  className={control}
                  value={draft.id}
                  onChange={(e) => {
                    const selected = latest.find((t) => t.id === e.target.value);
                    if (selected) switchWorkbook(() => load(selected));
                  }}
                >
                  {!published && <option value={draft.id}>{draft.name} · Draft</option>}
                  {latest.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.name} · v{t.version}
                    </option>
                  ))}
                </select>
              </Labeled>
            </div>
            <Button
              type="button"
              variant="outline"
              onClick={() => switchWorkbook(() => load(newTemplate(), true))}
            >
              <Plus />
              New
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                switchWorkbook(() => load(
                  { ...structuredClone(draft), id: id(), name: draft.name + ' copy', version: 1 },
                  true
                ))
              }
            >
              <Copy />
              Duplicate
            </Button>
            {serverDraft && serverDraft.id !== draft.id && (
              <Button
                type="button"
                variant="outline"
                onClick={() =>
                  switchWorkbook(() => {
                    load(serverDraft);
                    setStatus('Resumed your saved draft.');
                  })
                }
              >
                Resume saved draft
              </Button>
            )}
            {hasDraft && (
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  setConfirmation({
                    title: 'Discard draft?',
                    detail:
                      'This discards your edits to this workbook. Its published versions stay available.',
                    action: 'Discard draft',
                    run: () => void discard(),
                  })
                }
              >
                Discard draft
              </Button>
            )}
            {published && onRetire && (
              <Button
                type="button"
                variant="ghost"
                onClick={() =>
                  setConfirmation({
                    title: 'Retire ' + published.name + '?',
                    detail:
                      'Existing records retain their issued version. This template will leave the active library.',
                    action: 'Retire workbook',
                    run: () => void retire(),
                  })
                }
              >
                Retire
              </Button>
            )}
          </div>
          <Labeled title="Workbook name">
            <Input
              ref={nameInput}
              aria-invalid={validationIssues.some((issue) => !issue.sectionId) || undefined}
              value={draft.name}
              onChange={(e) => change({ ...draft, name: e.target.value })}
            />
          </Labeled>
          <div
            className="grid grid-cols-3 gap-1 rounded-lg bg-slate-800 p-1"
            role="group"
            aria-label="Designer view"
          >
            {subViews.map((v) => (
              <Button
                key={v.id}
                type="button"
                aria-pressed={v.id === view}
                variant={v.id === view ? 'secondary' : 'ghost'}
                className="min-w-0 gap-1 px-1"
                onClick={() => setView(v.id)}
              >
                <v.icon />
                {v.label}
              </Button>
            ))}
          </div>
        </div>
        {view === 'flow' ? (
          <MapView template={draft} />
        ) : view === 'preview' ? (
          <PhonePreview template={draft} sectionId={sectionId ?? ''} onSectionChange={setSectionId} />
        ) : (
          <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(14rem,0.38fr)_minmax(0,1fr)]">
            <aside className={panel}>
              <h3 className="font-semibold">Worksheets</h3>
              <div className="space-y-1">
                {draft.sections.map((s) => (
                  <button
                    type="button"
                    className={
                      'flex min-h-10 w-full items-center gap-2 rounded-md border p-2 text-left text-sm focus-visible:ring-2 focus-visible:ring-emerald-300 ' +
                      (section?.id === s.id
                        ? 'border-emerald-400/60 bg-emerald-400/10 text-white'
                        : 'border-transparent hover:bg-slate-800')
                    }
                    key={s.id}
                    aria-pressed={section?.id === s.id}
                    onClick={() => {
                      setSectionId(s.id);
                      setFieldId(s.fields[0]?.id);
                      setScrollRequest('top');
                    }}
                  >
                    <BookOpen className="size-4 shrink-0" />
                    <span className="min-w-0 break-words">{s.title || 'Untitled worksheet'}{validationIssues.some((issue) => issue.sectionId === s.id) ? ` (${validationIssues.filter((issue) => issue.sectionId === s.id).length} errors)` : ''}</span>
                  </button>
                ))}
              </div>
              <Button
                variant="outline"
                type="button"
                onClick={() => {
                  const s = newSection();
                  change({ ...draft, sections: [...draft.sections, s] });
                  setSectionId(s.id);
                  setFieldId(s.fields[0].id);
                  setScrollRequest('top');
                }}
              >
                <Plus />
                Add worksheet
              </Button>
            </aside>
            {section && (
              <div ref={editor} tabIndex={-1} className={cn(panel, 'outline-none')}>
                <Labeled title="Worksheet title">
                  <Input
                    value={section.title}
                    onChange={(e) => editSection({ title: e.target.value })}
                  />
                </Labeled>
                <label className="flex min-h-10 items-center gap-2 text-sm">
                  <input
                    type="checkbox"
                    checked={!!section.repeatable}
                    onChange={(e) => editSection({ repeatable: e.target.checked })}
                  />
                  Allow repeated entries
                </label>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <Move
                    label="worksheet"
                    position={draft.sections.indexOf(section)}
                    count={draft.sections.length}
                    onMove={(d) =>
                      change({
                        ...draft,
                        sections: moved(draft.sections, draft.sections.indexOf(section), d),
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    type="button"
                    disabled={draft.sections.length === 1}
                    onClick={() =>
                      setConfirmation({
                        title: 'Remove worksheet?',
                        detail:
                          'This removes ' + section.title + ' and its questions from this draft.',
                        action: 'Remove worksheet',
                        run: () => {
                          change({
                            ...draft,
                            sections: draft.sections.filter((s) => s.id !== section.id),
                          });
                          setFieldId('');
                        },
                      })
                    }
                  >
                    Remove worksheet
                  </Button>
                </div>
                <Labeled title="Question">
                  <select
                    value={field?.id ?? ''}
                    className={control}
                    onChange={(e) => setFieldId(e.target.value)}
                  >
                    <option value="">Select a question</option>
                    {section.fields.map((f, i) => (
                      <option key={f.id} value={f.id}>
                        {i + 1}. {f.label || 'Untitled question'}
                      </option>
                    ))}
                  </select>
                </Labeled>
                {field && (
                  <>
                    <ValidationScope sectionId={section.id}><FieldFeedback fieldId={field.id}><QuestionEditor
                      field={field}
                      sources={optionSources(draft, section, field)}
                      onChange={editField}
                    /></FieldFeedback></ValidationScope>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <Move
                        label="question"
                        position={section.fields.indexOf(field)}
                        count={section.fields.length}
                        onMove={(d) =>
                          editSection({
                            fields: moved(section.fields, section.fields.indexOf(field), d),
                          })
                        }
                      />
                      <Button
                        variant="ghost"
                        type="button"
                        onClick={() =>
                          setConfirmation({
                            title: 'Remove question?',
                            detail: 'This removes ' + field.label + ' from this draft.',
                            action: 'Remove question',
                            run: () => {
                              editSection({
                                fields: section.fields.filter((f) => f.id !== field.id),
                              });
                              setFieldId('');
                            },
                          })
                        }
                      >
                        Remove question
                      </Button>
                    </div>
                  </>
                )}
                <Button
                  variant="outline"
                  type="button"
                  onClick={() => {
                    const f = newField();
                    editSection({ fields: [...section.fields, f] });
                    setFieldId(f.id);
                  }}
                >
                  <Plus />
                  Add question
                </Button>
              </div>
            )}
          </div>
        )}
      </fieldset>

      <div className="sticky bottom-0 z-10 space-y-2 rounded-lg border border-slate-700 bg-slate-900 p-3">
        {errors.length > 0 && (
          <div
            ref={errorSummary}
            tabIndex={-1}
            className="max-h-24 overflow-y-auto rounded-md border border-red-500/60 p-2 text-sm"
            role="alert"
          >
            <ul className="list-disc space-y-1 pl-4">
              {(validationIssues.length ? validationIssues : errors.map<TemplateIssue>((message) => ({ message }))).map((issue, index) => (
                <li key={index}>{validationIssues.length ? <button type="button" className="text-left underline" onClick={() => {
                  setView('edit');
                  if (issue.sectionId) setSectionId(issue.sectionId);
                  setFieldId(issue.fieldId ?? '');
                  setInvalidTarget({ ...issue });
                }}>{issue.message}</button> : issue.message}</li>
              ))}
            </ul>
          </div>
        )}
        {draftConflict && <div className="space-y-2 text-sm">
          <p>Your edits remain in this tab. Review the saved private draft before replacing either copy.</p>
          <Button type="button" variant="outline" disabled={!onReloadDraft || busy} onClick={() => {
            void onReloadDraft?.().then(setConflictRecovery).catch((failure: Error) => setErrors([failure.message]));
          }}>Review saved private draft</Button>
          {conflictRecovery && <>
            <details><summary>Saved private draft</summary><pre className="max-h-40 overflow-auto whitespace-pre-wrap">{JSON.stringify(conflictRecovery.draft, null, 2)}</pre></details>
            <Button type="button" variant="outline" onClick={() => {
              const selected = conflictRecovery;
              load(selected.draft ?? published ?? newTemplate());
              setServerDraft(selected.draft);
              currentServerDraft.current = selected.draft;
              if (selected.cursor) {
                setSectionId(selected.cursor.sectionId);
                setFieldId(selected.cursor.fieldId);
                setScrollRequest({ ...selected.cursor });
              }
            }}>Use saved private draft</Button>
            <Button type="button" variant="outline" onClick={() => {
              setDraftConflict(false);
              setConflictRecovery(null);
              saved.current = '';
              setPrivatePhase('pending');
              setDirty(true);
            }}>Replace saved draft with my edits</Button>
          </>}
        </div>}
        <div className="flex flex-wrap items-center justify-between gap-2 px-7 sm:px-2">
          <span role="status" className="text-sm text-slate-300">
            {privatePhase === 'saving' ? 'Saving private draft…' : privatePhase === 'error' ? 'Private draft not saved. Your edits are retained.' : status ||
              (dirty
                ? recoverable
                  ? 'Unpublished changes'
                  : 'Local recovery unavailable. Save your draft before leaving.'
                : published
                  ? 'Published version ' + published.version
                  : 'New draft')}
          </span>
          <div className="flex flex-wrap gap-2">
            {onSaveDraft && (
              <Button
                type="button"
                variant="outline"
                disabled={busy || privatePhase === 'saving' || !dirty || draftConflict}
                onClick={() => save(false)}
              >
                Save draft
              </Button>
            )}
            {onSaveDraft && privatePhase === 'error' && !draftConflict && <Button type="button" variant="outline" disabled={busy}
              onClick={() => void savePrivate().catch(() => undefined)}>Retry private save</Button>}
            <Button
              type="button"
              disabled={busy || (!hasDraft && !!published)}
              onClick={() => save(true)}
            >
              {busy ? 'Saving…' : 'Publish version ' + nextVersion}
            </Button>
          </div>
        </div>
      </div>
      <AlertDialog
        open={!!confirmation}
        onOpenChange={(open) => {
          if (!open) setConfirmation(null);
        }}
      >
        <AlertDialogContent className="border-slate-700 bg-slate-900 text-white">
          <AlertDialogHeader>
            <AlertDialogTitle>{confirmation?.title}</AlertDialogTitle>
            <AlertDialogDescription className="text-slate-300">
              {confirmation?.detail}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className={schedulingControlStyles.outline}>
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              className={schedulingControlStyles.danger}
              onClick={() => confirmation?.run()}
            >
              {confirmation?.action}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
    </WorkbookValidation.Provider>
  );
}
