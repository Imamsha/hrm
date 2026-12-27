const LOCAL = /^(https?:\/\/)(localhost|127\.0\.0\.1)(?=[:/]|$)/;

/**
 * On a phone, `localhost` is the phone itself. In development the Expo dev server already knows an
 * address of this computer that the phone can reach (`hostUri`, e.g. `192.168.1.4:8081`), so a
 * local API address is moved to that host. Any other configured address is used as it is.
 */
export function resolveApiUrl(configured: string, hostUri: string | null | undefined): string {
  const host = hostUri?.split('/')[0]?.replace(/:\d+$/, '');
  if (!host || !LOCAL.test(configured)) return configured;
  // A tunnel only forwards the Expo dev server, not the API.
  if (host.endsWith('.exp.direct')) return configured;
  return configured.replace(LOCAL, `$1${host}`);
}
