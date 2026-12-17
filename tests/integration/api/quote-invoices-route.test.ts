import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

const {
  mockCreateClient,
  mockCreateAdminClient,
  mockAppendQuoteTimelineEvent,
  mockCreateQuoteNotification,
  mockFetchQuoteBundle,
  mockGetQuoteInvoiceNotificationRecipientIds,
  mockCanManageQuoteSage,
  mockRenderConfiguredQuoteEmailTemplate,
} = vi.hoisted(() => ({
  mockCreateClient: vi.fn(),
  mockCreateAdminClient: vi.fn(),
  mockAppendQuoteTimelineEvent: vi.fn(),
  mockCreateQuoteNotification: vi.fn(),
  mockFetchQuoteBundle: vi.fn(),
  mockGetQuoteInvoiceNotificationRecipientIds: vi.fn(),
  mockCanManageQuoteSage: vi.fn(),
  mockRenderConfiguredQuoteEmailTemplate: vi.fn(),
}));

const { financeQuery } = vi.hoisted(() => ({ financeQuery: vi.fn() }));
vi.mock('@/lib/server/job-finance-db', () => ({
  withFinanceDb: (work: (db: { query: typeof financeQuery }) => unknown) => work({ query: financeQuery }),
}));

vi.mock('@/lib/supabase/server', () => ({
  createClient: mockCreateClient,
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: mockCreateAdminClient,
}));

vi.mock('@/lib/server/sensitive-module-access', () => ({
  requireSensitiveModuleAccess: vi.fn().mockResolvedValue(null),
}));

vi.mock('@/lib/server/quote-sage-access', () => ({
  canManageQuoteSage: mockCanManageQuoteSage,
}));

vi.mock('@/lib/server/quote-workflow', () => ({
  appendQuoteTimelineEvent: mockAppendQuoteTimelineEvent,
  createQuoteNotification: mockCreateQuoteNotification,
  fetchQuoteBundle: mockFetchQuoteBundle,
  getQuoteInvoiceNotificationRecipientIds: mockGetQuoteInvoiceNotificationRecipientIds,
}));

vi.mock('@/lib/server/quote-email-templates', () => ({
  renderConfiguredQuoteEmailTemplate: mockRenderConfiguredQuoteEmailTemplate,
}));

describe('POST /api/quotes/[id]/invoices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAppendQuoteTimelineEvent.mockResolvedValue(undefined);
    mockCreateAdminClient.mockReturnValue({});
    mockGetQuoteInvoiceNotificationRecipientIds.mockResolvedValue([]);
    mockCanManageQuoteSage.mockResolvedValue(true);
    mockRenderConfiguredQuoteEmailTemplate.mockResolvedValue({
      subject: 'Invoice details added: Q-001',
      bodyText: 'Invoice details have been added.',
      bodyHtml: 'Invoice details have been added.',
    });
    mockCreateClient.mockResolvedValue({
      auth: {
        getUser: vi.fn().mockResolvedValue({
          data: { user: { id: 'user-1' } },
          error: null,
        }),
      },
    });
  });

  it('returns field errors when invoice fields are missing', async () => {
    const { POST } = await import('@/app/api/quotes/[id]/invoices/route');

    const request = new NextRequest('http://localhost/api/quotes/quote-1/invoices', {
      method: 'POST',
      body: JSON.stringify({
        invoice_number: '',
        invoice_date: '',
        amount: 0,
      }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await POST(request, { params: Promise.resolve({ id: 'quote-1' }) });
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toBe('Please correct the highlighted fields and try again.');
    expect(payload.field_errors).toEqual({
      invoice_number: 'Enter an invoice number.',
      amount: 'Enter an invoice amount greater than 0.',
    });
    expect(mockFetchQuoteBundle).not.toHaveBeenCalled();
  });

  it('rejects invoice amounts above the remaining balance', async () => {
    const { POST } = await import('@/app/api/quotes/[id]/invoices/route');

    mockFetchQuoteBundle.mockResolvedValue({
      quote: {
        id: 'quote-1',
        status: 'po_received',
        is_latest_version: true,
      },
      lineItems: [],
      attachments: [],
      invoices: [],
      versions: [],
      timeline: [],
      invoiceSummary: {
        invoicedTotal: 0,
        remainingBalance: 100,
        lastInvoiceAt: null,
        status: 'not_invoiced',
      },
    });

    const request = new NextRequest('http://localhost/api/quotes/quote-1/invoices', {
      method: 'POST',
      body: JSON.stringify({
        invoice_number: 'INV-001',
        invoice_date: '2026-03-24',
        amount: 150,
      }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await POST(request, { params: Promise.resolve({ id: 'quote-1' }) });
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toBe('Invoice amount cannot be more than the remaining balance. Create a new version first if the amount has increased.');
    expect(payload.field_errors).toEqual({
      amount: 'This quote has £100.00 remaining.',
    });
  });

  it('rejects invoices against historical versions', async () => {
    const { POST } = await import('@/app/api/quotes/[id]/invoices/route');

    mockFetchQuoteBundle.mockResolvedValue({
      quote: {
        id: 'quote-1',
        status: 'completed_full',
        is_latest_version: false,
      },
      lineItems: [],
      attachments: [],
      invoices: [],
      versions: [],
      timeline: [],
      invoiceSummary: {
        invoicedTotal: 0,
        remainingBalance: 100,
        lastInvoiceAt: null,
        status: 'not_invoiced',
      },
    });

    const request = new NextRequest('http://localhost/api/quotes/quote-1/invoices', {
      method: 'POST',
      body: JSON.stringify({
        invoice_number: 'INV-002',
        invoice_date: '2026-03-24',
        amount: 50,
      }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await POST(request, { params: Promise.resolve({ id: 'quote-1' }) });
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toBe('Only the latest quote version can be invoiced.');
  });

  it('requires confirmation before fulfilling a manager invoice request', async () => {
    const { POST } = await import('@/app/api/quotes/[id]/invoices/route');

    mockFetchQuoteBundle.mockResolvedValue({
      quote: {
        id: 'quote-1',
        status: 'completed_full',
        is_latest_version: true,
      },
      lineItems: [],
      attachments: [],
      invoices: [],
      invoiceRequests: [{
        id: 'request-1',
        requested_amount: 50,
        requested_invoice_date: '2026-03-24',
        requested_invoice_scope: 'partial',
        status: 'pending',
      }],
      versions: [],
      timeline: [],
      invoiceSummary: {
        invoicedTotal: 0,
        pendingRequestedTotal: 50,
        remainingBalance: 100,
        availableToRequest: 50,
        lastInvoiceAt: null,
        status: 'ready_to_invoice',
      },
    });

    const request = new NextRequest('http://localhost/api/quotes/quote-1/invoices', {
      method: 'POST',
      body: JSON.stringify({
        invoice_request_id: 'request-1',
        invoice_number: 'INV-003',
        invoice_date: '2026-03-24',
        amount: 50,
        invoice_scope: 'partial',
      }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await POST(request, { params: Promise.resolve({ id: 'quote-1' }) });
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.field_errors).toEqual({
      confirm_matches_request: 'Confirm the invoice details match the manager request.',
    });
  });

  it('records actual invoices without overwriting the operational quote status', async () => {
    const { POST } = await import('@/app/api/quotes/[id]/invoices/route');
    // Exercise the real finance persistence logic against a synthetic transaction.
    financeQuery.mockImplementation(async (sql: string) => {
      if (sql.startsWith('SELECT coalesce(quote_thread_id')) return { rows: [{ quote_thread_id: 'thread-1' }] };
      if (sql.includes('FOR UPDATE')) return { rows: [{ id: 'quote-1' }] };
      if (sql.startsWith('SELECT total,is_latest_version')) return { rows: [{ total: 100, is_latest_version: true }] };
      if (sql.includes('sum(i.amount)')) return { rows: [{ total: 0 }] };
      if (sql.includes('lower(trim(i.invoice_number))')) return { rows: [] };
      if (sql.startsWith('INSERT INTO public.quote_invoices')) return { rows: [{
        id: 'invoice-1', invoice_number: 'INV-004', invoice_date: '2026-03-24',
        amount: 50, invoice_scope: 'partial', comments: null, created_at: '2026-03-24T09:00:00.000Z',
      }] };
      if (sql.startsWith('UPDATE public.quotes SET')) return { rows: [] };
      throw new Error('Unexpected invoice SQL: ' + sql);
    });

    mockFetchQuoteBundle
      .mockResolvedValueOnce({
        quote: {
          id: 'quote-1',
          quote_thread_id: 'thread-1',
          quote_reference: '40000-GH',
          status: 'completed_full',
          is_latest_version: true,
          invoiced_at: null,
        },
        lineItems: [],
        attachments: [],
        invoices: [],
        invoiceRequests: [],
        versions: [],
        timeline: [],
        invoiceSummary: {
          invoicedTotal: 0,
          pendingRequestedTotal: 0,
          remainingBalance: 100,
          availableToRequest: 100,
          lastInvoiceAt: null,
          status: 'not_invoiced',
        },
      })
      .mockResolvedValueOnce({
        quote: {
          id: 'quote-1',
          quote_thread_id: 'thread-1',
          quote_reference: '40000-GH',
          status: 'completed_full',
          is_latest_version: true,
          requester_id: 'manager-1',
        },
        lineItems: [],
        attachments: [],
        invoices: [],
        invoiceRequests: [],
        versions: [],
        timeline: [],
        invoiceSummary: {
          invoicedTotal: 50,
          pendingRequestedTotal: 0,
          remainingBalance: 50,
          availableToRequest: 50,
          lastInvoiceAt: '2026-03-24',
          status: 'partially_invoiced',
        },
      });

    const request = new NextRequest('http://localhost/api/quotes/quote-1/invoices', {
      method: 'POST',
      body: JSON.stringify({
        invoice_number: 'INV-004',
        invoice_date: '2026-03-24',
        amount: 50,
        invoice_scope: 'partial',
      }),
      headers: { 'Content-Type': 'application/json' },
    });

    const response = await POST(request, { params: Promise.resolve({ id: 'quote-1' }) });

    expect(response.status).toBe(201);
    const updates = financeQuery.mock.calls.filter(([sql]) => sql.startsWith('UPDATE public.quotes SET'));
    expect(updates).toHaveLength(1);
    expect(updates[0][0]).not.toMatch(/\bstatus\s*=/i);
    expect(updates[0][1]).toEqual(['quote-1', 'INV-004', null, '2026-03-24', false, 'user-1']);
    expect(mockAppendQuoteTimelineEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      fromStatus: 'completed_full',
      toStatus: 'completed_full',
    }));
    expect(mockRenderConfiguredQuoteEmailTemplate).toHaveBeenCalledWith(expect.anything(), 'invoice_added', expect.objectContaining({
      quote_reference: '40000-GH',
      invoice_number: 'INV-004',
      invoice_amount: '£50.00',
    }));
    expect(mockCreateQuoteNotification).toHaveBeenCalledWith(expect.objectContaining({
      recipientIds: ['manager-1'],
      subject: 'Invoice details added: Q-001',
      body: 'Invoice details have been added.',
      sendEmail: true,
    }));
  });
});
