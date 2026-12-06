import { notFound } from 'next/navigation';
import { pilotActor, PilotError } from '@/lib/server/workbooks-access';
import { Workspace } from '@/components/workbooks/Workspace';
export const dynamic = 'force-dynamic';
export default async function WorkbooksPage() {
  const actor = await pilotActor().catch((error: unknown) => {
    if (error instanceof PilotError) notFound();
    throw error;
  });
  return <Workspace manager={actor.manager} userId={actor.id} />;
}
