export const readyToInvoice = 'Job complete - ready to invoice';
export const incompleteJob = 'Job incomplete';
export const jobResults = [
  readyToInvoice,
  'Job complete - further work required',
  'Partially complete',
  incompleteJob,
] as const;

export type JobResult = (typeof jobResults)[number];

export function isJobResult(value: unknown): value is JobResult {
  return jobResults.some((result) => result === value);
}
