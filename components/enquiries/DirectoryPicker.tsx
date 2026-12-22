'use client';

import { useId, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { schedulingControlStyles as styles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import type { Choice } from '@/lib/enquiries';

type Props = {
  label: 'Customer' | 'Site';
  choices: (Choice & { contact?: string | null })[];
  id: string;
  select: (id: string) => void;
  create: () => void;
  disabled?: boolean;
};

export function DirectoryPicker({ label, choices, id, select, create, disabled }: Props) {
  const key = useId();
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const [complete, setComplete] = useState(false);
  const [composing, setComposing] = useState(false);
  const selected = choices.find(c => c.id === id);
  const search = selected ? '' : query.trim().toLowerCase();
  const starts = (c: Choice) => c.name.toLowerCase().startsWith(search);
  const matches = search ? [
    ...choices.filter(starts),
    ...choices.filter(c => !starts(c) && c.name.toLowerCase().includes(search)),
  ] : choices;
  const active = matches[index];
  const suggestion = !selected && open && complete && !composing && query && active &&
    active.name.toLowerCase().startsWith(query.toLowerCase()) ? active.name.slice(query.length) : '';
  const value = selected?.name ?? query + suggestion;
  const field = label.toLowerCase();

  useLayoutEffect(() => {
    const el = input.current;
    if (!el) return;
    el.setCustomValidity(!selected && query ? `Choose a ${field} from the list.` : '');
    if (suggestion) el.setSelectionRange(query.length, value.length);
    const option = list.current?.children[index];
    if (open && option && list.current) {
      const bounds = option.getBoundingClientRect();
      const menu = list.current.getBoundingClientRect();
      if (bounds.bottom > menu.bottom) list.current.scrollTop += bounds.bottom - menu.bottom;
      else if (bounds.top < menu.top) list.current.scrollTop -= menu.top - bounds.top;
    }
  }, [query, selected, suggestion, value, open, index, field]);

  function choose(choice: Choice) {
    select(choice.id);
    setQuery('');
    setOpen(false);
    setComplete(false);
  }
  function show() {
    setIndex(Math.max(0, matches.findIndex(c => c.id === id)));
    setOpen(true);
  }
  function acceptUnique() {
    if (selected || !query.trim()) return;
    const exact = matches.filter(c => c.name.toLowerCase() === search);
    if (exact.length === 1) choose(exact[0]);
    else if (open && matches.length === 1) choose(matches[0]);
  }

  return <div className="relative min-w-0">
    <div className="relative">
      <label className="block pt-2">{label}
        <Input ref={input} role="combobox" aria-label={label} required disabled={disabled} autoComplete="off"
          className="mt-3 h-11 pr-24" value={value} placeholder={disabled ? 'Choose a customer first' : `Search or select a ${field}`}
          aria-expanded={open} aria-autocomplete="both" aria-controls={open ? key : undefined}
          aria-activedescendant={open && active ? `${key}-${index}` : undefined}
          onCompositionStart={() => setComposing(true)} onCompositionEnd={() => setComposing(false)}
          onFocus={e => { show(); if (selected) e.target.select(); }}
          onClick={e => { if (!open) show(); if (selected) e.currentTarget.select(); }}
          onChange={e => {
            if (id) select('');
            setQuery(e.target.value);
            setComplete(e.target.selectionStart === e.target.value.length &&
              !(e.nativeEvent as InputEvent).inputType?.startsWith('delete'));
            setIndex(0);
            setOpen(true);
          }}
          onBlur={() => { acceptUnique(); setOpen(false); setComplete(false); }}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Escape' && open) {
              e.preventDefault(); setOpen(false); setComplete(false);
            } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
              e.preventDefault();
              if (!open) show();
              else if (matches.length) setIndex((index + (e.key === 'ArrowUp' ? -1 : 1) + matches.length) % matches.length);
            } else if (e.key === 'Enter' && open) {
              e.preventDefault();
              if (active) choose(active);
            } else if (e.key === 'Tab' && open) acceptUnique();
          }} />
      </label>
      <div className="absolute bottom-0 right-0 flex">
        {value && <button type="button" className="grid size-11 place-items-center" aria-label={`Clear ${field}`}
          onMouseDown={e => e.preventDefault()} onClick={() => {
            select(''); setQuery(''); setComplete(false); input.current?.focus(); setOpen(true); setIndex(0);
          }}><X size={16} /></button>}
        <button type="button" className="grid size-11 place-items-center disabled:opacity-40" disabled={disabled}
          aria-label={`Show ${field} options`} aria-expanded={open} onMouseDown={e => e.preventDefault()}
          onClick={() => { if (open) { setOpen(false); setComplete(false); } else { input.current?.focus(); show(); } }}>
          <ChevronDown size={18} />
        </button>
      </div>
      {open && <ul ref={list} id={key} role="listbox" aria-label={`${label} matches`}
        className="absolute z-30 mt-1 max-h-[min(16rem,35dvh)] w-full overflow-y-auto overscroll-contain rounded-md border border-slate-500 bg-slate-950 p-1 text-white shadow-xl">
        {!matches.length && <li role="presentation" className="p-3 text-sm">No matching {field}. Try another name or add a new {field}.</li>}
        {matches.map((c, i) => <li key={c.id} id={`${key}-${i}`} role="option" aria-selected={c.id === id}
          className={`min-h-11 cursor-pointer break-words rounded px-3 py-2.5 hover:bg-emerald-800 ${i === index ? 'bg-emerald-900' : ''}`}
          onMouseDown={e => e.preventDefault()} onClick={() => choose(c)}>
          {c.name}
          {c.contact && <span className="block text-sm text-slate-300">{c.contact}</span>}
        </li>)}
      </ul>}
    </div>
    <Button type="button" disabled={disabled} className={`${styles.ghost} absolute right-0 top-0`} onClick={create}>Add {label}</Button>
  </div>;
}
