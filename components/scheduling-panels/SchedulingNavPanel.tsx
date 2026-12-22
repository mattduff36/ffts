'use client';

import { PanelLoader } from '@/components/ui/panel-loader';

import * as Dialog from '@radix-ui/react-dialog';
import dynamic from 'next/dynamic';
import { useContext, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { fetchSchedulingContext } from '@/lib/client/scheduling';
import { PilotAvailable } from '@/components/workbooks/PilotLink';
import { requestWorkbookNavigation } from '@/components/workbooks/useWorkbookLeaveGuard';
import { Button } from '@/components/ui/button';
import { schedulingControlStyles } from '@/app/(dashboard)/scheduling/components/scheduling-control-styles';

const Workspace = dynamic(() => import('@/components/workbooks/Workspace').then(m=>m.Workspace),{loading:()=> <PanelLoader message="Opening workbooks…" />});

function WorkbooksPanel(){
  const enabled = useContext(PilotAvailable);
  const access = useQuery({ queryKey:['scheduling-context'],queryFn:fetchSchedulingContext, enabled });
  if(!enabled || access.isError)return <p role="alert">Workbooks are unavailable.</p>;
  if(!access.data)return <PanelLoader message="Checking access…" />;
  return <Workspace manager={access.data.is_manager_or_admin} userId={access.data.user_id} context={{}}/>;
}

export function VisitWorkbooksButton(){
  const enabled=useContext(PilotAvailable);
  const [open,setOpen]=useState(false);
  const trigger=useRef<HTMLButtonElement>(null);
  if(!enabled)return null;
  return <><Button ref={trigger} variant="outline" className={schedulingControlStyles.outline+' min-h-11 md:hidden'} onClick={()=>setOpen(true)}>Visit workbooks</Button>
    {open&&<SchedulingNavPanel module="workbooks" onClose={()=>setOpen(false)} returnFocus={()=>trigger.current?.focus({preventScroll:true})}/>}</>;
}
import { ExternalLink, X } from 'lucide-react';
import type { SchedulingPanelModule } from '@/lib/client/scheduling-panel-events';
import { PanelAccess } from './PanelAccess';

const Enquiries = dynamic(() => import('@/components/enquiries/Enquiries'), { loading: () => <PanelLoader message="Loading enquiries…" /> });
const QuotesPanel = dynamic(() => import('./QuotesPanel').then(module => module.QuotesPanel), { loading: () => <PanelLoader message="Loading quotes…" /> });
const CustomersPanel = dynamic(() => import('./CustomersPanel').then(module => module.CustomersPanel), { loading: () => <PanelLoader message="Loading customers…" /> });

export function SchedulingNavPanel({ module, onClose, returnFocus, title: heading, children }: {
  module?: SchedulingPanelModule | 'workbooks' | 'enquiries';
  title?: string;
  children?: React.ReactNode;
  onClose: () => void;
  returnFocus: () => void;
}) {
  const queryClient=useQueryClient();
  const title = heading ?? (module === 'enquiries' ? 'Enquiries' : module === 'workbooks' ? 'Workbooks' : module === 'quotes' ? 'Quotes' : 'Customers');
  return <Dialog.Root open onOpenChange={open => { if (!open) {
    if (module==='workbooks') requestWorkbookNavigation(()=>{onClose();void queryClient.invalidateQueries({queryKey:['scheduling-workbook-status']})});
    else if (module==='enquiries') requestWorkbookNavigation(onClose);
    else onClose();
  } }}>
    <Dialog.Portal>
      <Dialog.Overlay className="fixed inset-0 z-[100] bg-black/40" />
      <Dialog.Content
        data-testid="scheduling-nav-panel"
        className="fixed inset-y-0 left-0 z-[100] flex w-full flex-col overflow-hidden border-r border-slate-700 bg-slate-900 text-slate-100 shadow-2xl transition-none motion-safe:animate-in motion-safe:slide-in-from-left-4 motion-safe:[animation-duration:150ms] md:top-[68px] md:left-16 md:w-[min(60rem,calc(100vw-4rem))]"
        onCloseAutoFocus={event => { event.preventDefault(); returnFocus(); }}
      >
        <header className="flex shrink-0 items-center gap-3 border-b border-slate-700 p-4">
          <div className="min-w-0 flex-1">
            <Dialog.Title className="text-xl font-semibold text-white">{title}</Dialog.Title>
            <Dialog.Description className="text-sm text-slate-400">Work here without leaving your schedule.</Dialog.Description>
          </div>
          {module && <a href={`/${module}`} target="_blank" rel="noopener noreferrer" className="flex items-center gap-1 text-sm text-slate-300 hover:text-white" aria-label={`Open full ${module} page in a new tab`}>
            <ExternalLink className="h-4 w-4" /><span className="hidden sm:inline">Full page</span>
          </a>}
          <Dialog.Close className="rounded p-2 hover:bg-slate-800 focus-visible:ring-2 focus-visible:ring-brand-yellow" aria-label={`Close ${title} panel`}><X className="h-5 w-5" /></Dialog.Close>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6">
          {module === 'enquiries' ? <Enquiries panel /> : module === 'workbooks' ? <WorkbooksPanel/> : module ? <PanelAccess module={module}>
            {module === 'quotes' ? <QuotesPanel /> : <CustomersPanel />}
          </PanelAccess> : children}
        </div>
      </Dialog.Content>
    </Dialog.Portal>
  </Dialog.Root>;
}
