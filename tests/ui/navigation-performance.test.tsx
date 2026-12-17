/** @vitest-environment happy-dom */
import { cleanup, fireEvent, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { canPreload, useModulePreload } from '@/lib/hooks/useModulePreload';

const router = vi.hoisted(() => ({ prefetch: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
afterEach(() => { cleanup(); vi.useRealTimers(); document.body.replaceChildren(); });

it('skips speculative transfers for data saving and constrained mobile connections', () => {
  expect(canPreload({ saveData: true })).toBe(false);
  for (const effectiveType of ['slow-2g', '2g', '3g']) expect(canPreload({ effectiveType })).toBe(false);
  expect(canPreload({ effectiveType: '4g' })).toBe(true);
});

it('cancels fleeting hovers and warms only the intended navigation route once', () => {
  vi.useFakeTimers();
  const link = document.createElement('a');
  link.dataset.moduleLink = '';
  link.href = '/inventory';
  document.body.append(link);
  renderHook(() => useModulePreload('/dashboard', true));
  fireEvent.mouseOver(link);
  fireEvent.mouseOut(link);
  vi.advanceTimersByTime(150);
  expect(router.prefetch).not.toHaveBeenCalled();
  fireEvent.focusIn(link);
  vi.advanceTimersByTime(150);
  fireEvent.mouseOver(link);
  vi.advanceTimersByTime(150);
  expect(router.prefetch).toHaveBeenCalledExactlyOnceWith('/inventory');
});
