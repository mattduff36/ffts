'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkbookRun } from '@/lib/workbooks/model';
import { draftMatchesRun, type WorkbookDraftCursor, type WorkbookDraftValue, type WorkbookPrivateDraft } from '@/lib/workbooks/run-draft';
import { command, WorkbookRequestError } from './Library';

export function useWorkbookPrivateDraft({
  run, value, dirty, enabled, blocked, cursor,
}: {
  run: WorkbookRun; value: WorkbookDraftValue; dirty: boolean; enabled: boolean;
  blocked: boolean; cursor: () => WorkbookDraftCursor;
}) {
  const [ready, setReady] = useState(!enabled);
  const [phase, setPhase] = useState<'loading' | 'pending' | 'saving' | 'saved' | 'discarded' | 'error'>(enabled ? 'loading' : 'saved');
  const [error, setError] = useState('');
  const [recovery, setRecovery] = useState<WorkbookPrivateDraft | null>(null);
  const [conflict, setConflict] = useState(false);
  const version = useRef(0);
  const saved = useRef('');
  const discarded = useRef('');
  const savedCursor = useRef('');
  const mounted = useRef(true);
  const flight = useRef<Promise<void> | null>(null);
  const paused = useRef(false);
  const base = useRef(run);
  if (!dirty && !blocked) base.current = run;
  const live = useRef({ run, value, dirty, blocked, cursor, conflict });
  live.current = { run, value, dirty, blocked, cursor, conflict };
  const load = useCallback(async () => {
    if (!enabled) return;
    setError('');
    setPhase('loading');
    try {
      const result: { draft: WorkbookPrivateDraft | null } = await command('/api/workbooks/drafts?id=' + encodeURIComponent(run.id));
      if (!mounted.current) return;
      version.current = result.draft?.version ?? 0;
      setRecovery(result.draft && (result.draft.value || live.current.conflict) ? result.draft : null);
      setReady(true);
      setPhase('saved');
    } catch (failure) {
      if (!mounted.current) return;
      setError(failure instanceof Error ? failure.message : 'Could not open your private draft.');
      setPhase('error');
    }
  }, [enabled, run.id]);
  useEffect(() => {
    mounted.current = true;
    void load();
    return () => { mounted.current = false; };
  }, [load]);
  async function save() {
    if (!enabled) throw new Error('This workbook is read-only.');
    if (!ready || recovery) throw new Error('Review your saved draft before leaving.');
    if (live.current.blocked || paused.current) throw new Error('Wait for the current save or media preparation to finish.');
    while (flight.current) await flight.current;
    if (live.current.blocked || paused.current) throw new Error('Wait for the current save or media preparation to finish.');
    if (conflict) throw new Error('Review the latest workbook and retained edits before saving.');
    const work = async () => {
      do {
        const current = live.current;
        const fingerprint = JSON.stringify(current.value);
        if (saved.current === fingerprint) break;
        setPhase('saving');
        setError('');
        const result: { draft: WorkbookPrivateDraft } = await command('/api/workbooks/drafts', {
          action: 'save', id: current.run.id, version: version.current,
          revision: base.current.revision, stage: base.current.stage,
          templateVersion: base.current.template.version, value: current.value, cursor: current.cursor(),
        });
        version.current = result.draft.version;
        saved.current = fingerprint;
        savedCursor.current = JSON.stringify(result.draft.cursor);
      } while (mounted.current && !paused.current && JSON.stringify(live.current.value) !== saved.current);
      if (mounted.current) setPhase('saved');
    };
    const pending = work();
    flight.current = pending;
    try { await pending; }
    catch (failure) {
      if (mounted.current) {
        setPhase('error');
        setError(failure instanceof Error ? failure.message : 'Private draft could not be saved. Your edits are still here.');
        if (failure instanceof WorkbookRequestError && failure.status === 409) setConflict(true);
      }
      throw failure;
    } finally { if (flight.current === pending) flight.current = null; }
  }
  async function discard() {
    paused.current = true;
    try {
    if (flight.current) {
      try { await flight.current; } catch { /* A failed write must settle before the versioned discard. */ }
    }
    const result: { draft: WorkbookPrivateDraft } = await command('/api/workbooks/drafts', {
      action: 'discard', id: run.id, version: version.current,
    });
    version.current = result.draft.version;
    saved.current = '';
    discarded.current = JSON.stringify(live.current.value);
    setRecovery(null);
    setConflict(false);
    setError('');
    setPhase('discarded');
    } finally { paused.current = false; }
  }
  const saveRef = useRef(save);
  saveRef.current = save;
  const fingerprint = JSON.stringify(value);
  useEffect(() => {
    if (!enabled || !ready || !dirty || blocked || recovery || conflict || phase === 'error' || phase === 'saving' ||
        saved.current === fingerprint || (phase === 'discarded' && discarded.current === fingerprint)) return;
    setPhase('pending');
    const timeout = window.setTimeout(() => { void saveRef.current().catch(() => undefined); }, 1500);
    return () => clearTimeout(timeout);
  }, [enabled, ready, dirty, blocked, recovery, conflict, fingerprint, phase]);
  // Cursor-only updates also persist, without writing official workbook revisions.
  async function savePosition() {
    if (!enabled || !ready || recovery || conflict || phase === 'error' || phase === 'discarded' || !live.current.dirty ||
        live.current.blocked || paused.current) return;
    if (flight.current) {
      try { await flight.current; } catch { return; }
    }
    if (savedCursor.current === JSON.stringify(live.current.cursor())) return;
    saved.current = '';
    await saveRef.current();
  }
  return {
    ready, phase, error, recovery, conflict, load, save, discard, savePosition,
    acceptRecovery: () => {
      setRecovery(null);
      setConflict(false);
      setError('');
      base.current = live.current.run;
      saved.current = '';
      setPhase('pending');
    },
    recoveryMatches: recovery ? draftMatchesRun(recovery, run) &&
      (Boolean(recovery.value) || (base.current.revision === run.revision && base.current.stage === run.stage &&
        base.current.template.version === run.template.version)) : true,
    version: () => version.current,
    beginCommit: async () => { paused.current = true; if (flight.current) await flight.current; },
    endCommit: () => { paused.current = false; },
    committed: () => {
      if (version.current) version.current++;
      saved.current = '';
      setRecovery(null);
      setConflict(false);
      setPhase('saved');
    },
  };
}
