'use client';
import { createContext, useContext, useLayoutEffect, useRef, type ReactNode } from 'react';
import type { ValidationIssue } from '@/lib/workbooks/validation';

interface ValidationState {
  issues: ValidationIssue[];
  sectionId: string;
  rowId?: string;
}
export const WorkbookValidation = createContext<ValidationState>({ issues: [], sectionId: '' });
export function ValidationScope({ sectionId, rowId, children }: { sectionId: string; rowId?: string; children: ReactNode }) {
  const parent = useContext(WorkbookValidation);
  return <WorkbookValidation.Provider value={{ ...parent, sectionId, rowId }}>{children}</WorkbookValidation.Provider>;
}
export const validationTarget = (issue: Pick<ValidationIssue, 'sectionId' | 'rowId' | 'fieldId'>) =>
  'workbook-field-' + [issue.sectionId, issue.rowId ?? '', issue.fieldId ?? ''].map(encodeURIComponent).join(':');

export function FieldFeedback({ fieldId, children }: { fieldId?: string; children: ReactNode }) {
  const context = useContext(WorkbookValidation);
  const root = useRef<HTMLDivElement>(null);
  const messages = context.issues.filter((issue) =>
    issue.sectionId === context.sectionId && issue.fieldId === fieldId && issue.rowId === context.rowId);
  const id = validationTarget({ ...context, fieldId });
  const error = [...new Set(messages.map((issue) => issue.message))].join(' ');
  useLayoutEffect(() => {
    const controls = root.current?.querySelectorAll('input,select,textarea,[role="radiogroup"]') ?? [];
    controls.forEach((control) => {
      if (error) {
        control.setAttribute('aria-invalid', 'true');
        const descriptions = new Set((control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter(Boolean));
        descriptions.add(id + '-error');
        control.setAttribute('aria-describedby', [...descriptions].join(' '));
      }
    });
    return () => controls.forEach((control) => {
      if (!error) return;
      control.removeAttribute('aria-invalid');
      const descriptions = (control.getAttribute('aria-describedby') ?? '').split(/\s+/).filter((value) => value && value !== id + '-error');
      if (descriptions.length) control.setAttribute('aria-describedby', descriptions.join(' '));
      else control.removeAttribute('aria-describedby');
    });
  }, [error, id, children]);
  if (!context.sectionId || !fieldId) return <>{children}</>;
  return <div ref={root} id={id} tabIndex={-1} className="min-w-0 scroll-mt-24 space-y-2 outline-none">
    {children}
    {error && <p id={id + '-error'} className="text-sm text-red-300">{error}</p>}
  </div>;
}
