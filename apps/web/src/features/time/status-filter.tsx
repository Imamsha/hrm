import { Select } from '@hrm/ui-web';

/** Status filter of the leave and work-from-home request tables. */
export function StatusFilter({
  value,
  onChange,
}: {
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <Select
      aria-label="Filter by status"
      className="h-7 w-36"
      value={value}
      onChange={(e) => {
        onChange(e.target.value);
      }}
      options={[
        { value: '', label: 'All statuses' },
        { value: 'PENDING', label: 'Pending' },
        { value: 'APPROVED', label: 'Approved' },
        { value: 'REJECTED', label: 'Rejected' },
        { value: 'CANCELLED', label: 'Cancelled' },
      ]}
    />
  );
}
