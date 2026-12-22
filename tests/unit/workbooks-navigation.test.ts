import { describe, expect, it } from 'vitest';
import { getEnabledFormsForNavigation } from '@/lib/config/forms';
import { getFilteredEmployeeNav, getFilteredNavByPermissions, managerNavItems } from '@/lib/config/navigation';
import type { ModuleName } from '@/types/roles';

describe('Workbooks dashboard navigation', () => {
  const allowed = new Set<ModuleName>(['scheduling']);
  const containsWorkbooks = (links: { href: string }[]) => links.some(link => link.href === '/workbooks');

  it('places Enquiries and Workbooks together after Job Scheduling for management', () => {
    const links = getFilteredNavByPermissions(managerNavItems, allowed, false, true).map(link => link.href);
    const start = links.indexOf('/scheduling');
    expect(links.slice(start, start + 3)).toEqual(['/scheduling', '/enquiries', '/workbooks']);
    expect(containsWorkbooks(getFilteredEmployeeNav(allowed, true, false, false, true))).toBe(false);
  });

  it('offers a single crew quick action when Scheduling and Workbooks are available', () => {
    const quick = getEnabledFormsForNavigation(getFilteredEmployeeNav(allowed, false, false, false, true));
    expect(quick.filter(tile => tile.href === '/workbooks')).toHaveLength(1);
    expect(containsWorkbooks(getFilteredEmployeeNav(new Set(), false, false, false, true))).toBe(false);
    expect(containsWorkbooks(getFilteredEmployeeNav(allowed, false, false, false, false))).toBe(false);
    expect(containsWorkbooks(getFilteredNavByPermissions(managerNavItems, allowed, true, false))).toBe(false);
    expect(containsWorkbooks(getFilteredNavByPermissions(managerNavItems, new Set(), false, true))).toBe(false);
  });
});
