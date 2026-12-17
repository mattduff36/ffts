'use client';
import { createClient } from '@/lib/supabase/client';
export type PhotoUploadResult = {
  versions: { version: number; author: string; created: string; url: string }[];
  thumbnail: string;
};
export async function uploadWorkbookPhoto(
  run: string,
  photo: string,
  file: Blob,
  thumbnail: string,
  baseVersion: number,
): Promise<PhotoUploadResult | null> {
  if (file.size > 25 * 1024 * 1024) throw new Error('Choose an image up to 25 MB.');
  const form = new FormData();
  form.set('run', run);
  form.set('photo', photo);
  form.set('baseVersion', String(baseVersion));
  async function post() {
    const response = await fetch('/api/workbooks/photos', { method: 'POST', body: form });
    const body = await response.json().catch(() => null);
    if (!response.ok || !body) throw new Error(body?.error || 'Photo upload failed. Please retry.');
    return body;
  }
  if (file.size > 3 * 1024 * 1024) {
    form.set('sign', 'yes');
    const signed = await post();
    if (signed.available === false) return null;
    const { error } = await createClient()
      .storage.from('workbook-photos')
      .uploadToSignedUrl(signed.path, signed.token, file, {
        contentType: file.type,
        upsert: false,
      });
    if (error) throw new Error('Image upload failed. Check your connection and retry.');
    form.delete('sign');
    form.set('incoming', signed.id);
  } else form.set('file', file, 'photo');
  form.set('thumbnail', thumbnail);
  const saved = await post();
  return saved.available === false ? null : saved;
}
