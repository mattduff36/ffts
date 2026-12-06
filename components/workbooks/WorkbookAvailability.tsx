'use client';
import { PilotAvailable } from './PilotLink';
export function WorkbookAvailability({
  enabled,
  children,
}: {
  enabled: boolean;
  children: React.ReactNode;
}) {
  return <PilotAvailable.Provider value={enabled}>{children}</PilotAvailable.Provider>;
}
