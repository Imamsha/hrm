import type { ExpenseClaimItem, ExpenseClaimStatusValue } from '@hrm/shared-types';
import { useQuery } from '@tanstack/react-query';
import * as ImagePicker from 'expo-image-picker';
import { api } from '@/lib/api';

export const CLAIMS = ['expenses', 'claims'] as const;

export function useMyClaims() {
  return useQuery({
    queryKey: CLAIMS,
    queryFn: () => api.get<ExpenseClaimItem[]>('/me/expense-claims'),
  });
}

export const CLAIM_STATUS: Record<ExpenseClaimStatusValue, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'Waiting for your manager',
  MANAGER_APPROVED: 'Waiting for finance',
  FINANCE_APPROVED: 'Approved, to be paid',
  REIMBURSED: 'Paid',
  REJECTED: 'Rejected',
  CANCELLED: 'Cancelled',
};

/** Takes a receipt photo (or picks one) and uploads it to the claim item. */
export async function attachReceipt(
  claimId: string,
  itemId: string,
  from: 'camera' | 'library',
): Promise<boolean> {
  const permission =
    from === 'camera'
      ? await ImagePicker.requestCameraPermissionsAsync()
      : await ImagePicker.requestMediaLibraryPermissionsAsync();
  if (!permission.granted)
    throw new Error(
      from === 'camera'
        ? 'Allow camera access to photograph the receipt.'
        : 'Allow photo access to choose the receipt.',
    );
  const options: ImagePicker.ImagePickerOptions = { mediaTypes: ['images'], quality: 0.7 };
  const picked =
    from === 'camera'
      ? await ImagePicker.launchCameraAsync(options)
      : await ImagePicker.launchImageLibraryAsync(options);
  const asset = picked.canceled ? undefined : picked.assets[0];
  if (!asset) return false;
  const form = new FormData();
  // React Native's FormData takes a file descriptor object instead of a Blob.
  form.append('file', {
    uri: asset.uri,
    name: asset.fileName ?? 'receipt.jpg',
    type: asset.mimeType ?? 'image/jpeg',
  } as unknown as Blob);
  await api.post(`/expense-claims/${claimId}/items/${itemId}/receipt`, form);
  return true;
}
