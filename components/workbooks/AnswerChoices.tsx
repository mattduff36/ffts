'use client';

import { RequiredMark } from '@/components/ui/label';
import { useId, useRef } from 'react';
import { CheckCircle2, Circle, CircleDot, XCircle } from 'lucide-react';
import { textValue } from '@/lib/workbooks/validation';
import { FieldFeedback } from './ValidationFeedback';

type Option = string | { value: string; label: string };
export type AnswerOutcomes = { pass?: string; fail?: string };
interface Props {
  label: string;
  value: unknown;
  options: readonly Option[];
  onChange: (value: string) => void;
  disabled?: boolean;
  outcomes?: AnswerOutcomes;
  fieldId?: string;
}

/** Native radios retain arrow-key navigation and never submit or choose an answer on mount. */
export function AnswerChoices(props: Props) {
  return <FieldFeedback fieldId={props.fieldId}><Choices {...props} /></FieldFeedback>;
}
function Choices({ label, value, options, onChange, disabled, outcomes }: Props) {
  const id = useId();
  const first = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const selected = textValue(value);
  const items = options.map((option) => typeof option === 'string' ? { value: option, label: option } : option);
  const known = items.some((item) => item.value === selected);
  const compact = items.length > 0 && items.length <= 5;
  const clear = () => { onChange(''); first.current?.focus(); };
  return (
    <div className="min-w-0 space-y-2">
      <div className="flex min-w-0 items-center justify-between gap-2">
        <label id={id + '-label'} htmlFor={compact ? undefined : id}
          className="min-w-0 text-[14px] font-medium leading-snug text-slate-100 [overflow-wrap:anywhere]">{label}{label.endsWith(' (required)') && <RequiredMark />}</label>
        <button type="button" disabled={disabled || !selected} onClick={clear}
          aria-label={'Clear answer: ' + label}
          className="min-h-[44px] min-w-[44px] shrink-0 rounded-md px-2 text-[12px] text-slate-300 underline underline-offset-2 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-yellow disabled:cursor-not-allowed disabled:opacity-40">
          Clear
        </button>
      </div>
      {compact ? <>
        <fieldset role="radiogroup" aria-required={label.endsWith(' (required)')} aria-labelledby={id + '-label'} disabled={disabled}
          className={'grid min-w-0 gap-2 ' + (items.length === 1 ? 'grid-cols-1' : 'grid-cols-2')}>
          {items.map((item, index) => {
            const checked = selected === item.value;
            const outcome = item.value === outcomes?.pass ? 'pass' : item.value === outcomes?.fail ? 'fail' : undefined;
            const Icon = outcome === 'pass' || item.value === 'Yes' ? CheckCircle2
              : outcome === 'fail' || item.value === 'No' ? XCircle : checked ? CircleDot : Circle;
            const colour = !checked ? 'border-slate-700 bg-slate-800/30 text-slate-300 hover:bg-slate-800/50'
              : outcome === 'pass' ? 'border-green-500 bg-green-500/20 text-green-300'
                : outcome === 'fail' ? 'border-red-500 bg-red-500/20 text-red-300'
                  : 'border-brand-yellow bg-brand-yellow/15 text-slate-100';
            return (
              <label key={item.value} className={'relative min-w-0 ' + (items.length > 2 && items.length % 2 && index === items.length - 1 ? 'col-span-2' : '')}>
                <input ref={index === 0 ? (node) => { first.current = node; } : undefined}
                  type="radio" name={id} value={item.value} checked={checked}
                  onChange={() => onChange(item.value)} className="peer sr-only" />
                <span data-outcome={outcome ?? 'neutral'}
                  className={'relative flex h-full min-h-[48px] cursor-pointer items-center justify-center gap-2 rounded-xl border-2 px-3 py-2 text-center text-[14px] leading-snug transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-brand-yellow peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-slate-900 peer-disabled:cursor-not-allowed peer-disabled:opacity-60 ' + colour}>
                  <Icon aria-hidden="true" className="size-[24px] shrink-0" />
                  <span className="min-w-0 [overflow-wrap:anywhere]">{item.label}</span>
                  {checked && <span aria-hidden="true" className="absolute right-1.5 top-1.5 size-1.5 rounded-full bg-current" />}
                </span>
              </label>
            );
          })}
        </fieldset>
        {selected && !known && <p className="break-words text-[14px] text-slate-300">Saved answer: {selected}</p>}
      </> : (
        <select id={id} ref={(node) => { first.current = node; }} disabled={disabled} value={selected}
          onChange={(event) => onChange(event.target.value)}
          className="min-h-[44px] w-full min-w-0 max-w-full rounded-md border border-slate-700 bg-slate-900 px-3 py-2 text-[14px] text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand-yellow">
          <option value="">Choose an answer</option>
          {selected && !known && <option value={selected}>{selected} (saved answer)</option>}
          {items.map((item) => <option key={item.value} value={item.value}>{item.label}</option>)}
        </select>
      )}
    </div>
  );
}
