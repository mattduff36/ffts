/** @vitest-environment happy-dom */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fieldwork from '@/components/workbooks/Fieldwork';
import Designer from '@/components/workbooks/Designer';
import { Workspace } from '@/components/workbooks/Workspace';
import { requestWorkbookNavigation, useWorkbookLeaveGuard } from '@/components/workbooks/useWorkbookLeaveGuard';
import { hasWorkshopDirtyDrafts } from '@/lib/client/workshop-draft-activity';
import { focusWorkbookControl, restoreWorkbookScroll } from '@/lib/client/workbook-scroll';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { incompleteJob } from '@/lib/workbooks/job-results';

vi.mock('next/navigation', () => ({ usePathname: () => '/workbooks', useSearchParams: () => new URLSearchParams() }));
const api = vi.hoisted(() => ({ command: vi.fn(), deviceSave: vi.fn(), deviceRead: vi.fn(), deviceDelete: vi.fn() }));
vi.mock('@/components/workbooks/Library', () => ({
  command: api.command,
  WorkbookRequestError: class extends Error { constructor(message: string, readonly status: number, readonly issues?: unknown[]) { super(message); } },
}));
vi.mock('@/lib/client/workshop-task-drafts', () => ({
  getWorkshopDraft: api.deviceRead, saveWorkshopDraft: api.deviceSave, deleteWorkshopDraft: api.deviceDelete,
}));
vi.mock('@/lib/analytics/site-usage', () => ({ trackSiteUsageAction: vi.fn() }));

const template: WorkbookRun['template'] = { id: 'template', name: 'Template', version: 1, sections: [
  { id: 'site', title: 'Site', fields: [{ id: 'name', label: 'Site name', type: 'text', required: true }] },
  { id: 'items', title: 'Items', repeatable: true, fields: [{ id: 'task', label: 'Task', type: 'text', required: true }] },
] };
const run: WorkbookRun = {
  id: 'run', title: 'Synthetic', customer: 'Customer', customerId: 'c', site: 'Site', siteId: 's',
  address: '', contact: '', stage: 'survey', revision: 1, answers: { site: [], items: [] }, outcome: '',
  template, assignedTo: 'person', quoteId: '', quoteRef: '', visitId: '', visitDate: '', createdAt: '', updatedAt: '',
};
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));
  api.command.mockReset().mockResolvedValue({ draft: null });
  api.deviceRead.mockReset().mockResolvedValue(null);
  api.deviceSave.mockReset().mockResolvedValue(undefined);
  api.deviceDelete.mockReset().mockResolvedValue(undefined);
  sessionStorage.clear();
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const settle = () => act(async () => { await Promise.resolve(); });
const frames = () => act(() => vi.advanceTimersByTimeAsync(1));
function fieldwork(overrides: Partial<Parameters<typeof Fieldwork>[0]> = {}) {
  return render(<Fieldwork run={run} ownerId="person" canSetJobResult onSave={vi.fn()} onAdvance={vi.fn()} onStop={vi.fn()} {...overrides} />);
}

describe('Workbook validation and recovery', () => {
  it('renders an editable blank non-repeatable row and links empty repeatable sections to Add entry', async () => {
    fieldwork();
    await settle();
    expect(screen.getByLabelText('Site name (required)')).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Submit survey', exact: true }));
    const summary = screen.getByRole('alert');
    expect(within(summary).getByRole('button', { name: 'Complete Items.' })).toBeVisible();
    expect(screen.getByRole('option', { name: /Site \(1 errors\)/ })).toBeInTheDocument();
    fireEvent.click(within(summary).getByRole('button', { name: 'Complete Items.' }));
    await frames();
    expect(screen.getByRole('combobox', { name: 'Survey worksheet' })).toHaveValue('items');
    expect(screen.getByRole('button', { name: 'Add entry' })).toHaveFocus();
    fireEvent.click(screen.getByRole('button', { name: 'Add entry' }));
    await settle();
    expect(screen.getByLabelText('Task (required)')).toBeVisible();
  });
  it('opens the correct worksheet and repeatable row with an associated field error', async () => {
    fieldwork({ run: { ...run, answers: { site: [{ name: 'Location' }], items: [{ _rowId: 'row-one', task: '' }, { _rowId: 'row-two', task: '' }] } } });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Submit survey' }));
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Items 2 · Task is required.' }));
    await frames();
    const controls = screen.getAllByLabelText('Task (required)');
    expect(controls[1]).toHaveFocus();
    expect(controls[1]).toHaveAttribute('aria-invalid', 'true');
    expect(controls[1].getAttribute('aria-describedby')).toContain('row-two');
  });
  it('retains input on an official server failure and does not claim it was saved', async () => {
    const save = vi.fn().mockRejectedValue(new Error('Workbook changed; review the latest revision.'));
    fieldwork({ onSave: save });
    await settle();
    fireEvent.change(screen.getByLabelText('Site name (required)'), { target: { value: 'Retain this input' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save to workbook' }));
    await settle();
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ answers: expect.objectContaining({ site: [expect.objectContaining({ name: 'Retain this input' })] }) }), 0);
    expect(screen.getByLabelText('Site name (required)')).toHaveValue('Retain this input');
    expect(screen.getByRole('alert')).toHaveTextContent('Workbook changed; review the latest revision.');
  });
  it('restores the server worksheet and scroll without submitting or reusing a stale revision', async () => {
    const advance = vi.fn();
    api.command.mockResolvedValue({ draft: { version: 2, revision: 1, stage: 'survey', templateVersion: 1,
      value: { answers: { site: [{ name: 'Recovered' }], items: [{ _rowId: 'r', task: 'Recovered task' }] }, outcome: '' },
      cursor: { sectionId: 'items', scrollTop: 420 }, updatedAt: '' } });
    const scroll = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    fieldwork({ onAdvance: advance });
    await settle();
    expect(screen.getByLabelText('Site name (required)')).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Restore private draft' }));
    await frames();
    expect(screen.getByLabelText('Task (required)')).toHaveValue('Recovered task');
    expect(scroll).toHaveBeenCalledWith({ top: 420, behavior: 'instant' });
    expect(advance).not.toHaveBeenCalled();
  });
  it('offers review but not restoration of a stale private copy', async () => {
    api.command.mockResolvedValue({ draft: { version: 2, revision: 0, stage: 'survey', templateVersion: 1,
      value: { answers: { site: [{ name: 'Stale' }] }, outcome: '' }, cursor: { sectionId: 'site', scrollTop: 0 }, updatedAt: '' } });
    fieldwork();
    await settle();
    expect(screen.queryByRole('button', { name: 'Restore private draft' })).toBeNull();
    expect(screen.getByText(/older workbook or visit/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Discard private draft' })).toBeVisible();
  });
  it('protects a device recovery copy from new edits until explicitly restored or discarded', async () => {
    api.deviceRead.mockResolvedValue({ ownerId: 'person', payload: {
      base: JSON.stringify([run.stage, run.answers, run.outcome, run.safetyChecks]), revision: run.revision,
      draft: { answers: { site: [{ name: 'Device copy' }] }, outcome: '' },
    } });
    fieldwork();
    await settle();
    expect(screen.getByLabelText('Site name (required)')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Submit survey' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Restore draft', exact: true }));
    await settle();
    expect(screen.getByLabelText('Site name (required)')).toBeEnabled();
    expect(screen.getByLabelText('Site name (required)')).toHaveValue('Device copy');
  });
  it('opens hidden assessment entries when a stopped-work validation link needs correction', async () => {
    const stop = vi.fn();
    fieldwork({ onStop: stop, run: { ...run, stage: 'assessment', outcome: incompleteJob, answers: {
      _assessment: [{ operators: 100 }],
      _stop: [{ requested: true, reason: 'Unsafe', lead: 'Lead', acknowledged: true, signature: 'data:image/png;base64,iVBORw0KGgo=' }],
    } } });
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Record unable to proceed', exact: true }));
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Enter a whole number of operators from 0 to 50.' }));
    await frames();
    expect(screen.getByLabelText('Number of operators besides the visit lead (required)')).toHaveFocus();
    expect(screen.getByLabelText('Number of operators besides the visit lead (required)').closest('details')?.open).toBe(true);
    expect(stop).not.toHaveBeenCalled();
  });
  it('focuses the rendered worksheet top on Next and Previous', async () => {
    fieldwork();
    await settle();
    const next = screen.getByRole('button', { name: 'Next worksheet' });
    next.focus();
    fireEvent.click(next);
    await frames();
    expect(screen.getByRole('group', { name: 'Items' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Workbook worksheet' })).toHaveFocus();
    const previous = screen.getByRole('button', { name: 'Previous worksheet' });
    previous.focus();
    fireEvent.click(previous);
    await frames();
    expect(screen.getByRole('group', { name: 'Site' })).toBeVisible();
    expect(screen.getByRole('region', { name: 'Workbook worksheet' })).toHaveFocus();
  });
});

describe('Workbook creation', () => {
  it('uses paged summaries, debounces search and requests only the selected worksheet', async () => {
    api.command.mockImplementation(async (path: string) => {
      if (path.includes('?run=')) throw new Error('This workbook is unavailable.');
      return { cards: [run], more: !path.includes('page=1') };
    });
    render(<Workspace manager userId="person" />);
    await settle();
    expect(api.command.mock.calls).toEqual([['/api/workbooks?view=cards&page=0']]);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    await settle();
    expect(api.command).toHaveBeenLastCalledWith('/api/workbooks?view=cards&page=1');
    const input = screen.getByRole('textbox', { name: 'Search field work' });
    fireEvent.change(input, { target: { value: 'A' } });
    fireEvent.change(input, { target: { value: 'A & B' } });
    await act(() => vi.advanceTimersByTimeAsync(200));
    expect(api.command).toHaveBeenCalledTimes(3);
    expect(api.command).toHaveBeenLastCalledWith('/api/workbooks?view=cards&page=0&search=A+%26+B');
    fireEvent.click(screen.getByRole('button', { name: /Synthetic/ }));
    await settle();
    expect(api.command).toHaveBeenLastCalledWith('/api/workbooks?run=run');
    expect(screen.getByRole('alert')).toHaveTextContent('This workbook is unavailable.');
    fireEvent.click(screen.getByRole('button', { name: 'Back to field work' }));
    await settle();
    expect(screen.getByRole('textbox', { name: 'Search field work' })).toHaveValue('A & B');
  });

  it('preserves a committed stage when refresh fails and an older list request finishes late', async () => {
    const state = {
      admin: false, routing: [], issued: [], runs: [run], visits: [], people: [], settings: {}, settingsVersion: 1,
      events: [{ id: 'event', key: 'synthetic', runId: run.id, title: 'Synthetic action', recipient: 'Office', due: '', status: 'open' }],
    };
    let finish!: (value: typeof state) => void;
    const stale = new Promise<typeof state>((resolve) => { finish = resolve; });
    api.command.mockResolvedValueOnce(state)
      .mockImplementationOnce(() => stale)
      .mockResolvedValueOnce({ run: { ...run, revision: 2, stage: 'job-sheet' } })
      .mockRejectedValue(new Error('List refresh interrupted'));
    render(<Workspace manager={false} userId="person" />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Follow-ups', exact: true }));
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Resolve', exact: true }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('The change was saved, but the list could not refresh.');
    await act(async () => { finish(state); await stale; });
    fireEvent.click(screen.getByRole('button', { name: 'Field work', exact: true }));
    await settle();
    expect(screen.getByText('Job sheet', { exact: true })).toBeVisible();
    expect(screen.queryByText('Site survey', { exact: true })).toBeNull();
  });
  it('requires an explicit customer-site choice even when sites are available', async () => {
    api.command.mockImplementation(async (path: string) => path === '/api/workbooks/templates' ? { templates: [template] } : {
      admin: true, routing: [], issued: [], runs: [], visits: [], people: [], events: [], settings: {}, settingsVersion: 1,
      sites: [{ id: 'site-one', customer: 'Customer one', site_name: 'Site one' }, { id: 'site-two', customer: 'Customer two', site_name: 'Site two' }],
    });
    render(<Workspace manager userId="person" />);
    await settle();
    expect(api.command).not.toHaveBeenCalledWith('/api/workbooks/templates');
    fireEvent.click(screen.getByRole('button', { name: 'Start site survey' }));
    await settle();
    expect(api.command).toHaveBeenCalledWith('/api/workbooks/templates');
    expect(api.command).toHaveBeenCalledWith('/api/workbooks?view=sites');
    expect(screen.getByRole('combobox', { name: 'Customer site' })).toHaveValue('');
    expect(screen.getByRole('combobox', { name: 'Customer site' })).toBeRequired();
    fireEvent.change(screen.getByRole('combobox', { name: 'Customer site' }), { target: { value: 'site-two' } });
    expect(screen.getByRole('combobox', { name: 'Customer site' })).toHaveValue('site-two');
  });
});

describe('Workbook leave protection', () => {
  function Guard({ save, discard, go }: { save: () => Promise<void>; discard: () => Promise<void>; go: () => void }) {
    const dialog = useWorkbookLeaveGuard({ id: 'guard-test', dirty: true, save, discard });
    return <>{dialog}<button onClick={() => requestWorkbookNavigation(go)}>Switch workbook</button></>;
  }
  it('registers dirty work, protects refresh, stays on failed save, and only leaves after confirmation', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Save interrupted')).mockResolvedValue(undefined);
    const discard = vi.fn().mockResolvedValue(undefined), go = vi.fn();
    render(<Guard save={save} discard={discard} go={go} />);
    expect(hasWorkshopDirtyDrafts()).toBe(true);
    expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Switch workbook' }));
    fireEvent.click(screen.getByRole('button', { name: 'Stay', exact: true }));
    expect(go).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Switch workbook' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    await settle();
    expect(screen.getByRole('alert')).toHaveTextContent('Save interrupted');
    expect(go).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
    await settle();
    expect(go).toHaveBeenCalledTimes(1);
    expect(discard).not.toHaveBeenCalled();
    expect(hasWorkshopDirtyDrafts()).toBe(false);
  });
  it('does not leave after failed discard and allows explicit successful discard', async () => {
    const discard = vi.fn().mockRejectedValueOnce(new Error('Discard interrupted')).mockResolvedValue(undefined), go = vi.fn();
    const save = vi.fn();
    render(<Guard save={save} discard={discard} go={go} />);
    fireEvent.click(screen.getByRole('button', { name: 'Switch workbook' }));
    fireEvent.click(screen.getByRole('button', { name: 'Discard and leave' }));
    await settle();
    expect(go).not.toHaveBeenCalled();
    expect(screen.getByRole('alert')).toHaveTextContent('Discard interrupted');
    fireEvent.click(screen.getByRole('button', { name: 'Discard and leave' }));
    await settle();
    expect(go).toHaveBeenCalledTimes(1);
    expect(save).not.toHaveBeenCalled();
  });
  it('resumes a cancelled browser Back traversal only after a successful private save', async () => {
    const navigation = new EventTarget(), traverseTo = vi.fn(), save = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigation, { traverseTo });
    Object.defineProperty(window, 'navigation', { configurable: true, value: navigation });
    try {
      render(<Guard save={save} discard={vi.fn()} go={vi.fn()} />);
      const back = new Event('navigate', { cancelable: true });
      Object.assign(back, { canIntercept: true, hashChange: false, navigationType: 'traverse',
        destination: { url: location.href, key: 'previous-entry' } });
      act(() => { navigation.dispatchEvent(back); });
      expect(back.defaultPrevented).toBe(true);
      expect(traverseTo).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'Save and leave' }));
      await settle();
      expect(traverseTo).toHaveBeenCalledWith('previous-entry');
    } finally {
      Reflect.deleteProperty(window, 'navigation');
    }
  });
});

describe('Designer autosave and scrolling', () => {
  it('autosaves unfinished names and labels without publication, then exposes retry on failure', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('Draft connection failed')).mockResolvedValue(undefined);
    const publish = vi.fn();
    render(<Designer templates={[template]} onPublish={publish} onSaveDraft={save} draftOwnerId="person" />);
    fireEvent.change(screen.getByLabelText('Workbook name'), { target: { value: '' } });
    fireEvent.change(screen.getByLabelText('Question label'), { target: { value: '' } });
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ name: '', sections: expect.any(Array) }), expect.objectContaining({ sectionId: 'site' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Draft connection failed');
    expect(publish).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Retry private save' }));
    await settle();
    expect(screen.getByRole('status')).toHaveTextContent('Private draft saved to FFTS. Not published.');
    expect(publish).not.toHaveBeenCalled();
  });
  it('links publication errors to the correct question and focuses after the editor renders', async () => {
    render(<Designer templates={[template]} onPublish={vi.fn()} />);
    fireEvent.change(screen.getByLabelText('Question label'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish version 2' }));
    fireEvent.click(within(screen.getByRole('alert')).getByRole('button', { name: 'Enter a label for every question.' }));
    await frames();
    expect(screen.getByLabelText('Question label')).toHaveFocus();
    expect(screen.getByLabelText('Question label')).toHaveAttribute('aria-invalid', 'true');
    const link = within(screen.getByRole('alert')).getByRole('button', { name: 'Enter a label for every question.' });
    link.focus();
    fireEvent.click(link);
    await frames();
    expect(screen.getByLabelText('Question label')).toHaveFocus();
  });
  it('scrolls preview Previous/Next to its rendered top', async () => {
    render(<Designer templates={[template]} onPublish={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    fireEvent.click(screen.getByRole('button', { name: 'Next worksheet' }));
    await frames();
    expect(screen.getByRole('region', { name: 'Mobile field preview' })).toHaveFocus();
    expect(screen.getByRole('textbox', { name: 'Task *' })).toBeVisible();
    const previous = screen.getByRole('button', { name: 'Previous' });
    previous.focus();
    fireEvent.click(previous);
    await frames();
    expect(screen.getByRole('region', { name: 'Mobile field preview' })).toHaveFocus();
  });
});

describe('Workbook nested scroll helpers', () => {
  it('opens details and scrolls nested containers with the sticky-header offset', () => {
    const outer = document.createElement('div'), inner = document.createElement('div'), details = document.createElement('details'), input = document.createElement('input');
    outer.style.overflowY = inner.style.overflowY = 'auto';
    outer.append(inner); inner.append(details); details.append(input); document.body.append(outer);
    for (const container of [outer, inner]) {
      Object.defineProperty(container, 'scrollHeight', { value: 1000 });
      Object.defineProperty(container, 'clientHeight', { value: 200 });
      container.scrollTo = vi.fn();
      vi.spyOn(container, 'getBoundingClientRect').mockReturnValue({ top: 20 } as DOMRect);
    }
    vi.spyOn(input, 'getBoundingClientRect').mockReturnValue({ top: 300 } as DOMRect);
    focusWorkbookControl(input);
    expect(details.open).toBe(true);
    expect(input).toHaveFocus();
    expect(inner.scrollTo).toHaveBeenCalledWith({ top: 184, behavior: 'instant' });
    expect(outer.scrollTo).toHaveBeenCalledWith({ top: 184, behavior: 'instant' });
    restoreWorkbookScroll(input, 75);
    expect(inner.scrollTo).toHaveBeenLastCalledWith({ top: 75, behavior: 'instant' });
    outer.remove();
  });
});
