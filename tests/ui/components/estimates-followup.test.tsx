/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { EstimatePanel } from '@/components/enquiries/EstimatePanel';
import { blankEstimate } from '@/lib/enquiry-settings';

afterEach(cleanup);

describe('Internal estimate', () => {
  it('preserves invalid input for correction and separates pounds, minutes and equipment', () => {
    const save = vi.fn();
    render(<EstimatePanel value={null} save={save} />);
    const cost = screen.getByLabelText(/Total estimated cost/);
    const submit = screen.getByRole('button', { name: 'Save estimate' });
    fireEvent.change(cost, { target: { value: '275.501' } });
    fireEvent.click(submit);
    expect(save).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toContain('two decimal places');
    expect((cost as HTMLInputElement).value).toBe('275.501');
    fireEvent.change(cost, { target: { value: '275.50' } });
    fireEvent.change(screen.getByLabelText('Crew size'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText(/On site/), { target: { value: '90' } });
    fireEvent.change(screen.getByLabelText(/Travel/), { target: { value: '25' } });
    fireEvent.change(screen.getByLabelText(/Extra billable plant/), { target: { value: 'MEWP' } });
    fireEvent.click(submit);
    expect(save).toHaveBeenCalledWith({ action: 'estimate', value: {
      amount: 27550, crew: 2, site: 90, travel: 25, plant: 'MEWP',
    } });
  });

  it('shows a read-only summary after handover, including a zero cost', () => {
    render(<EstimatePanel value={{ ...blankEstimate, amount: 0 }} />);
    expect(screen.getByText(/£0.00/)).toBeTruthy();
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
