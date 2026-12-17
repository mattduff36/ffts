/** @vitest-environment happy-dom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useWorkbookPrivateDraft } from '@/components/workbooks/useWorkbookPrivateDraft';
import { WorkbookRequestError } from '@/components/workbooks/Library';
import type { WorkbookRun } from '@/lib/workbooks/model';
import type { WorkbookPrivateDraft } from '@/lib/workbooks/run-draft';

const api = vi.hoisted(() => ({ command: vi.fn() }));
vi.mock('@/components/workbooks/Library', () => ({
  command: api.command,
  WorkbookRequestError: class extends Error { constructor(message: string, readonly status: number) { super(message); } },
}));

const run: WorkbookRun = {
  id: 'run', title: 'Synthetic', customer: 'Customer', customerId: 'c', site: 'Site', siteId: 's',
  address: '', contact: '', stage: 'survey', revision: 1, answers: {}, outcome: '',
  template: { id: 'template', name: 'Template', version: 1, sections: [{ id: 'site', title: 'Site', fields: [{ id: 'name', label: 'Name', type: 'text', required: true }] }] },
  assignedTo: 'person', quoteId: '', quoteRef: '', visitId: '', visitDate: '', createdAt: '', updatedAt: '',
};
const position = () => ({ sectionId: 'site', scrollTop: 200 });
const props = () => ({ run, value: { answers: { site: [{ name: '' }] }, outcome: '' as const },
  dirty: true, enabled: true, blocked: false, cursor: position });
function response(body: ReturnType<typeof props>['value'], version = 1): { draft: WorkbookPrivateDraft } {
  return { draft: { version, revision: 1, stage: 'survey', templateVersion: 1,
    value: body, cursor: position(), updatedAt: '2026-12-17T00:00:00Z' } };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (failure: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
beforeEach(() => {
  vi.useFakeTimers();
  api.command.mockReset();
  api.command.mockImplementation(async (_path, body) => body ? response(body.value, body.version + 1) : { draft: null });
});
afterEach(() => { cleanup(); vi.useRealTimers(); });
const settle = () => act(async () => { await Promise.resolve(); });

describe('Workbook private autosave', () => {
  it('debounces incomplete forms and never submits, signs or advances them', async () => {
    const { result } = renderHook(() => useWorkbookPrivateDraft(props()));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(1499));
    expect(api.command).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(result.current.phase).toBe('saved');
    expect(api.command).toHaveBeenLastCalledWith('/api/workbooks/drafts', expect.objectContaining({
      action: 'save', version: 0, revision: 1, value: props().value, cursor: position(),
    }));
    expect(api.command.mock.calls.filter(([, body]) => body).every(([path, body]) =>
      path === '/api/workbooks/drafts' && body.action === 'save')).toBe(true);
  });
  it('serializes a slow save and writes the latest input with the returned version', async () => {
    const first = deferred<ReturnType<typeof response>>();
    api.command.mockImplementationOnce(async () => ({ draft: null })).mockImplementationOnce(() => first.promise)
      .mockImplementation(async (_path, body) => response(body.value, body.version + 1));
    const initial = props();
    const { result, rerender } = renderHook((input) => useWorkbookPrivateDraft(input), { initialProps: initial });
    await settle();
    let save!: Promise<void>;
    act(() => { save = result.current.save(); });
    expect(result.current.phase).toBe('saving');
    const latest = { ...initial, value: { ...initial.value, answers: { site: [{ name: 'Latest incomplete input' }] } } };
    rerender(latest);
    await act(async () => { first.resolve(response(initial.value)); await save; });
    expect(api.command).toHaveBeenCalledTimes(3);
    expect(api.command.mock.lastCall?.[1]).toMatchObject({ version: 1, value: latest.value });
    expect(result.current.version()).toBe(2);
    expect(result.current.phase).toBe('saved');
  });
  it('keeps failures visible until an explicit retry succeeds with the same entered values', async () => {
    const initial = props();
    api.command.mockImplementationOnce(async () => ({ draft: null }))
      .mockRejectedValueOnce(new Error('Connection interrupted'))
      .mockImplementation(async (_path, body) => response(body.value));
    const { result } = renderHook(() => useWorkbookPrivateDraft(initial));
    await settle();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    expect(result.current.phase).toBe('error');
    expect(result.current.error).toBe('Connection interrupted');
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.command).toHaveBeenCalledTimes(2);
    await act(() => result.current.save());
    expect(api.command.mock.lastCall?.[1].value).toEqual(initial.value);
    expect(result.current.phase).toBe('saved');
    expect(result.current.error).toBe('');
  });
  it('retains the editing-base revision when the official run refreshes while dirty', async () => {
    const initial = props();
    const { result, rerender } = renderHook((input) => useWorkbookPrivateDraft(input), { initialProps: initial });
    await settle();
    rerender({ ...initial, run: { ...run, revision: 2 } });
    await act(() => result.current.save());
    expect(api.command.mock.lastCall?.[1].revision).toBe(1);
  });
  it('blocks overwriting conflicts until the saved copy is explicitly reviewed and accepted', async () => {
    const initial = props();
    api.command.mockImplementationOnce(async () => ({ draft: null }))
      .mockRejectedValueOnce(new WorkbookRequestError('Changed in another tab', 409))
      .mockResolvedValueOnce(response(initial.value, 3))
      .mockImplementation(async (_path, body) => response(body.value, body.version + 1));
    const { result } = renderHook(() => useWorkbookPrivateDraft(initial));
    await settle();
    await act(async () => { await expect(result.current.save()).rejects.toThrow('Changed in another tab'); });
    expect(result.current.conflict).toBe(true);
    await act(async () => { await expect(result.current.save()).rejects.toThrow('Review the latest workbook'); });
    expect(api.command).toHaveBeenCalledTimes(2);
    await act(() => result.current.load());
    expect(result.current.recovery?.version).toBe(3);
    act(() => result.current.acceptRecovery());
    await act(() => result.current.save());
    expect(result.current.conflict).toBe(false);
    expect(api.command.mock.lastCall?.[1].version).toBe(3);
  });
  it('settles an in-flight write before discard and prevents a late resurrection', async () => {
    const first = deferred<ReturnType<typeof response>>();
    api.command.mockImplementationOnce(async () => ({ draft: null })).mockImplementationOnce(() => first.promise)
      .mockImplementation(async (_path, body) => ({ draft: { ...response(props().value, body.version + 1).draft, value: null } }));
    const { result } = renderHook(() => useWorkbookPrivateDraft(props()));
    await settle();
    let save!: Promise<void>, discard!: Promise<void>;
    act(() => { save = result.current.save(); });
    act(() => { discard = result.current.discard(); });
    expect(api.command).toHaveBeenCalledTimes(2);
    await act(async () => { first.resolve(response(props().value)); await save; await discard; });
    expect(api.command.mock.lastCall?.[1]).toMatchObject({ action: 'discard', version: 1 });
    expect(result.current.version()).toBe(2);
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.command).toHaveBeenCalledTimes(3);
    expect(result.current.phase).toBe('discarded');
  });
  it('allows explicit recovery after another tab discarded its private copy', async () => {
    api.command.mockImplementationOnce(async () => ({ draft: null }))
      .mockRejectedValueOnce(new WorkbookRequestError('Changed in another tab', 409))
      .mockResolvedValueOnce({ draft: { ...response(props().value, 3).draft, value: null } })
      .mockImplementation(async (_path, body) => response(body.value, body.version + 1));
    const { result } = renderHook(() => useWorkbookPrivateDraft(props()));
    await settle();
    await act(async () => { await expect(result.current.save()).rejects.toThrow(); });
    await act(() => result.current.load());
    expect(result.current.recovery).toMatchObject({ version: 3, value: null });
    expect(result.current.recoveryMatches).toBe(true);
    act(() => result.current.acceptRecovery());
    await act(() => result.current.save());
    expect(api.command.mock.lastCall?.[1]).toMatchObject({ version: 3, revision: 1 });
  });
  it('does not fetch or autosave read-only workbooks', async () => {
    renderHook(() => useWorkbookPrivateDraft({ ...props(), enabled: false }));
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(api.command).not.toHaveBeenCalled();
  });
  it('does not offer to rebase retained input when a tombstone belongs to a newer official revision', async () => {
    const initial = props();
    api.command.mockImplementationOnce(async () => ({ draft: null }))
      .mockRejectedValueOnce(new WorkbookRequestError('Changed in another tab', 409))
      .mockResolvedValueOnce({ draft: { ...response(initial.value, 3).draft, revision: 2, value: null } });
    const { result, rerender } = renderHook((input) => useWorkbookPrivateDraft(input), { initialProps: initial });
    await settle();
    await act(async () => { await expect(result.current.save()).rejects.toThrow(); });
    rerender({ ...initial, run: { ...run, revision: 2 } });
    await act(() => result.current.load());
    expect(result.current.recoveryMatches).toBe(false);
    expect(result.current.conflict).toBe(true);
  });
});
