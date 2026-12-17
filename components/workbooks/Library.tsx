'use client';
import { PanelLoader } from '@/components/ui/panel-loader';
import { useState, useEffect, useCallback, useRef } from 'react';
import Designer from './Designer';
import type { WorkbookTemplate } from '@/lib/workbooks/template';
import type { DesignerCursor } from '@/lib/workbooks/designer-draft';
export async function command(path: string, body?: unknown) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const result = await r.json();
  if (!r.ok) throw new WorkbookRequestError(result.error || 'Request failed.', r.status, result.issues);
  return result;
}
export class WorkbookRequestError extends Error {
  constructor(message: string, readonly status: number, readonly issues?: import('@/lib/workbooks/validation').ValidationIssue[]) {
    super(message);
  }
}
export function Library() {
  const [serverDraft, setServerDraft] = useState<WorkbookTemplate | null>(null);
  const [owner, setOwner] = useState('');
  const [templates, setTemplates] = useState<WorkbookTemplate[] | null>(null);
  const [error, setError] = useState('');
  const draftVersion = useRef(0);
  const [draftCursor, setDraftCursor] = useState<DesignerCursor | null>(null);
  const apply = useCallback(
    (result: { draft: WorkbookTemplate | null; draftVersion: number; draftCursor: DesignerCursor | null; userId: string; templates: WorkbookTemplate[] }) => {
      setServerDraft(result.draft);
      draftVersion.current = result.draftVersion;
      setDraftCursor(result.draftCursor);
      setOwner(result.userId);
      setTemplates(result.templates);
    },
    []
  );
  useEffect(() => {
    let active = true;
    command('/api/workbooks/templates')
      .then((result) => {
        if (active) apply(result);
      })
      .catch((e) => {
        if (active) setError(e.message);
      });
    return () => {
      active = false;
    };
  }, [apply]);
  if (!templates)
    return error ? <p role="alert">{error}</p> : <PanelLoader message="Loading the template library..." />;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <Designer
        templates={templates}
        initialDraft={serverDraft}
        initialCursor={draftCursor}
        draftOwnerId={owner}
        onSaveDraft={async (draft, cursor) => {
          const result = await command('/api/workbooks/templates', { draft, cursor, draftVersion: draftVersion.current });
          draftVersion.current = result.draftVersion;
          setServerDraft(draft);
        }}
        onReloadDraft={async () => {
          const result = await command('/api/workbooks/templates');
          apply(result);
          return { draft: result.draft, cursor: result.draftCursor };
        }}
        onDiscardDraft={async () => {
          const result = await command('/api/workbooks/templates', { discardDraft: true, draftVersion: draftVersion.current });
          draftVersion.current = result.draftVersion;
          setServerDraft(null);
        }}
        onPublish={async (template) => {
          const result = await command('/api/workbooks/templates', { template, draftVersion: draftVersion.current });
          draftVersion.current = result.draftVersion;
          setServerDraft((current) => current?.id === template.id ? null : current);
          setTemplates((current) => [...(current ?? []).filter((item) => item.id !== template.id), template]);
          try { apply(await command('/api/workbooks/templates')); }
          catch { setError('The version was published, but the library could not refresh. Reload the library; do not publish it again.'); }
        }}
        onRetire={async (id) => {
          const result = await command('/api/workbooks/templates', {
            retire: id,
            version: templates.find((t) => t.id === id)?.version,
            draftVersion: draftVersion.current,
          });
          draftVersion.current = result.draftVersion;
          setTemplates((current) => current?.filter((item) => item.id !== id) ?? null);
          try { apply(await command('/api/workbooks/templates')); }
          catch { setError('The workbook was retired, but the library could not refresh. Reload the library.'); }
        }}
      />
    </>
  );
}
