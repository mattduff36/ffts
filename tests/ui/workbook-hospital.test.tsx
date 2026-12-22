/** @vitest-environment happy-dom */
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { FieldInput } from '@/components/workbooks/FieldInputs';
function Editor({ initial = '', options = [] }: { initial?: string; options?: string[] }) {
  const [value, setValue] = useState<unknown>(initial);
  return <><FieldInput field={{ id: 'dailyHospital', label: 'Nearest A&E today', type: 'text', required: true }}
    value={value} onChange={setValue} hospitalOptions={options} /><output data-testid="answer">{String(value)}</output></>;
}
describe('Workbook A&E selection', () => {
  it('offers Other with required free text and stores the actual answer', () => {
    render(<Editor options={['Synthetic A&E option']} />);
    fireEvent.change(screen.getByRole('combobox', { name: 'Nearest A&E today (required)' }), { target: { value: 'Other' } });
    expect(screen.getByRole('textbox', { name: 'Other A&E (required)' })).toHaveValue('');
    expect(screen.getByTestId('answer')).toHaveTextContent('Other');
    fireEvent.change(screen.getByRole('textbox', { name: 'Other A&E (required)' }), { target: { value: 'User supplied location' } });
    expect(screen.getByTestId('answer')).toHaveTextContent('User supplied location');
    fireEvent.change(screen.getByRole('combobox', { name: 'Nearest A&E today (required)' }), { target: { value: 'Synthetic A&E option' } });
    expect(screen.queryByRole('textbox', { name: 'Other A&E (required)' })).toBeNull();
    expect(screen.getByTestId('answer')).toHaveTextContent('Synthetic A&E option');
  });
  it('preserves legacy and removed-list answers without replacing them', () => {
    const { rerender } = render(<Editor initial="Legacy location" options={['Synthetic A&E option']} />);
    expect(screen.getByRole('textbox', { name: 'Other A&E (required)' })).toHaveValue('Legacy location');
    rerender(<Editor initial="Legacy location" options={[]} />);
    expect(screen.getByRole('textbox', { name: 'Nearest A&E today (required)' })).toHaveValue('Legacy location');
  });
  it('works as editable free text with no configured hospitals', () => {
    render(<Editor />);
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.change(screen.getByRole('textbox', { name: 'Nearest A&E today (required)' }), { target: { value: 'User supplied A&E' } });
    expect(screen.getByTestId('answer')).toHaveTextContent('User supplied A&E');
  });
});
