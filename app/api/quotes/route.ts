import { normalizeEstimatedDuration, estimatedDurationErrors } from '@/lib/quotes/estimated-duration';
import { NextRequest, NextResponse } from 'next/server';
import { z } from 'zod';
import { quoteSourceSchema } from '@/lib/enquiries';
import { enquiryActor } from '@/lib/server/enquiries-access';
import { createEnquiryQuote } from '@/lib/server/enquiry-quote-create';
import { localMutation, managerOnly, PilotError, pilotFailure } from '@/lib/server/workbooks-access';
import { withFinanceDb, type FinanceDb } from '@/lib/server/job-finance-db';
import { VIEW_AS_ROLE_COOKIE_NAME, VIEW_AS_TEAM_COOKIE_NAME } from '@/lib/utils/view-as-cookie';
import { createClient } from '@/lib/supabase/server';
import { createAdminClient } from '@/lib/supabase/admin';
import { ACCEPTED_QUOTE_STATUSES, ACTIVE_QUOTE_STATUS_ORDER, type QuoteStatus } from '@/app/(dashboard)/quotes/types';
import type { Database } from '@/types/database';
import {
  appendQuoteTimelineEvent,
  calculateQuoteTotals,
  fetchQuoteBundle,
  generateQuoteReferenceForManager,
  getInitialsFromName,
  getInvoiceSummary,
  getQuoteManagerOption,
  loadQuoteModuleSettings,
} from '@/lib/server/quote-workflow';
import {
  normalizeSecondaryContactIds,
  replaceQuoteCustomerContactRecipients,
  validateSecondaryContactIdsForCustomer,
} from '@/lib/server/quote-recipient-contacts';
import { normalizeAddressSnapshot, resolveCustomerSiteSelection } from '@/lib/server/customer-sites';
import { requireSensitiveModuleAccess } from '@/lib/server/sensitive-module-access';
import {
  claimQuoteCreate,
  completeQuoteCreateRequest,
  isQuoteCreateRequestReuseError,
  quoteCreateInputHash,
} from '@/lib/server/quote-create-idempotency';
import { normalizeRequiredStaffCount } from '@/lib/utils/scheduling-staffing';

type QuoteFieldErrors = Record<string, string>;
type QuoteSageStatus = 'not_on_sage' | 'on_sage';

function getQuoteSageStatus(quote: { sage_posted_at?: string | null }): QuoteSageStatus {
  return quote.sage_posted_at ? 'on_sage' : 'not_on_sage';
}

function normalizeOptionalString(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }

  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

function normalizeOptionalInteger(value: unknown): number | null {
  if (value === '' || value === null || typeof value === 'undefined') {
    return null;
  }

  const parsed = typeof value === 'number' ? value : Number.parseInt(String(value), 10);
  return Number.isInteger(parsed) ? parsed : Number.NaN;
}

function isMeaningfulLineItem(item: { description?: string; unit?: string; quantity?: number; unit_rate?: number }) {
  return Boolean(
    item.description?.trim()
    || item.unit?.trim()
    || Number(item.unit_rate || 0) !== 0
    || Number(item.quantity || 1) !== 1
  );
}

function getQuoteListCustomerSelect(includeCustomerContacts: boolean) {
  const baseFields = `
    id,
    company_name,
    short_name,
    contact_name,
    contact_email,
    address_line_1,
    address_line_2,
    city,
    county,
    postcode,
    default_validity_days
  `;

  return includeCustomerContacts
    ? `${baseFields}, secondary_contacts:customer_contacts(*)`
    : baseFields;
}

export async function GET(request: NextRequest) {
  try {
    const supabase = await createClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'You must be signed in to use quotes.' }, { status: 401 });
    }

    const sensitiveAccessResponse = await requireSensitiveModuleAccess('quotes');
    if (sensitiveAccessResponse) return sensitiveAccessResponse;

    const { searchParams } = new URL(request.url);
    const customerId = searchParams.get('customer_id');
    const includeVersions = searchParams.get('include_versions') === 'true';
    const includeCustomerContacts = searchParams.get('include_customer_contacts') === 'true';
    const limit = Math.min(Math.max(Number.parseInt(searchParams.get('limit') || '100', 10) || 100, 1), 250);
    const offset = Math.max(Number.parseInt(searchParams.get('offset') || '0', 10) || 0, 0);
    const customerSelect = getQuoteListCustomerSelect(includeCustomerContacts);

    let query = supabase
      .from('quotes')
      .select(`
        *,
        customer_site:customer_sites!quotes_customer_site_id_fkey(site_name),
        customer:customers(${customerSelect})
      `)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(offset, offset + limit - 1);

    if (customerId) {
      query = query.eq('customer_id', customerId);
    }

    if (!includeVersions) {
      query = query.eq('is_latest_version', true);
    }

    const includeSummary = searchParams.get('include_summary') !== 'false';
    const listRequest = query;
    let data: Awaited<typeof listRequest>['data'] = null;
    let summaryRows: Array<{ status: string | null; total: number | null }> | null = null;

    if (includeSummary) {
      let summaryQuery = supabase
        .from('quotes')
        .select('status, total');

      if (customerId) {
        summaryQuery = summaryQuery.eq('customer_id', customerId);
      }

      if (!includeVersions) {
        summaryQuery = summaryQuery.eq('is_latest_version', true);
      }

      const [listResult, summaryResult] = await Promise.all([
        listRequest,
        summaryQuery,
      ]);
      if (listResult.error) throw listResult.error;
      if (summaryResult.error) throw summaryResult.error;
      data = listResult.data;
      summaryRows = summaryResult.data;
    } else {
      const listResult = await listRequest;
      if (listResult.error) throw listResult.error;
      data = listResult.data;
    }

    const quotes = data || [];
    const threadIds = quotes.map(quote => quote.quote_thread_id).filter(Boolean);
    let previousVersionsByThreadId = new Map<string, typeof quotes>();
    let previousVersions: typeof quotes = [];

    if (!includeVersions && threadIds.length > 0) {
      const { data: olderVersions, error: olderVersionsError } = await supabase
        .from('quotes')
        .select(`
          *,
          customer_site:customer_sites!quotes_customer_site_id_fkey(site_name),
        customer:customers(${customerSelect})
        `)
        .in('quote_thread_id', threadIds)
        .eq('is_latest_version', false)
        .order('created_at', { ascending: false });

      if (olderVersionsError) {
        throw olderVersionsError;
      }

      previousVersions = olderVersions || [];
      previousVersionsByThreadId = previousVersions.reduce((acc, version) => {
        const existing = acc.get(version.quote_thread_id) || [];
        existing.push(version);
        acc.set(version.quote_thread_id, existing);
        return acc;
      }, new Map<string, typeof quotes>());
    }

    const summaries = new Map<string, ReturnType<typeof getInvoiceSummary>>();
    const allVisibleQuotes = [...quotes, ...previousVersions];
    const summaryQuoteIds = allVisibleQuotes.map(quote => quote.id);
    if (summaryQuoteIds.length > 0) {
      const [
        { data: invoices, error: invoiceError },
        { data: invoiceRequests, error: invoiceRequestError },
      ] = await Promise.all([
        supabase
          .from('quote_invoices')
          .select('quote_id, amount, invoice_date')
          .in('quote_id', summaryQuoteIds),
        supabase
          .from('quote_invoice_requests')
          .select('quote_id, requested_amount, status')
          .in('quote_id', summaryQuoteIds),
      ]);

      if (invoiceError) {
        throw invoiceError;
      }
      if (invoiceRequestError) {
        throw invoiceRequestError;
      }

      const invoicesByQuoteId = new Map<string, Array<{ quote_id: string; amount: number; invoice_date: string | null }>>();
      (invoices || []).forEach((invoice) => {
        if (!invoicesByQuoteId.has(invoice.quote_id)) {
          invoicesByQuoteId.set(invoice.quote_id, []);
        }
        invoicesByQuoteId.get(invoice.quote_id)!.push(invoice);
      });

      const invoiceRequestsByQuoteId = new Map<string, Array<{ quote_id: string; requested_amount: number; status: string | null }>>();
      (invoiceRequests || []).forEach((request) => {
        if (!invoiceRequestsByQuoteId.has(request.quote_id)) {
          invoiceRequestsByQuoteId.set(request.quote_id, []);
        }
        invoiceRequestsByQuoteId.get(request.quote_id)!.push(request);
      });

      for (const quote of allVisibleQuotes) {
        summaries.set(
          quote.id,
          getInvoiceSummary({
            total: Number(quote.total || 0),
            noChargeReason: quote.no_charge_reason,
            invoices: quote.is_latest_version ? allVisibleQuotes.filter(version => version.quote_thread_id === quote.quote_thread_id).flatMap(version => invoicesByQuoteId.get(version.id) || []) : invoicesByQuoteId.get(quote.id) || [],
            invoiceRequests: quote.is_latest_version ? allVisibleQuotes.filter(version => version.quote_thread_id === quote.quote_thread_id).flatMap(version => invoiceRequestsByQuoteId.get(version.id) || []) : invoiceRequestsByQuoteId.get(quote.id) || [],
          })
        );
      }
    }

    const statusCounts = ACTIVE_QUOTE_STATUS_ORDER.reduce<Record<string, number>>(
      (acc, status) => ({ ...acc, [status]: 0 }),
      { all: 0 }
    );
    let acceptedQuotes = 0;
    let acceptedValue = 0;

    (summaryRows || []).forEach((quote) => {
      const status = quote.status ?? 'draft';
      statusCounts.all += 1;
      if (status in statusCounts) {
        statusCounts[status] = (statusCounts[status] || 0) + 1;
      }

      if (ACCEPTED_QUOTE_STATUSES.has(status as QuoteStatus)) {
        acceptedQuotes += 1;
        acceptedValue += Number(quote.total || 0);
      }
    });

    return NextResponse.json({
      quotes: quotes.map(quote => ({
        ...quote,
        invoice_summary: summaries.get(quote.id) || getInvoiceSummary({ total: Number(quote.total || 0), invoices: [] }),
        sage_status: getQuoteSageStatus(quote),
        previous_versions: (previousVersionsByThreadId.get(quote.quote_thread_id) || []).map(version => ({
          ...version,
          invoice_summary: summaries.get(version.id) || getInvoiceSummary({ total: Number(version.total || 0), invoices: [] }),
          sage_status: getQuoteSageStatus(version),
        })),
      })),
      summary: includeSummary
        ? {
          total_quotes: statusCounts.all,
          status_counts: statusCounts,
          accepted_quotes: acceptedQuotes,
          accepted_value: acceptedValue,
        }
        : null,
      pagination: {
        offset,
        limit,
        has_more: quotes.length === limit,
      },
    });
  } catch (error) {
    console.error('Error fetching quotes:', error);
    return NextResponse.json({ error: 'Unable to load quotes right now.' }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  let handover = false;
  try {
    const supabase = await createClient();
    const admin = createAdminClient();
    const {
      data: { user },
      error: authError,
    } = await supabase.auth.getUser();

    if (authError || !user) {
      return NextResponse.json({ error: 'You must be signed in to use quotes.' }, { status: 401 });
    }

    const sensitiveAccessResponse = await requireSensitiveModuleAccess('quotes');
    if (sensitiveAccessResponse) return sensitiveAccessResponse;

    const body = await request.json();
    const {
      manager_profile_id,
      approver_profile_id,
      line_items,
      secondary_contact_ids,
      request_id: rawRequestId,
      enquiry,
      ...quoteData
    } = body as {
      manager_profile_id?: string;
      approver_profile_id?: string;
      requester_initials?: string;
      manager_name?: string;
      manager_email?: string;
      signoff_name?: string;
      signoff_title?: string;
      line_items?: Array<{ description?: string; quantity: number; unit?: string; unit_rate: number; sort_order?: number }>;
      secondary_contact_ids?: unknown;
      request_id?: string;
      [key: string]: unknown;
    };
    const requestId = typeof rawRequestId === 'string' && rawRequestId.trim() ? rawRequestId.trim() : '';
    const creatorId = user.id;
    handover = enquiry !== undefined;
    const actor = handover ? await enquiryActor() : null;
    const source = quoteSourceSchema.safeParse(enquiry);
    if (actor) {
      localMutation(request);
      managerOnly(actor);
      if (actor.id !== user.id) throw new PilotError('Forbidden', 403);
      if (!source.success || !z.uuid().safeParse(requestId).success || (quoteData.status && quoteData.status !== 'draft'))
        throw new PilotError('Review the enquiry and save a draft only.');
    }

    const fieldErrors: QuoteFieldErrors = {};
    const customerId = typeof quoteData.customer_id === 'string' ? quoteData.customer_id.trim() : '';
    const managerProfileId = typeof manager_profile_id === 'string' ? manager_profile_id.trim() : '';
    const normalizedApproverProfileId = typeof approver_profile_id === 'string' && approver_profile_id.trim()
      ? approver_profile_id.trim()
      : null;
    const normalizedStartAlertDays = normalizeOptionalInteger(quoteData.start_alert_days);
    const normalizedEstimatedDurationDays = normalizeEstimatedDuration(quoteData.estimated_duration_days);
    const normalizedEstimatedDurationMinutes = normalizeEstimatedDuration(quoteData.estimated_duration_minutes);
    const normalizedRequiredStaffCount = normalizeRequiredStaffCount(quoteData.required_staff_count);
    const normalizedValidityDays = Number(quoteData.validity_days);
    const pricingMode = quoteData.pricing_mode === 'attachments_only' ? 'attachments_only' : 'itemized';
    const normalizedSecondaryContactIds = normalizeSecondaryContactIds(secondary_contact_ids);
    const customerSiteId = normalizeOptionalString(quoteData.customer_site_id);
    const resolvedSite = await resolveCustomerSiteSelection(admin, {
      customerId: customerId || null,
      customerSiteId,
      siteAddress: handover ? null : quoteData.site_address,
    });
    Object.assign(fieldErrors, resolvedSite.fieldErrors);
    if (handover && resolvedSite.siteAddress &&
        normalizeAddressSnapshot(quoteData.site_address) !== normalizeAddressSnapshot(resolvedSite.siteAddress))
      throw new PilotError('The site address changed. Refresh and check the enquiry before saving.', 409);

    if (!customerId) {
      fieldErrors.customer_id = 'Select a customer.';
    }

    if (!normalizeOptionalString(quoteData.quote_date)) {
      fieldErrors.quote_date = 'Select a quote date.';
    }

    if (!Number.isFinite(normalizedValidityDays) || normalizedValidityDays < 1) {
      fieldErrors.validity_days = 'Enter quote validity in days.';
    }

    if (!normalizeOptionalString(quoteData.attention_name)) {
      fieldErrors.attention_name = 'Enter who this quote is for the attention of.';
    }

    if (!normalizeOptionalString(quoteData.attention_email)) {
      fieldErrors.attention_email = 'Enter the contact email.';
    }

    if (!resolvedSite.siteAddress) {
      fieldErrors.site_address = 'Enter the site address for this quote.';
    }

    if (!managerProfileId) {
      fieldErrors.manager_profile_id = 'Select a manager.';
    }

    if (!normalizeOptionalString(quoteData.subject_line)) {
      fieldErrors.subject_line = 'Enter a quote title.';
    }

    if (!normalizeOptionalString(quoteData.project_description)) {
      fieldErrors.project_description = 'Enter a quote summary.';
    }

    if (!normalizeOptionalString(quoteData.scope)) {
      fieldErrors.scope = 'Enter the quote scope.';
    }

    if (Number.isNaN(normalizedStartAlertDays)) {
      fieldErrors.start_alert_days = 'Alert days before start must be a whole number.';
    }

    Object.assign(fieldErrors, estimatedDurationErrors(normalizedEstimatedDurationDays, normalizedEstimatedDurationMinutes));

    if (Number.isNaN(normalizedEstimatedDurationDays)) {
      fieldErrors.estimated_duration_days = 'Estimated duration must be a whole number.';
    }

    if (Number.isNaN(normalizedRequiredStaffCount)) {
      fieldErrors.required_staff_count = 'Required staff must be between 1 and 20.';
    }

    if (!requestId) {
      fieldErrors.request_id = 'A request ID is required.';
    }

    const normalizedItems = Array.isArray(line_items)
      ? line_items.map((item, index) => ({
        originalIndex: index,
        description: item.description?.trim() || '',
        quantity: Number(item.quantity || 0),
        unit: item.unit?.trim() || '',
        unit_rate: Number(item.unit_rate || 0),
        sort_order: item.sort_order ?? index,
      }))
      : [];

    if (pricingMode === 'itemized') {
      normalizedItems.forEach((item) => {
        if (handover && item.description.length > 500)
          fieldErrors[`line_items.${item.originalIndex}.description`] = 'Shorten this description to 500 characters.';
        if (isMeaningfulLineItem(item) && !item.description) {
          fieldErrors[`line_items.${item.originalIndex}.description`] = 'Enter a description for this line item.';
        }
      });
    }

    if (customerId && normalizedSecondaryContactIds.length > 0) {
      Object.assign(fieldErrors, await validateSecondaryContactIdsForCustomer(admin, customerId, normalizedSecondaryContactIds));
    }

    if (Object.keys(fieldErrors).length > 0) {
      return NextResponse.json(
        {
          error: 'Please correct the highlighted fields and try again.',
          field_errors: fieldErrors,
        },
        { status: 400 }
      );
    }

    const createHash = quoteCreateInputHash({
      ...quoteData,
      ...(handover ? { enquiry } : {}),
      manager_profile_id: managerProfileId,
      approver_profile_id: normalizedApproverProfileId,
      line_items: normalizedItems,
      secondary_contact_ids: normalizedSecondaryContactIds,
      required_staff_count: normalizedRequiredStaffCount,
      customer_site_id: resolvedSite.customerSiteId,
      site_address: resolvedSite.siteAddress,
    });
    if (actor && source.success) {
      const result = await withFinanceDb(db => createEnquiryQuote(db, {
        actor, source: source.data, requestId, inputHash: createHash,
        customerId, siteId: resolvedSite.customerSiteId, address: resolvedSite.siteAddress,
        contacts: normalizedSecondaryContactIds,
        viewHeaders: {
          'x-view-as-role-id': request.cookies.get(VIEW_AS_ROLE_COOKIE_NAME)?.value || '',
          'x-view-as-team-id': request.cookies.get(VIEW_AS_TEAM_COOKIE_NAME)?.value || '',
        },
      }, prepareDraft));
      return NextResponse.json(result, { status: result.replayed ? 200 : 201, headers: { 'Cache-Control': 'private, no-store' } });
    }
    let reservedQuoteId: string;
    try {
      const claim = await claimQuoteCreate(admin, {
        requestId,
        inputHash: createHash,
        actorUserId: user.id,
      });
      if (claim.kind === 'replay') {
        const bundle = await fetchQuoteBundle(admin, claim.quoteId);
        return NextResponse.json({
          quote: {
            ...bundle.quote,
            line_items: bundle.lineItems,
            invoice_summary: bundle.invoiceSummary,
            timeline: bundle.timeline,
          },
          replayed: true,
        }, { status: 200 });
      }
      reservedQuoteId = claim.quoteId;
    } catch (error) {
      if (isQuoteCreateRequestReuseError(error)) {
        return NextResponse.json(
          { error: 'This create request was already used with different details.' },
          { status: 409 }
        );
      }
      throw error;
    }

    async function prepareDraft(quoteId: string, db?: FinanceDb) {
      const managerOption = await getQuoteManagerOption(managerProfileId);
      const { data: managerProfile, error: managerProfileError } = await admin
        .from('profiles')
        .select('id, full_name')
        .eq('id', managerProfileId)
        .single();
      if (managerProfileError || !managerProfile) {
        throw managerProfileError || new Error('Unable to load manager profile');
      }

      const initials = managerOption?.initials
        || quoteData.requester_initials
        || getInitialsFromName(managerProfile.full_name || '');
      const series = { managerProfileId, fallbackInitials: initials };
      const { quoteReference } = await (db
        ? generateQuoteReferenceForManager(series, db)
        : generateQuoteReferenceForManager(series));
      const moduleSettings = await loadQuoteModuleSettings(admin);
      const startAlertDays = normalizedStartAlertDays ?? moduleSettings.default_start_alert_days;
      const estimatedDurationDays = normalizedEstimatedDurationMinutes ? null
        : normalizedEstimatedDurationDays ?? (handover ? null : moduleSettings.default_estimated_duration_days);
      const items = pricingMode === 'attachments_only' ? [] : normalizedItems
        .filter(item => isMeaningfulLineItem(item))
        .map(({ originalIndex: _originalIndex, ...item }) => item);
      const totals = calculateQuoteTotals(items);

      const insertPayload: Database['public']['Tables']['quotes']['Insert'] = {
        ...quoteData,
        customer_id: customerId,
        customer_site_id: resolvedSite.customerSiteId,
        id: quoteId,
        quote_reference: quoteReference,
        base_quote_reference: quoteReference,
        quote_thread_id: quoteId,
        parent_quote_id: null,
        revision_number: 0,
        revision_type: 'original',
        version_label: 'Original',
        requester_id: managerProfileId,
        requester_initials: initials,
        quote_date: normalizeOptionalString(quoteData.quote_date) || undefined,
        attention_name: normalizeOptionalString(quoteData.attention_name),
        attention_email: normalizeOptionalString(quoteData.attention_email),
        site_address: resolvedSite.siteAddress,
        subject_line: normalizeOptionalString(quoteData.subject_line),
        project_description: normalizeOptionalString(quoteData.project_description),
        scope: normalizeOptionalString(quoteData.scope),
        salutation: normalizeOptionalString(quoteData.salutation),
        validity_days: normalizedValidityDays,
        manager_name: quoteData.manager_name || managerOption?.profile?.full_name || managerProfile.full_name,
        manager_email: managerOption?.manager_email || null,
        approver_profile_id: normalizedApproverProfileId || managerOption?.approver_profile_id || managerProfileId,
        signoff_name: quoteData.signoff_name || managerOption?.signoff_name || managerProfile.full_name,
        signoff_title: normalizeOptionalString(quoteData.signoff_title) || managerOption?.signoff_title || null,
        custom_footer_text: normalizeOptionalString(quoteData.custom_footer_text),
        version_notes: normalizeOptionalString(quoteData.version_notes),
        start_date: normalizeOptionalString(quoteData.start_date),
        start_alert_days: startAlertDays,
        estimated_duration_days: estimatedDurationDays,
        estimated_duration_minutes: normalizedEstimatedDurationMinutes,
        required_staff_count: normalizedRequiredStaffCount,
        pricing_mode: pricingMode,
        subtotal: totals.subtotal,
        total: totals.total,
        status: (handover ? 'draft' : quoteData.status || 'draft') as QuoteStatus,
        commercial_status: 'open',
        created_by: creatorId,
        updated_by: creatorId,
      };
      const rows = items.map(item => ({
        ...item,
        quote_id: quoteId,
        line_total: Math.round(item.quantity * item.unit_rate * 100) / 100,
      }));
      return { insertPayload, rows, quoteReference };
    }

    const quoteId = reservedQuoteId;
    const { insertPayload, rows, quoteReference } = await prepareDraft(quoteId);
    const { error: insertError } = await supabase
      .from('quotes')
      .insert(insertPayload);
    if (insertError) {
      if (insertError.code === '23505') {
        await completeQuoteCreateRequest(admin, {
          requestId,
          quoteId,
          actorUserId: user.id,
        });
        const bundle = await fetchQuoteBundle(admin, quoteId);
        return NextResponse.json({
          quote: {
            ...bundle.quote,
            line_items: bundle.lineItems,
            invoice_summary: bundle.invoiceSummary,
            timeline: bundle.timeline,
          },
          replayed: true,
        }, { status: 200 });
      }
      throw insertError;
    }

    if (rows.length > 0) {
      const { error: lineItemError } = await supabase.from('quote_line_items').insert(rows);
      if (lineItemError) throw lineItemError;
    }

    if (normalizedSecondaryContactIds.length > 0) {
      const recipientFieldErrors = await replaceQuoteCustomerContactRecipients(
        supabase,
        quoteId,
        customerId,
        normalizedSecondaryContactIds,
        user.id
      );
      if (Object.keys(recipientFieldErrors).length > 0) {
        return NextResponse.json(
          {
            error: 'Please correct the highlighted fields and try again.',
            field_errors: recipientFieldErrors,
          },
          { status: 400 }
        );
      }
    }

    await appendQuoteTimelineEvent(admin, {
      quoteId,
      quoteThreadId: quoteId,
      quoteReference,
      eventType: 'quote_created',
      title: 'Quote created',
      description: 'Initial draft created.',
      toStatus: String(insertPayload.status),
      actorUserId: user.id,
    });

    await completeQuoteCreateRequest(admin, {
      requestId,
      quoteId,
      actorUserId: user.id,
    });

    const bundle = await fetchQuoteBundle(admin, quoteId);
    return NextResponse.json({
      quote: {
        ...bundle.quote,
        line_items: bundle.lineItems,
        invoice_summary: bundle.invoiceSummary,
        timeline: bundle.timeline,
      },
    }, { status: 201 });
  } catch (error) {
    if (isQuoteCreateRequestReuseError(error)) {
      return NextResponse.json(
        { error: 'This create request was already used with different details.' },
        { status: 409 }
      );
    }
    if (handover) {
      if (error instanceof Error && 'code' in error) {
        if (error.code === '42501') return pilotFailure(new PilotError('Quote access required.', 403));
        if (['23505','40P01','55P03','40001'].includes(String(error.code)))
          return pilotFailure(new PilotError('Quote conflict. Refresh the enquiry and check its link before retrying.', 409));
      }
      return pilotFailure(error);
    }
    console.error('Error creating quote:', error);
    const message = error instanceof Error ? error.message : 'Unable to create this quote right now.';
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
