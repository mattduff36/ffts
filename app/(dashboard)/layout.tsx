import { DashboardLayoutClient } from '@/components/layout/DashboardLayoutClient';

import {getDevelopmentTargetAvailabilityReason} from '@/lib/utils/development-target';
import {WorkbookAvailability} from '@/components/workbooks/WorkbookAvailability';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <WorkbookAvailability enabled={!process.env.VERCEL && !getDevelopmentTargetAvailabilityReason(process.env)}><DashboardLayoutClient>{children}</DashboardLayoutClient></WorkbookAvailability>;
}

