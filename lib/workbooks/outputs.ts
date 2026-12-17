import { openSafety } from './safety';
import { dailyGroups, leadDeclaration, riskNumbers } from '@/lib/workbooks/daily';
import { z } from 'zod';
import type { PilotEvent, WorkbookRun } from './model';
import { activeAnswers } from './template';
import { isJobResult } from './job-results';

export const audiences = ['internal', 'crew', 'customer'] as const;
export type Audience = (typeof audiences)[number];
export const audienceNames: Record<Audience, string> = {
  internal: 'Internal survey',
  crew: 'Crew field pack',
  customer: 'Customer job sheet',
};
export const triggerNames = {
  check: 'Unresolved site check',
  assessment: 'Visit assessment due',
  risk: 'At-risk answer',
  hire: 'Hired plant requested',
  revisit: 'Further work required',
  report: 'Completion recorded',
  answer: 'Specific field answer',
} as const;
export const columnNames = {
  title: 'Job',
  customer: 'Customer',
  site: 'Site',
  stage: 'Stage',
  visitDate: 'Visit date',
  outcome: 'Outcome',
  detail: 'Finding',
} as const;
export const stageNames = {
  survey: 'Site survey',
  assessment: 'Visit assessment',
  'job-sheet': 'Job sheet',
  complete: 'Complete',
  stopped: 'Unable to proceed',
} as const;
const shortText = z.string().trim().min(1).max(160);
const keySchema = z.string().regex(/^[a-zA-Z0-9_-]{1,96}$/);
const audienceSchema = z.enum(audiences);
export const actionNames = {
  'follow-up': 'Create a follow-up',
  'prepare-report': 'Prepare report for review',
  'flag-revisit': 'Flag an undated revisit',
} as const;
export type RuleEffect = keyof typeof actionNames;
const ruleSchema = z
  .object({
    action: z.enum(['follow-up', 'prepare-report', 'flag-revisit']).optional(),
    id: keySchema,
    name: shortText,
    trigger: z.enum(['check', 'assessment', 'risk', 'hire', 'revisit', 'report', 'answer']),
    recipient: z.enum(['Quote manager', 'Visit lead', 'Office', 'Plant coordinator']),
    enabled: z.boolean(),
    workingDays: z.number().int().min(0).max(30),
    fieldId: z.string().max(96),
    answer: z.string().max(160),
  })
  .strict();
const reportSchema = z
  .object({
    id: keySchema,
    name: shortText,
    filter: z.enum(['all', 'checks', 'hire', 'exceptions']),
    period: z.enum(['all', 'next-week']),
    group: z.enum(['none', 'stage', 'customer']),
    answers: z
      .array(
        z
          .object({
            templateId: z.string().max(120),
            sectionId: z.string().max(120),
            fieldId: z.string().max(120),
            label: shortText,
          })
          .strict()
      )
      .max(50)
      .optional(),
    columns: z
      .array(z.enum(['title', 'customer', 'site', 'stage', 'visitDate', 'outcome', 'detail']))
      .min(1)
      .max(7),
  })
  .strict();
const layoutSchema = z
  .object({
    audience: audienceSchema,
    title: shortText,
    omitFields: z.array(z.string().max(160)).max(1000),
    photos: z.boolean(),
    signatures: z.boolean(),
  })
  .strict();
export const settingsSchema = z
  .object({
    rules: z.array(ruleSchema).max(64),
    reports: z.array(reportSchema).min(1).max(64),
    documents: z.array(layoutSchema).length(3),
    holidays: z.array(z.iso.date()).max(366),
    hospitals: z.array(z.string().trim().min(1).max(500).refine((value) => value.toLowerCase() !== 'other', 'Other is supplied automatically.')).max(100).refine((values) => new Set(values.map((value) => value.toLowerCase())).size === values.length, 'Enter each A&E option once.').optional(),
  })
  .strict()
  .superRefine((settings, ctx) => {
    for (const [name, values] of [
      ['rules', settings.rules.map((x) => x.id)],
      ['reports', settings.reports.map((x) => x.id)],
      ['documents', settings.documents.map((x) => x.audience)],
    ] as const) {
      if (new Set(values).size !== values.length)
        ctx.addIssue({ code: 'custom', path: [name], message: 'Choose distinct records.' });
    }
    for (const rule of settings.rules)
      if (rule.action && !allowedActions(rule.trigger).includes(rule.action))
        ctx.addIssue({
          code: 'custom',
          path: ['rules'],
          message: 'Choose an action supported by this trigger.',
        });
    for (const rule of settings.rules)
      if (rule.trigger === 'answer' && (!rule.fieldId.trim() || !rule.answer.trim())) {
        ctx.addIssue({
          code: 'custom',
          path: ['rules'],
          message: 'Choose a question and enter the matching answer.',
        });
      }
  });
export type PilotSettings = z.infer<typeof settingsSchema>;
export type Rule = PilotSettings['rules'][number];
export type Report = PilotSettings['reports'][number];
export type Layout = PilotSettings['documents'][number];
export type ReportColumn = keyof typeof columnNames;
export interface RuleAction {
  key: string;
  title: string;
  recipient: string;
  due: string;
}
export interface Evidence {
  src: string;
  caption: string;
}
export interface ReportAnswer {
  label: string;
  value: string;
  media?: Evidence[];
}
export interface Sheet {
  title: string;
  job: string;
  customer: string;
  site: string;
  date: string;
  template: string;
  version: number;
  reference: string;
  revision: number;
  contact: string;
  address: string;
  sections: { title: string; answers: ReportAnswer[] }[];
}
function starterRule(
  trigger: Rule['trigger'],
  name: string,
  recipient: Rule['recipient'],
  workingDays = 0
): Rule {
  return {
    id: trigger,
    name,
    trigger,
    action: defaultAction(trigger),
    recipient,
    workingDays,
    enabled: true,
    fieldId: '',
    answer: '',
  };
}
export const defaultSettings: PilotSettings = {
  hospitals: [],
  rules: [
    starterRule('check', 'Resolve site check', 'Quote manager'),
    starterRule('assessment', 'Complete visit assessment', 'Visit lead', 1),
    starterRule('risk', 'Review a reported risk', 'Visit lead'),
    starterRule('hire', 'Arrange hired plant', 'Plant coordinator'),
    starterRule('revisit', 'Arrange a revisit', 'Quote manager'),
    starterRule('report', 'Review completed job sheet', 'Office'),
  ],
  documents: audiences.map((audience) => ({
    audience,
    title: audienceNames[audience],
    omitFields: [],
    photos: true,
    signatures: true,
  })),
  reports: [
    {
      id: 'checks',
      name: 'Open site checks',
      filter: 'checks',
      period: 'all',
      group: 'none',
      columns: ['title', 'site', 'visitDate', 'detail'],
    },
    {
      id: 'hire',
      name: 'Hired plant next week',
      filter: 'hire',
      period: 'next-week',
      group: 'none',
      columns: ['title', 'customer', 'visitDate', 'detail'],
    },
    {
      id: 'exceptions',
      name: 'Outstanding completion actions',
      filter: 'exceptions',
      period: 'all',
      group: 'none',
      columns: ['title', 'site', 'outcome', 'detail'],
    },
  ],
  holidays: [],
};
export function workingDayBefore(value: string, days: number, holidays: string[]): string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return '';
  const date = new Date(value + 'T12:00:00Z');
  if (!Number.isFinite(date.getTime())) return '';
  for (let count = 0; count < days;) {
    date.setUTCDate(date.getUTCDate() - 1);
    const weekday = date.getUTCDay();
    if (weekday && weekday !== 6 && !holidays.includes(date.toISOString().slice(0, 10))) count++;
  }
  return date.toISOString().slice(0, 10);
}
export const printable = (value: unknown): string => {
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (typeof value === 'string') return value.startsWith('data:') ? '' : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return Array.isArray(value) ? value.map(printable).filter(Boolean).join(', ') : '';
};
function media(value: unknown): Evidence[] {
  const result: Evidence[] = [];
  for (const item of Array.isArray(value) ? value : [value]) {
    const src = typeof item === 'string' ? item : item?.src;
    if (typeof src === 'string' && /^data:image\/(?:jpeg|png);base64,[a-z\d+/=]+$/i.test(src)) {
      result.push({ src, caption: typeof item?.caption === 'string' ? item.caption : '' });
    }
  }
  return result;
}
function activeFields(run: WorkbookRun) {
  let inherited: Record<string, unknown> = {};
  return run.template.sections.flatMap((section) =>
    (run.answers[section.id] || []).flatMap((row, index) => {
      const context = activeAnswers(section.fields, row, inherited);
      if (!section.repeatable) inherited = context;
      return section.fields
        .filter((field) => Object.hasOwn(context, field.id))
        .map((field) => ({ section, row, index, field, value: context[field.id] }));
    })
  );
}
interface Finding {
  key: string;
  detail: string;
}
const single = (matches: boolean, detail: string): Finding[] =>
  matches ? [{ key: 'visit', detail }] : [];
function matchesAnswer(value: unknown, expected: string): boolean {
  const values = Array.isArray(value) ? value : [value];
  return values.some((v) => printable(v).trim().toLowerCase() === expected.trim().toLowerCase());
}
export function findings(
  run: WorkbookRun,
  trigger: Rule['trigger'],
  fieldId = '',
  answer = ''
): Finding[] {
  if (trigger === 'assessment')
    return single(run.stage === 'assessment' && Boolean(run.visitDate), 'Assessment outstanding');
  if (trigger === 'revisit')
    return single(
      run.stage === 'complete' &&
        ['Partially completed', 'Further work required'].includes(run.outcome),
      run.outcome
    );
  if (trigger === 'report')
    return single(
      run.stage === 'complete' && !isJobResult(run.outcome),
      run.outcome || 'Review job sheet'
    );
  if (run.stage === 'survey' && ['check', 'hire'].includes(trigger)) return [];
  if (['assessment', 'hire'].includes(trigger) && run.stage === 'complete') return [];
  const safety = trigger === 'check' ? openSafety(run, true).map((c) => ({
    key: ['safety', c.visitId, c.date, c.fieldId].join('/'),
    detail: c.risk + ' · unresolved · ' + c.date,
  })) : [];
  const risks = trigger === 'risk' ? ['_assessment', '_jobSheet'].flatMap((section) => {
    const row = run.answers[section]?.[0] ?? {};
    return riskNumbers(row).filter((n) => printable(row['hazard' + n]).trim()).map((n) => ({
      key: section + '/risk/' + (row['riskId' + n] || n),
      detail: (section === '_assessment' ? 'Visit risk ' : 'Work risk ') + n + ' · ' + printable(row['hazard' + n]).slice(0, 100),
    }));
  }) : [];
  return [...safety, ...risks, ...activeFields(run).flatMap(({ section, row, index, field, value }) => {
    let match = false;
    if (trigger === 'answer') match = field.id === fieldId && matchesAnswer(value, answer);
    if (trigger === 'check') match = matchesAnswer(value, 'Check required');
    if (trigger === 'hire') match = field.id === 'hired-plant' && matchesAnswer(value, 'Yes');
    if (trigger === 'risk') match = field.id === 'site-risks' && matchesAnswer(value, 'Yes');
    if (!match) return [];
    const rowKey = section.repeatable ? String(row._rowId || index + 1) : 'one';
    const detail =
      trigger === 'hire' ? printable(row['hire-details']) || printable(value) : printable(value);
    return [
      { key: [section.id, rowKey, field.id].join('/'), detail: field.label + ' · ' + detail },
    ];
  })];
}
function defaultAction(trigger: Rule['trigger']): RuleEffect {
  if (trigger === 'revisit') return 'flag-revisit';
  if (trigger === 'report') return 'prepare-report';
  return 'follow-up';
}
export function allowedActions(trigger: Rule['trigger']): RuleEffect[] {
  const defaultEffect = defaultAction(trigger);
  return defaultEffect === 'follow-up' ? ['follow-up'] : ['follow-up', defaultEffect];
}
export function effectiveAction(rule: Rule): RuleEffect {
  return rule.action && allowedActions(rule.trigger).includes(rule.action)
    ? rule.action
    : defaultAction(rule.trigger);
}
export function applicableActions(run: WorkbookRun, settings: PilotSettings): Set<RuleEffect> {
  return new Set(
    settings.rules
      .filter(
        (rule) => rule.enabled && findings(run, rule.trigger, rule.fieldId, rule.answer).length > 0
      )
      .map(effectiveAction)
  );
}
export function evaluateRules(run: WorkbookRun, settings: PilotSettings): RuleAction[] {
  if (run.stage === 'stopped') return [];
  return settings.rules
    .filter((rule) => rule.enabled)
    .flatMap((rule) =>
      findings(run, rule.trigger, rule.fieldId, rule.answer).filter((hit) => !hit.key.startsWith('safety/')).map((hit) => ({
        key: [run.id, rule.id, hit.key].join(':'),
        title: rule.name + ' · ' + hit.detail,
        recipient: rule.recipient,
        due:
          rule.trigger === 'assessment' || rule.workingDays
            ? workingDayBefore(run.visitDate, rule.workingDays, settings.holidays)
            : '',
      }))
    );
}
function textAnswer(label: string, value: unknown): ReportAnswer[] {
  const text = printable(value);
  return text.trim() ? [{ label, value: text }] : [];
}
function photoAnswer(label: string, value: unknown): ReportAnswer[] {
  const images = media(value);
  return images.length ? [{ label, value: '', media: images }] : [];
}
export function createSheet(run: WorkbookRun, settings: PilotSettings, audience: Audience): Sheet {
  const layout =
    settings.documents.find((doc) => doc.audience === audience) ||
    defaultSettings.documents.find((doc) => doc.audience === audience)!;
  const sheet: Sheet = {
    title: layout.title,
    job: run.title,
    customer: run.customer,
    site: run.site,
    contact: run.contact,
    address: run.address,
    reference: run.quoteRef,
    revision: run.revision,
    date: run.visitDate,
    template: run.template.name,
    version: run.template.version,
    sections: [],
  };
  const fields = activeFields(run);
  for (const section of run.template.sections) {
    for (const [index] of (run.answers[section.id] || []).entries()) {
      const answers = fields
        .filter((item) => item.section.id === section.id && item.index === index)
        .flatMap(({ field, value }) => {
          if (layout.omitFields.includes(section.id + '/' + field.id)) return [];
          if (
            audience !== 'internal' &&
            (field.type === 'cost' || !field.audience || field.audience === 'internal')
          )
            return [];
          if (audience === 'customer' && field.audience !== 'customer') return [];
          if (field.type === 'photo') return layout.photos ? photoAnswer(field.label, value) : [];
          if (field.type === 'signature')
            return layout.signatures ? photoAnswer(field.label, value) : [];
          return textAnswer(field.label, value);
        });
      if (answers.length)
        sheet.sections.push({
          title: section.title + (section.repeatable ? ' · ' + (index + 1) : ''),
          answers,
        });
    }
  }
  function riskAnswers(row: Record<string, unknown>) {
    return riskNumbers(row).flatMap((n) => [
      ...textAnswer('Risk ' + n, row['hazard' + n]),
      ...textAnswer('Control measures ' + n, row['control' + n]),
      ...textAnswer('Action taken ' + n, row['riskAction' + n]),
      ...(layout.photos ? photoAnswer('Risk photos ' + n, row['riskPhoto' + n]) : []),
    ]);
  }
  const assessment = run.answers._assessment?.[0];
  if (assessment && audience !== 'customer') {
    const answers = [
      ['Lead', 'lead'],
      ['Conditions on arrival', 'conditions'],
      ['Conditions changed', 'changed'],
      ['Risks', 'risks'],
      ['Controls', 'controls'],
      ['Wildlife assessment', 'wildlifeResult'],
      ['Wildlife observations', 'wildlifeNotes'],
      ['Acknowledged', 'acknowledged'],
    ].flatMap(([label, key]) => textAnswer(label, assessment[key]));
    answers.push(...riskAnswers(assessment));
    for (const { fields } of dailyGroups(assessment)) {
      for (const field of fields) {
        if (field.type === 'signature') {
          if (layout.signatures) answers.push(...photoAnswer(field.label, assessment[field.id]));
        } else answers.push(...textAnswer(field.label, assessment[field.id]));
      }
    }
    if (assessment.confirmedSite && assessment.acknowledged)
      answers.push(...textAnswer('Lead declaration', leadDeclaration));
    if (layout.signatures)
      answers.push(...photoAnswer('Visit lead signature', assessment.signature));
    if (answers.length) sheet.sections.push({ title: 'Visit assessment', answers });
  }
  if (audience !== 'customer') {
    for (const check of run.safetyChecks ?? []) {
      sheet.sections.push({ title: 'Safety follow-up · ' + check.date + ' · ' + check.risk,
        answers: [
          ...textAnswer('Visit', check.visitId),
          ...textAnswer('Status', check.status),
          ...check.history.flatMap((event) => [
            ...textAnswer('Record', event.kind + ' · ' + event.at + ' · ' + event.by),
            ...textAnswer('Original failed answer', event.answer),
            ...Object.entries(event.context ?? {}).flatMap(([key, value]) => textAnswer(key, value)),
            ...textAnswer('Control measures', event.note?.controls),
            ...textAnswer('Office discussion', event.note?.officeDiscussion),
            ...textAnswer('Outcome and next steps', event.note?.outcome),
            ...textAnswer('Decision', event.note?.decision),
            ...textAnswer('Reassessment passed', event.note?.reassessment),
          ]),
        ] });
    }
  }
  const stopped = run.answers._stop?.[0];
  if (run.stage === 'stopped' && stopped) {
    const answers = [...textAnswer('Visit result', run.outcome), ...textAnswer('Reason work stopped', stopped.reason)];
    if (audience !== 'customer') {
      answers.push(...textAnswer('Visit lead', stopped.lead), ...textAnswer('Office discussion', stopped.officeDiscussion));
      if (layout.signatures) answers.push(...photoAnswer('Stopped work signature', stopped.signature));
    }
    sheet.sections.push({ title: 'Work stopped / unable to proceed', answers });
  }
  const completed = run.answers._jobSheet?.[0];
  if (completed) {
    const answers = [
      ...textAnswer('Visit result', run.outcome),
      ...textAnswer('Actual minutes', completed.actualMinutes),
    ];
    if (audience !== 'customer')
      answers.push(
        ...riskAnswers(completed),
        ...textAnswer('Equipment used', completed.equipment),
        ...textAnswer('Office notes', completed.notes),
        ...textAnswer('Crew lead', completed.crewLead)
      );
    for (const [i, item] of (run.answers._completion || []).entries()) {
      const source = fields.find(
        ({ section, row, index, field }) =>
          section.id === item.sourceSection &&
          String(row._rowId || index + 1) === String(item.sourceRowId) &&
          (field.type === 'text' || field.type === 'textarea') &&
          (field.audience === 'customer' || (audience === 'crew' && field.audience === 'crew')) &&
          !layout.omitFields.includes(section.id + '/' + field.id)
      );
      answers.push(
        ...textAnswer(
          'Work item',
          audience === 'internal' ? item.description : printable(source?.value) || 'Item ' + (i + 1)
        ),
        ...textAnswer('Item result', item.result)
      );
      if (audience !== 'customer') answers.push(...textAnswer('Item notes', item.notes));
      if (layout.photos) answers.push(...photoAnswer('Item completion photos', item.afterPhotos));
    }
    if (layout.photos) answers.push(...photoAnswer('Completion photos', completed.afterPhotos));
    answers.push(...textAnswer('Customer sign-off', completed.customerStatus));
    if (completed.customerStatus === 'Signed on site') {
      answers.push(...textAnswer('Customer name', completed.customerName));
      if (layout.signatures)
        answers.push(...photoAnswer('Customer signature', completed.signature));
    }
    if (answers.length) sheet.sections.push({ title: 'Job completion', answers });
  }
  return sheet;
}
export interface ReportRow {
  answerCells: string[];
  runId: string;
  title: string;
  customer: string;
  site: string;
  stage: string;
  visitDate: string;
  outcome: string;
  detail: string;
}
function inNextWeek(value: string, today: string) {
  if (!value || !today) return false;
  const monday = new Date(today + 'T12:00:00Z');
  monday.setUTCDate(monday.getUTCDate() + (8 - (monday.getUTCDay() || 7)));
  const next = new Date(monday);
  next.setUTCDate(next.getUTCDate() + 7);
  return value >= monday.toISOString().slice(0, 10) && value < next.toISOString().slice(0, 10);
}
export function reportRows(
  runs: WorkbookRun[],
  report: Report,
  today: string,
  ledger: Pick<PilotEvent, 'key' | 'status'>[] = [],
  rules: Rule[] = defaultSettings.rules
): ReportRow[] {
  const closed = new Set(
    ledger.filter((event) => event.status === 'resolved').map((event) => event.key)
  );
  return runs
    .flatMap((run) => {
      if (report.period === 'next-week' && !inNextWeek(run.visitDate, today)) return [];
      const trigger = { checks: 'check', hire: 'hire', exceptions: 'revisit', all: null } as const;
      const filter = trigger[report.filter];
      const items = filter
        ? findings(run, filter).filter((hit) => {
            if (hit.key.startsWith('safety/')) return true;
            const matching = rules.filter((rule) => rule.trigger === filter && rule.enabled);
            return (
              !matching.length ||
              !matching.every((rule) => closed.has([run.id, rule.id, hit.key].join(':')))
            );
          })
        : [];
      if (filter && !items.length) return [];
      const fields = report.answers?.length ? activeFields(run) : [];
      const answerCells = (report.answers || []).map((col) => {
        if (run.template.id !== col.templateId) return '';
        return fields
          .filter(
            (f) =>
              f.section.id === col.sectionId &&
              f.field.id === col.fieldId &&
              !['photo', 'signature'].includes(f.field.type)
          )
          .map((f) => printable(f.value))
          .filter(Boolean)
          .join(' · ');
      });
      return [
        {
          answerCells,
          runId: run.id,
          title: run.title,
          customer: run.customer,
          site: run.site,
          stage: stageNames[run.stage],
          visitDate: run.visitDate,
          outcome: run.outcome,
          detail: items.map((item) => item.detail).join('; '),
        },
      ];
    })
    .sort((a, b) =>
      report.group === 'none'
        ? a.title.localeCompare(b.title)
        : a[report.group].localeCompare(b[report.group]) || a.title.localeCompare(b.title)
    );
}
export function exportGrid(report: Report, rows: ReportRow[]): string[][] {
  return [
    [...report.columns.map((c) => columnNames[c]), ...(report.answers || []).map((c) => c.label)],
    ...rows.map((row) => [...report.columns.map((c) => row[c]), ...row.answerCells]),
  ];
}
export function csvContent(grid: string[][]) {
  const cell = (value: string) => {
    const safe = /^\s*[=+@-]|^[\t\r]/.test(value) ? "'" + value : value;
    return '"' + safe.replaceAll('"', '""') + '"';
  };
  return '\uFEFF' + grid.map((row) => row.map(cell).join(',')).join('\r\n');
}
