import { ApiClientError } from '@hrm/api-client';
import type { ExpenseCategoryItem, ExpenseClaimItem } from '@hrm/shared-types';
import { expenseClaimSchema } from '@hrm/validation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { useState } from 'react';
import { Button, Card, Text } from '@/components/primitives';
import { Banner, Choice, DateField, Screen, TextField } from '@/components/ui';
import { api, errorMessage } from '@/lib/api';
import { useOnline } from '@/lib/offline';
import { CLAIMS } from './expenses-api';

interface ItemDraft {
  categoryId: string | null;
  date: string;
  description: string;
  merchant: string;
  originalAmount: string;
}

const isoToday = () => {
  const d = new Date();
  return `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
};
const blank = (): ItemDraft => ({
  categoryId: null,
  date: isoToday(),
  description: '',
  merchant: '',
  originalAmount: '',
});

/** New claim: a title and its items; receipts are added on the claim afterwards. */
export function NewClaimScreen() {
  const router = useRouter();
  const online = useOnline();
  const queryClient = useQueryClient();
  const categories = useQuery({
    queryKey: ['expenses', 'categories'],
    queryFn: () => api.get<ExpenseCategoryItem[]>('/expenses/categories'),
  });
  const [title, setTitle] = useState('');
  const [items, setItems] = useState<ItemDraft[]>([blank()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  const setItem = (i: number, patch: Partial<ItemDraft>) => {
    setItems(items.map((it, n) => (n === i ? { ...it, ...patch } : it)));
  };

  const save = async () => {
    const parsed = expenseClaimSchema.safeParse({
      title,
      items: items.map((it) => ({
        categoryId: it.categoryId ?? '',
        date: it.date,
        description: it.description,
        merchant: it.merchant,
        originalAmount: it.originalAmount.trim(),
      })),
    });
    if (!parsed.success) {
      const next: Record<string, string> = {};
      for (const issue of parsed.error.issues) next[issue.path.join('.')] ??= issue.message;
      setErrors(next);
      return;
    }
    setBusy(true);
    setErrors({});
    try {
      const claim = await api.post<ExpenseClaimItem>('/me/expense-claims', parsed.data);
      await queryClient.invalidateQueries({ queryKey: CLAIMS });
      router.replace({ pathname: '/expenses/[id]', params: { id: claim.id } });
    } catch (e) {
      const path = e instanceof ApiClientError ? e.details[0]?.path : undefined;
      setErrors({ [path ?? 'form']: errorMessage(e) });
    } finally {
      setBusy(false);
    }
  };

  const options = (categories.data ?? [])
    .filter((c) => c.status === 'ACTIVE')
    .map((c) => ({ value: c.id, label: c.name }));

  return (
    <Screen title="New claim">
      {!online ? <Banner tone="warning">You are offline. Connect to create a claim.</Banner> : null}
      <TextField
        label="Title"
        value={title}
        onChangeText={setTitle}
        maxLength={200}
        error={errors.title}
      />
      {items.map((it, i) => (
        <Card key={i}>
          <Text variant="heading">Item {String(i + 1)}</Text>
          <Choice
            label="Category"
            value={it.categoryId}
            options={options}
            onChange={(v) => {
              setItem(i, { categoryId: v });
            }}
            error={errors[`items.${String(i)}.categoryId`]}
          />
          <DateField
            label="Date"
            value={it.date}
            onChange={(v) => {
              setItem(i, { date: v });
            }}
            error={errors[`items.${String(i)}.date`]}
          />
          <TextField
            label="Amount (₹)"
            value={it.originalAmount}
            keyboardType="decimal-pad"
            onChangeText={(v) => {
              setItem(i, { originalAmount: v });
            }}
            error={errors[`items.${String(i)}.originalAmount`]}
          />
          <TextField
            label="Description"
            value={it.description}
            maxLength={300}
            onChangeText={(v) => {
              setItem(i, { description: v });
            }}
            error={errors[`items.${String(i)}.description`]}
          />
          <TextField
            label="Merchant (optional)"
            value={it.merchant}
            maxLength={200}
            onChangeText={(v) => {
              setItem(i, { merchant: v });
            }}
          />
          {items.length > 1 ? (
            <Button
              label="Remove item"
              variant="outline"
              onPress={() => {
                setItems(items.filter((_, n) => n !== i));
              }}
            />
          ) : null}
        </Card>
      ))}
      <Button
        label="Add another item"
        variant="outline"
        onPress={() => {
          setItems([...items, blank()]);
        }}
      />
      {errors.form || errors.items ? (
        <Banner tone="destructive">{errors.form ?? errors.items ?? ''}</Banner>
      ) : null}
      <Button label="Save draft" loading={busy} disabled={!online} onPress={() => void save()} />
      <Text variant="caption" muted>
        After saving, add a receipt photo to each item and submit the claim.
      </Text>
    </Screen>
  );
}
