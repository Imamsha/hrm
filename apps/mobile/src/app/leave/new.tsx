import { useLocalSearchParams } from 'expo-router';
import { LeaveRequestScreen } from '@/features/leave/leave-request-screen';

export default function NewLeave() {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  return <LeaveRequestScreen kind="leave" editId={edit} />;
}
