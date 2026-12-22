/// <reference types="@testing-library/jest-dom/vitest" />
import { StrictMode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';

import { QuoteFormDialog } from '@/app/(dashboard)/quotes/components/QuoteFormDialog';
import type { Quote } from '@/app/(dashboard)/quotes/types';

const mockUseAuth = vi.fn();

vi.mock('@/lib/hooks/useAuth', () => ({
  useAuth: () => mockUseAuth(),
}));

describe('QuoteFormDialog', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const baseProps = {
    open: true,
    onClose: vi.fn(),
    onSubmit: vi.fn(async () => undefined),
    customers: [
      {
        id: 'customer-1',
        company_name: 'Acme Ltd',
        short_name: null,
        contact_name: 'Alice Example',
        contact_email: 'alice@example.com',
        address_line_1: '1 Example Street',
        address_line_2: null,
        city: 'Nottingham',
        county: 'Nottinghamshire',
        postcode: 'NG1 1AA',
        default_validity_days: 30,
        secondary_contacts: [
          {
            id: 'contact-1',
            customer_id: 'customer-1',
            name: 'Chris CC',
            job_title: 'Buyer',
            email: 'chris@example.com',
            phone: null,
          },
        ],
      },
    ],
    managerOptions: [
      {
        profile_id: 'manager-1',
        initials: 'ME',
        next_number: 42,
        number_start: 1,
        signoff_name: 'Manager Example',
        signoff_title: 'Contracts Manager',
        manager_email: 'manager@example.com',
        approver_profile_id: null,
        is_active: true,
        profile: {
          id: 'manager-1',
          full_name: 'Manager Example',
          email: 'manager@example.com',
        },
        approver: null,
      },
    ],
    approvers: [],
  };

  it('uses days OR hours and restores an existing sub-day estimate', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    render(<QuoteFormDialog {...baseProps} quote={{ id: 'q-duration', estimated_duration_days: null,
      estimated_duration_minutes: 90, customer_id: 'customer-1', validity_days: 30, line_items: [] } as unknown as Quote} />);
    const days = screen.getByLabelText('Estimated Duration (days)');
    const hours = screen.getByLabelText('Estimated Duration (hours)');
    expect(hours).toHaveValue(1.5);
    fireEvent.change(days, { target: { value: '3' } });
    expect(hours).toHaveValue(null);
    fireEvent.change(hours, { target: { value: '2.25' } });
    expect(days).toHaveValue(null);
    expect(hours).toHaveValue(2.25);
  });

  it('waits for enquiry metadata, uses the exact active site and preserves typed edits', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    const props = { ...baseProps, initialCustomerId: 'customer-1', initialSiteId: 'site-1' };
    const site = { id: 'site-1', customer_id: 'customer-1', site_name: 'Woodland', is_active: true,
      primary_contact_name: 'Site Contact', address_line_1: '2 Meadow Lane' };
    const customers = [{ ...baseProps.customers[0], sites: [site] } as never];
    const { rerender } = render(<QuoteFormDialog {...props} customers={[]} />);
    rerender(<QuoteFormDialog {...props} customers={customers} />);
    expect((screen.getByLabelText('Site address') as HTMLTextAreaElement).value).toContain('2 Meadow Lane');
    const contact = screen.getByLabelText('For the attention of');
    expect(contact).toHaveValue('Site Contact');
    fireEvent.change(contact, {target: { value: 'My edit' }});
    rerender(<QuoteFormDialog {...props} customers={[...customers]} />);
    expect(contact).toHaveValue('My edit');
    expect(screen.queryByRole('button', {name: 'Mark as Sent'})).toBeNull();
  });

  it('keeps reviewed survey copy editable and avoids mixing a partial site contact with another email', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    const defaults = { title: 'T1', scope: 'T1 scope', summary: 'T1 work', descriptions: ['T1 — Reduce', 'T2 — Prune'],
      duration: 1.5, staff: 2, estimates: [], warnings: [] };
    const props = { ...baseProps, initialCustomerId: 'customer-1', initialSiteId: 'site-2', enquiryDefaults: defaults,
      enquiryContext: <p>Internal context</p> };
    const sites = [{ id: 'site-1', is_active: true, site_name: 'First' },
      { id: 'site-2', is_active: true, site_name: 'Second', address_line_1: 'South lane', primary_contact_name: 'Site contact' }];
    const customers = [{ ...baseProps.customers[0], sites } as never];
    const { rerender } = render(<QuoteFormDialog {...props} customers={customers} />);
    expect(screen.getByLabelText('Site address')).toHaveValue('South lane');
    expect(screen.getByText(/Contact incomplete/)).toBeInTheDocument();
    expect(screen.getByLabelText('Estimated Duration (hours)')).toHaveValue(1.5);
    expect(screen.getByDisplayValue('T2 — Prune')).toBeInTheDocument();
    const save = screen.getByRole('button', { name: 'Save and link draft' });
    expect(save).toBeDisabled();
    fireEvent.change(screen.getByDisplayValue('T1 scope'), { target: { value: 'Manual wording' } });
    rerender(<QuoteFormDialog {...props} customers={[...customers]} enquiryDefaults={{ ...defaults, scope: 'Late' }} />);
    expect(screen.getByDisplayValue('Manual wording')).toBeInTheDocument();
    fireEvent.click(screen.getByLabelText(/I have checked the recipient/));
    expect(save).toBeEnabled();
  });

  it('retains the saved site when the native select emits an empty value during an options refresh', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    const site = { id: 'site-1', customer_id: 'customer-1', site_name: 'Woodland', is_active: true };
    render(<QuoteFormDialog {...baseProps}
      customers={[{ ...baseProps.customers[0], sites: [site] } as never]}
      quote={{ id: 'q-site', customer_id: 'customer-1', customer_site_id: 'site-1',
        validity_days: 30, line_items: [] } as unknown as Quote} />);
    const nativeSelect = Array.from(document.querySelectorAll('select'))
      .find(select => Array.from(select.options).some(option => option.value === 'site-1'))!;
    expect(nativeSelect).toBeTruthy();
    fireEvent.change(nativeSelect, { target: { value: '' } });
    expect(screen.getByRole('combobox', { name: 'Saved site' })).toHaveTextContent('Woodland');
  });

  it('keeps saved contact snapshots across master refreshes until a different site is explicitly selected', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    const sites = [
      { id: 'north', customer_id: 'customer-1', site_name: 'North', is_active: true, primary_contact_name: 'Alex North', primary_contact_email: 'north@ffts.test' },
      { id: 'south', customer_id: 'customer-1', site_name: 'South', is_active: true, primary_contact_name: 'Sam South', primary_contact_email: 'south@ffts.test' },
    ];
    const quote = { id: 'saved-manual', customer_id: 'customer-1', customer_site_id: 'north',
      attention_name: 'Morgan Manual', attention_email: 'manual@ffts.test', salutation: 'Dear Morgan,',
      site_address: 'Saved entrance', validity_days: 30, line_items: [] } as unknown as Quote;
    const customers = [{ ...baseProps.customers[0], sites }] as never;
    const { rerender } = render(<QuoteFormDialog {...baseProps} customers={customers} quote={quote} />);
    rerender(<QuoteFormDialog {...baseProps} customers={[{ ...baseProps.customers[0],
      sites: sites.map(site => ({ ...site, primary_contact_name: site.primary_contact_name + ' Updated' })) }] as never} quote={quote} />);
    expect(screen.getByLabelText('For the attention of')).toHaveValue('Morgan Manual');
    expect(screen.getByRole('button', { name: 'manual@ffts.test' })).toBeInTheDocument();
    expect(screen.getByLabelText('Site address')).toHaveValue('Saved entrance');
    // Existing boundary: persisted fields have no manual/default provenance.
    // Explicitly choosing another site in a reopened form applies that site's defaults.
    const select = Array.from(document.querySelectorAll('select')).find(el => Array.from(el.options).some(option => option.value === 'south'))!;
    fireEvent.change(select, { target: { value: 'south' } });
    expect(screen.getByLabelText('For the attention of')).toHaveValue('Sam South Updated');
    expect(screen.getByRole('button', { name: 'south@ffts.test' })).toBeInTheDocument();
  });

  it('preserves in-progress form values when auth state refreshes while open', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    const { rerender } = render(<QuoteFormDialog {...baseProps} />);

    const subjectInput = screen.getByPlaceholderText(
      'e.g. Supply of Fence Panels & Accessories'
    ) as HTMLInputElement;

    fireEvent.change(subjectInput, {
      target: { value: 'Fence panels for rear compound' },
    });

    expect(subjectInput.value).toBe('Fence panels for rear compound');

    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    rerender(<QuoteFormDialog {...baseProps} />);

    expect(
      (
        screen.getByPlaceholderText(
          'e.g. Supply of Fence Panels & Accessories'
        ) as HTMLInputElement
      ).value
    ).toBe('Fence panels for rear compound');
  });

  it('shows the new client fields and hides auto-populated manager fields', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(<QuoteFormDialog {...baseProps} />);

    expect(screen.getByText('Quote Details')).toBeInTheDocument();
    expect(screen.getByText('Quote Content')).toBeInTheDocument();
    expect(screen.getByText('Title').querySelector('.required-mark')).toHaveTextContent('*');
    expect(screen.getByText('Summary').querySelector('.required-mark')).toHaveTextContent('*');
    expect(screen.getByText('Scope').querySelector('.required-mark')).toHaveTextContent('*');
    expect(screen.getByText('Estimated Duration (days)')).toBeInTheDocument();
    expect(screen.queryByText('Requester Initials')).not.toBeInTheDocument();
    expect(screen.queryByText('Approver')).not.toBeInTheDocument();
    expect(screen.queryByText('Manager Email')).not.toBeInTheDocument();
  });

  it('disables quote detail fields until a customer is selected', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(<QuoteFormDialog {...baseProps} />);

    const validityInput = screen.getByRole('spinbutton', { name: /validity days/i }) as HTMLInputElement;
    const attentionInput = screen.getByRole('textbox', { name: /for the attention of/i }) as HTMLInputElement;

    expect(validityInput).toBeDisabled();
    expect(attentionInput).toBeDisabled();

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.click(screen.getByText('Acme Ltd'));

    expect(validityInput).not.toBeDisabled();
    expect(attentionInput).not.toBeDisabled();
  });

  it('omits the retired email draft helper', () => {
    render(<QuoteFormDialog {...baseProps} />);
    expect(screen.queryByText('Draft quote from customer email')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /open ai helper/i })).not.toBeInTheDocument();
  });

  it('adds contact names to duplicate customer names in the customer selector', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(
      <QuoteFormDialog
        {...baseProps}
        customers={[
          {
            ...baseProps.customers[0],
            id: 'customer-1',
            company_name: 'Exolum',
            contact_name: 'Matthew Fitzgerald',
          },
          {
            ...baseProps.customers[0],
            id: 'customer-2',
            company_name: 'Exolum',
            contact_name: 'Julian Posner',
            contact_email: 'julian@example.com',
          },
          {
            ...baseProps.customers[0],
            id: 'customer-3',
            company_name: 'Johnsons Aggregates And Recycling Ltd',
            contact_name: 'Kevin Marshall',
            contact_email: 'kevin@example.com',
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));

    expect(screen.getByText('Exolum [Matthew Fitzgerald]')).toBeInTheDocument();
    expect(screen.getByText('Exolum [Julian Posner]')).toBeInTheDocument();
    expect(screen.getByText('Johnsons Aggregates And Recycling Ltd')).toBeInTheDocument();
  });

  it('filters customer options while typing in the customer selector', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(
      <QuoteFormDialog
        {...baseProps}
        customers={[
          {
            ...baseProps.customers[0],
            id: 'customer-1',
            company_name: 'Acme Ltd',
          },
          {
            ...baseProps.customers[0],
            id: 'customer-2',
            company_name: 'Beta Utilities',
            contact_name: 'Beth Example',
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), {
      target: { value: 'beta' },
    });

    expect(screen.queryByText('Acme Ltd')).not.toBeInTheDocument();
    expect(screen.getByText('Beta Utilities')).toBeInTheDocument();
  });

  it('opens add customer action from the customer selector', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onAddCustomer = vi.fn();

    render(<QuoteFormDialog {...baseProps} onAddCustomer={onAddCustomer} />);

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.click(screen.getByRole('button', { name: /add new customer/i }));

    expect(onAddCustomer).toHaveBeenCalledTimes(1);
  });

  const customerWithDefaultSite = {
    ...baseProps.customers[0],
    sites: [
      {
        id: 'site-default',
        customer_id: 'customer-1',
        site_name: 'Main Yard',
        address_line_1: '9 Site Road',
        address_line_2: null,
        city: 'Newark',
        county: 'Nottinghamshire',
        postcode: 'NG24 1AA',
        is_active: true,
        is_default: true,
        notes: null,
      },
    ],
  };

  it('replaces inherited contact fields when switching sites and preserves each deliberate override', () => {
    mockUseAuth.mockReturnValue({ profile: { id: 'manager-1' } });
    const saved = { ...customerWithDefaultSite.sites[0], primary_contact_name: 'Site Lead',
      primary_contact_email: 'yard@example.test', billing_contact_email: 'accounts@example.test' };
    render(<QuoteFormDialog {...baseProps} customers={[{...customerWithDefaultSite, sites: [saved]}, { ...baseProps.customers[0], id: 'customer-2', company_name: 'New Client', contact_name: 'Other Contact', contact_email: 'new@example.test' }]} initialCustomerId="customer-1" />);
    const native = Array.from(document.querySelectorAll('select')).find(control =>
      Array.from(control.options).some(option => option.value === saved.id))!;
    fireEvent.change(native, { target: { value: saved.id } });
    const attention = screen.getByLabelText('For the attention of');
    expect(attention).toHaveValue('Site Lead');
    expect(screen.getByRole('button', { name: /yard@example.test/i })).toBeInTheDocument();
    expect(screen.queryByText('accounts@example.test')).not.toBeInTheDocument();
    fireEvent.change(attention, { target: { value: 'Manual override' } });
    expect(attention).toHaveValue('Manual override');
    fireEvent.change(native, { target: { value: 'custom' } });
    expect(attention).toHaveValue('Manual override');
    expect(screen.getByRole('button', { name: /alice@example.com/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /alice@example.com/i }));
    fireEvent.change(screen.getByLabelText('Primary recipient'), { target: { value: 'manual@example.test' } });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.change(native, { target: { value: saved.id } });
    expect(attention).toHaveValue('Manual override');
    expect(screen.getByRole('button', { name: /manual@example.test/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Acme Ltd/i }));
    fireEvent.click(screen.getByText('New Client'));
    expect(attention).toHaveValue('Other Contact');
    expect(screen.getByRole('button', { name: /new@example.test/i })).toBeInTheDocument();
  });

  it('does not preselect a default saved site when creating a new quote', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(
      <QuoteFormDialog
        {...baseProps}
        customers={[customerWithDefaultSite]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.click(screen.getByText('Acme Ltd'));

    expect(screen.getByRole('combobox', { name: /saved site/i })).toHaveTextContent('Choose site');
    expect(screen.getByRole('combobox', { name: /saved site/i })).not.toHaveTextContent('Main Yard');
    expect(screen.getByRole('textbox', { name: /site address/i })).toHaveValue(
      '1 Example Street\nNottingham, Nottinghamshire\nNG1 1AA'
    );
  });

  it('does not preselect a default saved site when a customer is prefilled', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(
      <QuoteFormDialog
        {...baseProps}
        customers={[customerWithDefaultSite]}
        initialCustomerId="customer-1"
      />
    );

    expect(screen.getByRole('combobox', { name: /saved site/i })).toHaveTextContent('Choose site');
    expect(screen.getByRole('combobox', { name: /saved site/i })).not.toHaveTextContent('Main Yard');
  });

  it('does not preselect a default saved site after adding a customer from the quote form', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(
      <QuoteFormDialog
        {...baseProps}
        customers={[customerWithDefaultSite]}
        createdCustomerId="customer-1"
        onCreatedCustomerApplied={vi.fn()}
      />
    );

    expect(screen.getByRole('combobox', { name: /saved site/i })).toHaveTextContent('Choose site');
    expect(screen.getByRole('combobox', { name: /saved site/i })).not.toHaveTextContent('Main Yard');
  });

  it('requires a site address before submitting a new quote', async () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onSubmit = vi.fn(async () => undefined);

    render(
      <QuoteFormDialog
        {...baseProps}
        onSubmit={onSubmit}
        customers={[
          {
            ...baseProps.customers[0],
            address_line_1: null,
            address_line_2: null,
            city: null,
            county: null,
            postcode: null,
          },
        ]}
      />
    );

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.click(screen.getByText('Acme Ltd'));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    expect(await screen.findByText('Enter the site address for this quote.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('submits selected secondary customer contacts as additional To recipients', async () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    (Element.prototype as unknown as { hasPointerCapture?: (pointerId: number) => boolean }).hasPointerCapture ??= () => false;
    const onSubmit = vi.fn(async () => undefined);

    render(<QuoteFormDialog {...baseProps} initialCustomerId="customer-1" onSubmit={onSubmit} />);

    fireEvent.click(screen.getByRole('button', { name: /alice@example.com/i }));
    fireEvent.click(await screen.findByRole('checkbox', { name: /chris cc/i }));
    expect(screen.getByRole('button', { name: /alice@example.com, plus 1 more/i })).toBeInTheDocument();
    fireEvent.change(screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories'), {
      target: { value: 'Fence repairs' },
    });
    fireEvent.change(screen.getByPlaceholderText('Brief customer-facing summary'), {
      target: { value: 'Repair damaged fence panels.' },
    });
    fireEvent.change(screen.getByPlaceholderText('Describe the included scope of works'), {
      target: { value: 'Replace broken bays and clear waste.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({
          customer_site_id: '',
          secondary_contact_ids: ['contact-1'],
        }),
        false,
        'save'
      );
    });
  });

  it('saves without progressing when Save is clicked', async () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onSubmit = vi.fn(async () => undefined);

    render(<QuoteFormDialog {...baseProps} initialCustomerId="customer-1" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories'), {
      target: { value: 'Fence repairs' },
    });
    fireEvent.change(screen.getByPlaceholderText('Brief customer-facing summary'), {
      target: { value: 'Repair damaged fence panels.' },
    });
    fireEvent.change(screen.getByPlaceholderText('Describe the included scope of works'), {
      target: { value: 'Replace broken bays and clear waste.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.any(Object), false, 'save');
    });
    expect(onSubmit).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'mark_as_sent');
  });

  it('progresses without a separate email action when Mark as Sent is clicked', async () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onSubmit = vi.fn(async () => undefined);

    render(<QuoteFormDialog {...baseProps} initialCustomerId="customer-1" onSubmit={onSubmit} />);

    fireEvent.change(screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories'), {
      target: { value: 'Fence repairs' },
    });
    fireEvent.change(screen.getByPlaceholderText('Brief customer-facing summary'), {
      target: { value: 'Repair damaged fence panels.' },
    });
    fireEvent.change(screen.getByPlaceholderText('Describe the included scope of works'), {
      target: { value: 'Replace broken bays and clear waste.' },
    });

    fireEvent.click(screen.getByRole('button', { name: 'Mark as Sent' }));

    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalledWith(expect.any(Object), false, 'mark_as_sent');
    });
    expect(onSubmit).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), 'save');
  });

  it('shows open, replace, and remove controls for saved client attachments', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    const quote = {
      id: 'quote-1',
      customer_id: 'customer-1',
      requester_id: 'manager-1',
      requester_initials: 'ME',
      quote_date: '2026-05-02',
      subject_line: 'Fence repairs',
      project_description: 'Repair damaged fence panels',
      scope: 'Replace broken bays',
      validity_days: 30,
      pricing_mode: 'attachments_only',
      is_latest_version: true,
      attachments: [
        {
          id: 'attachment-1',
          quote_id: 'quote-1',
          file_name: 'pricing-sheet.pdf',
          file_path: 'quote-1/pricing-sheet.pdf',
          content_type: 'application/pdf',
          file_size: 1024,
          uploaded_by: 'manager-1',
          created_at: '2026-05-02T08:00:00.000Z',
          is_client_visible: true,
          attachment_purpose: 'client_pricing',
        },
      ],
      line_items: [],
    } as unknown as Quote;

    render(<QuoteFormDialog {...baseProps} quote={quote} />);

    expect(screen.getByText('Existing client-visible attachments')).toBeInTheDocument();
    expect(screen.getByText('pricing-sheet.pdf')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /open/i })).toBeInTheDocument();
    expect(screen.getByText('Replace')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /remove/i })).toBeInTheDocument();
  });

  it('moves focus to the next field on Enter instead of submitting', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onSubmit = vi.fn(async () => undefined);

    render(<QuoteFormDialog {...baseProps} onSubmit={onSubmit} />);

    const title = screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories');
    const summary = screen.getByPlaceholderText('Brief customer-facing summary');
    title.focus();
    fireEvent.keyDown(title, { key: 'Enter' });

    expect(onSubmit).not.toHaveBeenCalled();
    expect(summary).toHaveFocus();
  });

  it('keeps dirty new-quote values and requires discard after an outside close', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onClose = vi.fn();

    render(
      <StrictMode>
        <QuoteFormDialog {...baseProps} onClose={onClose} />
      </StrictMode>
    );

    fireEvent.click(screen.getByRole('button', { name: /select customer/i }));
    fireEvent.click(screen.getByText('Acme Ltd'));
    fireEvent.change(screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories'), {
      target: { value: 'Fence panels for rear compound' },
    });

    expect(screen.getByRole('button', { name: 'Discard Changes' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(
      (screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories') as HTMLInputElement).value
    ).toBe('Fence panels for rear compound');

    fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('keeps dirty quote values after tab hide, return, and a close request', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });
    const onClose = vi.fn();

    render(<QuoteFormDialog {...baseProps} onClose={onClose} />);

    fireEvent.change(screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories'), {
      target: { value: 'Fence panels for rear compound' },
    });

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    fireEvent(document, new Event('visibilitychange'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(
      (screen.getByPlaceholderText('e.g. Supply of Fence Panels & Accessories') as HTMLInputElement).value
    ).toBe('Fence panels for rear compound');

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' });
    fireEvent(document, new Event('visibilitychange'));
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Discard Changes' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Discard Changes' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('quote-attachment-xlsx-staged lists a spreadsheet immediately after select', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(<QuoteFormDialog {...baseProps} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const spreadsheet = new File(['a,b'], 'quote.xlsx', {
      type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    });
    fireEvent.change(input, { target: { files: [spreadsheet] } });

    expect(screen.getByText(/quote\.xlsx/)).toBeInTheDocument();
    expect(screen.getByText(/KB/)).toBeInTheDocument();
  });

  it('quote-pricing-mode-switch does not throw when moving from attachments to line items', () => {
    mockUseAuth.mockReturnValue({
      profile: {
        id: 'manager-1',
        full_name: 'Manager Example',
      },
    });

    render(<QuoteFormDialog {...baseProps} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, {
      target: {
        files: [new File(['sheet'], 'pricing.xlsx', {
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        })],
      },
    });

    fireEvent.click(screen.getAllByText('Itemised pricing')[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Refer to attachments' }));
    fireEvent.click(screen.getAllByText('Refer to attachments')[0]);
    fireEvent.click(screen.getByRole('option', { name: 'Itemised pricing' }));

    expect(screen.getByText(/pricing\.xlsx/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /add item/i })).toBeInTheDocument();
  });
});
