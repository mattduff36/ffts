'use client';

import {PilotLink} from '@/components/workbooks/PilotLink';
import { Suspense } from 'react';
import { CalendarCheck } from 'lucide-react';
import { AppPageHeader, AppPageShell } from '@/components/layout/AppPageShell';
import { PageLoader } from '@/components/ui/page-loader';
import { useAuth } from '@/lib/hooks/useAuth';
import { usePermissionCheck } from '@/lib/hooks/usePermissionCheck';
import { SchedulingEmployeeView } from '../components/SchedulingEmployeeView';

export default function MySchedulePage() {
  const { user, profile, loading: authLoading } = useAuth();
  const { hasPermission, loading: permissionLoading } = usePermissionCheck('scheduling');
  if (authLoading || permissionLoading) return <PageLoader message="Loading your schedule..." />;
  if (!user || !hasPermission) return null;

  return (
    <AppPageShell width="wide">
      <AppPageHeader
        title="My Schedule"
        description="Your daily jobs, crew and the details you need on site."
        descriptionClassName="text-[max(1rem,16px)]"
        icon={<CalendarCheck className="h-5 w-5" />}
      />
      <PilotLink>My assigned workbooks</PilotLink>
      {profile?.is_placeholder ? (
        <p role="status" className="rounded-lg border border-border bg-card p-4 text-foreground">
          This placeholder account has no personal schedule. Sign in with your employee account to see your assigned jobs.
        </p>
      ) : (
        <Suspense fallback={<PageLoader message="Loading your schedule..." />}>
          <SchedulingEmployeeView />
        </Suspense>
      )}
    </AppPageShell>
  );
}
