'use client';
import { useEffect, useRef, useState } from 'react';
import { Button } from '@/components/ui/button';
import { AlertDialog, AlertDialogContent, AlertDialogDescription, AlertDialogFooter,
  AlertDialogHeader, AlertDialogTitle } from '@/components/ui/alert-dialog';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';
import { setWorkshopDraftDirty } from '@/lib/client/workshop-draft-activity';

const eventName = 'ffts:workbook-leave';
export function requestWorkbookNavigation(go: () => void) {
  const event = new CustomEvent(eventName, { cancelable: true, detail: go });
  if (window.dispatchEvent(event)) go();
}
type BrowserNavigateEvent = Event & {
  canIntercept: boolean;
  hashChange: boolean;
  navigationType?: string;
  destination: { url: string; key?: string };
};

export function useWorkbookLeaveGuard({
  id, dirty, save, discard,
}: { id: string; dirty: boolean; save: () => Promise<void>; discard: () => Promise<void> }) {
  const [destination, setDestination] = useState<(() => void) | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const live = useRef({ dirty, save, discard });
  live.current = { dirty, save, discard };
  const bypass = useRef(false);
  useEffect(() => {
    setWorkshopDraftDirty(id, dirty);
    return () => setWorkshopDraftDirty(id, false);
  }, [id, dirty]);
  useEffect(() => {
    const prompt = (go: () => void) => {
      setError('');
      setDestination(() => go);
    };
    const internal = (event: Event) => {
      if (!live.current.dirty || bypass.current) return;
      event.preventDefault();
      prompt((event as CustomEvent<() => void>).detail);
    };
    const unload = (event: BeforeUnloadEvent) => {
      if (!live.current.dirty || bypass.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    const click = (event: MouseEvent) => {
      if (!live.current.dirty || bypass.current || event.defaultPrevented ||
          event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(link instanceof HTMLAnchorElement) || link.download || (link.target && link.target !== '_self')) return;
      const url = new URL(link.href, location.href);
      if (url.href === location.href || (url.pathname === location.pathname && url.search === location.search && url.hash)) return;
      event.preventDefault();
      event.stopPropagation();
      prompt(() => location.assign(url.href));
    };
    // Navigation API can cancel Back/Forward before the App Router unmounts the editor.
    const navigation = (window as Window & { navigation?: EventTarget & { traverseTo?: (key: string) => unknown } }).navigation;
    const navigate = (event: Event) => {
      const next = event as BrowserNavigateEvent;
      if (!live.current.dirty || bypass.current || !next.cancelable || !next.canIntercept || next.hashChange) return;
      if (next.destination.url.startsWith('blob:') || (next.navigationType === 'replace' && next.destination.url === location.href)) return;
      next.preventDefault();
      prompt(() => {
        if (next.navigationType === 'traverse' && next.destination.key && navigation?.traverseTo)
          navigation.traverseTo(next.destination.key);
        else location.assign(next.destination.url);
      });
    };
    window.addEventListener(eventName, internal);
    window.addEventListener('beforeunload', unload);
    document.addEventListener('click', click, true);
    navigation?.addEventListener('navigate', navigate);
    return () => {
      window.removeEventListener(eventName, internal);
      window.removeEventListener('beforeunload', unload);
      document.removeEventListener('click', click, true);
      navigation?.removeEventListener('navigate', navigate);
    };
  }, []);
  async function leave(discard: boolean) {
    if (busy || !destination) return;
    setBusy(true);
    setError('');
    try {
      await (discard ? live.current.discard() : live.current.save());
      bypass.current = true;
      setWorkshopDraftDirty(id, false);
      destination();
      setDestination(null);
      window.setTimeout(() => { bypass.current = false; }, 0);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not save. Stay here and retry.');
    } finally { setBusy(false); }
  }
  return (
    <AlertDialog open={Boolean(destination)} onOpenChange={(open) => { if (!open && !busy) setDestination(null); }}>
      <AlertDialogContent className="border-slate-700 bg-slate-900 text-white">
        <AlertDialogHeader>
          <AlertDialogTitle>Leave this workbook?</AlertDialogTitle>
          <AlertDialogDescription className="text-slate-300">
            Save your private edits before leaving. This does not submit, sign or advance the workbook.
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        <AlertDialogFooter className="flex-wrap gap-2">
          <Button className={schedulingControlStyles.outline} disabled={busy} onClick={() => setDestination(null)}>Stay</Button>
          <Button className={schedulingControlStyles.danger} disabled={busy} onClick={() => void leave(true)}>Discard and leave</Button>
          <Button className={schedulingControlStyles.primary} disabled={busy} onClick={() => void leave(false)}>{busy ? 'Saving…' : 'Save and leave'}</Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
