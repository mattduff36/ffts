import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuoteBundle } from '@/lib/server/quote-workflow';

vi.mock('server-only', () => ({}));

const boundary = vi.hoisted(() => ({
  rendererLoads: 0,
  templateLoads: 0,
  renderToStream: vi.fn(),
  quotePdf: vi.fn(() => ({ type: 'quote-pdf' })),
  loadTemplateLogoDataUrl: vi.fn(async () => 'data:image/png;base64,logo'),
  createAdminClient: vi.fn(),
  getUsersWithModuleAccess: vi.fn(),
  getHiddenSystemTestAccountIds: vi.fn(),
}));

vi.mock('pg', () => ({
  default: {
    Client: class MockPgClient {},
  },
}));

vi.mock('@/lib/supabase/admin', () => ({
  createAdminClient: boundary.createAdminClient,
}));

vi.mock('@/lib/server/team-permissions', () => ({
  getUsersWithModuleAccess: boundary.getUsersWithModuleAccess,
}));

vi.mock('@/lib/server/system-test-accounts', () => ({
  getHiddenSystemTestAccountIds: boundary.getHiddenSystemTestAccountIds,
}));

vi.mock('@/lib/pdf/template-logo', () => ({
  loadTemplateLogoDataUrl: boundary.loadTemplateLogoDataUrl,
}));

function installPdfModuleMocks() {
  vi.doMock('@react-pdf/renderer', () => {
    boundary.rendererLoads += 1;
    return { renderToStream: boundary.renderToStream };
  });

  vi.doMock('@/lib/pdf/quote-pdf', () => {
    boundary.templateLoads += 1;
    return { QuotePDF: boundary.quotePdf };
  });
}

const originalFetch = global.fetch;
const EXPECTED_FILENAME = 'Q-001 - Acme Ltd - West Woodland - Concrete repairs.pdf';
const EXPECTED_CONTENT = Buffer.from('pdf').toString('base64');

function pdfStream() {
  return (async function* streamPdf() {
    yield Buffer.from('pdf');
  })();
}

function buildQuoteBundle(): QuoteBundle {
  const quote: QuoteBundle['quote'] & { customer_site: { site_name: string } } = {
    id: 'quote-1',
    started_at: null,
    completed_at: null,
    no_charge_reason: null,
    quote_reference: 'Q-001',
    base_quote_reference: 'Q-001',
    customer_id: 'customer-1',
    customer_site_id: 'site-1',
    requester_id: null,
    requester_initials: null,
    quote_date: '2026-05-26',
    attention_name: 'Alex Customer',
    attention_email: 'alex@example.com',
    salutation: 'Dear Alex,',
    project_description: 'Repair works',
    subject_line: 'Concrete repairs',
    scope: 'Repair the concrete.',
    site_address: '1 Road Lane',
    customer_site: { site_name: 'West Woodland' },
    manager_email: 'stored-manager@example.test',
    pricing_mode: 'itemized',
    subtotal: 120,
    total: 120,
    status: 'draft',
    accepted: false,
    po_number: null,
    started: false,
    invoice_number: null,
    invoice_notes: null,
    validity_days: 30,
    signoff_name: 'Example Manager',
    signoff_title: 'Contracts Manager',
    version_label: 'Original',
    revision_type: 'original',
    revision_number: 0,
    custom_footer_text: null,
    created_at: '2026-05-26T08:00:00.000Z',
    updated_at: '2026-05-26T08:00:00.000Z',
    created_by: null,
    updated_by: null,
    sent_at: null,
    accepted_at: null,
    invoiced_at: null,
    quote_thread_id: 'quote-1',
    parent_quote_id: null,
    version_notes: null,
    is_latest_version: true,
    duplicate_source_quote_id: null,
    manager_name: 'Example Manager',
    approver_profile_id: null,
    approved_by: null,
    approved_at: null,
    returned_at: null,
    return_comments: null,
    customer_sent_at: null,
    customer_sent_by: null,
    po_received_at: null,
    po_value: null,
    start_date: null,
    start_alert_days: null,
    start_alert_sent_at: null,
    completion_status: 'not_completed',
    completion_comments: null,
    commercial_status: 'open',
    closed_at: null,
    rams_requested_at: null,
    last_invoice_at: null,
    estimated_duration_days: null,
    estimated_duration_minutes: null,
    required_staff_count: null,
    sage_posted_at: null,
    sage_posted_by: null,
    customer: {
      id: 'customer-1',
      company_name: 'Acme Ltd',
      short_name: 'Acme',
      contact_name: 'Alex Customer',
      contact_email: 'alex@example.com',
    },
  };
  return {
    quote,
    lineItems: [
      {
        id: 'line-1',
        quote_id: quote.id,
        description: 'Concrete',
        quantity: 2,
        unit: 'm2',
        unit_rate: 60,
        line_total: 120,
        sort_order: 0,
        created_at: '2026-05-26T08:00:00.000Z',
        updated_at: '2026-05-26T08:00:00.000Z',
      },
    ],
    attachments: [],
    ramsDocuments: [],
    invoices: [],
    invoiceRequests: [],
    versions: [],
    timeline: [],
    selectedSecondaryContacts: [],
    invoiceSummary: {
      invoicedTotal: 0,
      pendingRequestedTotal: 0,
      remainingBalance: 0,
      availableToRequest: 0,
      lastInvoiceAt: null,
      status: 'not_invoiced',
    },
  };
}

async function loadWorkflow() {
  return import('@/lib/server/quote-workflow');
}

beforeEach(() => {
  boundary.rendererLoads = 0;
  boundary.templateLoads = 0;
  boundary.renderToStream.mockReset();
  boundary.renderToStream.mockImplementation(async () => pdfStream());
  boundary.quotePdf.mockReset();
  boundary.quotePdf.mockReturnValue({ type: 'quote-pdf' });
  boundary.loadTemplateLogoDataUrl.mockReset();
  boundary.loadTemplateLogoDataUrl.mockResolvedValue('data:image/png;base64,logo');
  boundary.createAdminClient.mockReset();
  boundary.getUsersWithModuleAccess.mockReset();
  boundary.getHiddenSystemTestAccountIds.mockReset();
  global.fetch = vi.fn(async () => {
    throw new Error('unexpected network call from lazy PDF test');
  }) as typeof fetch;
  vi.resetModules();
  installPdfModuleMocks();
});

afterEach(() => {
  global.fetch = originalFetch;
  vi.resetModules();
});

describe('lazy quote PDF imports', () => {
  it('passes only approved enquiry work descriptions to customer PDF generation', async () => {
    const { draftDefaults } = await import('@/lib/server/enquiry-quote-defaults');
    const { joeTemplate } = await import('@/lib/workbooks/template');
    const { renderQuotePdfAttachment } = await loadWorkflow();
    const draft = draftDefaults('Private request not used', [{
      template: joeTemplate, answers: {
        'work-items': [{ 'item-description': 'T1', 'item-details': 'Reduce crown', 'item-resource': 'Private lift',
          'item-photos': ['Private photo'], 'item-cost': 'Private cost' }],
        'site-assessment': [{ method: 'Private method' }],
      },
    } as import('@/lib/workbooks/model').WorkbookRun]);
    const bundle = buildQuoteBundle();
    Object.assign(bundle.quote, { subject_line: draft.title, project_description: draft.summary, scope: draft.scope,
      notes: 'Private discussion', additionalInformation: 'Private gate code', estimates: draft.estimates });
    bundle.lineItems[0].description = draft.descriptions[0];
    await renderQuotePdfAttachment(bundle);
    expect(boundary.quotePdf).toHaveBeenCalledWith(expect.objectContaining({
      projectDescription: 'T1 — Reduce crown', lineItems: [expect.objectContaining({ description: 'T1 — Reduce crown' })],
    }));
    expect(JSON.stringify(boundary.quotePdf.mock.calls)).not.toContain('Private');
  });

  it('loads non-PDF helpers without initialising the renderer or template', async () => {
    const workflow = await loadWorkflow();

    expect(workflow.getInitialsFromName('Alex Customer')).toBe('AC');
    expect(workflow.quoteCustomerEmailTimelineDescription({
      suppressed: false,
      emailedDescription: 'Quote emailed.',
    })).toBe('Quote emailed.');
    expect(workflow.calculateQuoteTotals([{ quantity: 2, unit_rate: 60 }])).toEqual({
      subtotal: 120,
      total: 120,
    });
    expect(boundary.rendererLoads).toBe(0);
    expect(boundary.templateLoads).toBe(0);
    expect(boundary.quotePdf).not.toHaveBeenCalled();
    expect(boundary.renderToStream).not.toHaveBeenCalled();
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('initialises both PDF modules on render and returns the same filename and base64 twice', async () => {
    const { renderQuotePdfAttachment } = await loadWorkflow();
    const bundle = buildQuoteBundle();

    expect(boundary.rendererLoads).toBe(0);
    expect(boundary.templateLoads).toBe(0);

    const first = await renderQuotePdfAttachment(bundle, 'sender@example.test');
    const second = await renderQuotePdfAttachment(bundle, 'sender@example.test');

    expect(boundary.rendererLoads).toBe(1);
    expect(boundary.templateLoads).toBe(1);
    expect(first).toEqual({ filename: EXPECTED_FILENAME, content: EXPECTED_CONTENT });
    expect(second).toEqual({ filename: EXPECTED_FILENAME, content: EXPECTED_CONTENT });
    expect(boundary.quotePdf).toHaveBeenCalledTimes(2);
    expect(boundary.renderToStream).toHaveBeenCalledTimes(2);
    expect(boundary.quotePdf).toHaveBeenCalledWith(expect.objectContaining({
      quoteReference: 'Q-001',
      baseQuoteReference: 'Q-001',
      managerEmail: 'sender@example.test',
      logoSrc: 'data:image/png;base64,logo',
      pricingMode: 'itemized',
      total: 120,
      versionLabel: 'Original',
      lineItems: [{
        description: 'Concrete',
        quantity: 2,
        unit: 'm2',
        unit_rate: 60,
        line_total: 120,
      }],
    }));
    expect(boundary.renderToStream).toHaveBeenCalledWith({ type: 'quote-pdf' });
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('preserves an import failure and does not reuse it after the module can load', async () => {
    const importError = new Error('quote renderer import failed');
    const { renderQuotePdfAttachment } = await loadWorkflow();
    vi.doMock('@react-pdf/renderer', () => {
      boundary.rendererLoads += 1;
      throw importError;
    });

    // Vitest wraps a failing module factory; the import promise itself rejects.
    await expect(renderQuotePdfAttachment(buildQuoteBundle())).rejects.toMatchObject({ cause: importError });
    expect(boundary.renderToStream).not.toHaveBeenCalled();

    // Replace only the failed module; keep the same workflow function instance.
    vi.doMock('@react-pdf/renderer', () => {
      boundary.rendererLoads += 1;
      return { renderToStream: boundary.renderToStream };
    });
    const attachment = await renderQuotePdfAttachment(buildQuoteBundle(), 'sender@example.test');

    expect(attachment).toEqual({ filename: EXPECTED_FILENAME, content: EXPECTED_CONTENT });
    expect(boundary.rendererLoads).toBe(2);
    expect(boundary.templateLoads).toBe(1);
  });

  it('preserves a render failure and does not reuse it on the next call', async () => {
    const renderError = new Error('quote pdf render failed');
    const { renderQuotePdfAttachment } = await loadWorkflow();
    boundary.renderToStream.mockRejectedValueOnce(renderError);

    await expect(renderQuotePdfAttachment(buildQuoteBundle())).rejects.toBe(renderError);

    const attachment = await renderQuotePdfAttachment(buildQuoteBundle(), 'sender@example.test');

    expect(attachment).toEqual({ filename: EXPECTED_FILENAME, content: EXPECTED_CONTENT });
    expect(boundary.renderToStream).toHaveBeenCalledTimes(2);
    expect(boundary.rendererLoads).toBe(1);
    expect(boundary.templateLoads).toBe(1);
  });
});
