'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { Choice, Directory } from '@/lib/enquiries';
import type { Policy } from '@/lib/enquiry-settings';
import { read } from './client';

async function settings(data?: Policy): Promise<Policy> {
  const response = await fetch('/api/enquiries/settings', { cache: 'no-store', ...(data ? {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data),
  } : {}) });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Could not load enquiry settings.');
  return result;
}

export function EnquirySettings({ userId }: { userId: string }) {
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const query = useQuery({
    queryKey: ['enquiries-settings', userId], enabled: open, gcTime: 0, retry: false,
    refetchOnWindowFocus: false,
    queryFn: async () => {
      const config = await settings();
      const { employees, templates } = await read<Directory>('directory');
      return { config, employees, templates };
    },
  });
  function close(success: boolean) {
    setSaved(success);
    setOpen(false);
    requestAnimationFrame(() => trigger.current?.focus());
  }
  return <div className="space-y-2">
    <Button ref={trigger} className={styles.outline} aria-expanded={open} onClick={() => {
      if (!open) { setSaved(false); setOpen(true); }
    }}>Enquiry settings</Button>
    {saved && <p role="status">Enquiry settings saved.</p>}
    {open && (query.isError ? <div role="alert">{query.error.message}
      <Button className={styles.outline} onClick={() => query.refetch()}>Retry</Button>
      <Button className={styles.ghost} onClick={() => close(false)}>Close</Button></div>
      : !query.data || query.isFetching ? <p role="status">Loading enquiry settings…</p>
      : <PolicyForm {...query.data} close={close} />)}
  </div>;
}

function PolicyForm({ config, employees, templates, close }: {
  config: Policy; employees: Choice[]; templates: Choice[]; close: (saved: boolean) => void;
}) {
  const [draft, setDraft] = useState(config);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState('');
  const { types, estimators } = draft;
  const toggle = (ids: string[], id: string) => ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id];
  const options = (all: Choice[], selected: string[]) => [...all, ...selected.filter(id => !all.some(x => x.id === id))
    .map(id => ({ id, name: 'Unavailable · remove this selection' }))];
  return <form className="rounded-lg border border-slate-700 bg-slate-900 p-4" onSubmit={async e => {
    e.preventDefault();
    if (saving) return;
    setError(''); setSaving(true);
    try { await settings(draft); close(true); }
    catch (err) { setError(err instanceof Error ? err.message : 'Save failed.'); setSaving(false); }
  }}>
    <fieldset disabled={saving} className="min-w-0 space-y-3">
      <legend className="font-semibold">Enquiry types and workbooks</legend>
      <p>Changes apply to new enquiries only. Tick required surveys. Other published surveys stay optional. With no types, the office chooses surveys for each enquiry.</p>
      {types.map((type, index) => <div key={index} className="rounded-md border border-slate-600 p-3">
        <label>Type name<Input required maxLength={80} value={type.name} onChange={e =>
          setDraft({ ...draft, types: types.map((t,i) => i === index ? { ...t, name: e.target.value } : t) })} /></label>
        {options(templates, type.required).map(t => <label key={t.id} className="flex min-h-11 items-center gap-2">
          <input type="checkbox" checked={type.required.includes(t.id)} onChange={() =>
            setDraft({ ...draft, types: types.map((v,i) => i === index ? { ...v, required: toggle(v.required,t.id) } : v) })} />
          Require {t.name}</label>)}
        <Button type="button" className={styles.ghost} onClick={() =>
          setDraft({ ...draft, types: types.filter((_,i) => i !== index) })}>Remove type</Button>
      </div>)}
      <Button type="button" className={styles.outline} onClick={() =>
        setDraft({ ...draft, types: [...types, { name: '', required: [] }] })}>Add enquiry type</Button>
      <h3 className="font-semibold">Field estimators</h3>
      <p>Selected field staff can see and record internal estimates for assigned active enquiries. This does not grant access to Quotes. Office staff require Quotes access.</p>
      <label>Find employee<Input type="search" value={filter} onChange={e => setFilter(e.target.value)} /></label>
      <div className="max-h-52 overflow-auto">
        {options(employees, estimators).filter(p => p.name.toLowerCase().includes(filter.toLowerCase()))
          .map(p => <label key={p.id} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" checked={estimators.includes(p.id)} onChange={() =>
              setDraft({ ...draft, estimators: toggle(estimators,p.id) })} />{p.name}</label>)}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="sticky bottom-0 flex flex-wrap gap-2 bg-slate-900 py-2">
        <Button type="button" className={styles.outline} onClick={() => close(false)}>Cancel</Button>
        <Button type="submit" className={styles.primary}>{saving ? 'Saving…' : 'Save settings'}</Button>
      </div>
    </fieldset>
  </form>;
}
