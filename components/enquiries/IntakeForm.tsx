'use client';

import { validPin } from '@/lib/enquiries';
import { useState } from 'react';
import { useForm } from 'react-hook-form';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { PanelAccess } from '@/components/scheduling-panels/PanelAccess';
import { CustomerFormDialog } from '@/app/(dashboard)/customers/components/CustomerFormDialog';
import { CustomerSiteFormDialog } from '@/app/(dashboard)/customers/components/CustomerSiteFormDialog';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { formatScheduleVisitTime, getScheduleVisitDate } from '@/lib/utils/scheduling';
import type { Change, Choice, Directory, Enquiry, Intake } from '@/lib/enquiries';
import { read, type Save } from './client';

export const control = 'block min-h-11 w-full rounded-md border border-slate-500 bg-slate-950 px-3 text-base text-white';
function Picker({ label, choices, id, select, create }: {
  label: string; choices: Choice[]; id: string; select: (id: string) => void; create: () => void;
}) {
  const [filter, setFilter] = useState('');
  const visible = choices.filter(c => c.id === id || c.name.toLowerCase().includes(filter.toLowerCase()));
  return <div className="min-w-0 space-y-2">
    <label>Find {label}<Input type="search" value={filter} onChange={e => setFilter(e.target.value)} /></label>
    <label className="block">{label}
      <select required className={control} value={id} onChange={e => select(e.target.value)}>
        <option value="">{visible.length ? `Select ${label}` : 'No matches'}</option>
        {visible.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
      </select>
    </label>
    <Button type="button" className={styles.outline} onClick={create}>Add {label}</Button>
  </div>;
}

function SourceChoice({ label, choices, value, change }: {
  label: string; choices: string[]; value: string; change: (value: string) => void;
}) {
  const [other, setOther] = useState(Boolean(value && !choices.includes(value)));
  return <div>
    <label>{label}<select required className={control} value={other ? 'Other' : value || ''}
      onChange={event => {
        const custom = event.target.value === 'Other';
        setOther(custom);
        change(custom ? '' : event.target.value);
      }}>
      <option value="">Select {label.toLowerCase()}</option>
      {[...choices, 'Other'].map(option => <option key={option}>{option}</option>)}
    </select></label>
    {other && <label className="mt-2 block">Other {label.toLowerCase()}
      <Input required maxLength={250} value={value} onChange={event => change(event.target.value)} /></label>}
  </div>;
}

export function IntakeForm({ item, user, book, save, back, busy }: {
  item?: Enquiry; user: string; book: boolean; save: Save; back: () => void; busy: boolean;
}) {
  const directory = useQuery({ queryKey: ['enquiry-directory', user], queryFn: () => read<Directory>('directory'),
    gcTime: 0, retry: false, refetchOnWindowFocus: false });
  const [customer, setCustomer] = useState('');
  const [site, setSite] = useState('');
  const [dialog, setDialog] = useState<'customer' | 'site'>();
  const [required, setRequired] = useState(item?.required ?? []);
  const [person, setPerson] = useState(item?.people[0] ?? '');
  const { register, handleSubmit, watch, getValues, setValue } = useForm<Intake>({ defaultValues: item?.intake ?? {
    received: getScheduleVisitDate(new Date()), channel: 'Phone', referral: '', expected: '', notes: '',
  } });
  const data = directory.data;
  if (directory.error) return <div role="alert">{directory.error.message} <Button onClick={() => directory.refetch()}>Retry</Button>
    <Button onClick={back}>Cancel</Button></div>;
  if (!data) return <p role="status">Loading people and sites…</p>;
  function chooseCustomer(id: string, choices = data?.customers) {
    if (id === customer) return;
    const next = choices?.find(c => c.id === id);
    const previous = data?.customers.find(c => c.id === customer);
    const current = getValues('contact');
    if (!current || current === previous?.contact) {
      setValue('contact', next?.contact && next.contact.length <= 250 ? next.contact : '');
    }
    setCustomer(id);
    setSite(next?.sites.length === 1 ? next.sites[0].id : '');
  }
  const typeName = watch('typeName');
  const fixed = item ? item.intake.typeRequired ?? [] :
    data.types?.find(type => type.name === typeName)?.required ?? [];
  const templates = [...data.templates];
  for (const survey of item?.surveys ?? []) if (!templates.some(t => t.id === survey.template))
    templates.push({ id: survey.template, name: `${survey.name} (existing survey)` });
  const personField = <label className="block">Assigned to
    <select required={book} className={control} value={person} onChange={e => setPerson(e.target.value)}>
      <option value="">{book ? 'Select employee' : 'Unassigned'}</option>
      {data.employees.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
    </select>
  </label>;
  const footer = <div className="sticky bottom-0 z-10 flex flex-wrap gap-2 border-t border-slate-700 bg-slate-900 py-3">
    <Button type="button" className={styles.outline} onClick={back}>Cancel</Button>
    <Button type="submit" className={styles.primary}>{busy ? 'Saving…' : book ? 'Book quoting visit' : 'Save enquiry'}</Button>
  </div>;
  if (book && item) return <form onSubmit={e => {
    e.preventDefault();
    const values = new FormData(e.currentTarget);
    void save({ action: 'book', date: String(values.get('date')), start: String(values.get('start')),
      end: String(values.get('end')), assignee: person });
  }}><fieldset disabled={busy} className="space-y-4">
    <legend className="text-lg font-semibold">{item.reference} · Quoting visit</legend>
    <p><span className="text-red-400">*</span> Required field</p>
    <p>{item.customer} · {item.site}</p>
    {item.job_id && <p>Rebooking replaces this booking and its assigned employee.</p>}
    {personField}
    <label className="block">Visit date<Input type="date" name="date" required
      defaultValue={item.starts_at ? getScheduleVisitDate(item.starts_at) : item.intake.expected || getScheduleVisitDate(new Date())} /></label>
    <div className="grid grid-cols-2 gap-3">
      <label>Start (UK)<Input type="time" required name="start" defaultValue={item.starts_at ? formatScheduleVisitTime(item.starts_at) : '09:00'} /></label>
      <label>Finish (UK)<Input type="time" required name="end" defaultValue={item.ends_at ? formatScheduleVisitTime(item.ends_at) : '10:00'} /></label>
    </div>
    {footer}
  </fieldset></form>;
  const submit = (intake: Intake) => {
    const setup = { intake, required, assignee: item?.job_id ? null : person || null };
    const change: Change = item ? { action: 'edit', ...setup } : { action: 'create', customer, site, ...setup };
    return save(change);
  };
  return <>
    <form onSubmit={handleSubmit(submit)}>
      <fieldset disabled={busy} className="min-w-0 space-y-4">
        <legend className="text-lg font-semibold">{item ? `Edit ${item.reference}` : 'New enquiry'}</legend>
        <p><span className="text-red-400">*</span> Required field</p>
        {item ? <p>{item.customer} · {item.site}</p> : <div className="grid gap-4 sm:grid-cols-2">
          <Picker label="Customer" choices={data.customers} id={customer} select={chooseCustomer} create={() => setDialog('customer')} />
          {customer && <Picker key={customer} label="Site" choices={data.customers.find(c => c.id === customer)?.sites ?? []}
            id={site} select={setSite} create={() => setDialog('site')} />}
        </div>}
        <div className="grid gap-4 sm:grid-cols-2">
          <SourceChoice label="Channel" choices={['Phone', 'Email', 'Walk-in', 'Website', 'Social media']}
            value={watch('channel')} change={v => setValue('channel', v, { shouldDirty: true })} />
          <label>Contact name and details<Input {...register('contact')} required maxLength={250} /></label>
          <label>Enquiry date<Input type="date" required {...register('received')} /></label>
          <label>Expected date (optional)<Input type="date" {...register('expected')} /></label>
          <SourceChoice label="Referral source" choices={['Recommendation', 'Returning customer', 'Web search', 'Social media', 'Advertising', 'Unknown']}
            value={watch('referral')} change={v => setValue('referral', v, { shouldDirty: true })} />
          {!item?.job_id && personField}
        </div>
        <label className="block">Request (may be used in a customer quote)<Textarea required maxLength={8000} {...register('request')} /></label>
        <label className="block">Notes (office only)<Textarea maxLength={8000} {...register('notes')} /></label>
        <p className="text-sm text-amber-200">Assigned staff cannot see existing gate codes in Notes. Move only approved access instructions to Additional information. Neither field is copied to quotes.</p>
        <label className="block">Additional information (visible to assigned staff)
          <Textarea maxLength={8000} {...register('additionalInformation')} /></label>
        <label className="block">Site pin (optional latitude, longitude)
          <Input {...register('mapPin')} maxLength={48} placeholder="52.9501, -1.1500" onInput={e => {
            const pin = e.currentTarget.value.trim();
            e.currentTarget.setCustomValidity(!pin || validPin(pin) ? '' : 'Use latitude, longitude in decimal degrees.');
          }} />
        </label>
        {!item && !!data.types?.length && <label className="block">Enquiry type
          <select required className={control} value={typeName ?? ''} onChange={e => {
            const next = data.types?.find(t => t.name === e.target.value);
            setValue('typeName', e.target.value, { shouldDirty: true });
            setRequired([...new Set([...required.filter(id => !fixed.includes(id)), ...(next?.required ?? [])])]);
          }}>
            <option value="">Select enquiry type</option>
            {data.types.map(t => <option key={t.name} value={t.name}>{t.name}</option>)}
          </select>
        </label>}
        {item?.intake.typeName && <p>Enquiry type · {item.intake.typeName}</p>}
        <fieldset><legend className="font-medium">Required surveys</legend>
          <p className="text-sm">Tick any additional requirements. Unticked surveys are optional.</p>
          {templates.map(t => <label key={t.id} className="flex min-h-11 items-center gap-2">
            <input type="checkbox" disabled={fixed.includes(t.id)} checked={required.includes(t.id)} onChange={e =>
              setRequired(e.target.checked ? [...required, t.id] : required.filter(id => id !== t.id))} />{t.name}{fixed.includes(t.id) && " · Required by type"}
          </label>)}
        </fieldset>
        {!item && <p className="text-sm">Private files can be attached after saving.</p>}
        {footer}
      </fieldset>
    </form>
    {dialog && <PanelAccess module="customers">
    {dialog === 'customer' && <CustomerFormDialog open onClose={() => setDialog(undefined)} onSubmit={async values => {
      const response = await fetch('/api/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(values) });
      const payload = await response.json();
      if (!response.ok || !payload.customer?.id) throw new Error(payload.error || 'Could not create customer.');
      const result = await directory.refetch();
      chooseCustomer(payload.customer.id, result.data?.customers); setDialog(undefined);
    }} />}
    {dialog === 'site' && <CustomerSiteFormDialog open customerId={customer} onClose={() => setDialog(undefined)}
      onCreated={created => { setSite(created.id); setDialog(undefined); void directory.refetch(); }} />}
    </PanelAccess>}
  </>;
}
