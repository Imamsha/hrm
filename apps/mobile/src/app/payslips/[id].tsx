import { useLocalSearchParams } from 'expo-router';
import { PayslipScreen } from '@/features/pay/payslip-screen';

export default function Payslip() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <PayslipScreen id={id} />;
}
