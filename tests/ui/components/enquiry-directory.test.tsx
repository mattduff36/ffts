/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { DirectoryPicker } from '@/components/enquiries/DirectoryPicker';

afterEach(cleanup);
const records = [
  { id: '1', name: 'Oak Farm', contact: 'Ann' },
  { id: '2', name: 'Oak Lodge', contact: 'Ben' },
  { id: '3', name: 'North Field' },
];
function setup(choices = records) {
  const create = vi.fn();
  function Example() {
    const [id, select] = useState('');
    return <>
      <DirectoryPicker label="Customer" choices={choices} id={id} select={select} create={create} />
      <output>{id}</output>
    </>;
  }
  render(<Example />);
  const input = screen.getByRole('combobox') as HTMLInputElement;
  const type = (value: string) => fireEvent.change(input, { target: { value, selectionStart: value.length } });
  const key = (key: string) => fireEvent.keyDown(input, { key });
  return { input, type, key, create, selected: () => document.querySelector('output')?.textContent };
}

describe('Enquiry directory', () => {
  it('suggests a suffix without committing a partial name, then accepts a keyboard selection', () => {
    const { input, type, key, selected } = setup();
    type('Oak');
    expect(input.value).toBe('Oak Farm');
    expect(input.selectionStart).toBe(3);
    expect(screen.getAllByRole('option')).toHaveLength(2);
    expect(selected()).toBe('');
    key('ArrowDown');
    key('Enter');
    expect(selected()).toBe('2');
    expect(input.value).toBe('Oak Lodge');
    expect(input.checkValidity()).toBe(true);
  });
  it('invalidates the previous ID on edit and rejects unmatched text', () => {
    const { input, type, key, selected, create } = setup();
    type('Farm');
    key('Enter');
    expect(selected()).toBe('1');
    type('aaazzz');
    expect(selected()).toBe('');
    expect(input.checkValidity()).toBe(false);
    expect(screen.getByText(/No matching customer/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Add Customer' }));
    expect(create).toHaveBeenCalledOnce();
  });
  it('keeps duplicate names distinct and supports clearing', () => {
    const { input, type, selected } = setup([records[0], { ...records[1], name: 'Oak Farm' }]);
    type('Oak Farm');
    fireEvent.blur(input);
    expect(selected()).toBe('');
    fireEvent.focus(input);
    fireEvent.click(screen.getByText('Ben'));
    expect(selected()).toBe('2');
    fireEvent.click(screen.getByLabelText('Clear customer'));
    expect(input.value).toBe('');
    expect(selected()).toBe('');
  });
  it('cancels a suggestion with Escape and accepts a unique search with Tab', () => {
    const { input, type, key, selected } = setup();
    type('Nor');
    key('Escape');
    expect(input.value).toBe('Nor');
    expect(selected()).toBe('');
    type('Field');
    key('Tab');
    expect(selected()).toBe('3');
  });
});
