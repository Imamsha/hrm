import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';
import { useAuth } from '@/features/auth/auth-store';
import { apiBaseUrl, refreshAccessToken } from './api';

const safeName = (name: string) => name.replace(/[^\w.-]+/g, '_').slice(0, 120) || 'file';

async function download(path: string, target: File): Promise<File> {
  const token = useAuth.getState().accessToken;
  return File.downloadFileAsync(`${apiBaseUrl}${path}`, target, {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
  });
}

/**
 * Downloads a protected file (payslip PDF, document) with the access token into the app's cache,
 * opens the system share sheet and deletes the copy afterwards (ADR-023: files are not kept).
 */
export async function openProtectedFile(
  path: string,
  fileName: string,
  mimeType = 'application/pdf',
): Promise<void> {
  const dir = new Directory(Paths.cache, 'hrm-files');
  if (!dir.exists) dir.create();
  const target = new File(dir, safeName(fileName));
  if (target.exists) target.delete();
  let file: File;
  try {
    file = await download(path, target);
  } catch {
    // The access token may have expired: refresh once and retry.
    if (!(await refreshAccessToken())) throw new Error('Sign in again to open this file.');
    if (target.exists) target.delete();
    file = await download(path, target);
  }
  try {
    if (!(await Sharing.isAvailableAsync()))
      throw new Error('Opening files is not available on this device.');
    await Sharing.shareAsync(file.uri, { mimeType, dialogTitle: fileName });
  } finally {
    if (file.exists) file.delete();
  }
}
