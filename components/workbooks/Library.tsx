'use client';
import { useState, useEffect, useCallback } from 'react';
import Designer from './Designer';
import type { WorkbookTemplate } from '@/lib/workbooks/template';
export async function command(path: string, body?: unknown) {
  const r = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    cache: 'no-store',
    ...(body !== undefined
      ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }
      : {}),
  });
  const result = await r.json();
  if (!r.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
export function Library() {
  const [serverDraft, setServerDraft] = useState<WorkbookTemplate | null>(null);
  const [owner, setOwner] = useState('');
  const [templates, setTemplates] = useState<WorkbookTemplate[] | null>(null);
  const [error, setError] = useState('');
  const apply = useCallback(
    (result: { draft: WorkbookTemplate | null; userId: string; templates: WorkbookTemplate[] }) => {
      setServerDraft(result.draft);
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
    return <p role={error ? 'alert' : 'status'}>{error || 'Loading the template library…'}</p>;
  return (
    <>
      {error && <p role="alert">{error}</p>}
      <Designer
        templates={templates}
        initialDraft={serverDraft}
        draftOwnerId={owner}
        onSaveDraft={async (draft) => {
          await command('/api/workbooks/templates', { draft });
          setServerDraft(draft);
        }}
        onDiscardDraft={async () => {
          await command('/api/workbooks/templates', { discardDraft: true });
          setServerDraft(null);
        }}
        onPublish={async (template) => {
          await command('/api/workbooks/templates', { template });
          apply(await command('/api/workbooks/templates'));
        }}
        onRetire={async (id) => {
          await command('/api/workbooks/templates', {
            retire: id,
            version: templates.find((t) => t.id === id)?.version,
          });
          apply(await command('/api/workbooks/templates'));
        }}
      />
    </>
  );
}
