import { WorkbookRequestError } from '@/components/workbooks/Library';
import type { Change } from '@/lib/enquiries';
import { useAuth } from '@/lib/hooks/useAuth';

export function useEnquiryScope() {
  const { user, isAdmin, isManager, effectiveRole, isViewingAs } = useAuth();
  return [user?.id, isAdmin, isManager, effectiveRole?.name, effectiveRole?.team_id, isViewingAs].join(':');
}

export type Save = (input: Change, file?: File) => Promise<void>;
export const isConflict = (error: unknown) => error instanceof WorkbookRequestError && error.status === 409;

async function result<T>(response: Response): Promise<T> {
  const data = await response.json();
  if (!response.ok) throw new WorkbookRequestError(data.error || 'Unable to load enquiry.', response.status, data.issues);
  return data;
}
export async function read<T>(params: string) {
  return result<T>(await fetch(`/api/enquiries?${params}`, { cache: 'no-store' }));
}
export async function write(data: string, file?: File) {
  const form = new FormData();
  form.set('data', data);
  if (file) form.set('file', file);
  const response = await fetch('/api/enquiries', {
    method: 'POST', headers: file ? undefined : { 'Content-Type': 'application/json' }, body: file ? form : data,
  }).catch(() => {
    throw new Error('Save not confirmed. Check your connection and retry without changing the details.');
  });
  return result<{ id: string }>(response);
}
