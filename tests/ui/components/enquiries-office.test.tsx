/** @vitest-environment happy-dom */

import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import Enquiries from '@/components/enquiries/Enquiries';
import { EnquiryLink } from '@/components/enquiries/EnquiryLink';
import { PilotAvailable } from '@/components/workbooks/PilotLink';

const auth = vi.hoisted(() => ({ user: { id: 'office' }, isManager: true, isAdmin: false }));
vi.mock('@/lib/hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('next/navigation', () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }));
vi.mock('@/components/ui/panel-loader', () => ({ PanelLoader: () => null }));
vi.mock('@/components/scheduling-panels/PanelAccess', () => ({ PanelAccess: ({ children }: { children: ReactNode }) => children }));
vi.mock('@/components/workbooks/Fieldwork', () => ({ default: () => null }));
vi.mock('@/components/workbooks/Library', () => ({
  WorkbookRequestError: class extends Error { constructor(message: string, readonly status: number) { super(message); } },
}));
vi.mock('@/components/workbooks/useWorkbookLeaveGuard', () => ({}));
vi.mock('@/components/enquiries/IntakeForm', () => ({ control: '', IntakeForm: () => null }));
vi.mock('@/app/(dashboard)/quotes/components/QuoteCreationHost', () => ({
  QuoteCreationHost: ({ onCreated }: { onCreated: (quote: { id: string }) => void }) =>
    <button onClick={() => onCreated({ id: 'draft' })}>Save draft</button>,
}));

const quote = { id: 'draft', title: 'Tree work', quote_reference: 'Q1-R1', base_quote_reference: 'Q1',
  quote_date: '2026-12-21', total: 1234.5, status: 'draft', commercial_status: 'open' };
const item = { id: 'e', reference: 'ENQ-1', status: 'Complete', customer: 'Example', site: 'Site', received: '2026-12-20',
  intake: { received: '2026-12-20' }, owners: [], files: [], surveys: [], completed_at: '2026-12-22T10:30:00Z',
  completed_by_name: 'Surveyor', linked: false, token: 'v1' };
const request = vi.fn();
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
function mount(children: ReactNode) {
  return render(<QueryClientProvider client={new QueryClient()}>{children}</QueryClientProvider>);
}
beforeEach(() => {
  auth.isManager = true;
  vi.stubGlobal('fetch', request.mockReset());
  window.history.replaceState(null, '', '/enquiries');
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Office queue', () => {
  it('keeps private attachments optional and enables upload only for a valid file', async () => {
    const active = { ...item, status: 'In progress', required: [] };
    request.mockImplementation(async (url: string) => json(url.includes('id=') ?
      { manager: true, item: active, templates: [] } : { manager: true, cards: [active] }));
    mount(<Enquiries />);
    fireEvent.click(await screen.findByRole('button', { name: /ENQ-1/ }));
    const input = await screen.findByLabelText(/Private file \(optional/);
    const attach = screen.getByRole('button', { name: 'Attach file' }) as HTMLButtonElement;
    expect(input.hasAttribute('required')).toBe(false);
    expect(attach.disabled).toBe(true);
    fireEvent.change(input, { target: { files: [new File([], 'empty.txt')] } });
    expect(attach.disabled).toBe(true);
    fireEvent.change(input, { target: { files: [new File(['data'], 'notes.txt')] } });
    expect(attach.disabled).toBe(false);
  });
  it.each([true, false])('keeps search and filter on return, panel=%s', async panel => {
    const lists: URLSearchParams[] = [];
    request.mockImplementation(async (url: string) => {
      const params = new URL(url, window.location.href).searchParams;
      if (params.has('matches')) return json([quote]);
      if (params.has('id')) return json({ manager: true, item: { ...item, linked: true } });
      lists.push(params);
      return json({ manager: true, cards: [{ ...item, linked: true, quote }] });
    });
    mount(<Enquiries panel={panel} />);
    fireEvent.change(await screen.findByRole('searchbox'), { target: { value: 'Tree' } });
    fireEvent.change(screen.getByLabelText('Queue'), { target: { value: 'Quoted' } });
    expect((await screen.findByRole('link', { name: /Q1-R1/ })).getAttribute('href')).toBe('/quotes/overview/Q1');
    fireEvent.click(screen.getByRole('button', { name: /ENQ-1.*Complete/ }));
    expect(window.location.search).toBe(panel ? '' : '?id=e');
    await screen.findByText(/Completed by Surveyor .*22\/12\/2026/);
    fireEvent.click(screen.getByText('Back to enquiries'));
    await screen.findByText('ENQ-1');
    expect(screen.getByDisplayValue('Tree')).toBeTruthy();
    expect(screen.getByDisplayValue('Quoted')).toBeTruthy();
    expect(lists.at(-1)?.get('q')).toBe('Tree');
    expect(lists.at(-1)?.get('filter')).toBe('Quoted');
    expect(window.location.search).toBe('');
  });
  it('shows the persisted linked reference without a separate write and confirms corrections against both references', async () => {
    let linked = false;
    const writes: unknown[] = [];
    request.mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        writes.push(JSON.parse(String(init.body)).input);
        linked = false;
        return json({ id: item.id });
      }
      if (url.includes('&defaults')) return json({ warnings: [], estimates: [] });
      if (url.includes('&matches')) return json(linked ? [quote] : []);
      if (url.includes('id=e')) return json({ manager: true, item: { ...item, linked, token: linked ? 'v2' : 'v1' } });
      return json({ manager: true, cards: [item] });
    });
    mount(<Enquiries />);
    fireEvent.click(await screen.findByText('ENQ-1'));
    fireEvent.click(await screen.findByText('Create quote'));
    const draft = await screen.findByText('Save draft');
    linked = true;
    fireEvent.click(draft);
    await screen.findByRole('link', { name: /Q1-R1/ });
    fireEvent.click(screen.getByText('Unlink'));
    expect(screen.getByText('Unlink ENQ-1 from Q1-R1?')).toBeTruthy();
    expect(screen.getByText(/progressed work/)).toBeTruthy();
    fireEvent.click(screen.getByText('Cancel'));
    expect(writes).toEqual([]);
    fireEvent.click(screen.getByText('Unlink'));
    fireEvent.click(screen.getByText('Confirm unlink'));
    await screen.findByText('Create quote');
    expect(writes).toEqual([{ action: 'unlink', quote: 'draft' }]);
  });
  it('requires explicit choice among seven same-value jobs, then refreshes on link race', async () => {
    let lost = false, details = 0, matches = 0;
    const jobs = Array.from({ length: 7 }, (_, i) => ({ ...quote, id: `q${i}`, quote_reference: `Q${i}-R1`, description: `Tree ${i}` }));
    request.mockImplementation(async (url: string, init: RequestInit) => {
      if (init.method === 'POST') {
        lost = true;
        return json({ error: 'Quote link conflict.' }, 409);
      }
      if (url.includes('&matches')) {
        matches++;
        return json(!lost ? jobs : []);
      }
      if (url.includes('id=e')) {
        details++;
        return json({ manager: true, item });
      }
      return json({ manager: true, cards: [item] });
    });
    mount(<Enquiries />);
    await screen.findByText('Awaiting quote', { selector: 'span' });
    fireEvent.click(screen.getByText('ENQ-1'));
    const choose = await screen.findByText('Choose an existing quote');
    expect(matches).toBe(0);
    fireEvent.click(choose);
    await screen.findByRole('option', { name: /Q1-R1 .*Tree work .*£1,234.50 .*21\/12\/2026 .*Draft/ });
    const link = screen.getByText('Link existing quote');
    expect(link.hasAttribute('disabled')).toBe(true);
    fireEvent.change(screen.getByLabelText(/Matching quotes/), { target: { value: 'q5' } });
    fireEvent.click(link);
    expect(screen.getByText('Tree 5')).toBeTruthy();
    expect(screen.getByText(/Q5-R1 .*Commercial: open/, { selector: 'p' })).toBeTruthy();
    expect(lost).toBe(false);
    fireEvent.click(screen.getByText('Confirm link'));
    await screen.findByText('Quote link conflict.');
    fireEvent.click(await screen.findByText('Choose an existing quote'));
    await screen.findByText('No matching quotes.');
    expect(details).toBe(2);
    expect(matches).toBe(2);
    expect(screen.getByText('Link existing quote').hasAttribute('disabled')).toBe(true);
  });
  it('drops office detail on a same-user role change, retaining only approved staff instructions after reload', async () => {
    request.mockImplementation(async (url: string) => {
      const active = { ...item, status: 'Assigned', required: [], intake: { ...item.intake, additionalInformation: 'Use side gate',
        ...(auth.isManager ? { notes: 'Office discussion' } : {}) } };
      return json(url.includes('id=') ? { manager: auth.isManager, item: active, templates: [] } : { manager: auth.isManager, cards: [active] });
    });
    const client = new QueryClient();
    const view = () => <QueryClientProvider client={client}><Enquiries panel /></QueryClientProvider>;
    const { rerender } = render(view());
    fireEvent.click(await screen.findByText('ENQ-1'));
    await screen.findByText(/Office discussion/);
    auth.isManager = false;
    rerender(view());
    expect(screen.queryByText(/Office discussion/)).toBeNull();
    fireEvent.click(await screen.findByText('ENQ-1'));
    await screen.findByText(/Use side gate/);
    expect(screen.queryByText(/Office discussion/)).toBeNull();
  });
  it.each([true, false])('distinguishes an empty office from no field assignments, manager=%s', async manager => {
    auth.isManager = manager;
    request.mockImplementation(async () => json({ manager, cards: [] }));
    mount(<Enquiries />);
    await screen.findByText(manager ? /No enquiries yet/ : /No active enquiries assigned/);
    expect(Boolean(screen.queryByLabelText('Queue'))).toBe(manager);
    expect(Boolean(screen.queryByText('New enquiry'))).toBe(manager);
  });
  it('reloads the enquiry instead of retrying a stale picker token when another user linked it', async () => {
    request.mockImplementationOnce(async () => json({ manager: true, cards: [item] }))
      .mockImplementationOnce(async () => json({ manager: true, item }))
      .mockImplementationOnce(async () => json({ error: 'Stale' }, 409))
      .mockImplementationOnce(async () => json({ manager: true, item: { ...item, linked: true, token: 'v2' } }))
      .mockImplementationOnce(async () => json([quote]));
    mount(<Enquiries />);
    fireEvent.click(await screen.findByText('ENQ-1'));
    fireEvent.click(await screen.findByText('Choose an existing quote'));
    fireEvent.click(await screen.findByText('Refresh enquiry'));
    await screen.findByRole('link', { name: /Q1-R1/ });
    expect(screen.queryByText('Link quote')).toBeNull();
    expect(request.mock.calls.at(-1)?.[0]).toContain('token=v2');
  });
  it('hides the source link for non-managers even after a cached manager response', async () => {
    request.mockImplementation(async () => json({ id: 'e', reference: 'ENQ-1' }));
    const client = new QueryClient();
    const source = () => <QueryClientProvider client={client}>
      <PilotAvailable.Provider value><EnquiryLink quote="quote" /></PilotAvailable.Provider>
    </QueryClientProvider>;
    const { rerender } = render(source());
    expect((await screen.findByRole('link')).getAttribute('href')).toBe('/enquiries?id=e');
    auth.isManager = false;
    rerender(source());
    await waitFor(() => expect(screen.queryByRole('link')).toBeNull());
    expect(request).toHaveBeenCalledTimes(1);
  });
});
