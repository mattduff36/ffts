import type { SafetyCheck } from './safety';
import type { WorkbookTemplate } from './template';

export type Stage = 'survey' | 'assessment' | 'job-sheet' | 'complete' | 'stopped';
export interface WorkbookRun {
  id: string;
  title: string;
  site: string;
  customer: string;
  customerId: string;
  siteId: string;
  contact: string;
  address: string;
  stage: Stage;
  template: WorkbookTemplate;
  answers: Record<string, Record<string, unknown>[]>;
  visitDate: string;
  outcome: string;
  quoteMapped?: boolean;
  quoteState?: {
    status: string;
    is_latest_version: boolean;
    commercial_status: string;
    requester_id: string | null;
  };
  ramsDocs?: { id: string; title: string }[];
  safetyChecks?: SafetyCheck[];
  reviewRequired?: boolean;
  review?: { by: string; at: string };
  priorRunId?: string;
  quoteId: string;
  quoteRef: string;
  visitId: string;
  assignedTo: string;
  /** Current booked operatives, loaded by the server; never accepted from a patch. */
  visitCrew?: { id: string; name: string }[];
  /** Assignment IDs covered by the last signed daily assessment. */
  assessmentCrew?: string[];
  revision: number;
  createdAt: string;
  updatedAt: string;
}
export interface PilotEvent {
  id: string;
  runId: string;
  key: string;
  title: string;
  recipient: string;
  due: string;
  status: 'open' | 'resolved';
}
export interface SiteChoice {
  id: string;
  customer_id: string;
  site_name: string;
  customer: string;
  contact: string;
  address: string;
}
export interface VisitChoice {
  id: string;
  reference: string;
  date: string;
  quote_id: string;
  customer_id: string;
  site_id: string;
  status: string;
}
