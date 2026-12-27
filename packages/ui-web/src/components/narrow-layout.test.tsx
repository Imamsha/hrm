import { fireEvent, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import { useTruncationTitles } from '../lib/truncation.js';
import { DataTable } from './data-table.js';
import type { DataTableColumnDef } from './data-table-features.js';

interface Row {
  id: string;
  name: string;
  dept: string;
}
const rows: Row[] = [
  { id: '1', name: 'Asha', dept: 'Sales' },
  { id: '2', name: 'Bala', dept: 'Design' },
];
const columns: DataTableColumnDef<Row>[] = [
  { accessorKey: 'name', header: 'Name' },
  { accessorKey: 'dept', header: 'Department' },
  { id: 'actions', header: '', cell: () => 'Edit', enableSorting: false },
];
const rowId = (r: Row) => r.id;

it('labels every value for the card layout except the title and unnamed columns', () => {
  render(<DataTable aria-label="People" columns={columns} data={rows} getRowId={rowId} />);
  const cells = within(screen.getByRole('row', { name: /Asha/ })).getAllByRole('cell');
  expect(cells.map((c) => c.dataset.label)).toEqual([undefined, 'Department', undefined]);
});

it('can be sorted without the column headers', async () => {
  const user = userEvent.setup();
  render(<DataTable aria-label="People" columns={columns} data={rows} getRowId={rowId} />);
  await user.selectOptions(screen.getByLabelText('Sort by'), 'Department, ascending');
  const names = screen.getAllByRole('row').map((r) => r.textContent);
  expect(names[1]).toContain('Bala');
  expect(names[2]).toContain('Asha');
});

function Cut() {
  useTruncationTitles();
  return <p className="truncate">A very long value</p>;
}

it('shows cut-off text in full on hover, and only while it is cut', () => {
  render(<Cut />);
  const el = screen.getByText('A very long value');
  const width = vi.spyOn(el, 'scrollWidth', 'get').mockReturnValue(200);
  fireEvent.mouseOver(el);
  expect(el).toHaveAttribute('title', 'A very long value');
  width.mockReturnValue(0);
  fireEvent.mouseOver(el);
  expect(el).not.toHaveAttribute('title');
});
