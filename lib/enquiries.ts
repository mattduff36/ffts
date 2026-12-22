import { estimateSchema, type Estimate, type TypeRule } from './enquiry-settings';
import { z } from 'zod';
import type { WorkbookRun } from '@/lib/workbooks/model';

export const statuses = ['New', 'Assigned', 'Scheduled', 'In progress', 'On hold', 'Cancelled', 'Complete'] as const;
export type Status = typeof statuses[number];
export const queueFilters = ['All', 'Completed', 'New', 'Assigned', 'Scheduled', 'In progress', 'Awaiting quote', 'Quoted', 'On hold', 'Cancelled'] as const;
export const queueFilterSchema = z.enum(queueFilters);
export type QueueFilter = typeof queueFilters[number];
export const closed = (status: Status) => status === 'Cancelled' || status === 'Complete';
export const active = (status: Status) => !closed(status) && status !== 'On hold';
export const canRead = (actor: { id: string; manager: boolean }, row: { status: Status; people: string[] }) =>
  actor.manager || ((active(row.status) || row.status === 'Complete') && row.people.includes(actor.id));

export function validPin(value: string) {
  const match = /^(-?\d{1,3}(?:\.\d+)?)\s*,\s*(-?\d{1,3}(?:\.\d+)?)$/.exec(value.trim());
  return !!match && Math.abs(Number(match[1])) <= 90 && Math.abs(Number(match[2])) <= 180;
}

export function siteMapUrl(address = "", pin?: string) {
  if (pin && validPin(pin)) {
    const [lat,lon] = pin.split(',').map(Number);
    return `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=18/${lat}/${lon}`;
  }
  return address.trim() ? 'https://www.openstreetmap.org/search?query=' + encodeURIComponent(address) : '';
}

const text = z.string().trim().min(1).max(250);
export const intakeSchema = z.object({
  channel: text, contact: text, received: z.iso.date(), request: z.string().trim().min(1).max(8000),
  expected: z.union([z.iso.date(), z.literal('')]), referral: text, notes: z.string().trim().max(8000),
  typeName: z.string().trim().max(80).optional(),
  typeRequired: z.array(z.string().max(120)).max(100).optional(),
  mapPin: z.string().trim().max(48).refine(value => !value || validPin(value), 'Use latitude, longitude in decimal degrees.').optional(),
  additionalInformation: z.string().trim().max(8000).optional(),
}).strict();
const templates = z.array(z.string().min(1).max(120)).max(100).refine(ids => new Set(ids).size === ids.length);
const setup = { assignee: z.uuid().nullable(), required: templates };
export const changeSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), customer: z.uuid(), site: z.uuid(), intake: intakeSchema, ...setup }),
  z.object({ action: z.literal('edit'), intake: intakeSchema, ...setup }),
  z.object({ action: z.literal('book'), date: z.iso.date(), start: z.iso.time({ precision: -1 }),
    end: z.iso.time({ precision: -1 }), assignee: z.uuid() }),
  z.object({ action: z.enum(['hold', 'resume', 'cancel', 'start', 'complete']) }),
  z.object({ action: z.literal('open'), template: text }),
  z.object({ action: z.literal('survey'), run: z.uuid(), revision: z.int().positive(),
    submit: z.boolean(), answers: z.record(z.string(), z.array(z.record(z.string(), z.unknown()))) }),
  z.object({ action: z.literal('estimate'), value: estimateSchema }),
  z.object({ action: z.literal('review') }),
  z.object({ action: z.literal('link'), quote: z.uuid() }),
  z.object({ action: z.literal('unlink'), quote: z.uuid() }),
  z.object({ action: z.literal('file'), name: text }),
]);
export type Change = z.infer<typeof changeSchema>;
export type Intake = z.infer<typeof intakeSchema>;
export type SharedIntake = Omit<Intake, 'notes' | 'channel' | 'referral'> & Partial<Pick<Intake, 'notes' | 'channel' | 'referral'>>;
export const quoteSourceSchema = z.object({ id: z.uuid(), token: z.string().length(64), reviewed: z.literal(true) }).strict();
export type QuoteSource = z.infer<typeof quoteSourceSchema>;
export type QuoteLink = {
  quote_reference: string; base_quote_reference: string; status: string | null; commercial_status: 'open' | 'closed';
};
export type QuoteCandidate = QuoteLink & {
  id: string; title: string; description?: string; total: number | null; quote_date: string;
};
export type Card = {
  id: string; reference: string; customer: string; site: string; status: Status;
  received: string; request: string; contact: string; owners: string[];
  linked?: boolean; quote?: QuoteLink;
};
export type Choice = { id: string; name: string };
export type Survey = Choice & { template: string; submitted: boolean; version: number };
export type Enquiry = Card & {
  estimate?: Estimate | null;
  token: string; intake: SharedIntake; customer_id: string; site_id: string; address: string;
  job_id: string | null; people: string[]; required: string[]; linked: boolean;
  starts_at: string | null; ends_at: string | null; completed_at: string | null; completed_by_name: string | null;
  review?: { checks: string[]; reviewed: boolean; reviewer?: { name: string; date: string } };
  files: Choice[]; surveys: Survey[];
};
export type Details = { item: Enquiry; manager: boolean; templates: Choice[]; run?: WorkbookRun; readOnly?: boolean };
export type Directory = {
  types?: TypeRule[];
  employees: Choice[]; customers: Array<Choice & { sites: Choice[]; contact?: string }>; templates: Choice[];
};
export function missingSurveys(required: string[], surveys: Pick<Survey, 'template' | 'submitted'>[]) {
  return required.filter(id => !surveys.some(s => s.template === id && s.submitted));
}
export function allowedChange(manager: boolean, status: Status, action: Change['action']) {
  if (action === 'create') return false;
  if (action === 'link' || action === 'unlink' || action === 'review') return manager && status === 'Complete';
  if (closed(status)) return false;
  if (action === 'resume') return manager && status === 'On hold';
  if (action === 'cancel' || action === 'edit') return manager;
  if (!active(status)) return false;
  if (action === 'start') return status !== 'In progress';
  return manager || ['survey', 'open', 'complete', 'file', 'estimate'].includes(action);
}
