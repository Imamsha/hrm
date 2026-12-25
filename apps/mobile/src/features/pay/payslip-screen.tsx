import type { PayLineItem, PayslipItem } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { View } from 'react-native';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Field, QueryState, Screen } from '@/components/ui';
import { useSensitiveScreen } from '@/features/security/app-lock';
import { api, errorMessage } from '@/lib/api';
import { openProtectedFile } from '@/lib/files';
import { inr, monthName } from '@/lib/format';
import { useOnline } from '@/lib/offline';

function Lines({ title, lines, total }: { title: string; lines: PayLineItem[]; total: string }) {
  if (!lines.length) return null;
  return (
    <Card>
      <Text variant="heading">{title}</Text>
      {lines.map((l, i) => (
        <View
          key={`${l.code}-${String(i)}`}
          style={{ flexDirection: 'row', justifyContent: 'space-between', gap: 12 }}
        >
          <Text style={{ flex: 1 }}>
            {l.name}
            {l.forMonth && l.forYear ? ` (arrears ${monthName(l.forYear, l.forMonth)})` : ''}
          </Text>
          <Text>{inr(l.amount)}</Text>
        </View>
      ))}
      <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
        <Text variant="label">Total</Text>
        <Text variant="label">{inr(total)}</Text>
      </View>
    </Card>
  );
}

/** One payslip with earnings, deductions and the PDF (opened, not kept). */
export function PayslipScreen({ id }: { id: string }) {
  useSensitiveScreen();
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const slip = useQuery({
    queryKey: ['pay', 'payslip', id],
    queryFn: () => api.get<PayslipItem>(`/me/payslips/${id}`),
  });
  const p = slip.data;
  return (
    <Screen title={p ? monthName(p.year, p.month) : 'Payslip'}>
      <QueryState
        pending={slip.isPending && online}
        error={
          slip.error
            ? errorMessage(slip.error)
            : !online && !p
              ? 'Connect to see this payslip.'
              : null
        }
        errorTitle="Could not load the payslip"
        onRetry={() => void slip.refetch()}
      />
      {p ? (
        <>
          <Card>
            <Text variant="caption" muted>
              Net pay
            </Text>
            <Text variant="title">{inr(p.netPay)}</Text>
            <Field label="Company" value={p.company.legalName ?? p.company.name} />
            <Field label="Paid days" value={`${p.payableDays} of ${p.periodDays}`} />
            {Number(p.lossOfPayDays) > 0 ? (
              <Field label="Loss of pay" value={`${p.lossOfPayDays} days`} />
            ) : null}
            {p.bankAccount ? (
              <Field label="Paid to" value={`${p.bankAccount.bankName} ••${p.bankAccount.last4}`} />
            ) : null}
          </Card>
          <Lines
            title="Earnings"
            lines={p.lines.filter((l) => l.category === 'EARNING')}
            total={p.gross}
          />
          <Lines
            title="Deductions"
            lines={p.lines.filter((l) => l.category === 'DEDUCTION')}
            total={p.totalDeductions}
          />
          {error ? <Banner tone="destructive">{error}</Banner> : null}
          <Button
            label="Open PDF"
            variant="outline"
            loading={busy}
            disabled={!online}
            onPress={() => {
              setBusy(true);
              setError(null);
              void openProtectedFile(
                `/me/payslips/${id}/pdf`,
                `payslip-${String(p.year)}-${String(p.month).padStart(2, '0')}.pdf`,
              )
                .catch((e: unknown) => {
                  setError(errorMessage(e));
                })
                .finally(() => {
                  setBusy(false);
                });
            }}
          />
        </>
      ) : null}
    </Screen>
  );
}
