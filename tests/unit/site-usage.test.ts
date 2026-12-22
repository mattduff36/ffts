/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  SITE_USAGE_ACTIONS,
  SITE_USAGE_IDLE_MS,
  SITE_USAGE_MAX_EVENTS,
  bindSiteUsageCapture,
  createSiteUsageController,
  getBrowserSiteUsageController,
  normalizeSiteUsageBatch,
  sanitizeSiteUsageRoute,
  trackSiteUsageAction,
  type SiteUsageCaptureView,
  type SiteUsageEventRecord,
  type SiteUsageStorage,
} from '@/lib/analytics/site-usage';
import Fieldwork from '@/components/workbooks/Fieldwork';
import { PhotoGallery } from '@/components/workbooks/FieldInputs';
import { CustomersTable } from '@/app/(dashboard)/customers/components/CustomersTable';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { getWorkshopDraft } from '@/lib/client/workshop-task-drafts';

vi.mock('@/lib/client/workshop-task-drafts', () => ({
  getWorkshopDraft: vi.fn(async () => null),
  saveWorkshopDraft: vi.fn(async () => undefined),
  deleteWorkshopDraft: vi.fn(async () => undefined),
}));

afterEach(cleanup);

const PROFILE_A = '11111111-1111-4111-8111-111111111111';
const PROFILE_B = '22222222-2222-4222-8222-222222222222';
const JOE_CANE_PROFILE = '9eaacb08-743b-462e-8853-f0441e5aa014';

function memoryStorage(): SiteUsageStorage & { values: Map<string, string> } {
  const values = new Map<string, string>();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function createHarness(options?: {
  storage?: SiteUsageStorage;
  transport?: (body: string) => Promise<{ ok: boolean; status: number }>;
}) {
  let now = Date.now();
  const scheduled: Array<() => void> = [];
  const transport = options?.transport ?? vi.fn(async () => ({ ok: true, status: 200 }));
  const controller = createSiteUsageController({
    now: () => now,
    storage: options?.storage ?? memoryStorage(),
    transport,
    origin: 'http://localhost',
    schedule: (fn) => {
      scheduled.push(fn);
      return scheduled.length;
    },
    cancel: () => undefined,
  });
  return {
    controller,
    transport,
    scheduled,
    advance(ms: number) {
      now += ms;
    },
  };
}

describe('site usage sanitizing', () => {
  it('removes queries, fragments, and dynamic segments', () => {
    expect(sanitizeSiteUsageRoute(
      '/fleet/123e4567-e89b-12d3-a456-426614174000/jobs/42?token=SECRET#frag',
    )).toBe('/fleet/:id/jobs/:id');
    expect(sanitizeSiteUsageRoute('https://example.test/quotes/9?x=1')).toBe('/quotes/:id');
    expect(sanitizeSiteUsageRoute('/quotes/overview/10036-JC')).toBe('/quotes/overview/:id');
    expect(sanitizeSiteUsageRoute('/customers/Jane-Smith')).toBe('/customers/:id');
    expect(sanitizeSiteUsageRoute('/workbooks?run=PRIVATE_RUN&view=reports#PRIVATE_SECTION')).toBe('/workbooks');
    expect(sanitizeSiteUsageRoute('/api/workbooks/PRIVATE_RUN?quote=PRIVATE_QUOTE')).toBe('/api/workbooks/:id');
    expect(sanitizeSiteUsageRoute('/workbooks/PRIVATE_RUN/PRIVATE_SECTION')).toBe('/workbooks/:id/:id');
  });

  it.each(SITE_USAGE_ACTIONS)('accepts only the fixed business action %s', (action) => {
    const now = Date.now();
    const result = normalizeSiteUsageBatch({
      recording_id: '44444444-4444-4444-8444-444444444444',
      events: [{
        event_id: '33333333-3333-4333-8333-333333333333',
        event_type: 'click',
        occurred_at: new Date(now).toISOString(),
        route: '/workbooks?run=PRIVATE_RUN',
        details: { tag: 'other', action },
      }],
    }, now);
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.events[0]).toMatchObject({
      route: '/workbooks', details: { tag: 'other', action },
    });
    expect(JSON.stringify(result)).not.toContain('PRIVATE_RUN');
  });

  it.each([
    { action: 'workbook_open_PRIVATE_RUN' },
    { action: 'PRIVATE_SEARCH_TEXT' },
    { action: 1 },
    { action: null },
    { action: ['workbook_open'] },
    { action: { name: 'workbook_open' } },
    { action: 'workbook_open', value: 'PRIVATE_INPUT' },
    { action: 'workbook_open', record_id: PROFILE_A },
    { action: 'workbook_open', key: 'PRIVATE_KEY' },
  ])('rejects unlisted actions and additional metadata: %j', (details) => {
    expect(normalizeSiteUsageBatch({
      recording_id: '44444444-4444-4444-8444-444444444444',
      events: [{
        event_id: '33333333-3333-4333-8333-333333333333',
        event_type: 'click',
        occurred_at: new Date().toISOString(),
        route: '/workbooks',
        details: { tag: 'other', ...details },
      }],
    }).ok).toBe(false);
  });

  it('rejects ownership fields, freeform details, and oversized batches', () => {
    const now = Date.now();
    const event = {
      event_id: '33333333-3333-4333-8333-333333333333',
      event_type: 'navigation',
      occurred_at: new Date(now).toISOString(),
      route: '/fleet/15?secret=1',
      details: {},
    };
    const accepted = normalizeSiteUsageBatch({
      recording_id: '44444444-4444-4444-8444-444444444444',
      events: [event],
    }, now);
    expect(accepted.ok).toBe(true);
    if (accepted.ok) expect(accepted.events[0]?.route).toBe('/fleet/:id');

    expect(normalizeSiteUsageBatch({ ...event, user_id: PROFILE_A }, now).ok).toBe(false);
    expect(normalizeSiteUsageBatch({
      recording_id: '44444444-4444-4444-8444-444444444444',
      events: [{ ...event, details: { message: 'secret stack' } }],
    }, now).ok).toBe(false);
    expect(normalizeSiteUsageBatch({
      recording_id: '44444444-4444-4444-8444-444444444444',
      events: Array.from({ length: SITE_USAGE_MAX_EVENTS + 1 }, () => event),
    }, now).ok).toBe(false);
  });
});

describe('site usage recorder', () => {
  it('records allowlisted actions only during the existing consenting profile session', async () => {
    const harness = createHarness();
    harness.controller.noteAction('workbook_open');
    harness.controller.setProfile(PROFILE_A);
    harness.controller.noteAction('workbook_open');
    expect(harness.transport).not.toHaveBeenCalled();
    harness.controller.notePath('/workbooks?run=PRIVATE_RUN');
    await harness.controller.setEnabled(true);
    for (const action of SITE_USAGE_ACTIONS) harness.controller.noteAction(action);
    for (const action of ['PRIVATE_INPUT', `${PROFILE_A}`, 'workbook_open_PRIVATE_RUN', null, {}, 42]) {
      harness.controller.noteAction(action);
    }
    await harness.controller.flush();
    const events: SiteUsageEventRecord[] = vi.mocked(harness.transport).mock.calls
      .flatMap(([body]) => JSON.parse(body).events);
    expect(events.filter((event) => event.details.action).map((event) => event.details.action))
      .toEqual([...SITE_USAGE_ACTIONS]);
    expect(JSON.stringify(events)).not.toMatch(/PRIVATE_|11111111/);
    await harness.controller.setEnabled(false);
    const count = vi.mocked(harness.transport).mock.calls.length;
    harness.controller.noteAction('workbook_open');
    harness.controller.setProfile(PROFILE_B);
    harness.controller.noteAction('workbook_open');
    harness.controller.setProfile(null);
    harness.controller.noteAction('workbook_open');
    await harness.controller.flush();
    expect(harness.transport).toHaveBeenCalledTimes(count);
  });

  it('coalesces rapid repeated edits without losing subsequent distinct actions', async () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/scheduling');
    await harness.controller.setEnabled(true);
    for (let i = 0; i < 100; i += 1) harness.controller.noteAction('scheduling_search_jobs');
    expect(harness.controller.getStatus().droppedCount).toBe(0);
    harness.advance(1_001);
    harness.controller.noteAction('scheduling_search_jobs');
    harness.controller.noteAction('scheduling_job_open');
    harness.controller.noteAction('scheduling_job_open');
    await harness.controller.flush();
    const events: SiteUsageEventRecord[] = vi.mocked(harness.transport).mock.calls
      .flatMap(([body]) => JSON.parse(body).events);
    expect(events.filter((event) => event.details.action).map((event) => event.details.action))
      .toEqual(['scheduling_search_jobs', 'scheduling_search_jobs', 'scheduling_job_open', 'scheduling_job_open']);
  });

  it('starts Joe Cane recording by default once and captures subsequent navigation', async () => {
    const harness = createHarness();
    harness.controller.setProfile(JOE_CANE_PROFILE);
    expect(harness.controller.getStatus().enabled).toBe(true);
    await harness.controller.flush();
    harness.controller.setProfile(JOE_CANE_PROFILE);
    harness.controller.notePath('/quotes?token=SECRET');
    await harness.controller.flush();
    const events = vi.mocked(harness.transport).mock.calls.flatMap(([body]) => JSON.parse(body).events);
    expect(events.filter((event) => event.event_type === 'recording_started')).toHaveLength(1);
    expect(events).toContainEqual(expect.objectContaining({ event_type: 'navigation', route: '/quotes' }));
    expect(JSON.stringify(events)).not.toContain('SECRET');
  });

  it('does not carry Joe default recording into another account or sign-out', async () => {
    const harness = createHarness();
    harness.controller.setProfile(JOE_CANE_PROFILE);
    await harness.controller.flush();
    const calls = vi.mocked(harness.transport).mock.calls.length;
    harness.controller.setProfile(PROFILE_B);
    harness.controller.notePath('/training');
    await harness.controller.flush();
    expect(harness.controller.getStatus()).toMatchObject({ enabled: false, recordingId: null });
    expect(harness.transport).toHaveBeenCalledTimes(calls);
    harness.controller.setProfile(null);
    expect(harness.controller.getStatus()).toMatchObject({ enabled: false, recordingId: null });
  });

  it('respects Joe manual off choice when restoring the same tab session', async () => {
    const storage = memoryStorage();
    const first = createHarness({ storage });
    first.controller.setProfile(JOE_CANE_PROFILE);
    await first.controller.flush();
    await first.controller.setEnabled(false);
    const restored = createHarness({ storage });
    restored.controller.setProfile(JOE_CANE_PROFILE);
    await restored.controller.flush();
    expect(restored.controller.getStatus().enabled).toBe(false);
    expect(restored.transport).not.toHaveBeenCalled();
  });

  it('restores Joe existing recording without starting another recording', async () => {
    const storage = memoryStorage();
    const first = createHarness({ storage });
    first.controller.setProfile(JOE_CANE_PROFILE);
    await first.controller.flush();
    const restored = createHarness({ storage });
    restored.controller.setProfile(JOE_CANE_PROFILE);
    expect(restored.controller.getStatus()).toMatchObject({
      enabled: true, recordingId: first.controller.getStatus().recordingId,
    });
    expect(restored.transport).not.toHaveBeenCalled();
  });

  it('uploads active dwell during recording and stops producing events when off', async () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/scheduling');
    await harness.controller.setEnabled(true);
    harness.advance(5_000);
    harness.controller.tick();
    await harness.controller.flush();
    const batch = JSON.parse(String(vi.mocked(harness.transport).mock.calls.at(-1)?.[0]));
    expect(batch.events).toEqual(expect.arrayContaining([
      expect.objectContaining({ event_type: 'dwell', route: '/scheduling', duration_ms: 5000 }),
    ]));
    await harness.controller.setEnabled(false);
    const calls = vi.mocked(harness.transport).mock.calls.length;
    harness.controller.noteClick('button', 'save-button');
    harness.controller.notePath('/quotes');
    harness.advance(5000);
    harness.controller.tick();
    await harness.controller.flush();
    expect(harness.transport).toHaveBeenCalledTimes(calls);
  });

  it('stays off and sends nothing until started', async () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard?secret=1');
    harness.controller.noteClick('button', 'save-button');
    harness.controller.noteFetch('http://localhost/api/fleet/4?token=1', 'GET', 200, 12);
    await harness.controller.flush();

    expect(harness.transport).not.toHaveBeenCalled();
    expect(harness.controller.getStatus()).toMatchObject({
      enabled: false,
      pendingCount: 0,
      upload: 'idle',
    });
  });

  it('starts a unique recording, scrubs navigation, and drains when switched off', async () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard');
    await harness.controller.setEnabled(true);
    const firstRecording = harness.controller.getStatus().recordingId;
    harness.controller.notePath('/fleet/99?token=SECRET#row');
    harness.advance(5_000);
    await harness.controller.setEnabled(false);

    expect(harness.controller.getStatus()).toMatchObject({
      enabled: false,
      pendingCount: 0,
      upload: 'idle',
    });
    const bodies = vi.mocked(harness.transport).mock.calls.map((call) => String(call[0]));
    expect(bodies.join('')).not.toContain('SECRET');
    const normalized = bodies.map((body) => normalizeSiteUsageBatch(JSON.parse(body)));
    expect(normalized.every((result) => result.ok)).toBe(true);
    await harness.controller.setEnabled(true);
    expect(harness.controller.getStatus().recordingId).not.toBe(firstRecording);
    harness.controller.noteClick('button', 'later');
    expect(harness.controller.getStatus().enabled).toBe(true);
  });

  it('counts visible dwell and excludes hidden and idle time', async () => {
    const harness = createHarness();
    let posted = '';
    const hanging = createHarness({
      transport: async (body) => {
        posted = body;
        return { ok: true, status: 200 };
      },
    });
    hanging.controller.setProfile(PROFILE_A);
    hanging.controller.notePath('/dashboard');
    await hanging.controller.setEnabled(true);
    hanging.advance(10_000);
    hanging.controller.noteVisibility(false);
    hanging.advance(50_000);
    hanging.controller.noteVisibility(true);
    hanging.controller.notePath('/help');
    await hanging.controller.flush();
    const hiddenDwell = normalizeSiteUsageBatch(JSON.parse(posted));
    expect(hiddenDwell.ok).toBe(true);
    if (hiddenDwell.ok) {
      expect(hiddenDwell.events.find((event) => event.event_type === 'dwell')?.duration_ms).toBe(10_000);
    }

    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard');
    await harness.controller.setEnabled(true);
    harness.advance(SITE_USAGE_IDLE_MS + 10_000);
    harness.controller.tick();
    harness.controller.notePath('/help');
    await harness.controller.flush();
    const idleBody = vi.mocked(harness.transport).mock.calls.at(-1)?.[0];
    const idleDwell = normalizeSiteUsageBatch(JSON.parse(String(idleBody)));
    expect(idleDwell.ok).toBe(true);
    if (idleDwell.ok) {
      expect(idleDwell.events.find((event) => event.event_type === 'dwell')?.duration_ms).toBe(SITE_USAGE_IDLE_MS);
    }
  });

  it('shows a failed upload and retries the same events', async () => {
    let fail = true;
    const bodies: string[] = [];
    const harness = createHarness({
      transport: async (body) => {
        bodies.push(body);
        return fail ? { ok: false, status: 503 } : { ok: true, status: 200 };
      },
    });
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard');
    await harness.controller.setEnabled(true);

    expect(harness.controller.getStatus().upload).toBe('failed');
    expect(harness.controller.getStatus().pendingCount).toBeGreaterThan(0);
    expect(harness.scheduled).toHaveLength(1);
    fail = false;
    harness.scheduled[0]?.();
    await harness.controller.flush();

    expect(harness.controller.getStatus()).toMatchObject({ pendingCount: 0, upload: 'idle' });
    expect(JSON.parse(bodies[1] ?? '{}').events).toEqual(JSON.parse(bodies[0] ?? '{}').events);
  });

  it('keeps accounts isolated and survives storage failures', async () => {
    const storage = memoryStorage();
    const harness = createHarness({
      storage,
      transport: async () => ({ ok: false, status: 503 }),
    });
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard');
    await harness.controller.setEnabled(true);
    const pendingA = harness.controller.getStatus().pendingCount;
    harness.controller.setProfile(PROFILE_B);

    expect(harness.controller.getStatus()).toMatchObject({ enabled: false, pendingCount: 0 });
    expect(JSON.parse(storage.values.get(`ffts_site_usage_v1:${PROFILE_A}`) ?? '{}').enabled).toBe(true);
    expect(storage.values.get(`ffts_site_usage_v1:${PROFILE_B}`)).toBeUndefined();
    harness.controller.setProfile(PROFILE_A);
    expect(harness.controller.getStatus().enabled).toBe(true);
    expect(harness.controller.getStatus().pendingCount).toBe(pendingA);

    const failing = memoryStorage();
    failing.setItem = () => {
      throw new Error('quota');
    };
    const resilient = createHarness({ storage: failing });
    resilient.controller.setProfile(PROFILE_A);
    await expect(resilient.controller.setEnabled(true)).resolves.toBeUndefined();
    expect(resilient.controller.getStatus().enabled).toBe(true);
  });

  it('records safe click and fetch metadata, then removes listeners', async () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    harness.controller.notePath('/dashboard');
    await harness.controller.setEnabled(true);
    const listeners = new Map<string, (event?: unknown) => void>();
    const documentListeners = new Map<string, () => void>();
    const originalFetch = vi.fn(async () => ({ status: 204 }));
    const view: SiteUsageCaptureView = {
      document: {
        visibilityState: 'visible',
        addEventListener: (type, listener) => documentListeners.set(type, listener),
        removeEventListener: (type, listener) => {
          if (documentListeners.get(type) === listener) documentListeners.delete(type);
        },
      },
      addEventListener: (type, listener) => listeners.set(type, listener),
      removeEventListener: (type, listener) => {
        if (listeners.get(type) === listener) listeners.delete(type);
      },
      setInterval: () => 1,
      clearInterval: () => undefined,
      location: { origin: 'http://localhost' },
      fetch: originalFetch,
    };
    const unbind = bindSiteUsageCapture(harness.controller, view);
    listeners.get('keydown')?.({
      get key() { throw new Error('Must not inspect key values'); },
      get target() { throw new Error('Must not inspect typed values'); },
    });
    harness.controller.noteAction('workbook_draft_save');
    listeners.get('click')?.({
      target: {
        tagName: 'BUTTON',
        textContent: 'SECRET_TEXT',
        value: 'SECRET_VALUE',
        getAttribute: (name: string) => (name === 'data-testid' ? 'save-button' : null),
      },
    });
    listeners.get('error')?.({ message: 'SECRET_STACK', error: { stack: 'SECRET_STACK' } });
    await view.fetch('http://localhost/api/fleet/8?token=SECRET_QUERY', {
      method: 'POST',
      body: 'SECRET_BODY',
    });
    await view.fetch('http://localhost/api/me/site-usage', { method: 'POST', body: 'SECRET_BODY' });
    await view.fetch('https://example.test/outside');
    await view.fetch('http://localhost/api/auth/session');
    await harness.controller.flush();
    unbind();

    const posted = vi.mocked(harness.transport).mock.calls.map((call) => String(call[0])).join('');
    expect(posted).toContain('"tag":"button"');
    expect(posted).toContain('"test_id":"save-button"');
    expect(posted).toContain('"action":"workbook_draft_save"');
    expect(posted).toContain('"/api/fleet/:id"');
    expect(posted).toContain('"kind":"error"');
    expect(posted).not.toContain('SECRET_TEXT');
    expect(posted).not.toContain('SECRET_VALUE');
    expect(posted).not.toContain('SECRET_STACK');
    expect(posted).not.toContain('SECRET_QUERY');
    expect(posted).not.toContain('SECRET_BODY');
    expect(posted).not.toContain('example.test');
    expect(posted).not.toContain('/api/auth/session');
    expect(posted).not.toContain('/api/me/site-usage');
    expect(originalFetch).toHaveBeenCalledTimes(4);
    expect(view.fetch).toBe(originalFetch);
    expect(listeners.size).toBe(0);
    expect(documentListeners.size).toBe(0);
  });

  it('bounds the queue instead of growing forever', () => {
    const harness = createHarness();
    harness.controller.setProfile(PROFILE_A);
    void harness.controller.setEnabled(true);
    for (let index = 0; index < 90; index += 1) harness.controller.noteClick('div', 'row');
    const status = harness.controller.getStatus();
    expect(status.droppedCount).toBeGreaterThan(0);
    expect(status.pendingCount).toBeLessThanOrEqual(100);
  });
});

function workbookFixture(): WorkbookRun {
  return {
    id: 'PRIVATE_RUN', title: 'PRIVATE_TITLE', site: 'PRIVATE_SITE', customer: 'PRIVATE_CUSTOMER',
    customerId: 'PRIVATE_CUSTOMER_ID', siteId: 'PRIVATE_SITE_ID', contact: 'PRIVATE_CONTACT',
    address: 'PRIVATE_ADDRESS', stage: 'survey', answers: {}, visitDate: '', outcome: '',
    quoteId: '', quoteRef: '', visitId: '', assignedTo: '', revision: 1,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    template: { id: 'fixture', name: 'Test survey', version: 1, sections: [
      { id: 'general', title: 'General', fields: [
        { id: 'notes', label: 'Notes', type: 'text', required: true },
      ] },
      { id: 'risks', title: 'Risks', repeatable: true, fields: [
        { id: 'hazard', label: 'Hazard', type: 'text' },
      ] },
    ] },
  };
}

async function recordBrowserActions(interact: () => Promise<void>) {
  const events: SiteUsageEventRecord[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => {
    if (String(_input).startsWith('/api/workbooks/drafts'))
      return { ok: true, status: 200, json: async () => ({ draft: null }) };
    events.push(...JSON.parse(String(init?.body)).events);
    return { ok: true, status: 200, json: async () => ({ success: true }) };
  }));
  const controller = getBrowserSiteUsageController();
  controller.setProfile(null);
  window.sessionStorage.clear();
  controller.setProfile(PROFILE_A);
  controller.notePath('/workbooks?run=PRIVATE_RUN');
  await controller.setEnabled(true);
  try {
    await interact();
    await controller.flush();
    expect(JSON.stringify(events)).not.toContain('PRIVATE_');
    return events.filter((event) => event.details.action).map((event) => event.details.action);
  } finally {
    cleanup();
    await controller.setEnabled(false);
    controller.setProfile(null);
    vi.unstubAllGlobals();
  }
}

describe('business action handler wiring', () => {
  it('tracks search changes without recording the keyboard input or enabling recording', async () => {
    const controller = getBrowserSiteUsageController();
    controller.setProfile(PROFILE_B);
    render(createElement(CustomersTable, { customers: [], onRowClick: vi.fn() }));
    fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'PRIVATE_SEARCH' } });
    trackSiteUsageAction('customer_open');
    expect(controller.getStatus()).toMatchObject({ enabled: false, pendingCount: 0 });
    cleanup();
    controller.setProfile(null);
    const actions = await recordBrowserActions(async () => {
      render(createElement(CustomersTable, { customers: [], onRowClick: vi.fn() }));
      fireEvent.keyDown(screen.getByPlaceholderText('Search customers...'), { key: 'P' });
      fireEvent.change(screen.getByPlaceholderText('Search customers...'), { target: { value: 'PRIVATE_SEARCH' } });
    });
    expect(actions).toEqual(['customers_search']);
  });

  it('tracks keyboard-activated workbook validation, sections, risks, draft and submission attempts', async () => {
    const save = vi.fn(async () => undefined);
    const advance = vi.fn(async () => undefined);
    const actions = await recordBrowserActions(async () => {
      render(createElement(Fieldwork, { run: workbookFixture(), onSave: save,
        onAdvance: advance, onStop: vi.fn(), canSetJobResult: false }));
      // Native keyboard activation dispatches a click with no pointer click count.
      fireEvent.click(screen.getByRole('button', { name: 'Submit survey' }), { detail: 0 });
      expect(advance).not.toHaveBeenCalled();
      fireEvent.change(screen.getByRole('textbox', { name: 'Notes (required)' }), { target: { value: 'PRIVATE_NOTES' } });
      fireEvent.change(screen.getByLabelText('Survey worksheet'), { target: { value: 'risks' } });
      fireEvent.change(screen.getByLabelText('Hazard'), { target: { value: 'PRIVATE_RISK' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add entry' }), { detail: 0 });
      fireEvent.click(screen.getByRole('button', { name: 'Remove entry 2' }), { detail: 0 });
      fireEvent.click(screen.getByRole('button', { name: 'Confirm removal' }), { detail: 0 });
      fireEvent.click(screen.getByRole('button', { name: 'Save to workbook' }), { detail: 0 });
      await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Submit survey' }).getAttribute('disabled')).toBeNull());
      fireEvent.click(screen.getByRole('button', { name: 'Submit survey' }), { detail: 0 });
      await waitFor(() => expect(advance).toHaveBeenCalledTimes(1));
    });
    expect(actions).toEqual(['workbook_validation_failed', 'workbook_section_change',
      'workbook_risk_edit', 'workbook_risk_add', 'workbook_risk_remove',
      'workbook_draft_save', 'workbook_submit_survey']);
  });

  it.each(['Restore draft', 'Discard device draft'])('tracks %s without draft contents', async (label) => {
    const run = workbookFixture();
    const draft = { answers: { general: [{ notes: 'PRIVATE_RECOVERED' }] }, outcome: '' };
    vi.mocked(getWorkshopDraft).mockResolvedValueOnce({
      id: 'fixture', ownerId: PROFILE_A, route: '/workbooks', kind: 'workbook',
      payload: { draft, base: JSON.stringify([run.stage, run.answers, run.outcome, run.safetyChecks]) },
      updatedAt: Date.now(), expiresAt: Date.now() + 60_000,
    });
    const actions = await recordBrowserActions(async () => {
      render(createElement(Fieldwork, { run, ownerId: PROFILE_A, onSave: vi.fn(),
        onAdvance: vi.fn(), onStop: vi.fn(), canSetJobResult: false }));
      const button = await screen.findByRole('button', { name: label });
      await act(async () => { fireEvent.click(button, { detail: 0 }); });
    });
    expect(actions).toEqual([label === 'Discard device draft' ? 'workbook_recovery_discard' : 'workbook_recovery_restore']);
  });

  it('tracks a revision conflict without submitting or retaining either draft', async () => {
    const save = vi.fn(async () => undefined);
    const actions = await recordBrowserActions(async () => {
      const run = workbookFixture();
      const props = { onSave: save, onAdvance: vi.fn(), onStop: vi.fn(), canSetJobResult: false };
      const view = render(createElement(Fieldwork, { run, ...props }));
      fireEvent.change(screen.getByRole('textbox', { name: 'Notes (required)' }), { target: { value: 'PRIVATE_LOCAL' } });
      view.rerender(createElement(Fieldwork, { ...props, run: { ...run, revision: 2,
        answers: { general: [{ notes: 'PRIVATE_NEWER' }] } } }));
      fireEvent.click(screen.getByRole('button', { name: 'Save to workbook' }), { detail: 0 });
      expect(save).not.toHaveBeenCalled();
      expect(screen.getByRole('alert').textContent).toContain('This workbook changed after you opened it.');
    });
    expect(actions).toEqual(['workbook_revision_conflict']);
  });

  it('tracks photo selection and removal without names, captions, image data or validation text', async () => {
    const actions = await recordBrowserActions(async () => {
      render(createElement(PhotoGallery, { label: 'Photos', onChange: vi.fn(), value: [{
        id: 'PRIVATE_PHOTO', name: 'PRIVATE_FILENAME', caption: 'PRIVATE_CAPTION',
        src: 'data:image/jpeg;base64,PRIVATE_IMAGE',
      }] }));
      fireEvent.click(screen.getByRole('button', { name: 'Remove photo 1' }), { detail: 0 });
      fireEvent.change(screen.getByLabelText('Photos', { selector: 'input' }), { target: {
        files: [new File(['PRIVATE_FILE'], 'PRIVATE_FILENAME.txt', { type: 'text/plain' })],
      } });
      await screen.findByText('Choose a JPG, PNG or WebP photo under 20 MB.');
    });
    expect(actions).toEqual(['workbook_photo_remove', 'workbook_photo_add']);
  });
});
