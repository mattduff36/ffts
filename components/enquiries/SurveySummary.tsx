'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/lib/hooks/useAuth';
import type { Details, Enquiry } from '@/lib/enquiries';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { surveyRows } from '@/lib/enquiry-review';
import { WorkbookPhotos } from '@/components/workbooks/PhotoViewer';
import { read } from './client';

export function SurveyReport({ run }: { run: WorkbookRun }) {
  return <div className="space-y-3 break-words">
    {surveyRows(run).map(({ title, fields }, i) => <section key={i} className="rounded-lg border border-slate-600 p-3">
      <h4 className="font-semibold">{title}</h4>
      <dl className="divide-y divide-slate-700">{fields.map(field =>
        <div key={field.id} className="grid gap-1 py-2 sm:grid-cols-2">
          <dt className="text-slate-300">{field.label}</dt>
          <dd className={field.pending ? 'font-semibold text-amber-200' : 'whitespace-pre-wrap'}>{field.answer || 'Not recorded'}</dd>
        </div>)}</dl>
    </section>)}
    <WorkbookPhotos run={run.id} answers={run.answers} />
  </div>;
}

function Submitted({ item, id }: { item: Enquiry; id: string }) {
  const { user } = useAuth();
  const result = useQuery({
    queryKey: ['submitted-enquiry', user?.id, item.id, item.token, id],
    queryFn: () => read<Details>(`id=${item.id}&run=${id}`),
    retry: false, gcTime: 0, refetchOnWindowFocus: false,
  });
  if (result.isError) return <p role="alert">Could not open survey. <button type="button" className="underline" onClick={() => result.refetch()}>Retry</button></p>;
  if (!result.data?.run) return <p role="status">Loading submitted answers…</p>;
  return <SurveyReport run={result.data.run} />;
}

export function SurveySummary({ item }: { item: Enquiry }) {
  const [expanded, setExpanded] = useState(false);
  const submitted = item.surveys.filter(s => s.submitted);
  if (!submitted.length) return null;
  return <details className="rounded-lg border border-slate-600 p-3" onToggle={e => {
    setExpanded(e.currentTarget.open);
  }}>
    <summary className="cursor-pointer py-2 font-semibold">Survey summary · {item.reference}</summary>
    {expanded && submitted.map(s => <div key={s.id}><h3 className="my-2 font-medium">{s.name} · v{s.version}</h3>
      <Submitted item={item} id={s.id} /></div>)}
  </details>;
}
