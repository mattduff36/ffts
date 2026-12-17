'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

type Connection = { saveData?: boolean; effectiveType?: string };

export function canPreload(connection?: Connection) {
  return !connection?.saveData && !['slow-2g', '2g', '3g'].includes(connection?.effectiveType || '');
}

// Only warm a visible navigation choice after deliberate intent. No data API
// requests here. In particular a Workbooks read may reconcile visit state.
export function useModulePreload(pathname: string, enabled: boolean) {
  const router = useRouter();
  useEffect(() => {
    if (!enabled) return;
    const warmed = new Map<string, number>();
    let pending: number | undefined;
    const cancel = () => window.clearTimeout(pending);
    const intent = (event: Event) => {
      const link = event.target instanceof Element
        ? event.target.closest<HTMLAnchorElement>('a[data-module-link]') : null;
      if (!link || link.origin !== location.origin || link.pathname === pathname) return;
      if (event instanceof MouseEvent && event.relatedTarget instanceof Node && link.contains(event.relatedTarget)) return;
      cancel();
      const href = link.pathname + link.search;
      pending = window.setTimeout(() => {
        if (!link.isConnected || document.hidden || !navigator.onLine ||
            !canPreload((navigator as Navigator & { connection?: Connection }).connection)) return;
        if ((warmed.get(href) || 0) > Date.now()) return;
        warmed.set(href, Date.now() + 30_000);
        if (pathname === '/scheduling' && ['/quotes', '/customers', '/workbooks'].includes(link.pathname)) {
          void import('@/components/scheduling-panels/SchedulingNavPanel').catch(() => warmed.delete(href));
        } else {
          router.prefetch(href);
        }
      }, 120);
    };
    const leave = (event: MouseEvent) => {
      const link = event.target instanceof Element && event.target.closest('a[data-module-link]');
      if (link && (!(event.relatedTarget instanceof Node) || !link.contains(event.relatedTarget))) cancel();
    };
    document.addEventListener('mouseover', intent);
    document.addEventListener('focusin', intent);
    document.addEventListener('mouseout', leave);
    document.addEventListener('focusout', cancel);
    return () => {
      cancel();
      document.removeEventListener('mouseover', intent);
      document.removeEventListener('focusin', intent);
      document.removeEventListener('mouseout', leave);
      document.removeEventListener('focusout', cancel);
    };
  }, [pathname, enabled, router]);
}
