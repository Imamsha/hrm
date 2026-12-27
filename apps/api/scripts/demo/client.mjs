/**
 * HTTP client, dates and small helpers for the demo seed. Everything goes through the public
 * API: no direct database access.
 */
import { PDFDocument, StandardFonts } from 'pdf-lib';

export const API = (process.env.DEMO_API_URL ?? 'http://localhost:3100/api/v1').replace(/\/$/, '');
const MAILPIT = (process.env.DEMO_MAILPIT_URL ?? 'http://localhost:8025').replace(/\/$/, '');
export const TAG = (process.env.DEMO_TAG ?? '').trim().toLowerCase();
export const PASSWORD = process.env.DEMO_PASSWORD ?? 'Demo-Pass-2026';
export const DOMAIN = `meridian-demo${TAG ? `-${TAG}` : ''}.test`;
export const ORGANIZATION = `Meridian Demo Pvt Ltd${TAG ? ` ${TAG}` : ''}`;
export const email = (key) => `${key}@${DOMAIN}`;

/** Demo data is for a local development stack only. */
export function assertLocal() {
  for (const url of [API, MAILPIT])
    if (!/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?\//.test(`${url}/`))
      throw new Error(`Refusing to use ${url}: demo data is for a local development API only.`);
  if (TAG && !/^[a-z0-9]{1,20}$/.test(TAG))
    throw new Error('DEMO_TAG must be 1–20 letters or digits.');
}

// ------------------------------------------------------------------------------ dates

const DAY = 86_400_000;
/** The demo company works in India: "today" is the calendar date there. */
const TODAY = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
export const addDays = (date, n) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * DAY).toISOString().slice(0, 10);
export const day = (n) => addDays(TODAY, n);
const weekday = (date) => new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
/** The Monday of the week `n` weeks from the current one. */
export const week = (n = 0) => addDays(TODAY, 1 - weekday(TODAY) + n * 7);
/** The k-th weekday (Mon–Fri) before today; k starts at 1. */
export function workday(k) {
  let d = TODAY;
  for (let left = k; left > 0;) {
    d = addDays(d, -1);
    if (weekday(d) <= 5) left--;
  }
  return d;
}
/** A Monday at least `n` weeks ahead whose week stays inside one leave year. */
export function leaveMonday(n) {
  const d = week(n);
  return d.slice(0, 4) === addDays(d, 4).slice(0, 4) ? d : week(n + 1);
}
export const at = (date, time) => `${date}T${time}:00+05:30`;
export const inHours = (h) => new Date(Date.now() + h * 3_600_000).toISOString();

// ------------------------------------------------------------------------------ requests

const tokens = new Map();
export const setToken = (who, token) => tokens.set(who, token);

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.status = status;
  }
}

/** Signs in through the real endpoint and keeps the token for later calls. */
export async function login(who) {
  const data = await call(null, 'POST', '/auth/login', {
    email: email(who),
    password: PASSWORD,
    tokenTransport: 'body',
  });
  if (!data.accessToken) throw new Error(`${email(who)} has two-step verification turned on.`);
  tokens.set(who, data.accessToken);
  return data;
}

/** `who` is a demo account key, or null for public endpoints. `body` may be FormData. */
export async function call(who, method, path, body, relogin = true) {
  const headers = {};
  if (who) {
    if (!tokens.has(who)) await login(who);
    headers.Authorization = `Bearer ${tokens.get(who)}`;
  }
  const form = body instanceof FormData;
  if (body !== undefined && !form) headers['Content-Type'] = 'application/json';
  let res;
  for (let attempt = 0; ; attempt++) {
    res = await fetch(`${API}${path}`, {
      method,
      headers,
      body: form || body === undefined ? body : JSON.stringify(body),
    });
    // The API limits requests per minute (stricter for sign-in): wait and retry.
    if (res.status !== 429 || attempt >= 15) break;
    await res.arrayBuffer();
    process.stdout.write('(rate limited, waiting) ');
    await sleep(Math.min(Number(res.headers.get('retry-after')) || 10, 60) * 1000);
  }
  // Access tokens last 15 minutes; a slow seed can outlive one.
  if (res.status === 401 && who && relogin) {
    await res.arrayBuffer();
    await login(who);
    return call(who, method, path, body, false);
  }
  const text = await res.text();
  let json;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    json = {};
  }
  if (!res.ok) {
    const details = json.error?.details?.map((d) => `${d.path}: ${d.message}`).join('; ');
    const message = [json.error?.message ?? text.slice(0, 200), details]
      .filter(Boolean)
      .join(' — ');
    throw new ApiError(
      `${method} ${path}${who ? ` as ${who}` : ''} → ${res.status}: ${message}`,
      res.status,
    );
  }
  return json.data;
}
export const get = (who, path) => call(who, 'GET', path);
export const post = (who, path, body = {}) => call(who, 'POST', path, body);
export const put = (who, path, body) => call(who, 'PUT', path, body);
export const patch = (who, path, body) => call(who, 'PATCH', path, body);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Fails before anything is created when part of the local stack is not running. */
export async function preflight() {
  const ready = await fetch(`${API}/health/ready`).catch(() => null);
  if (!ready?.ok) throw new Error(`The API at ${API} is not ready. Start it with "pnpm dev".`);
  await ready.arrayBuffer();
  const mail = await fetch(`${MAILPIT}/api/v1/info`).catch(() => null);
  if (!mail?.ok) throw new Error(`Mailpit at ${MAILPIT} is not running. Run "pnpm infra:up".`);
  await mail.arrayBuffer();
}

/** The invitation token from the newest e-mail to this address. */
export async function invitationToken(address) {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    const query = encodeURIComponent(`to:"${address}" subject:"invit"`);
    const res = await fetch(`${MAILPIT}/api/v1/search?query=${query}&limit=1`);
    const id = res.ok ? (await res.json()).messages?.[0]?.ID : null;
    if (id) {
      const mail = await (await fetch(`${MAILPIT}/api/v1/message/${id}`)).json();
      const m = /\/accept-invitation\?token=([A-Za-z0-9_%-]+)/.exec(mail.Text);
      if (m?.[1]) return decodeURIComponent(m[1]);
    }
    await sleep(300);
  }
  throw new Error(`No invitation e-mail for ${address} in Mailpit (${MAILPIT}).`);
}

// ------------------------------------------------------------------------------ output & files

let stepNo = 0;
export async function step(name, fn) {
  stepNo++;
  process.stdout.write(`${String(stepNo).padStart(2)}. ${name} … `);
  try {
    const result = await fn();
    console.log('ok');
    return result;
  } catch (err) {
    console.log('FAILED');
    throw err;
  }
}

/** Finds a row in a list response, failing loudly when the API shape changes. */
export function pick(list, test, what) {
  const row = list.find(test);
  if (!row) throw new Error(`Expected ${what} in the API response`);
  return row;
}

/** Multipart form with a small generated PDF marked as demo content. */
export async function pdfForm(field, fileName, title, lines, values = {}) {
  const doc = await PDFDocument.create();
  const page = doc.addPage([595, 842]);
  const font = await doc.embedFont(StandardFonts.Helvetica);
  page.drawText(title, { x: 56, y: 780, size: 18, font });
  lines.forEach((line, i) => page.drawText(line, { x: 56, y: 740 - i * 18, size: 11, font }));
  page.drawText('Fictional demo document for local testing.', { x: 56, y: 60, size: 8, font });
  const form = new FormData();
  for (const [k, v] of Object.entries(values)) form.append(k, v);
  form.append(field, new Blob([await doc.save()], { type: 'application/pdf' }), fileName);
  return form;
}
