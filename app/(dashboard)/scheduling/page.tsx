'use client';

import {PilotLink} from '@/components/workbooks/PilotLink';
import Link from 'next/link';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, CalendarDays, RefreshCw } from 'lucide-react';
import { AppPageHeader, AppPageShell } from '@/components/layout/AppPageShell';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { PageLoader } from '@/components/ui/page-loader';
import { NuqsClientAdapter } from '@/components/providers/NuqsClientAdapter';
import { fetchSchedulingContext, SchedulingApiError } from '@/lib/client/scheduling';
import { usePermissionCheck } from '@/lib/hooks/usePermissionCheck';
import { cn } from '@/lib/utils/cn';
import { SchedulingManagerBoard } from './components/SchedulingManagerBoard';
import { schedulingControlStyles } from './components/scheduling-control-styles';

function SchedulingManagerViewport({
  userId,
}: {
  userId: string;
}) {
  return (
    <div
      className="flex h-full min-h-0 flex-1 flex-col overflow-auto"
      data-testid="scheduling-viewport"
      data-fit-mode="responsive"
    >
      <SchedulingManagerBoard userId={userId} />
    </div>
  );
}

export default function SchedulingPage() {
  const {
    hasPermission,
    loading: permissionLoading,
    serviceUnavailable: permissionServiceUnavailable,
  } = usePermissionCheck('scheduling', false);
  const contextQuery = useQuery({
    queryKey: ['scheduling-context'],
    queryFn: fetchSchedulingContext,
    enabled: !permissionLoading && hasPermission,
  });

  if (permissionLoading || contextQuery.isLoading) {
    return <PageLoader message="Loading scheduling..." />;
  }
  if (!hasPermission) {
    return (
      <AppPageShell width="full">
        <AppPageHeader
          title="Job Scheduling"
          description="Plan work across the week and allocate employees and plant."
          icon={<CalendarDays className="h-5 w-5" />}
        />
        <Card className="border-amber-500/30">
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <AlertTriangle className="h-10 w-10 text-amber-400" />
            <div>
              <h2 className="text-lg font-semibold text-foreground">
                {permissionServiceUnavailable
                  ? 'Scheduling permissions are temporarily unavailable'
                  : 'Scheduling is not enabled for your account'}
              </h2>
              <p className="mt-1 max-w-lg text-sm text-muted-foreground">
                {permissionServiceUnavailable
                  ? 'Reload the page to try the permission check again.'
                  : 'Ask an administrator to review your team and individual scheduling permissions.'}
              </p>
            </div>
            {permissionServiceUnavailable ? (
              <Button variant="outline" className={schedulingControlStyles.outline} onClick={() => window.location.reload()}>
                <RefreshCw className="mr-2 h-4 w-4" />
                Reload
              </Button>
            ) : (
              <Button asChild variant="outline" className={schedulingControlStyles.outline}>
                <Link href="/dashboard">Return to dashboard</Link>
              </Button>
            )}
          </CardContent>
        </Card>
      <PilotLink>Visit workbooks</PilotLink>
    </AppPageShell>
    );
  }
  const accessRevoked = contextQuery.error instanceof SchedulingApiError
    && [401, 403, 428].includes(contextQuery.error.status);
  if (contextQuery.isError && (!contextQuery.data || accessRevoked)) {
    return (
      <AppPageShell width="full">
        <AppPageHeader
          title="Job Scheduling"
          description="Plan work across the week and allocate employees and plant."
          icon={<CalendarDays className="h-5 w-5" />}
        />
        <Card className="border-amber-500/30">
          <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
            <AlertTriangle className="h-10 w-10 text-amber-400" />
            <div>
              <h2 className="text-lg font-semibold text-foreground">Scheduling access could not be checked</h2>
              <p className="mt-1 text-sm text-muted-foreground">
                {contextQuery.error instanceof Error
                  ? contextQuery.error.message
                  : 'The scheduling service is temporarily unavailable.'}
              </p>
            </div>
            <Button
              variant="outline"
              className={schedulingControlStyles.outline}
              onClick={() => void contextQuery.refetch()}
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Try again
            </Button>
          </CardContent>
        </Card>
      </AppPageShell>
    );
  }

  const isManagerBoard = Boolean(contextQuery.data?.is_manager_or_admin);

  return (
    <AppPageShell
      width="full"
      className={cn(
        isManagerBoard
          && 'flex h-[calc(100dvh-var(--top-nav-h,68px)-4rem)] min-h-0 flex-col overflow-hidden space-y-0'
      )}
      data-testid="scheduling-page-shell"
    >
      {contextQuery.isError && <div role="alert" className="flex shrink-0 items-center justify-between gap-3 rounded border border-amber-500/40 p-3 text-sm text-amber-200">
        Scheduling access could not be refreshed. Your current schedule is retained.
        <Button variant="ghost" onClick={() => void contextQuery.refetch()}>Retry access check</Button>
      </div>}
      {isManagerBoard ? (
        <div className="flex h-full min-h-0 flex-1 flex-col">
          <NuqsClientAdapter>
            <div className="flex h-full min-h-0 flex-1 flex-col">
              <SchedulingManagerViewport userId={contextQuery.data!.user_id} />
            </div>
          </NuqsClientAdapter>
        </div>
      ) : (
        <>
          <AppPageHeader
            title="Job Scheduling"
            description="Plan work across the week and allocate employees and plant with clear availability warnings."
            icon={<CalendarDays className="h-5 w-5" />}
            className="shrink-0"
          />
          <Card className="border-border">
            <CardContent className="flex flex-col items-center gap-4 py-12 text-center">
              {contextQuery.data?.role_class === 'manager' || contextQuery.data?.role_class === 'admin' ? (
                <AlertTriangle className="h-10 w-10 text-amber-400" />
              ) : (
                <CalendarDays className="h-10 w-10 text-scheduling" />
              )}
              <div>
                <h2 className="text-lg font-semibold text-foreground">
                  {contextQuery.data?.role_class === 'manager' || contextQuery.data?.role_class === 'admin'
                    ? 'Management access is not enabled'
                    : 'Your schedule is ready'}
                </h2>
                {contextQuery.data?.role_class === 'manager' || contextQuery.data?.role_class === 'admin' ? (
                  <p className="mt-1 max-w-lg text-sm text-muted-foreground">
                    The management board requires Level 4 scheduling access. Ask an administrator to review your team or individual scheduling permission.
                  </p>
                ) : (
                  <p className="mt-1 text-sm text-muted-foreground">
                    The management board is restricted to users with manager-level scheduling access.
                  </p>
                )}
              </div>
              <Button asChild className={schedulingControlStyles.primary}>
                <Link href="/scheduling/my">View my schedule</Link>
              </Button>
            </CardContent>
          </Card>
        </>
      )}
      <PilotLink>Visit workbooks</PilotLink>
    </AppPageShell>
  );
}
