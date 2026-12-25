/** The kiosk shows a URL `…/attendance/qr?t=<token>`; a bare token is accepted too. */
export function kioskToken(data: string): string | null {
  const value = data.trim();
  const match = /[?&]t=([^&#]+)/.exec(value);
  const token = match?.[1] ? decodeURIComponent(match[1]) : value;
  return token.length >= 10 && token.length <= 2000 && !/\s/.test(token) ? token : null;
}
