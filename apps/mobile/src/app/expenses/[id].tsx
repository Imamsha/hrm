import { useLocalSearchParams } from 'expo-router';
import { ClaimScreen } from '@/features/expenses/claim-screen';

export default function Claim() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ClaimScreen id={id} />;
}
