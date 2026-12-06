import 'server-only';
import { NextResponse } from 'next/server';
import {
  getDevelopmentTargetAvailabilityReason,
  requireDevelopmentTarget,
} from '@/lib/utils/development-target';
import { requireSchedulingAccess } from '@/lib/server/scheduling-auth';

export class PilotError extends Error {
  constructor(
    message: string,
    readonly status = 400
  ) {
    super(message);
  }
}
export async function pilotActor() {
  if (getDevelopmentTargetAvailabilityReason(process.env) || process.env.VERCEL)
    throw new PilotError('Not found', 404);
  const access = await requireSchedulingAccess();
  if (!access.allowed || !access.userId)
    throw new PilotError(access.error || 'Sign in required', access.status);
  return {
    id: access.userId,
    manager: Boolean(access.isManagerOrAdmin),
    admin: access.roleClass === 'admin',
  };
}
export type Actor = Awaited<ReturnType<typeof pilotActor>>;
export function managerOnly(actor: Actor) {
  if (!actor.manager) throw new PilotError('Workbook manager access required.', 403);
}
export function pilotFailure(error: unknown) {
  if (error instanceof PilotError)
    return NextResponse.json({ error: error.message }, { status: error.status });
  console.error(
    'Private Workbooks request failed',
    error instanceof Error ? error.name : 'Unknown'
  );
  return NextResponse.json(
    { error: 'The operation could not be completed. Refresh and try again.' },
    { status: 500 }
  );
}
export function localMutation(request: Request) {
  const origin = request.headers.get('origin');
  if (!origin) return;
  const target = new URL(requireDevelopmentTarget(process.env).appOrigin);
  const allowed = new Set([
    target.origin,
    'http://localhost:' + target.port,
    'http://127.0.0.1:' + target.port,
    'http://[::1]:' + target.port,
  ]);
  if (!allowed.has(origin)) throw new PilotError('Origin mismatch.', 403);
}
