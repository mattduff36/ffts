'use client';
import { createContext, useContext } from 'react';
import Link from 'next/link';
import { BookOpen } from 'lucide-react';
import { trackSiteUsageAction } from '@/lib/analytics/site-usage';
export const PilotAvailable = createContext(false);
export function PilotLink({
  site,
  quote,
  view,
  children,
}: {
  site?: string;
  quote?: string;
  view?: string;
  children?: React.ReactNode;
}) {
  const available = useContext(PilotAvailable);
  if (!available) return null;
  const query = new URLSearchParams();
  if (view) query.set('view', view);
  if (site) query.set('site', site);
  if (quote) query.set('quote', quote);
  return (
    <Link
      onClick={() => trackSiteUsageAction('workbook_open')}
      href={'/workbooks' + (query.size ? '?' + query : '')}
      className="inline-flex min-h-10 items-center gap-2 rounded-md px-2 text-sm font-medium text-emerald-300 hover:bg-emerald-950 focus-visible:outline"
    >
      <BookOpen size={16} />
      {children || 'Workbooks'}
    </Link>
  );
}
