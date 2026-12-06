import { DashboardLayoutClient } from '@/components/layout/DashboardLayoutClient';

import {workbooksAvailable} from '@/lib/workbooks/availability';
import {WorkbookAvailability} from '@/components/workbooks/WorkbookAvailability';

export default function DashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return <WorkbookAvailability enabled={workbooksAvailable(process.env)}><DashboardLayoutClient>{children}</DashboardLayoutClient></WorkbookAvailability>;
}

