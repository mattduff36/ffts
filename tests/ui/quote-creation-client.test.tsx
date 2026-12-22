/** @vitest-environment happy-dom */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { buildQuoteCreatePayload, buildQuoteUpdatePayload, createQuoteWithAttachments, markQuoteAsSent } from '@/app/(dashboard)/quotes/quote-creation-client';

const mockUpload = vi.hoisted(() => vi.fn());

vi.mock('@/app/(dashboard)/quotes/quote-attachment-client', () => ({
  uploadQuoteAttachment: mockUpload,
}));

describe('createQuoteWithAttachments', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      json: async () => ({ quote: { id: 'quote-1', quote_reference: 'Q-1' } }),
    })));
    mockUpload.mockResolvedValue({});
  });

  it('keeps creation tokens out of edits while preserving selected site and contact snapshots', () => {
    const data = { request_id: 'stable-create-token', attachment_files: [], estimated_duration_hours: 1.5,
      customer_site_id: 'south', attention_name: 'Sam South', attention_email: 'south@ffts.test',
      site_address: 'Saved south entrance' } as never;
    const update = buildQuoteUpdatePayload(data);
    expect(update).toEqual({ customer_site_id: 'south', attention_name: 'Sam South',
      attention_email: 'south@ffts.test', site_address: 'Saved south entrance', estimated_duration_minutes: 90 });
    expect(buildQuoteCreatePayload(data)).toEqual({ ...update, request_id: 'stable-create-token' });
  });

  it('creates the Quote before uploading every selected client attachment', async () => {
    const files = [
      new File(['one'], 'one.pdf', { type: 'application/pdf' }),
      new File(['two'], 'two.pdf', { type: 'application/pdf' }),
    ];
    await createQuoteWithAttachments({
      attachment_files: files,
    } as never);

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(mockUpload).toHaveBeenCalledTimes(2);
    expect(mockUpload).toHaveBeenCalledWith(expect.objectContaining({
      quoteId: 'quote-1',
      isClientVisible: true,
      attachmentPurpose: 'client_pricing',
    }));
  });

  it('posts only the reviewed source binding alongside the ordinary editable draft', async () => {
    const enquiry = { id: 'enquiry', token: 'revision', reviewed: true as const };
    await createQuoteWithAttachments({ request_id: 'stable', scope: 'T1 — Reduce', estimated_duration_hours: '', attachment_files: [] } as never, enquiry);
    const body = JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body));
    expect(body).toEqual({ request_id: 'stable', scope: 'T1 — Reduce', enquiry, estimated_duration_minutes: null });
    expect(mockUpload).not.toHaveBeenCalled();
  });

  it('marks a quote as sent without creating or emailing again', async () => {
    await markQuoteAsSent('quote-1');

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('/api/quotes/quote-1', expect.objectContaining({
      method: 'PATCH',
      body: JSON.stringify({ action: 'mark_as_sent' }),
    }));
    expect(mockUpload).not.toHaveBeenCalled();
  });
});
