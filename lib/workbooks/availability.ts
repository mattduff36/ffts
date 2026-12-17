import { getDevelopmentTargetAvailabilityReason } from '../utils/development-target';

export function workbooksAvailable(env: NodeJS.ProcessEnv) {
  if (env.VERCEL)
    return (
      env.VERCEL === '1' &&
      (env.VERCEL_ENV === 'production' ||
        (env.VERCEL_ENV === 'preview' && env.VERCEL_GIT_COMMIT_REF === 'codex/dev')) &&
      env.FFTS_DATA_ENVIRONMENT !== 'development'
    );
  return !getDevelopmentTargetAvailabilityReason(env);
}
