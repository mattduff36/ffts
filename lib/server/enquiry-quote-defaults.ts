import 'server-only';
import { latestEstimate } from './enquiry-settings';
import type { Estimate } from '@/lib/enquiry-settings';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { joeTemplate } from '@/lib/workbooks/template';
import { inheritedAnswers, textValue, visibleAnswers } from '@/lib/workbooks/validation';
import type { FinanceDb } from './job-finance-db';
import { current, stale } from './enquiries-access';
import { managerOnly, type Actor } from './workbooks-access';

function workItems(run: WorkbookRun) {
  if (run.template.id !== joeTemplate.id) return [];
  const section = run.template.sections.find(s => s.id === 'work-items');
  if (!section) return [];
  const inherited = inheritedAnswers(run, section.id);
  return (run.answers[section.id] ?? []).map(row => {
    const values = visibleAnswers(section.fields, row, inherited);
    const text = (id: string, audience: 'customer' | 'internal') => {
      const field = section.fields.find(f => f.id === id);
      return field?.audience === audience && ['text', 'textarea'].includes(field.type)
        ? textValue(values[id]).trim() : '';
    };
    const estimate = (id: string, label: string) => {
      const field = section.fields.find(f => f.id === id);
      if (field?.type !== 'number' || field.audience !== 'crew' || field.label !== label) return null;
      const value = textValue(values[id]).trim();
      return /^\d+(?:\.\d+)?$/.test(value) && Number(value) > 0 && Number.isFinite(Number(value)) ? Number(value) : null;
    };
    const tree = text('item-description', 'customer');
    const work = text('item-details', 'customer');
    return {
      tree, work, description: [tree, work].filter(Boolean).join(' — '),
      crew: estimate('enquiry-crew', 'Estimated crew size'),
      hours: estimate('enquiry-hours', 'Estimated hours on site'),
      resources: text('item-resource', 'internal'),
    };
  });
}

export function draftDefaults(request: string, submitted: WorkbookRun[], manual?: Estimate | null) {
  const sections = submitted.map(workItems);
  const items = sections.flat();
  const descriptions = submitted.length ? items.map(i => i.description).filter(Boolean) : [request.trim()].filter(Boolean);
  const summary = descriptions.join('\n');
  const warnings: string[] = [];
  if (sections.some(s => !s.length) || items.some(i => !i.tree || !i.work))
    warnings.push('Some work descriptions are missing or not approved for customer copy. Check the survey summary.');
  if (descriptions.some(d => d.length > 500)) warnings.push('Shorten long line items. The full text is in the scope.');
  const crew = items[0]?.crew;
  const hours = items[0]?.hours;
  const staff = manual?.crew ? (manual.crew <= 20 ? manual.crew : null) : crew && Number.isInteger(crew) && crew <= 20 && sections.every(s => s.length) &&
    items.every(i => i.crew === crew) ? crew : null;
  // Work items may run concurrently; neither summing nor taking the longest is safe.
  const duration = manual?.site != null
    ? (manual.site > 0 && manual.site <= 1680 * 60 ? manual.site / 60 : null)
    : items.length === 1 && submitted.length === 1 && hours && hours <= 1680 &&
    Number.isInteger(hours * 60) && !items[0].resources ? hours : null;
  if (manual?.crew || manual?.site) warnings.push('Whole-job figures take priority over item estimates. Check crew and on-site hours. Travel is separate.');
  if (!staff) warnings.push('Crew size missing, invalid or conflicting. Check required staff.');
  if (!duration) warnings.push('Job duration missing or unclear. Check hours and overlapping work before setting a duration.');
  return {
    title: (descriptions[0] ?? '').split(/\r?\n/)[0].slice(0, 120),
    summary, scope: summary, descriptions: descriptions.map(d => d.slice(0, 500)),
    staff, duration, warnings,
    estimates: items.map(({ tree, crew, hours, resources }) => ({ tree, crew, hours, resources })),
  };
}
export type EnquiryQuoteDefaults = ReturnType<typeof draftDefaults>;

export async function enquiryDefaults(db: FinanceDb, actor: Actor, id: string, token: string | null) {
  managerOnly(actor);
  const row = await current(db, actor, id);
  if (row.status !== 'Complete' || row.quote_id || row.token !== token) throw stale();
  const { rows } = await db.query<{ body: WorkbookRun }>(
    'SELECT body FROM enquiries.surveys WHERE enquiry_id=$1 AND submitted_at IS NOT NULL ORDER BY id', [id]);
  return draftDefaults(row.intake.request, rows.map(s => s.body), await latestEstimate(db, id));
}
