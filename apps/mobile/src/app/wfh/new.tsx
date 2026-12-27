import { useLocalSearchParams } from 'expo-router';
import { LeaveRequestScreen } from '@/features/leave/leave-request-screen';

export default function NewWfh() {
  const { edit } = useLocalSearchParams<{ edit?: string }>();
  return <LeaveRequestScreen kind="wfh" editId={edit} />;
}
