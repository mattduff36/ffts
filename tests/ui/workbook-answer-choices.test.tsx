/** @vitest-environment happy-dom */
import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AnswerChoices } from '@/components/workbooks/AnswerChoices';
import { FieldInput } from '@/components/workbooks/FieldInputs';
import { VisitWorksheet } from '@/components/workbooks/VisitWorksheet';
import Designer from '@/components/workbooks/Designer';
import { joeTemplate } from '@/lib/workbooks/template';
import type { WorkbookRun } from '@/lib/workbooks/model';

function Editor({ initial = '', disabled = false, outcomes }: { initial?: string; disabled?: boolean; outcomes?: { pass: string; fail: string } }) {
  const [value, setValue] = useState<unknown>(initial);
  return <fieldset disabled={disabled}><FieldInput field={{ id: 'risk', label: 'Working near water?', type: 'yesno' }}
    value={value} onChange={setValue} outcomes={outcomes} /><output data-testid="answer">{String(value)}</output></fieldset>;
}
const group = (name: string) => within(screen.getByRole('radiogroup', { name }));
const choose = (question: string, answer: string) => fireEvent.click(group(question).getByRole('radio', { name: answer }));

describe('Workbook answer tiles', () => {
  it('starts unanswered, stores exact values, reverses and explicitly clears without submitting', () => {
    const submit = vi.fn((event) => event.preventDefault());
    render(<form onSubmit={submit}><Editor /></form>);
    expect(group('Working near water?').getAllByRole('radio').every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    choose('Working near water?', 'Yes');
    expect(screen.getByTestId('answer')).toHaveTextContent('Yes');
    choose('Working near water?', 'No');
    expect(screen.getByTestId('answer')).toHaveTextContent('No');
    fireEvent.click(screen.getByRole('button', { name: 'Clear answer: Working near water?' }));
    expect(screen.getByTestId('answer')).toBeEmptyDOMElement();
    expect(group('Working near water?').getByRole('radio', { name: 'Yes' })).toHaveFocus();
    expect(submit).not.toHaveBeenCalled();
  });
  it('keeps hazard Yes/No neutral and only colours explicitly defined outcomes', () => {
    const { unmount } = render(<Editor initial="Yes" />);
    expect(group('Working near water?').getByRole('radio', { name: 'Yes' }).nextElementSibling).toHaveAttribute('data-outcome', 'neutral');
    unmount();
    render(<Editor outcomes={{ pass: 'Yes', fail: 'No' }} />);
    choose('Working near water?', 'No');
    const fail = group('Working near water?').getByRole('radio', { name: 'No' });
    expect(fail).toBeChecked();
    expect(fail.nextElementSibling).toHaveClass('border-red-500');
    choose('Working near water?', 'Yes');
    expect(group('Working near water?').getByRole('radio', { name: 'Yes' }).nextElementSibling).toHaveClass('border-green-500');
    expect(fail.nextElementSibling).not.toHaveClass('border-red-500');
  });
  it('inherits read-only fieldsets and preserves the selected answer', () => {
    render(<Editor initial="No" disabled />);
    for (const radio of group('Working near water?').getAllByRole('radio')) expect(radio).toBeDisabled();
    expect(group('Working near water?').getByRole('radio', { name: 'No' })).toBeChecked();
    expect(screen.getByRole('button', { name: 'Clear answer: Working near water?' })).toBeDisabled();
  });
  it('retains historical answers and leaves longer pickers usable', () => {
    const change = vi.fn();
    const { rerender } = render(<AnswerChoices label="Previous answer" value="Retired option" options={['Current A', 'Current B']} onChange={change} />);
    expect(screen.getByText('Saved answer: Retired option')).toBeVisible();
    expect(change).not.toHaveBeenCalled();
    rerender(<AnswerChoices label="Previous answer" value="Retired option" options={['A', 'B', 'C', 'D', 'E', 'F']} onChange={change} />);
    expect(screen.getByRole('combobox', { name: 'Previous answer' })).toHaveValue('Retired option');
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'F' } });
    expect(change).toHaveBeenCalledWith('F');
  });
  it('does not default a single allowed result or lose distinct stored values', () => {
    const change = vi.fn();
    render(<AnswerChoices label="Decision" value="" options={[{ value: 'stop', label: 'Unable to proceed' }]} onChange={change} />);
    expect(group('Decision').getByRole('radio')).not.toBeChecked();
    choose('Decision', 'Unable to proceed');
    expect(change).toHaveBeenCalledWith('stop');
  });
  it('keeps Not in use neutral for an equipment check', () => {
    render(<FieldInput field={{ id: 'kit', label: 'Equipment', type: 'choice', options: ['Yes', 'No', 'Not in use'] }}
      value="Not in use" outcomes={{ pass: 'Yes', fail: 'No' }} onChange={vi.fn()} />);
    const unused = group('Equipment').getByRole('radio', { name: 'Not in use' });
    expect(unused).toBeChecked();
    expect(unused.nextElementSibling).toHaveAttribute('data-outcome', 'neutral');
  });
  it('matches Designer preview including conditional questions without publishing', () => {
    const publish = vi.fn();
    render(<Designer templates={[{ ...joeTemplate, sections: [{ id: 'site', title: 'Site', fields: [
      { id: 'water', label: 'Working near water?', type: 'yesno' },
      { id: 'plan', label: 'Water arrangements', type: 'text', condition: { fieldId: 'water', equals: 'Yes' } },
    ] }] }]} onPublish={publish} />);
    fireEvent.click(screen.getByRole('button', { name: 'Preview' }));
    expect(screen.queryByLabelText('Water arrangements')).toBeNull();
    choose('Working near water?', 'Yes');
    expect(screen.getByLabelText('Water arrangements')).toBeVisible();
    choose('Working near water?', 'No');
    expect(screen.queryByLabelText('Water arrangements')).toBeNull();
    expect(publish).not.toHaveBeenCalled();
  });
  it('keeps failed-check tracking and signature invalidation when reversing an assessment answer', () => {
    const changes = vi.fn();
    function Assessment() {
      const [run, setRun] = useState<WorkbookRun>({ id: 'run', title: 'Synthetic', site: 'Site', customer: 'Customer', customerId: 'c', siteId: 's', contact: '', address: '', stage: 'assessment', template: joeTemplate,
        answers: { _assessment: [{ checkPPE: 'Yes', acknowledged: true, signature: 'previous signature' }] }, assignedTo: 'lead', visitDate: '2026-12-09', visitId: 'visit', outcome: '', quoteId: '', quoteRef: '', revision: 1, createdAt: '', updatedAt: '' });
      return <VisitWorksheet run={run} disabled={false} canSetJobResult onChange={(patch) => { changes(patch); setRun({ ...run, ...patch }); }} />;
    }
    render(<Assessment />);
    choose('PPE – checked and fit for use? (required)', 'No');
    choose('PPE – checked and fit for use? (required)', 'Yes');
    const latest = changes.mock.lastCall![0] as Pick<WorkbookRun, 'answers' | 'outcome'>;
    expect(latest.answers._assessment[0].checkPPE).toBe('Yes');
    expect(latest.answers._assessment[0].signature).toBeUndefined();
    expect(latest.answers._assessment[0].acknowledged).toBeUndefined();
    expect(latest.answers._safetyFailed).toEqual([{ fieldId: 'checkPPE', afterFailure: 0 }]);
  });
});
