/** @vitest-environment happy-dom */
/// <reference types="@testing-library/jest-dom/vitest" />

import type { ReactNode } from 'react';
import type { Quote } from '@/app/(dashboard)/quotes/types';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NuqsTestingAdapter } from 'nuqs/adapters/testing';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { SchedulingManagerBoard } from '@/app/(dashboard)/scheduling/components/SchedulingManagerBoard';
import { CoalescedBackgroundReconciler } from '@/app/(dashboard)/scheduling/components/scheduling-board-reconciliation';
import {
  getSchedulingViewStorageKey,
  SCHEDULING_BOARD_VIEWS,
} from '@/lib/config/scheduling-view-preference';
import {
  getSchedulingPrimaryStorageKey,
  SCHEDULING_BOARD_PRIMARIES,
} from '@/lib/config/scheduling-primary-preference';
import { parseISO, subDays } from 'date-fns';
import { SchedulingApiError } from '@/lib/client/scheduling';
import {
  formatScheduleDate,
  getSchedulingWeek,
} from '@/lib/utils/scheduling';
import type { SchedulingBoardPayload } from '@/types/scheduling';

interface DragEndEvent {
  canceled?: boolean;
  operation: {
    source: { data?: Record<string, unknown> } | null;
    target: { data?: Record<string, unknown> } | null;
  };
}

interface DndAnnouncements {
  dragover?: (event: DragEndEvent) => string | undefined;
}

interface DraggableOptions {
  id: string;
  disabled?: boolean;
}

interface DroppableOptions {
  id: string;
  type?: string;
  accept?: string[] | string;
  data?: Record<string, unknown>;
  disabled?: boolean;
}

let timelineViewportWidth = 1800;
let resizeObservers: MockResizeObserver[] = [];

class MockResizeObserver {
  private readonly callback: ResizeObserverCallback;
  private observedTarget: Element | null = null;

  constructor(callback: ResizeObserverCallback) {
    this.callback = callback;
    resizeObservers.push(this);
  }

  observe(target: Element) {
    this.observedTarget = target;
    this.resizeObserved(timelineViewportWidth);
  }

  unobserve(target: Element) {
    if (this.observedTarget === target) this.observedTarget = null;
  }

  disconnect() {
    this.observedTarget = null;
    resizeObservers = resizeObservers.filter((observer) => observer !== this);
  }

  resizeObserved(clientWidth: number, contentRectWidth = clientWidth) {
    if (!this.observedTarget) return;
    Object.defineProperty(this.observedTarget, 'clientWidth', {
      configurable: true,
      value: clientWidth,
    });
    this.resize(this.observedTarget, contentRectWidth);
  }

  resize(target: Element, width: number) {
    this.callback(
      [{
        target,
        contentRect: { width },
      } as unknown as ResizeObserverEntry],
      this
    );
  }
}

function resizeTimelineViewport(width: number, contentRectWidth = width) {
  timelineViewportWidth = width;
  for (const resizeObserver of resizeObservers) {
    resizeObserver.resizeObserved(width, contentRectWidth);
  }
}

const {
  dndState,
  permissionState,
  sensitiveAccessState,
  mockCreateAssignment,
  mockCreateProjectJob,
  mockDeleteJob,
  mockEnqueueVisit,
  mockFetchBoard,
  mockFetchProjectCandidates,
  mockFetchQuoteCandidates,
  mockFetchVisitBacklog,
  mockFetchResourceJobs,
  mockMoveAssignment,
  mockPreviewVisitBacklog,
  mockQuickAdd,
  mockScheduleQueuedVisit,
  mockSaveQuoteSchedule,
  mockSaveScheduleJob,
  mockSaveVisit,
  mockToastInfo,
  mockAddDayTeamMember,
  mockAddDayTeamPlant,
  mockCopyDayTeams,
  mockRemoveDayTeamMember,
  mockRemoveDayTeamPlant,
  mockAssignDayTeam,
  mockSaveTeamSettings,
} = vi.hoisted(() => ({
  dndState: {
    onDragEnd: undefined as ((event: DragEndEvent) => void) | undefined,
    onDragStart: undefined as ((event: DragEndEvent) => void) | undefined,
    announcements: undefined as DndAnnouncements | undefined,
    draggableOptions: [] as DraggableOptions[],
    droppableOptions: [] as DroppableOptions[],
    sensors: [] as unknown[],
  },
  permissionState: {
    quotes: true,
    customers: true,
  },
  sensitiveAccessState: {
    loading: false,
    required: true,
    unlocked: true,
    canAccess: true,
    stateAvailable: true,
  },
  mockCreateAssignment: vi.fn(),
  mockCreateProjectJob: vi.fn(),
  mockDeleteJob: vi.fn(),
  mockEnqueueVisit: vi.fn(),
  mockFetchBoard: vi.fn(),
  mockFetchProjectCandidates: vi.fn(),
  mockFetchQuoteCandidates: vi.fn(),
  mockFetchVisitBacklog: vi.fn(),
  mockFetchResourceJobs: vi.fn(),
  mockMoveAssignment: vi.fn(),
  mockPreviewVisitBacklog: vi.fn(),
  mockQuickAdd: vi.fn(),
  mockScheduleQueuedVisit: vi.fn(),
  mockSaveQuoteSchedule: vi.fn(),
  mockSaveScheduleJob: vi.fn(),
  mockSaveVisit: vi.fn(),
  mockToastInfo: vi.fn(),
  mockAddDayTeamMember: vi.fn(),
  mockAddDayTeamPlant: vi.fn(),
  mockCopyDayTeams: vi.fn(),
  mockRemoveDayTeamMember: vi.fn(),
  mockRemoveDayTeamPlant: vi.fn(),
  mockAssignDayTeam: vi.fn(),
  mockSaveTeamSettings: vi.fn(),
}));

const quoteHostState = vi.hoisted(() => ({ loader: vi.fn(), mounts: vi.fn(), unmounts: vi.fn() }));

vi.mock('next/dynamic', async () => {
  const React = await import('react');
  return { default: (loader: () => Promise<React.ComponentType<Record<string, unknown>>>, options: { loading: React.ComponentType }) => {
    return function DynamicQuoteHost(props: Record<string, unknown>) {
      const [Host, setHost] = React.useState<React.ComponentType<Record<string, unknown>> | null>(null);
      React.useEffect(() => {
        let active = true;
        quoteHostState.loader();
        void loader().then((component) => { if (active) setHost(() => component); });
        return () => { active = false; };
      }, []);
      return Host ? <Host {...props} /> : <options.loading />;
    };
  } };
});

vi.mock('@/app/(dashboard)/quotes/components/QuoteCreationHost', async () => {
  const React = await import('react');
  return { QuoteCreationHost: ({ open, onClose, onCreated }: { open: boolean; onClose: () => void; onCreated: (quote: Quote) => void }) => {
    const [draft, setDraft] = React.useState('');
    React.useEffect(() => { quoteHostState.mounts(); return () => { quoteHostState.unmounts(); }; }, []);
    if (!open) return null;
    return <section aria-label="Quote host fixture">
      <input aria-label="Quote host draft" value={draft} onChange={event => setDraft(event.target.value)} />
      <button onClick={onClose}>Close quote fixture</button>
      <button onClick={() => { onCreated({ id: 'created-quote', quote_reference: 'Q-NEW-2', base_quote_reference: 'Q-NEW', subject_line: 'Created job', customer: { company_name: 'Created Customer' }, customer_site: { site_name: 'Created Site' }, estimated_duration_days: 2, estimated_duration_minutes: 90 } as Quote); onClose(); }}>Create quote fixture</button>
    </section>;
  } };
});

vi.mock('@dnd-kit/dom', () => ({
  Accessibility: {
    configure: vi.fn((options: { announcements?: DndAnnouncements }) => {
      dndState.announcements = options.announcements;
      return {};
    }),
  },
  KeyboardSensor: {},
  PointerActivationConstraints: {
    Delay: class MockDelayConstraint {},
    Distance: class MockDistanceConstraint {},
  },
  PointerSensor: {
    configure: vi.fn(() => ({})),
  },
}));

vi.mock('@dnd-kit/react', () => ({
  DragDropProvider: ({
    children,
    onDragEnd,
    onDragStart,
    plugins,
    sensors,
  }: {
    children: ReactNode;
    onDragEnd?: (event: DragEndEvent) => void;
    onDragStart?: (event: DragEndEvent) => void;
    plugins?: (defaults: unknown[]) => unknown[];
    sensors?: unknown[];
  }) => {
    dndState.onDragEnd = onDragEnd;
    dndState.onDragStart = onDragStart;
    dndState.sensors = sensors || [];
    plugins?.([]);
    return children;
  },
  DragOverlay: ({ children }: { children: ReactNode }) => children,
  useDraggable: (options: DraggableOptions) => {
    dndState.draggableOptions.push(options);
    return { ref: vi.fn(), handleRef: vi.fn(), isDragging: false };
  },
  useDroppable: (options: DroppableOptions) => {
    dndState.droppableOptions.push(options);
    return { ref: vi.fn(), isDropTarget: false };
  },
}));

vi.mock('sonner', () => ({
  toast: {
    error: vi.fn(),
    info: mockToastInfo,
    success: vi.fn(),
  },
}));

vi.mock('@/lib/hooks/usePermissionCheck', () => ({
  usePermissionCheck: (moduleName: 'quotes' | 'customers') => ({
    hasPermission: permissionState[moduleName] ?? true,
    loading: false,
    serviceUnavailable: false,
  }),
}));

vi.mock('@/components/security/SensitiveModuleGate', () => ({
  useSensitiveModuleAccess: () => ({
    loading: sensitiveAccessState.loading,
    state: sensitiveAccessState.stateAvailable
      ? {
          required: sensitiveAccessState.required,
          unlocked: sensitiveAccessState.unlocked,
        }
      : null,
    canAccess: sensitiveAccessState.canAccess,
    refresh: vi.fn(),
    unlock: vi.fn(),
    renew: vi.fn(),
  }),
  SensitiveModuleGate: () => <div data-testid="quotes-sensitive-pin-gate">Sensitive PIN gate</div>,
  SensitiveModuleSessionManager: () => null,
}));

vi.mock('@/lib/client/scheduling', async () => {
  const actual = await vi.importActual<typeof import('@/lib/client/scheduling')>(
    '@/lib/client/scheduling'
  );
  return {
    ...actual,
    createProjectScheduleJob: mockCreateProjectJob,
    createScheduleAssignment: mockCreateAssignment,
    deletePlantUnavailability: vi.fn(),
    deleteScheduleAssignment: vi.fn().mockResolvedValue({ success: true }),
    deleteScheduleJob: mockDeleteJob,
    enqueueScheduleVisit: mockEnqueueVisit,
    fetchScheduleProjectCandidates: mockFetchProjectCandidates,
    fetchSchedulingBoard: mockFetchBoard,
    fetchScheduleQuoteCandidates: mockFetchQuoteCandidates,
    fetchScheduleVisitBacklog: mockFetchVisitBacklog,
    fetchScheduleResourceJobs: mockFetchResourceJobs,
    moveScheduleAssignment: mockMoveAssignment,
    previewScheduleVisitBacklog: mockPreviewVisitBacklog,
    quickAddScheduleProject: mockQuickAdd,
    scheduleQueuedVisit: mockScheduleQueuedVisit,
    deleteScheduleVisit: vi.fn(),
    savePlantUnavailability: vi.fn(),
    saveScheduleJob: mockSaveScheduleJob,
    saveQuoteSchedule: mockSaveQuoteSchedule,
    saveScheduleVisit: mockSaveVisit,
    addScheduleDayTeamMember: mockAddDayTeamMember,
    addScheduleDayTeamPlant: mockAddDayTeamPlant,
    copyScheduleDayTeams: mockCopyDayTeams,
    removeScheduleDayTeamMember: mockRemoveDayTeamMember,
    removeScheduleDayTeamPlant: mockRemoveDayTeamPlant,
    assignScheduleDayTeam: mockAssignDayTeam,
    saveScheduleTeamSettings: mockSaveTeamSettings,
  };
});

const board: SchedulingBoardPayload = {
  week: { start: '2026-07-13', end: '2026-07-19' },
  jobs: [{
    id: 'job-1',
    job_reference: 'JOB-101',
    title: 'Crown reduction',
    description: null,
    site_address: 'Riverside Estate',
    status: 'scheduled',
    source_type: 'manual',
    start_date: '2026-07-13',
    end_date: '2026-07-15',
    estimated_duration_minutes: 240,
    required_staff_count: 3,
    quote_id: null,
    quote_project_number_id: 'project-1',
    customer_id: null,
    customer_site_id: null,
    is_drop_on_ready: false,
    tags: [],
    created_by: null,
    updated_by: null,
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
  }],
  tags: [],
  visits: [{
    id: 'visit-1',
    job_id: 'job-1',
    sequence_number: 1,
    title: 'Morning visit',
    starts_at: '2026-07-14T08:00:00Z',
    ends_at: '2026-07-14T12:00:00Z',
    status: 'planned',
    notes: null,
    created_by: 'manager-1',
    updated_by: 'manager-1',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
  }],
  assignments: [{
    id: 'assignment-1',
    job_id: 'job-1',
    work_date: '2026-07-14',
    visit_id: 'visit-1',
    profile_id: 'employee-1',
    resource_type: 'employee',
    employee: {
      id: 'employee-1',
      full_name: 'Alex Smith',
      employee_id: 'E001',
      team_id: 'team-1',
      team_name: 'Arborists',
      kind: 'employee',
    },
    notes: null,
    conflict_override: false,
    conflict_codes: [],
    conflict_override_by: null,
    conflict_override_at: null,
    assigned_by: 'manager-1',
    created_at: '2026-07-01T00:00:00Z',
    updated_at: '2026-07-01T00:00:00Z',
    conflicts: [],
    visit: {
      id: 'visit-1',
      job_id: 'job-1',
      sequence_number: 1,
      title: 'Morning visit',
      starts_at: '2026-07-14T08:00:00Z',
      ends_at: '2026-07-14T12:00:00Z',
      status: 'planned',
      notes: null,
      created_by: 'manager-1',
      updated_by: 'manager-1',
      created_at: '2026-07-01T00:00:00Z',
      updated_at: '2026-07-01T00:00:00Z',
    },
  }],
  resources: {
    employees: [{
      id: 'employee-1',
      full_name: 'Alex Smith',
      employee_id: 'E001',
      team_id: 'team-1',
      team_name: 'Arborists',
      kind: 'employee',
    }, {
      id: 'employee-2',
      full_name: 'Bob Jones',
      employee_id: 'E002',
      team_id: 'team-1',
      team_name: 'Arborists',
      kind: 'employee',
    }],
    plant: [],
  },
  employee_capacity: [{
    date: '2026-07-14',
    available_employee_count: 2,
    total_available_minutes: 660,
    employees: [{
      profile_id: 'employee-1',
      full_name: 'Alex Smith',
      available_minutes: 210,
    }, {
      profile_id: 'employee-2',
      full_name: 'Bob Jones',
      available_minutes: 450,
    }],
  }],
  plant_unavailability: [],
  day_teams: [],
};

function mockWideViewport(matches: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      matches,
      media: '(min-width: 1280px)',
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

function installReceiverSensitiveBrowserTimers() {
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const receiverSensitiveSetTimeout = function (
    this: unknown,
    handler: TimerHandler,
    timeout?: number,
    ...args: unknown[]
  ) {
    if (this instanceof CoalescedBackgroundReconciler) {
      throw new TypeError('Illegal invocation');
    }
    return Reflect.apply(originalSetTimeout, globalThis, [handler, timeout, ...args]);
  } as typeof setTimeout;
  const receiverSensitiveClearTimeout = function (
    this: unknown,
    timer?: ReturnType<typeof setTimeout>
  ) {
    if (this instanceof CoalescedBackgroundReconciler) {
      throw new TypeError('Illegal invocation');
    }
    return Reflect.apply(originalClearTimeout, globalThis, [timer]);
  } as typeof clearTimeout;

  globalThis.setTimeout = receiverSensitiveSetTimeout;
  globalThis.clearTimeout = receiverSensitiveClearTimeout;

  return () => {
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  };
}

function renderBoard(searchParams = '', userId = 'manager-1') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let currentUserId = userId;
  const renderTree = () => (
    <NuqsTestingAdapter searchParams={searchParams} hasMemory>
      <QueryClientProvider client={queryClient}>
        <SchedulingManagerBoard userId={currentUserId} />
      </QueryClientProvider>
    </NuqsTestingAdapter>
  );
  const result = render(renderTree());
  return Object.assign(result, {
    rerenderBoard: (nextUserId = currentUserId) => { currentUserId = nextUserId; result.rerender(renderTree()); },
    queryClient,
  });
}

function prepareDailyBoard() {
  const today = formatScheduleDate(new Date());
  const currentWeek = getSchedulingWeek(today);
  localStorage.setItem(
    getSchedulingViewStorageKey('manager-1'),
    SCHEDULING_BOARD_VIEWS.daily
  );
  mockFetchBoard.mockResolvedValue({
    ...board,
    week: currentWeek,
    jobs: [{
      ...board.jobs[0],
      start_date: currentWeek.start,
      end_date: currentWeek.end,
    }],
    visits: [{
      ...board.visits[0],
      starts_at: `${today}T10:00:00.000Z`,
      ends_at: `${today}T12:00:00.000Z`,
    }],
    assignments: [],
  });
  return today;
}

async function openJobActions() {
  fireEvent.pointerDown(screen.getAllByRole('button', { name: 'Actions for JOB-101 visit 1' })[0], {
    button: 0, ctrlKey: false, pointerType: 'mouse',
  });
  return within(await screen.findByRole('menu'));
}

describe('SchedulingManagerBoard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    dndState.onDragEnd = undefined;
    dndState.onDragStart = undefined;
    dndState.announcements = undefined;
    dndState.draggableOptions.length = 0;
    dndState.droppableOptions.length = 0;
    dndState.sensors.length = 0;
    localStorage.clear();
    timelineViewportWidth = 1800;
    resizeObservers = [];
    permissionState.quotes = true;
    permissionState.customers = true;
    sensitiveAccessState.loading = false;
    sensitiveAccessState.required = true;
    sensitiveAccessState.unlocked = true;
    sensitiveAccessState.canAccess = true;
    sensitiveAccessState.stateAvailable = true;
    vi.stubGlobal('ResizeObserver', MockResizeObserver);
    mockWideViewport(false);
    mockFetchBoard.mockResolvedValue(board);
    mockFetchResourceJobs.mockResolvedValue([]);
    mockCreateAssignment.mockResolvedValue({
      assignments: [{
        id: 'assignment-new',
        job_id: 'job-1',
        work_date: '2026-07-14',
        visit_id: 'visit-1',
        profile_id: 'employee-2',
        conflict_override: false,
        conflict_codes: [],
        conflict_override_by: null,
        conflict_override_at: null,
        assigned_by: 'manager-1',
        notes: null,
        created_at: '2026-07-14T08:00:00.000Z',
        updated_at: '2026-07-14T08:00:00.000Z',
      }],
      employee_capacity: [{
        date: '2026-07-14',
        available_employee_count: 0,
        total_available_minutes: 0,
        employees: [],
      }],
    });
    mockCreateProjectJob.mockResolvedValue({ job: board.jobs[0] });
    mockDeleteJob.mockResolvedValue({
      success: true,
      source_type: 'manual',
      quote_id: null,
      project_number_id: 'project-1',
    });
    mockEnqueueVisit.mockResolvedValue({
      visit_id: 'visit-1',
      job_id: 'job-1',
      assignment_count: 1,
      queued_at: '2026-07-14T09:00:00.000Z',
    });
    mockFetchProjectCandidates.mockResolvedValue([]);
    mockFetchVisitBacklog.mockResolvedValue([]);
    mockMoveAssignment.mockResolvedValue({ assignment: { id: 'assignment-1' } });
    mockPreviewVisitBacklog.mockResolvedValue({
      visit_id: 'visit-1',
      job_id: 'job-1',
      job_reference: 'JOB-101',
      sequence_number: 1,
      assignment_count: 1,
      fingerprint: 'preview-hash',
      already_queued: false,
    });
    mockQuickAdd.mockResolvedValue({
      job: {
        ...board.jobs[0],
        id: 'job-quick',
        job_reference: '60010-MD',
        title: 'Emergency works',
      },
      visit: {
        ...board.visits[0],
        id: 'visit-quick',
        job_id: 'job-quick',
      },
      project_number_id: 'project-quick',
      project_reference: '60010-MD',
      was_project_created: true,
    });
    mockFetchQuoteCandidates.mockResolvedValue([{
      id: '33333333-3333-4333-8333-333333333333',
      quote_reference: 'Q-100',
      base_quote_reference: 'Q-100',
      title: 'Oak reduction',
      customer_name: 'Example Customer',
      status: 'sent',
      start_date: null,
      end_date: null,
      estimated_duration_days: null,
    }]);
    mockSaveQuoteSchedule.mockResolvedValue({ job: board.jobs[0] });
    mockScheduleQueuedVisit.mockResolvedValue({
      visit: board.visits[0],
      job: board.jobs[0],
    });
    mockSaveScheduleJob.mockResolvedValue(board.jobs[0]);
    mockSaveVisit.mockResolvedValue(board.visits[0]);
    mockAddDayTeamMember.mockResolvedValue({
      member: {
        work_date: formatScheduleDate(new Date()),
        slot_index: 1,
        profile_id: 'employee-2',
        added_by: 'manager-1',
        created_at: '2026-07-14T08:00:00.000Z',
      },
    });
    mockAddDayTeamPlant.mockResolvedValue({
      plant: {
        work_date: formatScheduleDate(new Date()),
        slot_index: 1,
        plant_id: 'plant-1',
        added_by: 'manager-1',
        created_at: '2026-07-14T08:00:00.000Z',
      },
    });
    mockCopyDayTeams.mockResolvedValue({
      members: [],
      plants: [],
      copied: 0,
      skipped: 0,
    });
    mockRemoveDayTeamMember.mockResolvedValue({ success: true });
    mockRemoveDayTeamPlant.mockResolvedValue({ success: true });
    mockAssignDayTeam.mockResolvedValue({
      assignments: [],
      skipped: [],
      already_assigned_count: 0,
      employee_capacity: [],
    });
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('/api/quotes/metadata')) {
        return {
          ok: true,
          json: async () => ({
            managerOptions: [{
              profile_id: 'manager-1',
              initials: 'MD',
              is_active: true,
              profile: { full_name: 'Manager One' },
            }],
          }),
        };
      }
      return {
        ok: true,
        json: async () => ({
          customers: [{
            id: 'customer-1',
            company_name: 'Example Customer',
            status: 'active',
            sites: [],
          }],
          tags: [],
        }),
      };
    }));
  });

  it('does not load or mount the quote host before first permitted open', async () => {
    renderBoard(); await screen.findByText('Weekly job board');
    expect(quoteHostState.loader).not.toHaveBeenCalled();
    expect(quoteHostState.mounts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    expect(await screen.findByRole('region', { name: 'Quote host fixture' })).toBeInTheDocument();
    expect(quoteHostState.loader).toHaveBeenCalledTimes(1);
    expect(quoteHostState.mounts).toHaveBeenCalledTimes(1);
  });

  it('retains the loaded quote host and draft across close/reopen', async () => {
    renderBoard(); await screen.findByText('Weekly job board');
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    fireEvent.change(await screen.findByLabelText('Quote host draft'), { target: { value: 'Retained draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Close quote fixture' }));
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
    expect(quoteHostState.unmounts).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    expect(screen.getByLabelText('Quote host draft')).toHaveValue('Retained draft');
    expect(quoteHostState.loader).toHaveBeenCalledTimes(1);
    expect(quoteHostState.mounts).toHaveBeenCalledTimes(1);
  });

  it('does not load the quote host on denied access or while PIN gated', async () => {
    permissionState.quotes = false;
    const view = renderBoard(); await screen.findByText('Weekly job board');
    expect(screen.getByRole('button', { name: 'New Quote' })).toBeDisabled();
    expect(quoteHostState.loader).not.toHaveBeenCalled();
    permissionState.quotes = true; sensitiveAccessState.unlocked = false; sensitiveAccessState.canAccess = false;
    view.rerenderBoard(); fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    expect(screen.getByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();
    expect(quoteHostState.loader).not.toHaveBeenCalled();
    sensitiveAccessState.unlocked = true; sensitiveAccessState.canAccess = true; view.rerenderBoard();
    expect(await screen.findByLabelText('Quote host draft')).toBeInTheDocument();
    expect(quoteHostState.mounts).toHaveBeenCalledTimes(1);
  });

  it.each(['identity', 'permission', 'sensitive'] as const)('clears quote host lifetime on %s change without automatic reopening', async (change) => {
    const view = renderBoard(); await screen.findByText('Weekly job board');
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    fireEvent.change(await screen.findByLabelText('Quote host draft'), { target: { value: 'Old draft' } });
    if (change === 'permission') permissionState.quotes = false;
    if (change === 'sensitive') sensitiveAccessState.canAccess = false;
    view.rerenderBoard(change === 'identity' ? 'manager-2' : 'manager-1');
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
    expect(quoteHostState.unmounts).toHaveBeenCalledTimes(1);
    permissionState.quotes = true; sensitiveAccessState.canAccess = true; view.rerenderBoard();
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
    expect(quoteHostState.mounts).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    expect(await screen.findByLabelText('Quote host draft')).toHaveValue('');
    expect(quoteHostState.mounts).toHaveBeenCalledTimes(2);
  });

  it('drops pending PIN quote creation after permission loss and re-grant', async () => {
    sensitiveAccessState.canAccess = false; sensitiveAccessState.unlocked = false;
    const view = renderBoard(); await screen.findByText('Weekly job board');
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    permissionState.quotes = false; view.rerenderBoard();
    permissionState.quotes = true; sensitiveAccessState.canAccess = true; sensitiveAccessState.unlocked = true;
    view.rerenderBoard();
    await waitFor(() => expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument());
    expect(quoteHostState.loader).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
  });

  it('drops a pending PIN-gated quote request when identity changes', async () => {
    sensitiveAccessState.canAccess = false; sensitiveAccessState.unlocked = false;
    const view = renderBoard(); await screen.findByText('Weekly job board');
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    sensitiveAccessState.canAccess = true; sensitiveAccessState.unlocked = true; view.rerenderBoard('manager-2');
    await waitFor(() => expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument());
    expect(quoteHostState.loader).not.toHaveBeenCalled();
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
  });

  it('preserves created quote candidate mapping, selection, draft stage and background reconciliation', async () => {
    const { queryClient } = renderBoard(); await screen.findByText('Weekly job board');
    fireEvent.click(screen.getByRole('button', { name: 'New Quote' }));
    await screen.findByLabelText('Quote host draft');
    const initialReads = mockFetchQuoteCandidates.mock.calls.length;
    mockFetchQuoteCandidates.mockImplementation(() => new Promise(() => {}));
    fireEvent.click(screen.getByRole('button', { name: 'Create quote fixture' }));
    expect(queryClient.getQueryData(['scheduling-quote-candidates'])).toEqual(expect.arrayContaining([{
      id: 'created-quote', quote_reference: 'Q-NEW-2', base_quote_reference: 'Q-NEW', title: 'Created job', customer_name: 'Created Customer', status: 'draft', start_date: null, end_date: null, estimated_duration_days: 2, estimated_duration_minutes: 90, site_name: 'Created Site',
    }]));
    expect(screen.getByRole('tab', { name: 'Draft (1)' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByTestId('schedule-quote-created-quote')).toHaveAttribute('aria-pressed', 'true');
    expect(screen.queryByLabelText('Quote host draft')).not.toBeInTheDocument();
    await waitFor(() => expect(mockFetchQuoteCandidates.mock.calls.length).toBeGreaterThan(initialReads));
  });

  it('loads the week specified by a valid URL date', async () => {
    renderBoard('?date=2026-07-14');
    await waitFor(() => expect(mockFetchBoard).toHaveBeenCalledWith('2026-07-13'));
  });

  it('falls back to the current week for an impossible URL date', async () => {
    renderBoard('?date=2026-02-30');
    await waitFor(() => expect(mockFetchBoard).toHaveBeenCalledWith(getSchedulingWeek(formatScheduleDate(new Date())).start));
  });

  it('uses the weekly board when no saved preference exists', async () => {
    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Weekly' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tab', { name: 'Jobs' })).toHaveAttribute('aria-selected', 'true');
    expect(localStorage.getItem(getSchedulingViewStorageKey('manager-1'))).toBeNull();
  });

  it('prompts for the sensitive PIN before loading protected scheduling data', async () => {
    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;
    mockFetchProjectCandidates.mockRejectedValue(new Error('Sensitive module access required'));

    const { rerenderBoard } = renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();
    expect(mockFetchProjectCandidates).not.toHaveBeenCalled();
    expect(
      vi.mocked(globalThis.fetch).mock.calls.some(([input]) =>
        String(input).includes('/api/quotes/metadata')
      )
    ).toBe(false);
    expect(
      screen.queryByText('Some queued jobs could not be loaded. Available results are still shown.')
    ).not.toBeInTheDocument();

    sensitiveAccessState.loading = true;
    rerenderBoard();
    expect(screen.getByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();
  });

  it('loads protected projects on PIN unlock and requests manager metadata only when creating a project', async () => {
    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;
    const { rerenderBoard } = renderBoard();
    expect(await screen.findByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();

    sensitiveAccessState.unlocked = true;
    sensitiveAccessState.canAccess = true;
    rerenderBoard();

    await waitFor(() => expect(mockFetchProjectCandidates).toHaveBeenCalledTimes(1));
    const metadataRequested = () => vi.mocked(globalThis.fetch).mock.calls.some(([input]) =>
      String(input).includes('/api/quotes/metadata')
    );
    expect(metadataRequested()).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'New Project Number' }));
    await waitFor(() => expect(metadataRequested()).toBe(true));
    expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument();
  });

  it('does not prompt or fetch while sensitive access status is unavailable', async () => {
    sensitiveAccessState.loading = true;
    sensitiveAccessState.stateAvailable = false;
    sensitiveAccessState.canAccess = false;

    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument();
    expect(mockFetchProjectCandidates).not.toHaveBeenCalled();
  });

  it('does not prompt users without Quotes permission', async () => {
    permissionState.quotes = false;
    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;

    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument();
    expect(mockFetchProjectCandidates).not.toHaveBeenCalled();
  });

  it('loads protected scheduling data without prompting when a PIN is not required', async () => {
    sensitiveAccessState.required = false;
    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = true;

    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    await waitFor(() => expect(mockFetchProjectCandidates).toHaveBeenCalledTimes(1));
    expect(screen.queryByTestId('quotes-sensitive-pin-gate')).not.toBeInTheDocument();
  });

  it('hides cached Project Numbers and prompts again when sensitive access expires', async () => {
    const project = {
      id: 'project-sensitive-1',
      project_reference: '99050-MD',
      manager_profile_id: 'manager-1',
      requester_initials: 'MD',
      title: 'Protected project',
      description: null,
      status: 'open',
    };
    const queueItem = {
      kind: 'project' as const,
      id: project.id,
      quote_reference: project.project_reference,
      base_quote_reference: project.project_reference,
      title: project.title,
      customer_name: null,
      status: 'Project' as const,
      start_date: null,
      end_date: null,
      estimated_duration_days: 1 as const,
      estimated_duration_minutes: 180 as const,
      project,
    };
    mockFetchProjectCandidates.mockResolvedValue([project]);
    const { rerenderBoard } = renderBoard();
    const projectCard = await screen.findByRole('button', {
      name: '99050-MD: select job or drag to a calendar date',
    });
    fireEvent.click(projectCard);
    act(() => {
      dndState.onDragStart?.({
        operation: {
          source: { data: { quote: queueItem } },
          target: null,
        },
      });
    });
    expect(screen.getAllByText('99050-MD').length).toBeGreaterThan(1);

    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;
    rerenderBoard();

    expect(screen.getByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();
    expect(screen.queryByText('99050-MD')).not.toBeInTheDocument();
  });

  it('closes a protected Project placement surface when sensitive access expires', async () => {
    const project = {
      id: 'project-sensitive-placement',
      project_reference: '99051-MD',
      manager_profile_id: 'manager-1',
      requester_initials: 'MD',
      title: 'Protected placement',
      description: null,
      status: 'open',
    };
    const queueItem = {
      kind: 'project' as const,
      id: project.id,
      quote_reference: project.project_reference,
      base_quote_reference: project.project_reference,
      title: project.title,
      customer_name: null,
      status: 'Project' as const,
      start_date: null,
      end_date: null,
      estimated_duration_days: 1 as const,
      estimated_duration_minutes: 180 as const,
      project,
    };
    mockFetchProjectCandidates.mockResolvedValue([project]);
    const { rerenderBoard } = renderBoard();
    expect(await screen.findByRole('button', {
      name: '99051-MD: select job or drag to a calendar date',
    })).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { quote: queueItem } },
          target: { data: { workDate: '2026-07-14' } },
        },
      });
    });
    expect(await screen.findByRole('dialog', { name: 'Schedule Project' })).toBeInTheDocument();

    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;
    rerenderBoard();

    expect(screen.getByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Schedule Project' })).not.toBeInTheDocument();
    expect(screen.queryByText(/99051-MD/)).not.toBeInTheDocument();
  });

  it('resumes a requested creation flow immediately after PIN unlock', async () => {
    sensitiveAccessState.unlocked = false;
    sensitiveAccessState.canAccess = false;
    const { rerenderBoard } = renderBoard();
    expect(await screen.findByTestId('quotes-sensitive-pin-gate')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    sensitiveAccessState.unlocked = true;
    sensitiveAccessState.canAccess = true;
    rerenderBoard();

    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
  });

  it('replaces Add Project job with shared Quote, Project, and Quick add controls', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Quote' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Project Number' })).toBeInTheDocument();
    expect(screen.getByTestId('schedule-quick-add-button')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Project job' })).not.toBeInTheDocument();
  });

  it('FOLLOWUP-RECON-001 keeps acknowledged removal visible when exact refetch fails', async () => {
    let resolveDelete!: (value: {
      success: true;
      source_type: 'manual';
      quote_id: null;
      project_number_id: string;
    }) => void;
    mockDeleteJob.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDelete = resolve;
    }));
    mockFetchResourceJobs.mockResolvedValue(board.jobs);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(await screen.findByTestId('schedule-resource-job-job-1')).toBeInTheDocument();

    const removeButton = (await openJobActions()).getByRole('menuitem', { name: 'Remove from schedule' });
    fireEvent.click(removeButton);
    const confirmation = await screen.findByRole('alertdialog', {
      name: 'Remove Project job from the schedule?',
    });
    expect(confirmation).toHaveTextContent('The Project Number and its costs remain open');
    expect(within(confirmation).getByRole('button', { name: 'Remove job' }))
      .toHaveClass('bg-[#b91c1c]', 'text-[#ffffff]');

    fireEvent.click(within(confirmation).getByRole('button', { name: 'Remove job' }));
    expect(mockDeleteJob).toHaveBeenCalledWith('job-1');
    expect(screen.queryByTestId('schedule-board-row-job-job-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-job-job-1')).not.toBeInTheDocument();
    expect(mockFetchBoard).toHaveBeenCalledTimes(1);
    mockFetchBoard.mockRejectedValueOnce(new Error('reconciliation failed'));
    resolveDelete({
      success: true,
      source_type: 'manual',
      quote_id: null,
      project_number_id: 'project-1',
    });
    await waitFor(() => expect(mockFetchBoard.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByTestId('schedule-board-row-job-job-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-job-job-1')).not.toBeInTheDocument();
  });

  it('FOLLOWUP-UNCERTAIN-002 keeps an ambiguous removal projected over a stale refetch', async () => {
    let rejectDelete!: (error: Error) => void;
    mockDeleteJob.mockImplementationOnce(() => new Promise((_, reject) => {
      rejectDelete = reject;
    }));
    mockFetchResourceJobs.mockResolvedValue(board.jobs);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(await screen.findByTestId('schedule-resource-job-job-1')).toBeInTheDocument();

    fireEvent.click((await openJobActions()).getByRole('menuitem', { name: 'Remove from schedule' }));
    const confirmation = await screen.findByRole('alertdialog', {
      name: 'Remove Project job from the schedule?',
    });
    fireEvent.click(within(confirmation).getByRole('button', { name: 'Remove job' }));
    expect(screen.queryByTestId('schedule-board-row-job-job-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-job-job-1')).not.toBeInTheDocument();

    rejectDelete(new TypeError('network interrupted after write'));
    await waitFor(() => expect(mockFetchBoard.mock.calls.length).toBeGreaterThan(1));
    await waitFor(() => expect(mockFetchResourceJobs.mock.calls.length).toBeGreaterThan(1));
    expect(screen.queryByTestId('schedule-board-row-job-job-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-job-job-1')).not.toBeInTheDocument();
  });

  it('explains that removing a Quote job preserves and requeues its Quote', async () => {
    mockFetchBoard.mockResolvedValue({
      ...board,
      jobs: [{
        ...board.jobs[0],
        source_type: 'quote',
        quote_id: '33333333-3333-4333-8333-333333333333',
        quote_project_number_id: null,
      }],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click((await openJobActions()).getByRole('menuitem', { name: 'Remove from schedule' }));
    const confirmation = await screen.findByRole('alertdialog', {
      name: 'Remove Quote job from the schedule?',
    });

    expect(confirmation).toHaveTextContent('The Quote is not deleted');
    expect(confirmation).toHaveTextContent('return to the Jobs queue');
  });

  it('defaults Jobs to a leftmost All filter while retaining stage filters', async () => {
    mockFetchQuoteCandidates.mockResolvedValue([
      {
        id: 'quote-draft',
        quote_reference: 'Q-DRAFT',
        base_quote_reference: 'Q-DRAFT',
        title: 'Draft work',
        customer_name: 'Draft Customer',
        status: 'changes_requested',
        start_date: null,
        end_date: null,
        estimated_duration_days: 2,
      },
      {
        id: 'quote-pending',
        quote_reference: 'Q-PENDING',
        base_quote_reference: 'Q-PENDING',
        title: 'Pending work',
        customer_name: 'Pending Customer',
        status: 'sent',
        start_date: null,
        end_date: null,
        estimated_duration_days: 1,
      },
      {
        id: 'quote-accepted',
        quote_reference: 'Q-ACCEPTED',
        base_quote_reference: 'Q-ACCEPTED',
        title: 'Accepted work',
        customer_name: 'Accepted Customer',
        status: 'po_received',
        start_date: null,
        end_date: null,
        estimated_duration_days: 4,
      },
      {
        id: 'quote-scheduled',
        quote_reference: 'Q-SCHEDULED',
        base_quote_reference: 'Q-SCHEDULED',
        title: 'Already scheduled',
        customer_name: 'Scheduled Customer',
        status: 'draft',
        start_date: '2026-07-13',
        end_date: '2026-07-13',
        estimated_duration_days: 1,
      },
    ]);

    renderBoard();

    const draftCard = await screen.findByRole('button', {
      name: 'Q-DRAFT: select job or drag to a calendar date',
    });
    expect(draftCard).toBeInTheDocument();
    act(() => {
      dndState.onDragStart?.({
        operation: {
          source: {
            data: {
              quote: { id: 'quote-draft', base_quote_reference: 'Q-DRAFT' },
            },
          },
          target: null,
        },
      });
    });
    expect(draftCard).toHaveAttribute('aria-pressed', 'false');
    act(() => {
      dndState.onDragEnd?.({
        canceled: true,
        operation: {
          source: {
            data: {
              quote: { id: 'quote-draft', base_quote_reference: 'Q-DRAFT' },
            },
          },
          target: null,
        },
      });
    });
    expect(within(draftCard).getByText('Changes Requested')).toHaveClass(
      'text-[9px]',
      'text-slate-400'
    );
    expect(within(draftCard).getByText('2 days').parentElement).toHaveClass(
      'text-slate-300'
    );
    const quoteDragCue = within(draftCard).getByTestId('schedule-quote-drag-cue');
    expect(quoteDragCue.tagName.toLowerCase()).toBe('svg');
    expect(quoteDragCue).toHaveAttribute('aria-hidden', 'true');
    expect(quoteDragCue).toHaveClass('pointer-events-none');
    expect(quoteDragCue).not.toHaveAttribute('tabindex');
    expect(draftCard.querySelector('button')).toBeNull();
    expect(screen.getByText('Q-SCHEDULED')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'All (5)' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByRole('tab', { name: 'Draft (2)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Pending (1)' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Accepted (1)' })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Accepted (1)' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByRole('button', {
      name: 'Q-ACCEPTED: select job or drag to a calendar date',
    }))
      .toBeInTheDocument();
    expect(screen.queryByText('Q-DRAFT')).not.toBeInTheDocument();
  });

  it('OPT-SAFETY-001 returns a visit immediately while awaiting the authoritative preview', async () => {
    let resolvePreview!: (value: {
      visit_id: string;
      job_id: string;
      job_reference: string;
      sequence_number: number;
      assignment_count: number;
      fingerprint: string;
      already_queued: boolean;
    }) => void;
    mockPreviewVisitBacklog.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePreview = resolve;
    }));
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    expect(dndState.droppableOptions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'schedule-resources-return-drop',
          type: 'schedule-resources-return',
          accept: ['schedule-board-visit'],
          data: { returnToResources: true },
        }),
      ])
    );

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { visit: board.visits[0], job: board.jobs[0] } },
          target: { data: { returnToResources: true } },
        },
      });
    });

    expect(screen.queryByRole('alertdialog', {
      name: 'Return this visit to Jobs?',
    })).not.toBeInTheDocument();
    expect(mockEnqueueVisit).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(
        screen.queryAllByRole('button', { name: 'Select visit 1 for JOB-101' })
      ).toHaveLength(0)
    );
    resolvePreview({
      visit_id: 'visit-1',
      job_id: 'job-1',
      job_reference: 'JOB-101',
      sequence_number: 1,
      assignment_count: 1,
      fingerprint: 'preview-hash',
      already_queued: false,
    });
    await waitFor(() =>
      expect(mockEnqueueVisit).toHaveBeenCalledWith({
        request_id: expect.any(String),
        visit_id: 'visit-1',
        expected_fingerprint: 'preview-hash',
      })
    );
    expect(mockPreviewVisitBacklog).toHaveBeenCalledWith('visit-1');
  });

  it('returns a visit to Jobs immediately from the card action menu', async () => {
    mockWideViewport(true);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click((await openJobActions()).getByRole('menuitem', { name: 'Return visit to Jobs' }));

    expect(screen.queryByRole('alertdialog', {
      name: 'Return this visit to Jobs?',
    })).not.toBeInTheDocument();
    await waitFor(() =>
      expect(mockEnqueueVisit).toHaveBeenCalledWith({
        request_id: expect.any(String),
        visit_id: 'visit-1',
        expected_fingerprint: 'preview-hash',
      })
    );
    expect(mockPreviewVisitBacklog).toHaveBeenCalledWith('visit-1');
  });

  it('prompts to drop on Resources when a board visit is released without a return target', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { visit: board.visits[0], job: board.jobs[0] } },
          target: null,
        },
      });
    });

    expect(mockToastInfo).toHaveBeenCalledWith(
      'Drop this visit anywhere in Resources to return it to Jobs.'
    );
    expect(mockPreviewVisitBacklog).not.toHaveBeenCalled();
    expect(mockEnqueueVisit).not.toHaveBeenCalled();
  });

  it('shows returned visits in Jobs All and reschedules the same visit identity', async () => {
    const returnedVisit = {
      visit_id: 'visit-returned',
      job_id: 'job-1',
      job_reference: 'JOB-101',
      job_title: 'Crown reduction',
      source_type: 'sample' as const,
      customer_name: 'Example Customer',
      sequence_number: 2,
      title: 'Follow-up visit',
      notes: null,
      original_starts_at: '2026-07-14T08:00:00.000Z',
      original_ends_at: '2026-07-14T12:00:00.000Z',
      duration_milliseconds: 14_400_000,
      duration_minutes: 240,
      queued_at: '2026-07-15T08:00:00.000Z',
    };
    const queueItem = {
      kind: 'returned_visit' as const,
      id: returnedVisit.visit_id,
      quote_reference: 'JOB-101',
      base_quote_reference: 'JOB-101 · Visit 2',
      title: 'Follow-up visit',
      customer_name: 'Example Customer',
      status: 'Returned visit' as const,
      start_date: null,
      end_date: null,
      estimated_duration_days: 1 as const,
      estimated_duration_minutes: 240,
      returned_visit: returnedVisit,
    };
    mockFetchVisitBacklog.mockResolvedValue([returnedVisit]);
    renderBoard();

    expect(await screen.findByRole('button', {
      name: 'JOB-101 · Visit 2: select job or drag to a calendar date',
    })).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { quote: queueItem } },
          target: { data: { workDate: '2026-07-16' } },
        },
      });
    });

    await waitFor(() =>
      expect(mockScheduleQueuedVisit).toHaveBeenCalledWith({
        request_id: expect.any(String),
        visit_id: 'visit-returned',
        starts_at: '2026-07-16T08:00:00.000Z',
      })
    );
    expect(mockSaveQuoteSchedule).not.toHaveBeenCalled();
  });

  it('shows unscheduled Project Numbers in a fourth unified queue tab', async () => {
    mockFetchProjectCandidates.mockResolvedValue([{
      id: 'project-open-1',
      project_reference: '99050-MD',
      manager_profile_id: 'manager-1',
      requester_initials: 'MD',
      title: 'Reserve works',
      description: 'Open project',
      status: 'open',
    }]);
    renderBoard();
    expect(await screen.findByRole('tab', { name: 'Projects (2)' })).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Projects (2)' }), {
      button: 0,
      ctrlKey: false,
    });
    const projectCard = await screen.findByRole('button', {
      name: '99050-MD: select job or drag to a calendar date',
    });
    expect(within(projectCard).getByText('Project')).toBeInTheDocument();
    expect(within(projectCard).getByText('1 day')).toBeInTheDocument();
    fireEvent.click(projectCard);
    expect(projectCard).toHaveAttribute('aria-pressed', 'true');
  });

  it('schedules a dragged queue job from the dropped date and estimated duration', async () => {
    const quote = {
      id: 'quote-draft',
      quote_reference: 'Q-DRAFT',
      base_quote_reference: 'Q-DRAFT',
      title: 'Draft work',
      customer_name: 'Draft Customer',
      status: 'draft',
      start_date: null,
      end_date: null,
      estimated_duration_days: 3,
    };
    let resolveQuote!: (value: { job: typeof board.jobs[number] }) => void;
    mockSaveQuoteSchedule.mockImplementationOnce(() => new Promise((resolve) => {
      resolveQuote = resolve;
    }));
    mockFetchQuoteCandidates.mockResolvedValue([quote]);
    renderBoard();
    expect(await screen.findByRole('button', {
      name: 'Q-DRAFT: select job or drag to a calendar date',
    }))
      .toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { quote } },
          target: { data: { workDate: '2026-07-14' } },
        },
      });
    });

    expect(mockSaveQuoteSchedule).toHaveBeenCalledWith({
      quote_id: 'quote-draft',
      start_date: '2026-07-14',
      end_date: '2026-07-16',
      initial_visit: { starts_at: '2026-07-14T07:00:00.000Z', ends_at: '2026-07-14T10:00:00.000Z' },
    });
    expect(screen.queryByRole('button', {
      name: 'Q-DRAFT: select job or drag to a calendar date',
    })).not.toBeInTheDocument();
    expect(screen.getAllByText('Q-DRAFT').length).toBeGreaterThan(0);
    resolveQuote({
      job: {
        ...board.jobs[0],
        id: 'job-quote-draft',
        job_reference: 'Q-DRAFT',
        source_type: 'quote',
        quote_id: 'quote-draft',
        start_date: '2026-07-14',
        end_date: '2026-07-16',
      },
    });
    await waitFor(() =>
      expect(screen.getAllByText('Q-DRAFT').length).toBeGreaterThan(0)
    );
  });

  it('supports selecting a queue job and placing it with a date button', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Pending (1)' }), {
      button: 0,
      ctrlKey: false,
    });
    fireEvent.click(await screen.findByText('Q-100'));
    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'Schedule Q-100 from 2026-07-14',
      })[0]
    );

    await waitFor(() =>
      expect(mockSaveQuoteSchedule).toHaveBeenCalledWith({
        quote_id: '33333333-3333-4333-8333-333333333333',
        start_date: '2026-07-14',
        end_date: '2026-07-14',
        initial_visit: { starts_at: '2026-07-14T07:00:00.000Z', ends_at: '2026-07-14T10:00:00.000Z' },
      })
    );
  });

  it('uses full-card drag targets with aligned grip cues for Jobs, Employees, and Plant', async () => {
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        plant: [{
          id: 'plant-1',
          plant_id: 'P001',
          nickname: 'Loader',
          make: 'JCB',
          model: '403',
          status: 'active',
        }],
      },
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-manager-board-root')).toHaveClass('h-full', 'flex-1');
    expect(screen.getByTestId('schedule-manager-board-root').className).toContain(
      '[&>:first-child]:flex-1'
    );
    expect(screen.getByTestId('schedule-manager-board-root').className).not.toContain(
      '[&>*]:flex-1'
    );
    expect(screen.getByTestId('schedule-manager-layout')).toHaveClass(
      'schedule-manager-layout'
    );
    expect(screen.getByTestId('schedule-manager-layout')).not.toHaveClass('h-full');
    expect(screen.getByTestId('schedule-manager-layout')).toHaveClass(
      'flex-1',
      'min-h-0',
      'overflow-auto'
    );
    expect(screen.getByTestId('schedule-resources-panel')).toHaveClass(
      'h-full',
      'overflow-hidden'
    );
    expect(screen.getByTestId('schedule-board-panel')).toHaveClass(
      'h-full',
      'overflow-hidden'
    );
    expect(screen.getByTestId('schedule-jobs-scroll-area')).toHaveClass(
      'min-h-0',
      'h-0',
      'flex-1'
    );
    expect(screen.getByTestId('schedule-board-grid-fill')).toHaveClass(
      'flex-1',
      'grid-cols-[repeat(7,minmax(140px,1fr))]'
    );
    expect(screen.getByTestId('schedule-resources-panel')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-resource-tabs')).toHaveClass(
      'grid',
      'w-full',
      'grid-cols-3'
    );
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Pending (1)' }), {
      button: 0,
      ctrlKey: false,
    });
    const quoteCard = screen.getByRole('button', {
      name: 'Q-100: select job or drag to a calendar date',
    });
    expect(quoteCard).toHaveAttribute('data-testid', expect.stringContaining('schedule-quote-'));
    expect(quoteCard).toHaveClass('bg-slate-900');
    expect(
      within(quoteCard).getByTestId(
        'schedule-quote-drag-handle-quote-33333333-3333-4333-8333-333333333333'
      )
    ).toHaveClass('items-center', 'self-stretch');
    fireEvent.click(quoteCard);
    expect(quoteCard).toHaveAttribute('aria-pressed', 'true');

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByRole('tab', { name: 'All (2)' })).toHaveAttribute(
      'aria-selected',
      'true'
    );

    expect(dndState.sensors).toHaveLength(2);
    const employeeCard = screen.getByTestId('schedule-resource-employee-employee-2');
    const employeeHandle = within(employeeCard).getByTestId(
      'schedule-resource-drag-handle-employee-employee-2'
    );
    expect(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    })).toBe(employeeCard);
    expect(employeeCard).toHaveClass('bg-teal-950/35', 'cursor-grab');
    const employeeDragCue = within(employeeHandle).getByTestId(
      'schedule-resource-drag-cue'
    );
    expect(employeeDragCue).toHaveAttribute('aria-hidden', 'true');
    expect(employeeDragCue).toHaveClass('pointer-events-none');
    expect(employeeHandle).toHaveClass('min-h-8', 'min-w-8', 'touch-none');
    expect(within(employeeCard).getByText('Bob Jones')).toHaveClass(
      'text-xs',
      'font-semibold'
    );
    expect(within(employeeCard).getByText('Arborists')).toHaveClass(
      'text-[11px]',
      'text-slate-300'
    );
    expect(within(employeeCard).getByText('Employee · E002')).toHaveClass(
      'text-[10px]',
      'text-slate-300'
    );
    fireEvent.click(employeeCard);
    expect(employeeCard).toHaveAttribute('aria-pressed', 'true');

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });
    const plantCard = screen.getByTestId('schedule-resource-plant-plant-1');
    const plantHandle = within(plantCard).getByTestId(
      'schedule-resource-drag-handle-plant-plant-1'
    );
    expect(screen.getByRole('button', {
      name: 'P001 — Loader: select resource or drag to a timed visit',
    })).toBe(plantCard);
    expect(plantCard).toHaveClass('bg-amber-950/30', 'cursor-grab');
    expect(within(plantHandle).getByTestId('schedule-resource-drag-cue'))
      .toHaveClass('pointer-events-none');
    expect(within(plantCard).getByText('JCB · 403')).toHaveClass(
      'text-[11px]',
      'text-slate-300'
    );
    expect(within(plantCard).getByText('Plant · active')).toHaveClass(
      'text-[10px]',
      'text-slate-300'
    );
    fireEvent.click(plantCard);
    expect(plantCard).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('schedule-resource-scroll-area')).toHaveClass(
      'scrollbar-subtle'
    );

    expect(screen.queryByRole('button', {
      name: /^(Select Bob Jones|Select P001)/,
    })).not.toBeInTheDocument();
    expect(
      screen.getAllByRole('button', { name: 'Move Alex Smith to another visit' })[0]
    ).toBeInTheDocument();
  });

  it('announces timed visit targets for resource drags and dates for Quote drags', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    expect(dndState.announcements?.dragover?.({
      operation: {
        source: {
          data: {
            resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
          },
        },
        target: {
          data: {
            jobReference: 'JOB-101',
            visitSequenceNumber: 1,
            workDate: '2026-07-14',
          },
        },
      },
    })).toBe('Bob Jones is over visit 1 for JOB-101.');

    expect(dndState.announcements?.dragover?.({
      operation: {
        source: {
          data: {
            quote: {
              id: 'quote-draft',
              base_quote_reference: 'Q-DRAFT',
            },
          },
        },
        target: { data: { workDate: '2026-07-14' } },
      },
    })).toBe('Q-DRAFT is over Tuesday 14 July.');
  });

  it('DND-REG-001 registers distinct desktop and mobile droppables for the same timed visit', async () => {
    const cancelledVisit = {
      ...board.visits[0],
      id: 'visit-cancelled',
      sequence_number: 2,
      status: 'cancelled' as const,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, cancelledVisit],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    dndState.droppableOptions.length = 0;
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    const visitDroppables = dndState.droppableOptions.filter(
      (options) => options.type === 'schedule-visit'
    );
    expect(visitDroppables.map((options) => options.id).sort()).toEqual([
      'desktop:visit:visit-1',
      'mobile:visit:visit-1',
    ]);
    expect(visitDroppables).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'visit:visit-1' }),
      ])
    );
    expect(visitDroppables).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'desktop:visit:visit-1',
          accept: ['schedule-resource', 'schedule-assignment', 'schedule-day-team'],
          data: expect.objectContaining({
            jobId: 'job-1',
            jobReference: 'JOB-101',
            visitId: 'visit-1',
            visitSequenceNumber: 1,
            workDate: '2026-07-14',
          }),
          disabled: false,
        }),
        expect.objectContaining({
          id: 'mobile:visit:visit-1',
          accept: ['schedule-resource', 'schedule-assignment', 'schedule-day-team'],
          data: expect.objectContaining({
            jobId: 'job-1',
            jobReference: 'JOB-101',
            visitId: 'visit-1',
            visitSequenceNumber: 1,
            workDate: '2026-07-14',
          }),
          disabled: false,
        }),
      ])
    );
  });

  it('switches to daily and persists the user-scoped preference', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Daily' }), {
      button: 0,
      ctrlKey: false,
    });

    expect(screen.getByText('Daily job board')).toBeInTheDocument();
    expect(localStorage.getItem(getSchedulingViewStorageKey('manager-1'))).toBe(
      SCHEDULING_BOARD_VIEWS.daily
    );
  });

  it('SCH-TEAM-UI-001 shows day-team buckets on daily and hides them weekly', async () => {
    const weekly = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-day-team-buckets-desktop')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-day-team-buckets-mobile')).not.toBeInTheDocument();
    weekly.unmount();

    prepareDailyBoard();
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-buckets-desktop')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-buckets-mobile')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-slot-desktop-1')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-slot-desktop-8')).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-day-team-slot-desktop-9')).not.toBeInTheDocument();
    expect(screen.getByTestId('schedule-settings-button')).toBeInTheDocument();
  });

  it('places Copy teams on the daily instruction row and copies from the previous date', async () => {
    const today = prepareDailyBoard();
    const yesterday = formatScheduleDate(subDays(parseISO(today), 1));
    mockCopyDayTeams.mockResolvedValue({
      members: [{
        work_date: today,
        slot_index: 2,
        profile_id: 'employee-2',
        added_by: 'manager-1',
        created_at: `${today}T08:00:00.000Z`,
      }],
      plants: [],
      copied: 1,
      skipped: 0,
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    const instructionRow = screen.getByTestId('schedule-daily-instruction-row');
    expect(within(instructionRow).getByTestId('schedule-copy-day-teams-button')).toBeInTheDocument();
    expect(within(instructionRow).getByLabelText('Daily timeline display mode')).toBeInTheDocument();
    fireEvent.click(within(instructionRow).getByTestId('schedule-copy-day-teams-button'));
    fireEvent.click(screen.getByTestId('schedule-copy-day-teams-confirm'));
    await waitFor(() => expect(mockCopyDayTeams).toHaveBeenCalledWith({
      from_date: yesterday,
      to_date: today,
    }));
    expect(await screen.findByTestId('schedule-day-team-member-desktop-employee-2')).toBeInTheDocument();
  });

  it('opens Settings and persists an extra unnamed team', async () => {
    prepareDailyBoard();
    mockSaveTeamSettings.mockResolvedValue({
      settings: {
        visible_slot_count: 9,
        leaders: [],
        names: {},
        updated_by: 'manager-1',
        updated_at: '2026-09-01T08:00:00.000Z',
      },
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-settings-button'));
    expect(screen.getByTestId('schedule-team-settings-dialog')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-team-add-extra'));
    fireEvent.click(screen.getByTestId('schedule-team-settings-save'));
    await waitFor(() => expect(mockSaveTeamSettings).toHaveBeenCalledWith({
      visible_slot_count: 9,
      leaders: [1, 2, 3, 4, 5, 6, 7, 8, 9].map((slot_index) => ({
        slot_index,
        profile_id: null,
      })),
      names: {
        '1': '',
        '2': '',
        '3': '',
        '4': '',
        '5': '',
        '6': '',
        '7': '',
        '8': '',
        '9': '',
      },
    }));
    expect(await screen.findByTestId('schedule-day-team-slot-desktop-9')).toBeInTheDocument();
    expect(screen.getAllByText('Team 9').length).toBeGreaterThan(0);
  });

  it('sched-resource-inline-assignment keeps leaders and that day’s members in Employees', async () => {
    const today = prepareDailyBoard();
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      resources: {
        ...board.resources,
        employees: [
          ...board.resources.employees,
          {
            id: 'employee-3',
            full_name: 'Chris West',
            employee_id: 'E003',
            team_id: 'team-1',
            team_name: 'Arborists',
            kind: 'employee' as const,
          },
        ],
      },
      team_settings: {
        visible_slot_count: 5,
        leaders: [{
          slot_index: 1,
          profile_id: 'employee-1',
          employee: board.resources.employees[0],
        }],
        updated_by: 'manager-1',
        updated_at: `${today}T08:00:00.000Z`,
      },
      day_teams: [{
        date: today,
        slots: [{
          work_date: today,
          slot_index: 2,
          members: [{
            work_date: today,
            slot_index: 2,
            profile_id: 'employee-2',
            employee: board.resources.employees[1],
            added_by: 'manager-1',
            created_at: `${today}T08:00:00.000Z`,
          }],
        }],
      }],
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(screen.getAllByText("Alex S's team").length).toBeGreaterThan(0);
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByTestId('schedule-resource-employee-employee-1')).toHaveClass('opacity-70');
    expect(screen.getByTestId('schedule-resource-employee-employee-2')).toHaveClass('opacity-70');
    expect(within(screen.getByTestId('schedule-resource-employee-employee-1')).getByText("Alex S's team")).toBeInTheDocument();
    expect(screen.getByTestId('schedule-resource-employee-employee-3')).toBeInTheDocument();
  });

  it('occupancy-strip-daily-employees shows occupancy on Daily employee cards only', async () => {
    const today = prepareDailyBoard();
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      resources: {
        ...board.resources,
        plant: [{
          id: 'plant-1',
          plant_id: 'P001',
          nickname: 'Loader',
          make: 'JCB',
          model: '403',
          status: 'maintenance',
        }],
      },
      plant_unavailability: [{
        id: 'block-1',
        plant_id: 'plant-1',
        start_date: today,
        end_date: today,
        reason: 'Workshop service',
        notes: null,
        created_by: null,
        updated_by: null,
        created_at: `${today}T00:00:00.000Z`,
        updated_at: `${today}T00:00:00.000Z`,
      }],
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByTestId('schedule-resource-occupancy-legend')).toHaveTextContent(
      'Absent / off-shift'
    );
    expect(screen.getByTestId('schedule-resource-occupancy-employee-2')).toBeInTheDocument();
    expect(screen.getByRole('button', {
      name: /Bob Jones: select resource or drag to a timed visit\. Available 07:00–17:30/,
    })).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByTestId('schedule-resource-occupancy-legend')).toHaveTextContent(
      'Unavailable / maintenance'
    );
    expect(screen.getByTestId('schedule-resource-occupancy-plant-1')).toBeInTheDocument();
    expect(screen.getByRole('button', {
      name: /P001 — Loader: select resource or drag to a timed visit\. Unavailable 07:00–17:30/,
    })).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-occupancy-employee-2')).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Weekly' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.queryByTestId('schedule-resource-occupancy-employee-2')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-resource-occupancy-legend')).not.toBeInTheDocument();
  });

  it('SCH-TEAM-UI-002 adds an employee to a bucket and assigns a filled team to a visit', async () => {
    const today = prepareDailyBoard();
    mockAssignDayTeam.mockResolvedValue({
      assignments: [{
        id: 'assignment-team',
        job_id: 'job-1',
        work_date: today,
        visit_id: 'visit-1',
        profile_id: 'employee-2',
        conflict_override: false,
        conflict_codes: [],
        conflict_override_by: null,
        conflict_override_at: null,
        assigned_by: 'manager-1',
        notes: null,
        created_at: `${today}T08:00:00.000Z`,
        updated_at: `${today}T08:00:00.000Z`,
        resource_type: 'employee',
      }],
      skipped: [],
      already_assigned_count: 0,
      employee_capacity: [],
    });
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      day_teams: [{
        date: today,
        slots: [
          {
            work_date: today,
            slot_index: 1,
            members: [{
              work_date: today,
              slot_index: 1,
              profile_id: 'employee-2',
              employee: board.resources.employees[1],
              added_by: 'manager-1',
              created_at: `${today}T08:00:00.000Z`,
            }],
          },
          { work_date: today, slot_index: 2, members: [] },
          { work_date: today, slot_index: 3, members: [] },
          { work_date: today, slot_index: 4, members: [] },
          { work_date: today, slot_index: 5, members: [] },
        ],
      }],
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();

    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: {
            data: {
              resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
            },
          },
          target: { data: { dayTeamSlotIndex: 1, workDate: today } },
        },
      });
    });
    await waitFor(() => expect(mockAddDayTeamMember).toHaveBeenCalledWith({
      work_date: today,
      slot_index: 1,
      profile_id: 'employee-2',
    }));

    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: {
            data: { dayTeam: { workDate: today, slotIndex: 1 } },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1' } },
        },
      });
    });
    await waitFor(() => expect(mockAssignDayTeam).toHaveBeenCalledWith({
      visit_id: 'visit-1',
      slot_index: 1,
      member_request_ids: {
        'employee-2': expect.any(String),
      },
    }));
  });

  it('adds and removes a plant in a day-team bucket and rolls back a failed add', async () => {
    const today = prepareDailyBoard();
    const plant = {
      id: 'plant-1',
      plant_id: 'P001',
      nickname: 'Chipper',
      make: null,
      model: null,
      status: 'active' as const,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      resources: { ...board.resources, plant: [plant] },
      day_teams: [{
        date: today,
        slots: [{
          work_date: today,
          slot_index: 2,
          members: [],
          plants: [{
            work_date: today,
            slot_index: 2,
            plant_id: 'plant-1',
            plant,
            added_by: 'manager-1',
            created_at: `${today}T08:00:00.000Z`,
          }],
        }],
      }],
    });
    const { toast } = await import('sonner');
    mockAddDayTeamPlant.mockRejectedValueOnce(new Error('Plant bucket save failed'));
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-plant-desktop-plant-1')).toBeInTheDocument();

    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: {
            data: { resource: { type: 'plant', id: 'plant-1', label: 'Chipper' } },
          },
          target: { data: { dayTeamSlotIndex: 1, workDate: today } },
        },
      });
    });
    await waitFor(() => expect(mockAddDayTeamPlant).toHaveBeenCalledWith({
      work_date: today,
      slot_index: 1,
      plant_id: 'plant-1',
    }));
    expect(mockAddDayTeamMember).not.toHaveBeenCalled();
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    expect(screen.queryByTestId('schedule-day-team-plant-desktop-plant-1')).toBeInTheDocument();
    expect(screen.getAllByTestId('schedule-day-team-plant-desktop-plant-1')).toHaveLength(1);

    fireEvent.click(screen.getAllByRole('button', { name: 'Remove Chipper from Team 2' })[0]);
    await waitFor(() => expect(mockRemoveDayTeamPlant).toHaveBeenCalledWith({
      work_date: today,
      slot_index: 2,
      plant_id: 'plant-1',
    }));
    await waitFor(() => {
      expect(screen.queryByTestId('schedule-day-team-plant-desktop-plant-1')).not.toBeInTheDocument();
    });
  });

  it('toasts when an empty team is dropped on a visit', async () => {
    prepareDailyBoard();
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: {
            data: { dayTeam: { workDate: formatScheduleDate(new Date()), slotIndex: 2 } },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1' } },
        },
      });
    });
    expect(mockAssignDayTeam).not.toHaveBeenCalled();
    expect(mockToastInfo).toHaveBeenCalledWith('Add employees or plant to this team first.');
  });

  it('assigns a plant-only bucket and a mixed employee-plus-plant bucket', async () => {
    const today = prepareDailyBoard();
    const plant = {
      id: 'plant-1',
      plant_id: 'P001',
      nickname: 'Chipper',
      make: null,
      model: null,
      status: 'active' as const,
    };
    mockAssignDayTeam.mockResolvedValue({
      assignments: [{
        id: 'assignment-plant',
        job_id: 'job-1',
        work_date: today,
        visit_id: 'visit-1',
        plant_id: 'plant-1',
        resource_type: 'plant',
        conflict_override: false,
        conflict_codes: [],
        conflict_override_by: null,
        conflict_override_at: null,
        assigned_by: 'manager-1',
        notes: null,
        created_at: `${today}T08:00:00.000Z`,
        updated_at: `${today}T08:00:00.000Z`,
      }, {
        id: 'assignment-employee',
        job_id: 'job-1',
        work_date: today,
        visit_id: 'visit-1',
        profile_id: 'employee-2',
        resource_type: 'employee',
        conflict_override: false,
        conflict_codes: [],
        conflict_override_by: null,
        conflict_override_at: null,
        assigned_by: 'manager-1',
        notes: null,
        created_at: `${today}T08:00:00.000Z`,
        updated_at: `${today}T08:00:00.000Z`,
      }],
      skipped: [],
      already_assigned_count: 0,
      employee_capacity: [],
    });
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      resources: { ...board.resources, plant: [plant] },
      day_teams: [{
        date: today,
        slots: [
          {
            work_date: today,
            slot_index: 1,
            members: [],
            plants: [{
              work_date: today,
              slot_index: 1,
              plant_id: 'plant-1',
              plant,
              added_by: 'manager-1',
              created_at: `${today}T08:00:00.000Z`,
            }],
          },
          {
            work_date: today,
            slot_index: 3,
            members: [{
              work_date: today,
              slot_index: 3,
              profile_id: 'employee-2',
              employee: board.resources.employees[1],
              added_by: 'manager-1',
              created_at: `${today}T08:00:00.000Z`,
            }],
            plants: [{
              work_date: today,
              slot_index: 3,
              plant_id: 'plant-1',
              plant,
              added_by: 'manager-1',
              created_at: `${today}T08:00:00.000Z`,
            }],
          },
        ],
      }],
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-day-team-drag-handle-desktop-1')).toBeEnabled();

    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: { data: { dayTeam: { workDate: today, slotIndex: 1 } } },
          target: { data: { jobId: 'job-1', visitId: 'visit-1' } },
        },
      });
    });
    await waitFor(() => expect(mockAssignDayTeam).toHaveBeenCalledWith({
      visit_id: 'visit-1',
      slot_index: 1,
      member_request_ids: { 'plant-1': expect.any(String) },
    }));

    mockAssignDayTeam.mockClear();
    await act(async () => {
      dndState.onDragEnd?.({
        operation: {
          source: { data: { dayTeam: { workDate: today, slotIndex: 3 } } },
          target: { data: { jobId: 'job-1', visitId: 'visit-1' } },
        },
      });
    });
    await waitFor(() => expect(mockAssignDayTeam).toHaveBeenCalledWith({
      visit_id: 'visit-1',
      slot_index: 3,
      member_request_ids: {
        'employee-2': expect.any(String),
        'plant-1': expect.any(String),
      },
    }));
  });

  it('shows plants returned by a day-team copy', async () => {
    const today = prepareDailyBoard();
    const plant = {
      id: 'plant-9',
      plant_id: 'P009',
      nickname: 'Trailer',
      make: null,
      model: null,
      status: 'active' as const,
    };
    mockCopyDayTeams.mockResolvedValue({
      members: [],
      plants: [{
        work_date: today,
        slot_index: 4,
        plant_id: 'plant-9',
        added_by: 'manager-1',
        created_at: `${today}T08:00:00.000Z`,
      }],
      copied: 1,
      skipped: 0,
    });
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: getSchedulingWeek(today),
      jobs: [{
        ...board.jobs[0],
        start_date: getSchedulingWeek(today).start,
        end_date: getSchedulingWeek(today).end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
      resources: { ...board.resources, plant: [plant] },
    });
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-copy-day-teams-button'));
    fireEvent.click(screen.getByTestId('schedule-copy-day-teams-confirm'));
    expect(await screen.findByTestId('schedule-day-team-plant-desktop-plant-9')).toBeInTheDocument();
  });

  it('opens a clicked weekly date in daily view and persists the preference', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'Open daily schedule for Tuesday 14 July',
      })[0]
    );

    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(await screen.findByTestId('schedule-cell-job-1-2026-07-14')).toBeInTheDocument();
    expect(localStorage.getItem(getSchedulingViewStorageKey('manager-1'))).toBe(
      SCHEDULING_BOARD_VIEWS.daily
    );
  });

  it('shows weekly available people and hours with an employee breakdown', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole('button', {
        name: '2 people with 11h available on Tuesday 14 July',
      })[0]
    );

    expect(screen.getByText('2 people · 11h available')).toBeInTheDocument();
    expect(screen.getAllByText('Alex Smith').length).toBeGreaterThan(0);
    expect(screen.getByText('3h 30m')).toBeInTheDocument();
    expect(screen.getByText('7h 30m')).toBeInTheDocument();
  });

  it('uses Resources Jobs as the only first-time Quote scheduling entry point', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    expect(screen.getByRole('tab', { name: 'Jobs' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTestId('schedule-resources-help')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule Quote' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a Quote' })).not.toBeInTheDocument();
  });

  it('moves persistent scheduling guidance into title help and pins board controls', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    expect(screen.queryByText(/Drag a queued job onto a date/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Select a visit to show resources/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Drag from the grip handle/)).not.toBeInTheDocument();

    const titleControls = screen.getByTestId('schedule-board-title-controls');
    expect(titleControls).toHaveClass('flex', 'flex-wrap');
    expect(titleControls).toContainElement(screen.getByTestId('schedule-primary-tabs'));
    expect(within(titleControls).getByPlaceholderText('Search jobs')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Resources help' }));
    expect(await screen.findByText(/Drag a queued job onto a date/)).toBeInTheDocument();
    expect(screen.getByText(/Quotes without a Start Date stay in this queue/)).toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByText(/Select a visit to show resources/)).toBeInTheDocument();
    expect(screen.getByText(/Tap a resource or drag its card/)).toBeInTheDocument();
    expect(screen.queryByText(/Drag a queued job onto a date/)).not.toBeInTheDocument();

    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByText(/Select a visit to show resources available for its exact time/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Board help' }));
    expect(await screen.findByText(
      'Drag from the grip handle onto a timed visit, or select the visit and tap a resource.'
    )).toBeInTheDocument();

    expect(screen.getByRole('button', { name: 'Plant availability' })).toHaveClass('min-w-9');
    expect(screen.getByRole('button', { name: 'New Quote' })).toHaveClass('min-w-9');
    expect(screen.getByRole('button', { name: 'New Project Number' })).toHaveClass('min-w-9');
    expect(screen.getByTestId('schedule-quick-add-button')).toHaveClass('min-w-9');
    expect(screen.getByTestId('schedule-settings-button')).toHaveClass('min-w-9');
  });

  it('reschedules an existing Quote job from the board', async () => {
    mockFetchBoard.mockResolvedValue({
      ...board,
      jobs: [{
        ...board.jobs[0],
        source_type: 'quote',
        quote_id: '33333333-3333-4333-8333-333333333333',
      }],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    const quoteActions = await openJobActions();
    expect(quoteActions.queryByRole('menuitem', { name: 'Edit scheduled job' }))
      .not.toBeInTheDocument();
    const openQuoteLink = quoteActions.getByRole('menuitem', {
      name: 'Open Quote in new tab',
    });
    expect(openQuoteLink).toHaveAttribute('target', '_blank');
    expect(openQuoteLink).toHaveAttribute('rel', 'noopener noreferrer');

    fireEvent.click(quoteActions.getByRole('menuitem', { name: 'Reschedule' }));
    const dialog = await screen.findByRole('dialog', { name: 'Reschedule Quote job' });
    expect(within(dialog).getByLabelText('Start date')).toHaveValue('2026-07-13');
    expect(within(dialog).getByLabelText('End date')).toHaveValue('2026-07-15');
    fireEvent.change(within(dialog).getByLabelText('End date'), {
      target: { value: '2026-07-16' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Update schedule' }));

    await waitFor(() =>
      expect(mockSaveQuoteSchedule).toHaveBeenCalledWith({
        quote_id: '33333333-3333-4333-8333-333333333333',
        start_date: '2026-07-13',
        end_date: '2026-07-16',
      })
    );
  });

  it('does not expose retired crew-offer actions or filters', async () => {
    renderBoard('?ready=true');
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Offer if crew finishes early' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Offer if crew free' })).not.toBeInTheDocument();
    expect(screen.getAllByTestId('schedule-job-actions-job-1').length).toBeGreaterThan(0);
    expect(mockSaveScheduleJob).not.toHaveBeenCalled();
  });

  it('restores the saved view for the current user', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [],
      assignments: [],
    });

    renderBoard();

    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Daily' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByTestId(`schedule-cell-job-1-${today}`)).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^schedule-cell-/)).toHaveLength(0);
  });

  it('places accessible daily display controls beside the assignment instructions', async () => {
    const today = prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    expect(dailyTimeline).toHaveAttribute(
      'aria-label',
      'Daily schedule timeline'
    );
    const instructionRow = screen.getByTestId('schedule-daily-instruction-row');
    expect(instructionRow).not.toHaveTextContent(
      'Drag from the grip handle onto a timed visit, or select the visit and tap a resource.'
    );
    fireEvent.click(screen.getByRole('button', { name: 'Board help' }));
    expect(await screen.findByText(
      'Drag from the grip handle onto a timed visit, or select the visit and tap a resource.'
    )).toBeInTheDocument();
    const modeControls = within(instructionRow).getByRole('group', {
      name: 'Daily timeline display mode',
    });
    const fitButton = within(modeControls).getByRole('button', {
      name: 'Shrink to fit width',
    });
    const scrollButton = within(modeControls).getByRole('button', { name: 'Scroll' });

    await waitFor(() => expect(fitButton).toHaveAttribute('aria-pressed', 'true'));
    expect(fitButton).toHaveAttribute('title', 'Shrink to fit width');
    expect(fitButton).toBeEnabled();
    expect(fitButton).toHaveClass('bg-[#34d399]', 'text-slate-950');
    expect(fitButton).toHaveClass('hover:text-slate-950');
    expect(scrollButton).toHaveAttribute('aria-pressed', 'false');
    expect(scrollButton).toHaveAttribute('title', 'Scroll');
    expect(scrollButton).toHaveClass(
      'text-[#e2e8f0]',
      'hover:text-[#ffffff]'
    );
    expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'fit');
    expect(screen.getByTestId('schedule-daily-timeline-content')).toHaveStyle({
      width: '1800px',
    });
    expect(screen.queryByTestId('schedule-daily-job-header')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-daily-job-cell-job-1')).not.toBeInTheDocument();
    expect(within(dailyTimeline).getByRole('button', { name: 'Actions for JOB-101 visit 1' }))
      .toBeInTheDocument();
    expect(screen.getByTestId('schedule-daily-timeline-header')).toHaveClass(
      'relative',
      'z-0'
    );
    expect(screen.getByTestId('schedule-timeline-hour-5')).toHaveTextContent('05:00');
    const endMarker = screen.getByTestId('schedule-timeline-hour-20');
    expect(endMarker).toHaveTextContent('20:00');
    expect(endMarker).toHaveAttribute('data-boundary', 'end');
    expect(endMarker).toHaveStyle({ right: '0px', width: '1px' });
    expect(endMarker.style.left).toBe('');
    expect(endMarker.firstElementChild).toHaveClass(
      'inline-block',
      'absolute',
      'right-0'
    );
    const timelineCell = screen.getByTestId(`schedule-cell-job-1-${today}`);
    expect(timelineCell).toHaveClass('relative', 'z-0');
    expect(timelineCell).toHaveAttribute(
      'data-timeline-start',
      '05:00'
    );
    expect(timelineCell).toHaveAttribute(
      'data-timeline-end',
      '20:00'
    );
    const hourGridFill = screen.getByTestId('schedule-board-hour-grid-fill');
    expect(screen.getByTestId('schedule-board-grid-fill')).toHaveClass('flex-1');
    expect(hourGridFill).toHaveStyle({
      backgroundImage: timelineCell.style.backgroundImage,
      backgroundSize: timelineCell.style.backgroundSize,
    });
    const visitPlacement = within(dailyTimeline).getByTestId(
      'schedule-timeline-visit-visit-1'
    );
    expect(timelineCell).toHaveStyle({ height: '180px' });
    expect(visitPlacement).toHaveStyle({ top: '8px', height: '164px' });
    const timelineVisit = within(dailyTimeline).getByTestId('schedule-visit-visit-1');
    expect(timelineVisit).toHaveClass(
      'flex',
      'h-full',
      'min-h-0',
      'flex-col',
      'overflow-hidden',
      'border-slate-500'
    );
    expect(timelineVisit).toHaveClass('bg-slate-700');
    expect(within(timelineVisit).getByText('JOB-101')).toHaveAttribute(
      'title',
      'JOB-101'
    );
    expect(within(timelineVisit).getByTestId(
      'schedule-assignment-layout-visit-1'
    )).toHaveClass('mt-auto', 'shrink-0');
    expect(within(dailyTimeline).getByRole('button', {
      name: 'Adjust end of visit 1 for JOB-101',
    })).toHaveClass('z-10');
  });

  it('stretches Fit across ultra-wide ResizeObserver measurements while Scroll stays fixed', async () => {
    timelineViewportWidth = 2400;
    prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const timelineContent = screen.getByTestId('schedule-daily-timeline-content');
    const timelineHeader = screen.getByTestId('schedule-daily-timeline-header');

    await waitFor(() => expect(timelineContent).toHaveStyle({ width: '2400px' }));
    expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'fit');
    expect(dailyTimeline).toHaveClass('overflow-x-hidden', 'overflow-y-hidden');
    expect(dailyTimeline).not.toHaveClass('overflow-x-auto');
    expect(timelineHeader).toHaveAttribute('data-hour-width', '160');
    expect(timelineHeader).toHaveStyle({ width: '2400px' });

    dailyTimeline.scrollLeft = 42;
    act(() => resizeTimelineViewport(2707, 9999));

    await waitFor(() => expect(timelineContent).toHaveStyle({ width: '2700px' }));
    await waitFor(() => expect(dailyTimeline.scrollLeft).toBe(0));
    expect(timelineHeader).toHaveAttribute('data-hour-width', '180');
    expect(timelineHeader).toHaveStyle({ width: '2700px' });

    fireEvent.click(screen.getByRole('button', { name: 'Scroll' }));

    expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'scroll');
    expect(dailyTimeline).toHaveClass('overflow-x-auto', 'overflow-y-hidden');
    expect(dailyTimeline).not.toHaveClass('overflow-x-hidden');
    expect(timelineContent).toHaveStyle({ width: '1440px' });
    expect(timelineHeader).toHaveAttribute('data-hour-width', '96');
    expect(timelineHeader).toHaveStyle({ width: '1440px' });
  });

  it('preserves the standard timeline scale and exposes a thin scrollbar in Scroll mode', async () => {
    prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const scrollButton = screen.getByRole('button', { name: 'Scroll' });
    fireEvent.click(scrollButton);

    expect(scrollButton).toHaveAttribute('aria-pressed', 'true');
    expect(scrollButton).toHaveClass('bg-[#34d399]', 'text-slate-950');
    expect(screen.getByRole('button', { name: 'Shrink to fit width' })).toHaveClass(
      'text-[#e2e8f0]',
      'hover:text-[#ffffff]'
    );
    expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'scroll');
    expect(dailyTimeline).not.toHaveClass('scrollbar-hidden');
    expect(dailyTimeline).toHaveClass('overflow-x-auto', 'overflow-y-hidden');
    expect(dailyTimeline).toHaveClass('[scrollbar-width:thin]');
    expect(screen.getByTestId('schedule-daily-timeline-content')).toHaveStyle({
      width: '1440px',
    });
    expect(screen.getByTestId('schedule-daily-timeline-header')).toHaveStyle({
      width: '1440px',
    });
  });

  it('disables Fit and forces Scroll when the measured scale would be too narrow', async () => {
    timelineViewportWidth = 900;
    prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const fitButton = screen.getByRole('button', { name: 'Shrink to fit width' });
    const scrollButton = screen.getByRole('button', { name: 'Scroll' });

    await waitFor(() => expect(fitButton).toBeDisabled());
    expect(fitButton).toHaveAttribute('aria-pressed', 'false');
    expect(scrollButton).toHaveAttribute('aria-pressed', 'true');
    expect(dailyTimeline).toHaveAttribute('data-fit-eligible', 'false');
    expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'scroll');
    expect(screen.getByTestId('schedule-daily-timeline-content')).toHaveStyle({
      width: '1440px',
    });
  });

  it('restores Fit after a narrow viewport becomes wide enough again', async () => {
    prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const timelineContent = screen.getByTestId('schedule-daily-timeline-content');
    const fitButton = screen.getByRole('button', { name: 'Shrink to fit width' });
    const scrollButton = screen.getByRole('button', { name: 'Scroll' });

    await waitFor(() => expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'fit'));
    expect(timelineContent).toHaveStyle({ width: '1800px' });

    act(() => resizeTimelineViewport(900));

    await waitFor(() => expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'scroll'));
    expect(dailyTimeline).toHaveAttribute('data-fit-eligible', 'false');
    expect(fitButton).toBeDisabled();
    expect(scrollButton).toHaveAttribute('aria-pressed', 'true');
    expect(timelineContent).toHaveStyle({ width: '1440px' });

    act(() => resizeTimelineViewport(1800));

    await waitFor(() => expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'fit'));
    expect(dailyTimeline).toHaveAttribute('data-fit-eligible', 'true');
    expect(fitButton).toBeEnabled();
    expect(fitButton).toHaveAttribute('aria-pressed', 'true');
    expect(scrollButton).toHaveAttribute('aria-pressed', 'false');
    expect(timelineContent).toHaveStyle({ width: '1800px' });
  });

  it('pans Scroll mode from empty timeline space without hijacking visit controls', async () => {
    timelineViewportWidth = 900;
    const today = prepareDailyBoard();
    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    await waitFor(() =>
      expect(dailyTimeline).toHaveAttribute('data-timeline-mode', 'scroll')
    );
    Object.defineProperty(dailyTimeline, 'scrollLeft', {
      configurable: true,
      value: 400,
      writable: true,
    });
    const timelineCell = screen.getByTestId(`schedule-cell-job-1-${today}`);

    fireEvent.pointerDown(timelineCell, {
      button: 0,
      clientX: 500,
      pointerId: 11,
      pointerType: 'mouse',
    });
    fireEvent.pointerMove(timelineCell, {
      clientX: 440,
      pointerId: 11,
      pointerType: 'mouse',
    });
    expect(dailyTimeline.scrollLeft).toBe(460);
    expect(dailyTimeline).toHaveAttribute('data-timeline-panning', 'true');
    fireEvent.pointerUp(timelineCell, {
      clientX: 440,
      pointerId: 11,
      pointerType: 'mouse',
    });
    expect(dailyTimeline).toHaveAttribute('data-timeline-panning', 'false');

    dailyTimeline.scrollLeft = 400;
    const visitButton = within(dailyTimeline).getByRole('button', {
      name: 'Select visit 1 for JOB-101',
    });
    fireEvent.pointerDown(visitButton, {
      button: 0,
      clientX: 500,
      pointerId: 12,
      pointerType: 'mouse',
    });
    fireEvent.pointerMove(visitButton, {
      clientX: 440,
      pointerId: 12,
      pointerType: 'mouse',
    });
    fireEvent.pointerUp(visitButton, {
      clientX: 440,
      pointerId: 12,
      pointerType: 'mouse',
    });
    expect(dailyTimeline.scrollLeft).toBe(400);
  });

  it('shows compact employee names on assignment chips without shortening accessible labels', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    const assignmentMoveButtons = screen.getAllByRole('button', {
      name: 'Move Alex Smith to another visit',
    });
    const assignmentChip = assignmentMoveButtons[0].closest('div');
    expect(assignmentChip).toHaveTextContent('Alex S');
    expect(assignmentChip).not.toHaveTextContent('Alex Smith');
    expect(assignmentMoveButtons[0].querySelector('.lucide-grip-vertical')).not.toBeNull();
    expect(assignmentMoveButtons[0]).toHaveClass('cursor-grab');
    expect(assignmentMoveButtons[0]).toHaveClass('h-4', 'w-4', 'touch-none');
  });

  it('shows every compact visit assignment and grows the daily lane', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    const visit = {
      ...board.visits[0],
      starts_at: `${today}T10:00:00.000Z`,
      ends_at: `${today}T12:00:00.000Z`,
    };
    const employeeNames = [
      'Alice Stone',
      'Ben Smith',
      'Chloe Jones',
      'Dana White',
      'Evan Black',
      'Fiona Green',
      'George Brown',
      'Helen Gray',
    ];
    const baseEmployeeAssignment = board.assignments[0];
    if (baseEmployeeAssignment.resource_type !== 'employee') {
      throw new Error('Expected the board fixture to contain an employee assignment.');
    }
    const assignments: SchedulingBoardPayload['assignments'] = employeeNames.map(
      (fullName, index) => ({
        ...baseEmployeeAssignment,
        id: `assignment-${index + 1}`,
        work_date: today,
        visit_id: visit.id,
        profile_id: `employee-${index + 1}`,
        employee: {
          ...baseEmployeeAssignment.employee!,
          id: `employee-${index + 1}`,
          full_name: fullName,
        },
        visit,
      })
    );
    assignments[2] = {
      ...baseEmployeeAssignment,
      id: 'assignment-3',
      work_date: today,
      visit_id: visit.id,
      resource_type: 'plant',
      plant_id: 'plant-1',
      plant: {
        id: 'plant-1',
        plant_id: 'P001',
        nickname: 'Loader',
        make: 'JCB',
        model: '403',
        status: 'active',
      },
      visit,
    };
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [visit],
      assignments,
    });

    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const layout = within(dailyTimeline).getByTestId('schedule-assignment-layout-visit-1');
    expect(layout).toHaveAttribute('data-assignment-row-count', '4');
    expect(within(layout).getAllByTestId(/^schedule-assignment-row-/)).toHaveLength(4);
    expect(within(layout).getAllByTestId(/^schedule-assignment-chip-/)).toHaveLength(8);
    for (const assignmentChip of within(layout).getAllByTestId(
      /^schedule-assignment-chip-/
    )) {
      expect(assignmentChip.querySelector('.lucide-grip-vertical')).not.toBeNull();
    }
    expect(within(layout).getByText('Alice S')).toBeInTheDocument();
    expect(within(layout).getByText('Loader')).toBeInTheDocument();
    expect(within(layout).getByText('Helen G')).toBeInTheDocument();
    expect(within(layout).queryByTestId('schedule-assignment-overflow-visit-1')).not.toBeInTheDocument();
    expect(within(dailyTimeline).getByTestId('schedule-timeline-visit-visit-1')).toHaveStyle({
      top: '8px',
      height: '236px',
    });
    expect(layout).toHaveClass('mt-auto', 'shrink-0');
    expect(layout).not.toHaveClass('overflow-hidden');
    expect(within(layout).getByRole('button', {
      name: 'Move Alice Stone to another visit',
    })).toBeInTheDocument();
    expect(within(layout).getByRole('button', {
      name: 'Remove Alice Stone',
    })).toBeInTheDocument();
  });

  it('keeps multiple Daily visits in distinct lanes inside the shared row height', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    const firstVisit = {
      ...board.visits[0],
      starts_at: `${today}T08:00:00.000Z`,
      ends_at: `${today}T10:00:00.000Z`,
    };
    const secondVisit = {
      ...firstVisit,
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: `${today}T13:00:00.000Z`,
      ends_at: `${today}T15:00:00.000Z`,
    };
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [firstVisit, secondVisit],
      assignments: [],
    });

    renderBoard();

    const dailyTimeline = await screen.findByTestId('schedule-daily-timeline');
    const timelineCell = within(dailyTimeline).getByTestId(
      `schedule-cell-job-1-${today}`
    );
    const firstPlacement = within(dailyTimeline).getByTestId(
      'schedule-timeline-visit-visit-1'
    );
    const secondPlacement = within(dailyTimeline).getByTestId(
      'schedule-timeline-visit-visit-2'
    );

    expect(timelineCell).toHaveStyle({ height: '352px' });
    expect(screen.queryByTestId('schedule-daily-job-cell-job-1')).not.toBeInTheDocument();
    expect(firstPlacement).toHaveStyle({ top: '8px', height: '164px' });
    expect(secondPlacement).toHaveStyle({ top: '180px', height: '164px' });
    expect(8 + 164).toBeLessThan(180);
    expect(180 + 164).toBeLessThanOrEqual(352);
  });

  it('moves a daily visit as a whole with keyboard controls', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    renderBoard();

    const resizeEnd = await screen.findByLabelText('Move visit 1 for JOB-101');
    fireEvent.keyDown(resizeEnd, { key: 'ArrowRight' });

    await waitFor(() =>
      expect(mockSaveVisit).toHaveBeenCalledWith(
        expect.objectContaining({
          starts_at: `${today}T10:30:00.000Z`,
          ends_at: `${today}T12:30:00.000Z`,
        }),
        'visit-1'
      )
    );
  });

  it('keeps the full card width while moving both visit times', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    renderBoard();

    const card = await screen.findByLabelText('Move visit 1 for JOB-101');
    const width = card.style.width;
    const left = card.style.left;
    fireEvent.pointerDown(card, { pointerId: 71, button: 0, clientX: 100 });
    fireEvent.pointerMove(card, { pointerId: 71, clientX: 140 });
    expect(card.style.width).toBe(width);
    expect(card.style.left).not.toBe(left);
    fireEvent.pointerUp(card, { pointerId: 71, clientX: 140 });
    await waitFor(() => expect(mockSaveVisit).toHaveBeenCalledWith(expect.objectContaining({
      starts_at: `${today}T10:30:00.000Z`, ends_at: `${today}T12:30:00.000Z`,
    }), 'visit-1'));
  });

  it('restores a cancelled pointer move without saving', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    renderBoard();

    const card = await screen.findByLabelText('Move visit 1 for JOB-101');
    const left = card.style.left;
    fireEvent.pointerDown(card, { pointerId: 72, button: 0, clientX: 100 });
    fireEvent.pointerMove(card, { pointerId: 72, clientX: 140 });
    fireEvent.pointerCancel(card, { pointerId: 72 });
    expect(card.style.left).toBe(left);
    expect(mockSaveVisit).not.toHaveBeenCalled();
  });

  it('rolls back the displayed card when a move is rejected', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    mockSaveVisit.mockRejectedValueOnce(new SchedulingApiError('Move rejected.', 409, {}));
    renderBoard();

    const card = await screen.findByLabelText('Move visit 1 for JOB-101');
    const left = card.style.left;
    fireEvent.pointerDown(card, { pointerId: 73, button: 0, clientX: 100 });
    fireEvent.pointerMove(card, { pointerId: 73, clientX: 140 });
    fireEvent.pointerUp(card, { pointerId: 73, clientX: 140 });
    await waitFor(() => expect(mockSaveVisit).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByLabelText('Move visit 1 for JOB-101').style.left).toBe(left));
  });

  it('resizes daily visits in 30-minute keyboard increments', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    renderBoard();

    const resizeEnd = await screen.findByRole('button', {
      name: 'Adjust end of visit 1 for JOB-101',
    });
    fireEvent.keyDown(resizeEnd, { key: 'ArrowLeft' });

    await waitFor(() =>
      expect(mockSaveVisit).toHaveBeenCalledWith(
        expect.objectContaining({
          starts_at: `${today}T10:00:00.000Z`,
          ends_at: `${today}T11:30:00.000Z`,
        }),
        'visit-1'
      )
    );
  });

  it('snaps pointer resizing to 30 minutes and enforces the minimum duration', async () => {
    const today = formatScheduleDate(new Date());
    const currentWeek = getSchedulingWeek(today);
    localStorage.setItem(
      getSchedulingViewStorageKey('manager-1'),
      SCHEDULING_BOARD_VIEWS.daily
    );
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T12:00:00.000Z`,
      }],
      assignments: [],
    });
    const firstRender = renderBoard();

    const resizeEnd = await screen.findByRole('button', {
      name: 'Adjust end of visit 1 for JOB-101',
    });
    fireEvent.pointerDown(resizeEnd, { pointerId: 7, clientX: 100 });
    fireEvent.pointerMove(resizeEnd, { pointerId: 7, clientX: 140 });
    fireEvent.pointerUp(resizeEnd, { pointerId: 7, clientX: 140 });

    await waitFor(() =>
      expect(mockSaveVisit).toHaveBeenCalledWith(
        expect.objectContaining({
          ends_at: `${today}T12:30:00.000Z`,
        }),
        'visit-1'
      )
    );

    firstRender.unmount();
    mockSaveVisit.mockClear();
    mockFetchBoard.mockResolvedValue({
      ...board,
      week: currentWeek,
      jobs: [{
        ...board.jobs[0],
        start_date: currentWeek.start,
        end_date: currentWeek.end,
      }],
      visits: [{
        ...board.visits[0],
        starts_at: `${today}T10:00:00.000Z`,
        ends_at: `${today}T10:30:00.000Z`,
      }],
      assignments: [],
    });
    const secondRender = renderBoard();
    const resizeStart = await screen.findByRole('button', {
      name: 'Adjust start of visit 1 for JOB-101',
    });
    fireEvent.keyDown(resizeStart, { key: 'ArrowRight' });
    expect(mockSaveVisit).not.toHaveBeenCalled();
    secondRender.unmount();
  });

  it('clears the selected visit when clicking outside visit cards', async () => {
    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'Select visit 1 for JOB-101',
      })[0]
    );

    expect(screen.getByRole('button', { name: 'Clear selected visit' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Available (1)' })).toBeInTheDocument();

    fireEvent.click(screen.getByText('Weekly job board'));

    expect(screen.queryByRole('button', { name: 'Clear selected visit' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Available (2)' })).toBeInTheDocument();
  });

  it('OPT-NEXT-001 assigns and updates availability before persistence resolves', async () => {
    let resolveAssignment!: (value: {
      assignments: Array<Record<string, unknown>>;
      employee_capacity: never[];
    }) => void;
    mockCreateAssignment.mockImplementationOnce(() => new Promise((resolve) => {
      resolveAssignment = resolve;
    }));
    const { container } = renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByRole('tab', { name: 'Available (2)' })).toHaveClass(
      'whitespace-nowrap',
      'text-[10px]'
    );
    fireEvent.click(
      screen.getAllByRole('button', {
        name: 'Select visit 1 for JOB-101',
      })[0]
    );
    expect(screen.getByRole('tab', { name: 'All (2)' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Available (1)' }), {
      button: 0,
      ctrlKey: false,
    });

    expect(screen.queryByTestId('schedule-resource-employee-employee-1')).not.toBeInTheDocument();
    expect(screen.getByTestId('schedule-resource-employee-employee-2')).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: /^Assign(?: selected)?$/ })
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));

    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenCalledWith({
        job_id: 'job-1',
        visit_id: 'visit-1',
        resource_type: 'employee',
        resource_id: 'employee-2',
        request_id: expect.any(String),
      })
    );
    expect(container.querySelectorAll('[data-testid^="schedule-assignment-chip-"]'))
      .toHaveLength(4);
    expect(screen.queryByTestId('schedule-resource-employee-employee-2'))
      .not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear selected visit' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Assign resource' })).not.toBeInTheDocument();
    expect(container.querySelector('button button')).toBeNull();
    resolveAssignment({
      assignments: [{
        id: 'assignment-new',
        job_id: 'job-1',
        work_date: '2026-07-14',
        visit_id: 'visit-1',
        profile_id: 'employee-2',
        resource_type: 'employee',
        conflict_override: false,
        conflict_codes: [],
        conflict_override_by: null,
        conflict_override_at: null,
        assigned_by: 'manager-1',
        notes: null,
        created_at: '2026-07-14T08:00:00.000Z',
        updated_at: '2026-07-14T08:00:00.000Z',
      }],
      employee_capacity: [],
    });
    await waitFor(() =>
      expect(container.querySelector('[data-testid*="optimistic:"]')).toBeNull()
    );
  });

  it('assigns directly after a valid drag', async () => {
    mockWideViewport(true);
    renderBoard();

    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });
    await waitFor(() =>
      expect(dndState.draggableOptions.some((options) => options.id.includes('employee-2'))).toBe(true)
    );

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });

    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenCalledWith({
        job_id: 'job-1',
        visit_id: 'visit-1',
        resource_type: 'employee',
        resource_id: 'employee-2',
        request_id: expect.any(String),
      })
    );
    expect(screen.queryByRole('dialog', { name: 'Assign resource' })).not.toBeInTheDocument();
  });

  it('assigns plant directly after a valid drag', async () => {
    mockWideViewport(true);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-1', label: 'P001 — Loader' },
            },
          },
          target: {
            data: {
              jobId: 'job-1',
              visitId: 'visit-1',
              workDate: '2026-07-14',
            },
          },
        },
      });
    });

    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenCalledWith({
        job_id: 'job-1',
        visit_id: 'visit-1',
        resource_type: 'plant',
        resource_id: 'plant-1',
        request_id: expect.any(String),
      })
    );
  });

  it('SCHED-PLANT-TAB-001 keeps the Plant tab selected after a plant drop', async () => {
    mockWideViewport(true);
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        plant: [{
          id: 'plant-1',
          plant_id: 'P001',
          nickname: 'Loader',
          make: 'JCB',
          model: '403',
          status: 'active',
        }],
      },
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(screen.getByRole('tab', { name: 'Plant' })).toHaveAttribute('aria-selected', 'true');

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-1', label: 'P001 — Loader' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });

    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalled());
    expect(screen.getByRole('tab', { name: 'Plant' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog', { name: 'Review scheduling conflict' })).not.toBeInTheDocument();
  });

  it('SCHED-PLANT-MULTI-001 assigns two distinct plants to the same visit', async () => {
    mockWideViewport(true);
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        plant: [{
          id: 'plant-1',
          plant_id: 'P001',
          nickname: 'Loader',
          make: 'JCB',
          model: '403',
          status: 'active',
        }, {
          id: 'plant-2',
          plant_id: 'P002',
          nickname: 'Chipper',
          make: 'Jensen',
          model: 'A530',
          status: 'active',
        }],
      },
    });
    mockCreateAssignment
      .mockResolvedValueOnce({
        assignments: [{
          id: 'assignment-plant-1',
          job_id: 'job-1',
          work_date: '2026-07-14',
          visit_id: 'visit-1',
          plant_id: 'plant-1',
          resource_type: 'plant',
          conflict_override: false,
          conflict_codes: [],
          conflict_override_by: null,
          conflict_override_at: null,
          assigned_by: 'manager-1',
          notes: null,
          created_at: '2026-07-14T08:00:00.000Z',
          updated_at: '2026-07-14T08:00:00.000Z',
        }],
        employee_capacity: [],
      })
      .mockResolvedValueOnce({
        assignments: [{
          id: 'assignment-plant-2',
          job_id: 'job-1',
          work_date: '2026-07-14',
          visit_id: 'visit-1',
          plant_id: 'plant-2',
          resource_type: 'plant',
          conflict_override: false,
          conflict_codes: [],
          conflict_override_by: null,
          conflict_override_at: null,
          assigned_by: 'manager-1',
          notes: null,
          created_at: '2026-07-14T08:00:00.000Z',
          updated_at: '2026-07-14T08:00:00.000Z',
        }],
        employee_capacity: [],
      });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-1', label: 'P001 — Loader' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });
    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenCalledWith(expect.objectContaining({
        resource_type: 'plant',
        resource_id: 'plant-1',
      }))
    );

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-2', label: 'P002 — Chipper' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });
    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenCalledWith(expect.objectContaining({
        resource_type: 'plant',
        resource_id: 'plant-2',
      }))
    );

    expect(mockCreateAssignment.mock.calls.map((call) => call[0].resource_id)).toEqual([
      'plant-1',
      'plant-2',
    ]);
    await waitFor(() => {
      expect(screen.getAllByTestId('schedule-assignment-chip-assignment-plant-1').length).toBeGreaterThan(0);
      expect(screen.getAllByTestId('schedule-assignment-chip-assignment-plant-2').length).toBeGreaterThan(0);
    });
    expect(screen.getByRole('tab', { name: 'Plant' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog', { name: 'Review scheduling conflict' })).not.toBeInTheDocument();
  });

  it('SCHED-PLANT-IDEM-001 does not re-post a plant already on the visit', async () => {
    mockWideViewport(true);
    const plant = {
      id: 'plant-1',
      plant_id: 'P001',
      nickname: 'Loader',
      make: 'JCB',
      model: '403',
      status: 'active' as const,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        plant: [plant],
      },
      assignments: [
        ...board.assignments,
        {
          id: 'assignment-plant-1',
          job_id: 'job-1',
          work_date: '2026-07-14',
          visit_id: 'visit-1',
          resource_type: 'plant' as const,
          plant_id: 'plant-1',
          plant,
          notes: null,
          conflict_override: false,
          conflict_codes: [],
          conflict_override_by: null,
          conflict_override_at: null,
          assigned_by: 'manager-1',
          created_at: '2026-07-14T08:00:00.000Z',
          updated_at: '2026-07-14T08:00:00.000Z',
          conflicts: [],
          visit: board.visits[0],
        },
      ],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Plant' }), {
      button: 0,
      ctrlKey: false,
    });

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-1', label: 'P001 — Loader' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });

    expect(mockCreateAssignment).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('schedule-assignment-chip-assignment-plant-1')).not.toHaveLength(0);
    expect(screen.queryByRole('dialog', { name: 'Review scheduling conflict' })).not.toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Plant' })).toHaveAttribute('aria-selected', 'true');
  });

  it('rolls back optimistic availability and opens override review on conflict', async () => {
    mockCreateAssignment.mockRejectedValueOnce(
      new SchedulingApiError(
        'This assignment has scheduling conflicts.',
        409,
        {
          conflicts_by_date: {
            '2026-07-14': [{
              code: 'employee_absent',
              severity: 'warning',
              message: 'Employee has an approved absence.',
            }],
          },
        }
      )
    );
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]
    );
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Review scheduling conflict' })
    ).toHaveTextContent('Employee has an approved absence.');
    expect(screen.getByTestId('schedule-resource-employee-employee-2')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Assign anyway' }));
    await waitFor(() =>
      expect(mockCreateAssignment).toHaveBeenLastCalledWith(
        expect.objectContaining({
          resource_id: 'employee-2',
          override_conflicts: true,
          request_id: expect.any(String),
        })
      )
    );
  });

  it('moves an existing assignment directly between visits', async () => {
    const secondVisit = {
      ...board.visits[0],
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: '2026-07-14T13:00:00Z',
      ends_at: '2026-07-14T17:00:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, secondVisit],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { assignment: board.assignments[0] } },
          target: {
            data: {
              jobId: 'job-1',
              visitId: 'visit-2',
              workDate: '2026-07-14',
            },
          },
        },
      });
    });

    await waitFor(() =>
      expect(mockMoveAssignment).toHaveBeenCalledWith(
        board.assignments[0],
        'visit-2',
        false,
        expect.any(String)
      )
    );
  });

  it('keeps Job details in the visit and exposes metadata and additional visits through its action menu', async () => {
    const today = prepareDailyBoard();
    renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();

    const visit = within(screen.getByTestId('schedule-daily-timeline')).getByTestId('schedule-visit-visit-1');
    expect(within(visit).getByText('JOB-101')).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-daily-job-cell-job-1')).not.toBeInTheDocument();
    const actions = await openJobActions();
    expect(actions.getByText('Crown reduction')).toBeInTheDocument();
    expect(actions.getByText('Riverside Estate')).toBeInTheDocument();
    expect(actions.getByText('Estimated 4 hours')).toBeInTheDocument();
    expect(actions.getByText('Project')).toBeInTheDocument();
    const addVisitButton = actions.getByRole('menuitem', { name: 'Add Additional Visit' });
    expect(addVisitButton).toHaveAttribute('title', `Add Additional Visit on ${today}`);
    fireEvent.click(addVisitButton);

    expect(await screen.findByRole('dialog', { name: 'Add visit' })).toHaveTextContent(
      'JOB-101'
    );
  });

  it('DND-MISS-006 explains a resource drop that misses a timed visit', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'employee', id: 'employee-1', label: 'Alex Smith' },
            },
          },
          target: null,
        },
      });
    });

    expect(mockToastInfo).toHaveBeenCalledWith(
      'Drop onto a timed visit.'
    );
    expect(mockCreateAssignment).not.toHaveBeenCalled();
    expect(mockMoveAssignment).not.toHaveBeenCalled();
  });

  it('directs an empty board to the unified Jobs queue', async () => {
    mockFetchBoard.mockResolvedValue({ ...board, jobs: [], visits: [], assignments: [] });
    renderBoard();

    expect(await screen.findByText('No jobs scheduled for this week')).toBeInTheDocument();
    expect(screen.getByText(/Use Resources > Jobs for queued Quotes/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Schedule a Quote' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Add Project job' })).not.toBeInTheDocument();
  });

  it('restores tag and crew-offer filters from the URL with readable controls', async () => {
    const hospitalTag = {
      id: 'tag-hospital',
      name: 'Hospital',
      color: 'slate',
      description: null,
      is_active: true,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      tags: [hospitalTag],
      jobs: [
        {
          ...board.jobs[0],
          is_drop_on_ready: true,
          tags: [hospitalTag],
        },
        {
          ...board.jobs[0],
          id: 'job-2',
          job_reference: 'JOB-202',
          title: 'Routine pruning',
          is_drop_on_ready: false,
          tags: [],
        },
      ],
    });

    renderBoard('?tags=tag-hospital&ready=true');

    expect(await screen.findAllByText('JOB-101')).not.toHaveLength(0);
    expect(screen.queryByTestId('schedule-board-row-job-job-2')).not.toBeInTheDocument();
    expect(screen.getByTestId('schedule-resource-job-job-2')).toHaveTextContent('JOB-202');
    const selectedTagButton = screen.getByRole('button', { name: 'Hospital' });
    expect(selectedTagButton).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    expect(selectedTagButton).toHaveClass('bg-[#34d399]', 'text-slate-950');
    expect(selectedTagButton.querySelector('.lucide-check')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Offer if crew free' })).not.toBeInTheDocument();
    expect(screen.queryByText('Crew offer')).not.toBeInTheDocument();
    expect(screen.queryByText('Drop-on ready')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Clear filters' })).toHaveClass(
      'text-[#e2e8f0]',
      'hover:text-[#ffffff]'
    );
  });

  it('exposes a dedicated touch drag handle and distance activation for resources', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Employees' }), {
      button: 0,
      ctrlKey: false,
    });

    const dragHandle = screen.getByTestId('schedule-resource-drag-handle-employee-employee-2');
    expect(dragHandle).toHaveClass('min-h-8', 'min-w-8', 'touch-none');
    expect(dragHandle).toHaveStyle({ touchAction: 'none' });
    expect(PointerSensor.configure).toHaveBeenCalled();
    const configureCall = vi.mocked(PointerSensor.configure).mock.calls.at(-1)?.[0] as {
      activationConstraints?: (event?: { pointerType?: string }) => unknown[];
    };
    const constraints = configureCall.activationConstraints?.({ pointerType: 'touch' }) || [];
    expect(constraints.some((constraint) => constraint instanceof PointerActivationConstraints.Distance))
      .toBe(true);
    expect(constraints.some((constraint) => constraint instanceof PointerActivationConstraints.Delay))
      .toBe(false);
  });

  it('opens Quick add from the board toolbar', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
    expect(screen.getByText(/No quote or document upload is required/i)).toBeInTheDocument();
  });

  it.each(['saved', 'rejected'])('handles a team dropped while a new visit is saving (%s)', async (outcome) => {
    const today = prepareDailyBoard();
    const daily = await mockFetchBoard(today);
    mockFetchBoard.mockResolvedValue({
      ...daily,
      day_teams: [{ date: today, slots: [{
        work_date: today, slot_index: 1, plants: [], members: [{
          work_date: today, slot_index: 1, profile_id: 'employee-2',
          employee: board.resources.employees[1], added_by: 'manager-1',
          created_at: today,
        }],
      }] }],
    });
    let finishSave!: () => void;
    const saving = new Promise<void>((resolve) => { finishSave = resolve; });
    mockQuickAdd.mockImplementationOnce(async () => {
      await saving;
      if (outcome === 'rejected') throw new Error('Visit save rejected');
      return {
        job: { ...daily.jobs[0], id: 'job-quick' },
        visit: { ...daily.visits[0], id: 'visit-quick', job_id: 'job-quick' },
      };
    });
    mockAssignDayTeam.mockResolvedValue({ assignments: [], skipped: [], already_assigned_count: 1 });
    const { container } = renderBoard();
    expect(await screen.findByText('Daily job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title *'), {
      target: { value: 'Emergency works' },
    });
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));

    const card = await waitFor(() => {
      const element = container.querySelector('[data-schedule-visit-card][data-testid*="optimistic:"]');
      expect(element).toBeTruthy();
      return element!;
    });
    const visitId = card.getAttribute('data-testid')!.match(/optimistic:.+:visit$/)![0];
    await act(async () => {
      dndState.onDragEnd?.({ operation: {
        source: { data: { dayTeam: { workDate: today, slotIndex: 1 } } },
        target: { data: { jobId: visitId.replace(/:visit$/, ':job'), visitId } },
      } });
    });
    expect(mockAssignDayTeam).not.toHaveBeenCalled();
    await act(async () => finishSave());
    if (outcome === 'rejected') {
      const { toast } = await import('sonner');
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Visit save rejected'));
      expect(mockAssignDayTeam).not.toHaveBeenCalled();
      return;
    }
    await waitFor(() => expect(mockAssignDayTeam).toHaveBeenCalledWith({
      visit_id: 'visit-quick', slot_index: 1, member_request_ids: { 'employee-2': expect.any(String) },
    }));
    expect(mockAssignDayTeam).toHaveBeenCalledTimes(1);
  });

  it('activates the Quick-added visit and switches to Employees from the cache patch', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole('tab', { name: 'Employees' })).toHaveAttribute(
        'aria-selected',
        'false'
      )
    );

    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title *'), {
      target: { value: 'Emergency works' },
    });
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));

    await waitFor(() => expect(mockQuickAdd).toHaveBeenCalled());
    expect(await screen.findByText(/60010-MD · Visit/i)).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Employees' })).toHaveAttribute('aria-selected', 'true');
  });

  it('FE-SCHEDULING-QUICK-ADD-REMOVE-NO-UNHANDLED-REJECTION keeps settled board mutations free of timer receiver errors', async () => {
    const restoreTimers = installReceiverSensitiveBrowserTimers();
    const unhandledReasons: unknown[] = [];
    const onUnhandledRejection = (event: PromiseRejectionEvent) => {
      unhandledReasons.push(event.reason);
      event.preventDefault();
    };
    window.addEventListener('unhandledrejection', onUnhandledRejection);

    try {
      renderBoard();
      expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
      fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
      expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText('Title *'), {
        target: { value: 'Emergency works' },
      });
      fireEvent.click(screen.getAllByRole('combobox')[0]);
      fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
      fireEvent.click(screen.getAllByRole('combobox')[1]);
      fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
      fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));
      await waitFor(() => expect(mockQuickAdd).toHaveBeenCalled());

      fireEvent.click((await openJobActions()).getByRole('menuitem', { name: 'Remove from schedule' }));
      const confirmation = await screen.findByRole('alertdialog', {
        name: 'Remove Project job from the schedule?',
      });
      fireEvent.click(within(confirmation).getByRole('button', { name: 'Remove job' }));
      await waitFor(() => expect(mockDeleteJob).toHaveBeenCalledWith('job-1'));
      await new Promise<void>((resolve) => setTimeout(resolve, 0));

      expect(unhandledReasons).toEqual([]);
    } finally {
      window.removeEventListener('unhandledrejection', onUnhandledRejection);
      restoreTimers();
    }
  });

  it('FOLLOWUP-COLD-005 exits loading on failure and retries the cold week', async () => {
    const nextWeekBoard: SchedulingBoardPayload = {
      ...board,
      week: { start: '2026-07-20', end: '2026-07-26' },
      jobs: [],
      visits: [],
      assignments: [],
    };
    const staleNextWeekBoard: SchedulingBoardPayload = {
      ...nextWeekBoard,
      jobs: [],
      visits: [],
    };
    let resolveStaleNextWeek!: () => void;
    const staleNextWeekGate = new Promise<void>((resolve) => {
      resolveStaleNextWeek = resolve;
    });
    let nextWeekFetchCount = 0;
    mockFetchBoard.mockImplementation(async (weekStart?: string) => {
      if (weekStart === '2026-07-20') {
        nextWeekFetchCount += 1;
        if (nextWeekFetchCount === 1) {
          await staleNextWeekGate;
          return staleNextWeekBoard;
        }
        if (nextWeekFetchCount === 2) throw new Error('cold week failed');
        return nextWeekBoard;
      }
      return board;
    });
    const quickAddResult = {
      job: {
        ...board.jobs[0],
        id: 'job-quick-next',
        job_reference: '60011-MD',
        title: 'Next-week emergency',
        start_date: '2026-07-21',
        end_date: '2026-07-21',
      },
      visit: {
        ...board.visits[0],
        id: 'visit-quick-next',
        job_id: 'job-quick-next',
        starts_at: '2026-07-21T08:00:00Z',
        ends_at: '2026-07-21T12:00:00Z',
      },
      project_number_id: 'project-quick-next',
      project_reference: '60011-MD',
      was_project_created: true,
    };
    mockQuickAdd.mockImplementation(async () => {
      nextWeekBoard.jobs.push(quickAddResult.job);
      nextWeekBoard.visits.push(quickAddResult.visit);
      return quickAddResult;
    });

    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();

    fireEvent.change(screen.getByLabelText('Title *'), {
      target: { value: 'Next-week emergency' },
    });
    fireEvent.change(screen.getByLabelText('Date *'), {
      target: { value: '2026-07-21' },
    });
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));

    await waitFor(() => expect(mockQuickAdd).toHaveBeenCalled());
    expect(await screen.findByText(/60011-MD · Visit/i)).toBeInTheDocument();
    expect(screen.getByText(/20 Jul – 26 Jul 2026/i)).toBeInTheDocument();
    expect(mockFetchBoard).toHaveBeenCalledWith('2026-07-20');
    expect(await screen.findByText(/Unable to .*week/i)).toBeInTheDocument();
    expect(screen.queryByText(/Loading the remaining schedule/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Retry' }))
      .not.toBeInTheDocument());
    expect(screen.getAllByText('Next-week emergency').length).toBeGreaterThan(0);
    resolveStaleNextWeek();
    await waitFor(() =>
      expect(screen.getAllByText('Next-week emergency').length).toBeGreaterThan(0)
    );
  });

  it('FOLLOWUP-COLD-006 lets the original cold fetch settle after a definitive mutation failure', async () => {
    const nextWeekBoard: SchedulingBoardPayload = {
      ...board,
      week: { start: '2026-07-20', end: '2026-07-26' },
      jobs: [],
      visits: [],
      assignments: [],
    };
    let resolveNextWeek!: () => void;
    const nextWeekGate = new Promise<void>((resolve) => {
      resolveNextWeek = resolve;
    });
    mockFetchBoard.mockImplementation(async (weekStart?: string) => {
      if (weekStart === '2026-07-20') {
        await nextWeekGate;
        return nextWeekBoard;
      }
      return board;
    });
    mockQuickAdd.mockRejectedValueOnce(new Error('Validation failed'));

    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title *'), {
      target: { value: 'Invalid next-week job' },
    });
    fireEvent.change(screen.getByLabelText('Date *'), {
      target: { value: '2026-07-21' },
    });
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));

    await waitFor(() => expect(mockQuickAdd).toHaveBeenCalled());
    expect(screen.getByText(/Loading the remaining schedule/i)).toBeInTheDocument();
    resolveNextWeek();
    await waitFor(() =>
      expect(screen.queryByText(/Loading the remaining schedule/i)).not.toBeInTheDocument()
    );
    expect(screen.getByText('No jobs scheduled for this week')).toBeInTheDocument();
  });

  it('rolls back the Creating project card after a definite quick-add configuration error', async () => {
    mockQuickAdd.mockImplementation(async () => {
      expect(screen.getByText('Creating project…')).toBeInTheDocument();
      throw new SchedulingApiError(
        'This manager series is not configured for five-digit project numbers. Update the quote number range and try again.',
        400,
        { error: 'This manager series is not configured for five-digit project numbers. Update the quote number range and try again.' }
      );
    });

    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('schedule-quick-add-button'));
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Title *'), {
      target: { value: 'Emergency works' },
    });
    fireEvent.click(screen.getAllByRole('combobox')[0]);
    fireEvent.click(await screen.findByRole('option', { name: 'Manager One' }));
    fireEvent.click(screen.getAllByRole('combobox')[1]);
    fireEvent.click(await screen.findByRole('option', { name: 'Example Customer' }));
    fireEvent.click(screen.getByRole('button', { name: 'Quick add' }));

    await waitFor(() => expect(mockQuickAdd).toHaveBeenCalled());
    expect(await screen.findByRole('dialog', { name: 'Quick add job' })).toBeInTheDocument();
    expect(screen.queryByText('Creating project…')).not.toBeInTheDocument();
  });

  it('keeps an employee available for a non-overlapping same-day visit', async () => {
    const afternoonVisit = {
      ...board.visits[0],
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: '2026-07-14T13:00:00Z',
      ends_at: '2026-07-14T17:00:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, afternoonVisit],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(
      screen.getAllByRole('button', { name: 'Select visit 2 for JOB-101' })[0]
    );
    expect(screen.getByTestId('schedule-resource-employee-employee-1')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Available (2)' })).toBeInTheDocument();
  });

  it('defaults to the job-primary board and keeps Jobs as the row axis', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-primary-tabs')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Primary Jobs' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTestId('schedule-board-row-job-job-1')).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-board-row-employee-employee-1')).not.toBeInTheDocument();
    expect(screen.queryByTestId('schedule-job-footer-desktop-job-1')).not.toBeInTheDocument();
    expect(screen.getAllByTestId('schedule-job-actions-job-1').length).toBeGreaterThan(0);
  });

  it('groups the board by scheduling buckets with no Unassigned row', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Primary Teams' }), { button: 0, ctrlKey: false });
    expect(await screen.findByText('Weekly team board')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-board-row-team-1')).toBeInTheDocument();
    expect(screen.getByTestId('schedule-board-row-team-8')).toBeInTheDocument();
    expect(screen.queryByTestId('schedule-board-row-unassigned')).not.toBeInTheDocument();
    expect(localStorage.getItem(getSchedulingPrimaryStorageKey('manager-1'))).toBe('team');
    expect(mockCreateAssignment).not.toHaveBeenCalled();
  });

  it('keeps empty-day resource drops as visit assignments after switching primary', async () => {
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Primary Teams' }), {
      button: 0,
      ctrlKey: false,
    });
    expect(await screen.findByText('Weekly team board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
            },
          },
          target: { data: { workDate: '2026-07-15' } },
        },
      });
    });

    expect(mockToastInfo).toHaveBeenCalledWith('Drop onto a timed visit.');
    expect(mockCreateAssignment).not.toHaveBeenCalled();
  });

  it('restores the stored primary grouping preference', async () => {
    localStorage.setItem(
      getSchedulingPrimaryStorageKey('manager-1'),
      SCHEDULING_BOARD_PRIMARIES.team
    );
    renderBoard();

    expect(await screen.findByText('Weekly team board')).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: 'Primary Teams' })).toHaveAttribute(
      'aria-selected',
      'true'
    );
    expect(screen.getByTestId('schedule-board-row-team-1')).toBeInTheDocument();
  });

  it('UI-001/002 keeps a second employee assignment visible while the first persist is held', async () => {
    const employeeThree = {
      id: 'employee-3',
      full_name: 'Cara Lee',
      employee_id: 'E003',
      team_id: 'team-1',
      team_name: 'Arborists',
      kind: 'employee' as const,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        employees: [...board.resources.employees, employeeThree],
      },
    });
    const first = deferredAssignment();
    const second = deferredAssignment();
    mockCreateAssignment
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { container } = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Cara Lee: select resource or drag to a timed visit',
    }));

    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2));
    expect(container.querySelectorAll('[data-testid^="schedule-assignment-chip-"]')).toHaveLength(6);
    expect(screen.getAllByText('Bob Jones').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Cara Lee').length).toBeGreaterThan(0);
    first.resolve({ assignments: [], employee_capacity: [] });
    second.resolve({ assignments: [], employee_capacity: [] });
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2));
  });

  it('UI-003 serializes the same employee across two non-overlapping visits and keeps both chips', async () => {
    const afternoonVisit = {
      ...board.visits[0],
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: '2026-07-14T13:00:00Z',
      ends_at: '2026-07-14T17:00:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, afternoonVisit],
    });
    const first = deferredAssignment();
    const second = deferredAssignment();
    mockCreateAssignment
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce(() => second.promise);
    const { container } = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 2 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockCreateAssignment).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll('[data-testid^="schedule-assignment-chip-"]')).toHaveLength(6);

    first.resolve({ assignments: [], employee_capacity: [] });
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2));
    expect(container.querySelectorAll('[data-testid^="schedule-assignment-chip-"]')).toHaveLength(6);
    second.resolve({ assignments: [], employee_capacity: [] });
  });

  it('UI-004 keeps the board usable after a genuine overlapping 409', async () => {
    const overlappingVisit = {
      ...board.visits[0],
      id: 'visit-overlap',
      sequence_number: 2,
      title: 'Overlapping visit',
      starts_at: '2026-07-14T09:00:00Z',
      ends_at: '2026-07-14T11:00:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, overlappingVisit],
    });
    mockCreateAssignment.mockImplementation(async (input: { visit_id?: string }) => {
      if (input.visit_id === 'visit-overlap') {
        throw new SchedulingApiError(
          'This assignment has scheduling conflicts.',
          409,
          {
            conflicts_by_date: {
              '2026-07-14': [{
                code: 'employee_overlap',
                severity: 'warning',
                message: 'Employee is already assigned to an overlapping visit.',
              }],
            },
          }
        );
      }
      return {
        assignments: [{
          id: 'assignment-new',
          job_id: 'job-1',
          work_date: '2026-07-14',
          visit_id: 'visit-1',
          profile_id: 'employee-2',
          resource_type: 'employee',
        }],
        employee_capacity: [],
      };
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(1));

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 2 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));

    expect(
      await screen.findByRole('alertdialog', { name: 'Review scheduling conflict' })
    ).toHaveTextContent('Employee is already assigned to an overlapping visit.');
    fireEvent.click(screen.getByRole('button', { name: 'Keep current schedule' }));
    expect(screen.queryByRole('alertdialog', { name: 'Review scheduling conflict' }))
      .not.toBeInTheDocument();
    expect(screen.getByText('Weekly job board')).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0])
      .toBeInTheDocument();
  });

  it('UI-005 does not duplicate an exact repeated assign gesture', async () => {
    mockWideViewport(true);
    const held = deferredAssignment();
    mockCreateAssignment.mockImplementation(() => held.promise);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();
    const drop = {
      canceled: false,
      operation: {
        source: {
          data: {
            resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
          },
        },
        target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
      },
    };
    act(() => {
      dndState.onDragEnd?.(drop);
      dndState.onDragEnd?.(drop);
    });
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(1));
    held.resolve({ assignments: [], employee_capacity: [] });
  });

  it('UI-006 persists different resources concurrently', async () => {
    mockWideViewport(true);
    const employeeHold = deferredAssignment();
    const plantHold = deferredAssignment();
    mockCreateAssignment
      .mockImplementationOnce(() => employeeHold.promise)
      .mockImplementationOnce(() => plantHold.promise);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'employee', id: 'employee-2', label: 'Bob Jones' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: {
            data: {
              resource: { type: 'plant', id: 'plant-1', label: 'P001 — Loader' },
            },
          },
          target: { data: { jobId: 'job-1', visitId: 'visit-1', workDate: '2026-07-14' } },
        },
      });
    });

    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2));
    expect(mockCreateAssignment).toHaveBeenCalledWith(expect.objectContaining({
      resource_type: 'employee',
      resource_id: 'employee-2',
    }));
    expect(mockCreateAssignment).toHaveBeenCalledWith(expect.objectContaining({
      resource_type: 'plant',
      resource_id: 'plant-1',
    }));
    employeeHold.resolve({ assignments: [], employee_capacity: [] });
    plantHold.resolve({ assignments: [], employee_capacity: [] });
  });

  it('UI-007 coalesces an unsent move A→B→C onto visit C', async () => {
    mockWideViewport(true);
    const afternoonVisit = {
      ...board.visits[0],
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: '2026-07-14T13:00:00Z',
      ends_at: '2026-07-14T15:00:00Z',
    };
    const eveningVisit = {
      ...board.visits[0],
      id: 'visit-3',
      sequence_number: 3,
      title: 'Evening visit',
      starts_at: '2026-07-14T15:30:00Z',
      ends_at: '2026-07-14T17:30:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, afternoonVisit, eveningVisit],
    });
    const held = deferredAssignment();
    mockMoveAssignment.mockImplementation(() => held.promise);
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { assignment: board.assignments[0] } },
          target: { data: { jobId: 'job-1', visitId: 'visit-2', workDate: '2026-07-14' } },
        },
      });
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { assignment: board.assignments[0] } },
          target: { data: { jobId: 'job-1', visitId: 'visit-3', workDate: '2026-07-14' } },
        },
      });
    });

    await waitFor(() => expect(mockMoveAssignment).toHaveBeenCalledTimes(1));
    expect(mockMoveAssignment).toHaveBeenCalledWith(
      board.assignments[0],
      'visit-3',
      false,
      expect.any(String)
    );
    const eveningLayouts = screen.getAllByTestId('schedule-assignment-layout-visit-3');
    expect(
      eveningLayouts.some((layout) =>
        Boolean(layout.querySelector('[data-testid="schedule-assignment-chip-assignment-1"]'))
      )
    ).toBe(true);
    const afternoonLayouts = screen.getAllByTestId('schedule-assignment-layout-visit-2');
    expect(
      afternoonLayouts.some((layout) =>
        Boolean(layout.querySelector('[data-testid="schedule-assignment-chip-assignment-1"]'))
      )
    ).toBe(false);
    held.resolve({ assignment: { id: 'assignment-1' } } as never);
  });

  it('UI-007b queues a later move with a new request_id while the first persist is held', async () => {
    mockWideViewport(true);
    const afternoonVisit = {
      ...board.visits[0],
      id: 'visit-2',
      sequence_number: 2,
      title: 'Afternoon visit',
      starts_at: '2026-07-14T13:00:00Z',
      ends_at: '2026-07-14T15:00:00Z',
    };
    const eveningVisit = {
      ...board.visits[0],
      id: 'visit-3',
      sequence_number: 3,
      title: 'Evening visit',
      starts_at: '2026-07-14T15:30:00Z',
      ends_at: '2026-07-14T17:30:00Z',
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [...board.visits, afternoonVisit, eveningVisit],
    });
    const first = deferredAssignment();
    mockMoveAssignment
      .mockImplementationOnce(() => first.promise)
      .mockResolvedValueOnce({ assignment: { id: 'assignment-1' } });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { assignment: board.assignments[0] } },
          target: { data: { jobId: 'job-1', visitId: 'visit-2', workDate: '2026-07-14' } },
        },
      });
    });
    await waitFor(() => expect(mockMoveAssignment).toHaveBeenCalledTimes(1));
    const firstRequestId = mockMoveAssignment.mock.calls[0][3];

    act(() => {
      dndState.onDragEnd?.({
        canceled: false,
        operation: {
          source: { data: { assignment: { ...board.assignments[0], visit_id: 'visit-2' } } },
          target: { data: { jobId: 'job-1', visitId: 'visit-3', workDate: '2026-07-14' } },
        },
      });
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockMoveAssignment).toHaveBeenCalledTimes(1);
    first.resolve({ assignment: { id: 'assignment-1' } } as never);
    await waitFor(() => expect(mockMoveAssignment).toHaveBeenCalledTimes(2));
    expect(mockMoveAssignment.mock.calls[1][1]).toBe('visit-3');
    expect(mockMoveAssignment.mock.calls[1][3]).not.toBe(firstRequestId);
  });

  it('UI-008 keeps a pending assignment when a stale board refetch returns', async () => {
    const held = deferredAssignment();
    mockCreateAssignment.mockImplementation(() => held.promise);
    const { queryClient, container } = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(1));
    expect(container.querySelectorAll('[data-testid*="optimistic:"]').length).toBeGreaterThan(0);

    mockFetchBoard.mockResolvedValue(board);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: ['scheduling-board'] });
    });
    expect(container.querySelectorAll('[data-testid*="optimistic:"]').length).toBeGreaterThan(0);
    expect(mockCreateAssignment).toHaveBeenCalledTimes(1);
    held.resolve({ assignments: [], employee_capacity: [] });
  });

  it('UI-009 removes only the failed 4xx assignment and keeps the held success', async () => {
    const employeeThree = {
      id: 'employee-3',
      full_name: 'Cara Lee',
      employee_id: 'E003',
      team_id: 'team-1',
      team_name: 'Arborists',
      kind: 'employee' as const,
    };
    mockFetchBoard.mockResolvedValue({
      ...board,
      resources: {
        ...board.resources,
        employees: [...board.resources.employees, employeeThree],
      },
    });
    const held = deferredAssignment();
    mockCreateAssignment
      .mockImplementationOnce(() => held.promise)
      .mockRejectedValueOnce(new SchedulingApiError('Assignment is not valid.', 400, {}));
    const { container } = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));
    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Cara Lee: select resource or drag to a timed visit',
    }));

    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2));
    await waitFor(() => {
      expect(container.querySelectorAll('[data-testid^="schedule-assignment-chip-optimistic:"]'))
        .toHaveLength(2);
    });
    expect(screen.queryAllByRole('button', { name: 'Remove Cara Lee' })).toHaveLength(0);
    expect(screen.getAllByRole('button', { name: 'Remove Bob Jones' }).length).toBeGreaterThan(0);
  });

  it('UI-010 retries an ambiguous TypeError with the same request_id', async () => {
    mockCreateAssignment
      .mockRejectedValueOnce(new TypeError('network lost'))
      .mockResolvedValueOnce({ assignments: [], employee_capacity: [] });
    const { container } = renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 1 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));

    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(1));
    expect(container.querySelectorAll('[data-testid*="optimistic:"]').length).toBeGreaterThan(0);
    await waitFor(() => expect(mockCreateAssignment).toHaveBeenCalledTimes(2), { timeout: 2000 });
    expect(mockCreateAssignment.mock.calls[0][0].request_id).toBe(
      mockCreateAssignment.mock.calls[1][0].request_id
    );
    expect(container.querySelectorAll('[data-testid*="optimistic:"]').length).toBeGreaterThan(0);
  });

  it('UI-011 keeps the provisional-id assignment guard on the board', async () => {
    mockFetchBoard.mockResolvedValue({
      ...board,
      visits: [
        board.visits[0],
        {
          ...board.visits[0],
          id: 'optimistic:visit-op:visit',
          sequence_number: 2,
          title: 'Unsaved visit',
          starts_at: '2026-07-14T13:00:00Z',
          ends_at: '2026-07-14T17:00:00Z',
        },
      ],
    });
    renderBoard();
    expect(await screen.findByText('Weekly job board')).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Select visit 2 for JOB-101' })[0]);
    fireEvent.click(screen.getByRole('button', {
      name: 'Bob Jones: select resource or drag to a timed visit',
    }));

    expect(mockToastInfo).toHaveBeenCalledWith(
      'Wait for this new visit to finish saving before assigning resources.'
    );
    expect(mockCreateAssignment).not.toHaveBeenCalled();
  });
});

function deferredAssignment() {
  let resolve!: (value: {
    assignments: Array<Record<string, unknown>>;
    employee_capacity: never[];
  }) => void;
  const promise = new Promise<{
    assignments: Array<Record<string, unknown>>;
    employee_capacity: never[];
  }>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}
