/** ₹ amounts with Indian digit grouping, from decimal strings (never through floats). */
export function inr(amount: string | null | undefined): string {
  if (amount === null || amount === undefined || amount === '') return '—';
  const negative = amount.startsWith('-');
  const [whole = '0', fraction = '00'] = amount.replace('-', '').split('.');
  const grouped = whole.replace(/(\d)(?=(\d\d)+\d$)/g, '$1,');
  return `${negative ? '−' : ''}₹${grouped}.${fraction.padEnd(2, '0').slice(0, 2)}`;
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const monthName = (year: number, month: number) =>
  `${MONTHS[month - 1] ?? ''} ${String(year)}`;

/** A time of day in the organization's zone ("—" when there is none). */
export const time = (iso: string | null, timeZone?: string) =>
  iso
    ? new Date(iso).toLocaleTimeString(undefined, {
        hour: '2-digit',
        minute: '2-digit',
        ...(timeZone ? { timeZone } : {}),
      })
    : '—';
