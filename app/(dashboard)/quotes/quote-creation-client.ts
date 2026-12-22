import { uploadQuoteAttachment } from './quote-attachment-client';
import { notifySchedulingPanelLocked } from '@/lib/client/scheduling-panel-events';
import type { QuoteImmediateWorkflowAction } from './quote-quick-actions';
import type { Quote, QuoteFormData } from './types';
import type { QuoteSource } from '@/lib/enquiries';
import { toast } from 'sonner';

export async function runQuoteWorkflowAction(
  quoteId: string,
  action: QuoteImmediateWorkflowAction | 'toggle_closed',
  extra: Record<string, unknown> = {},
): Promise<Quote> {
  const response = await fetch(`/api/quotes/${quoteId}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, ...extra }),
  });
  const payload = await response.json();
  if (!response.ok) {
    notifySchedulingPanelLocked(`/api/quotes/${quoteId}`, response.status);
    throw new Error(payload.error || 'Failed to update quote');
  }
  return payload.quote;
}

export async function markQuoteAsSent(quoteId: string): Promise<Quote> {
  return runQuoteWorkflowAction(quoteId, 'mark_as_sent');
}

export function buildQuoteUpdatePayload(data: QuoteFormData) {
  const { attachment_files: _attachmentFiles, request_id: _requestId, estimated_duration_hours, ...payload } = data;
  return {
    ...payload,
    ...(estimated_duration_hours !== undefined ? { estimated_duration_minutes: estimated_duration_hours === '' ? null : Math.round(Number(estimated_duration_hours) * 60) } : {}),
  };
}

export function buildQuoteCreatePayload(data: QuoteFormData) {
  return {
    ...buildQuoteUpdatePayload(data),
    request_id: data.request_id || crypto.randomUUID(),
  };
}

export async function uploadClientQuoteAttachments(quoteId: string, files?: File[]) {
  if (!files?.length) return;
  await Promise.all(files.map((file) => uploadQuoteAttachment({
    quoteId,
    file,
    isClientVisible: true,
    attachmentPurpose: 'client_pricing',
  })));
}

export async function createQuoteWithAttachments(
  data: QuoteFormData, enquiry?: QuoteSource
): Promise<Quote> {
  const response = await fetch('/api/quotes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...buildQuoteCreatePayload(data), ...(enquiry ? { enquiry } : {}) }),
  });
  const payload = await response.json();
  if (!response.ok) throw Object.assign(new Error(payload.error || 'Failed to create quote'), { fieldErrors: payload.field_errors });
  try {
    await uploadClientQuoteAttachments(payload.quote.id, data.attachment_files);
  } catch (error) {
    if (!enquiry) throw error;
    toast.error(`${payload.quote.quote_reference} was saved and linked. Open the quote to check and retry missing attachments.`);
  }
  return payload.quote;
}
