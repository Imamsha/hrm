import type { AiStatus, WorkforceInsightsItem } from '@hrm/shared-types';
import { screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ok, renderAt, signInAs, signOutForTest, stubFetch } from '@/test/utils';

afterEach(() => {
  vi.unstubAllGlobals();
  signOutForTest();
});

const status = (over: Partial<AiStatus> = {}): AiStatus => ({
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  embeddings: false,
  organizationEnabled: true,
  canUse: true,
  canManage: false,
  dailyMessageLimit: 50,
  messagesToday: 0,
  ...over,
});

const suggestion = <T,>(s: T) => ({ suggestion: s, model: 'claude-opus-5-5', promptVersion: 'v1' });

const figures: WorkforceInsightsItem = {
  from: '2026-01-01',
  to: '2026-12-14',
  minGroup: 5,
  headcountStart: 40,
  headcountEnd: 42,
  joiners: 5,
  leavers: 3,
  attritionPercent: '7.32',
  leaveDaysPerPerson: '6.10',
  byDepartment: [
    {
      department: 'Engineering',
      hidden: false,
      headcount: 30,
      joiners: 4,
      leavers: 2,
      attritionPercent: '6.78',
      leaveDaysPerPerson: '6.00',
    },
    {
      department: 'Other',
      hidden: true,
      headcount: null,
      joiners: null,
      leavers: null,
      attritionPercent: null,
      leaveDaysPerPerson: null,
    },
  ],
  hiring: { applications: 20, hired: 5, rejected: 10, inProgress: 5, hireRatePercent: '25.00' },
  helpdesk: { opened: 12, resolved: 10, medianResolutionHours: 6.5 },
};

describe('workforce insights', () => {
  it('shows aggregate figures, hides small groups and is in the AI menu', async () => {
    signInAs(['ai.insights.read']);
    stubFetch((c) =>
      c.url.includes('/ai/status') ? ok(status({ organizationEnabled: false })) : ok(figures),
    );
    renderAt('/insights');
    expect(await screen.findByText('40 → 42')).toBeInTheDocument();
    expect(screen.getByText('7.32%')).toBeInTheDocument();
    expect(screen.getByText('Hidden — fewer than 5 people')).toBeInTheDocument();
    const nav = screen.getByRole('navigation', { name: 'Main' });
    expect(within(nav).getByRole('link', { name: 'Workforce insights' })).toBeInTheDocument();
    // AI is off for the organization: figures only, no summary.
    expect(screen.queryByRole('button', { name: /Explain these figures/ })).not.toBeInTheDocument();
  });

  it('asks for an AI summary of the same period', async () => {
    signInAs(['ai.insights.read']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status());
      if (c.method === 'POST' && c.url.includes('/ai/insights/narrative'))
        return ok(
          suggestion({
            highlights: ['Headcount grew from 40 to 42.'],
            questions: ['Why did Engineering lose two people?'],
            followUps: [],
          }),
        );
      return ok(figures);
    });
    renderAt('/insights');
    await user.click(await screen.findByRole('button', { name: /Explain these figures/ }));
    expect(await screen.findByText('Headcount grew from 40 to 42.')).toBeInTheDocument();
    expect(screen.getByText(/Check it before you use it/)).toBeInTheDocument();
    const post = calls.find((c) => c.method === 'POST');
    expect(post?.body).toMatchObject({ from: expect.stringMatching(/^\d{4}-01-01$/) as string });
  });

  it('is not offered without the permission', async () => {
    signInAs(['employees.self.access']);
    stubFetch(() => ok(status()));
    renderAt('/overview');
    const nav = await screen.findByRole('navigation', { name: 'Main' });
    expect(within(nav).queryByRole('link', { name: 'Workforce insights' })).not.toBeInTheDocument();
  });
});

const CAT = '0195f1d2-0000-7000-8000-00000000ca71';
const categories = [
  {
    id: CAT,
    code: 'IT',
    name: 'IT',
    description: null,
    status: 'ACTIVE',
    confidential: false,
    agents: [],
    defaultAssignee: null,
    escalationContact: null,
    sla: [],
  },
];

describe('helpdesk triage', () => {
  it('fills category and priority from the suggestion, which the employee can change', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status());
      if (c.url.includes('/helpdesk/categories')) return ok(categories);
      if (c.method === 'POST' && c.url.includes('/ai/helpdesk/triage'))
        return ok(
          suggestion({ categoryId: CAT, priority: 'HIGH', reason: 'One person is blocked.' }),
        );
      return ok([]);
    });
    renderAt('/helpdesk');
    await user.click(await screen.findByRole('button', { name: /New ticket/ }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText(/^Subject/), 'Laptop dead');
    await user.type(within(dialog).getByLabelText(/^Description/), 'It will not boot');
    await user.click(within(dialog).getByRole('button', { name: /Suggest category and priority/ }));
    expect(await within(dialog).findByText(/One person is blocked/)).toBeInTheDocument();
    expect(within(dialog).getByLabelText(/^Category/)).toHaveValue(CAT);
    expect(within(dialog).getByLabelText(/^Priority/)).toHaveValue('HIGH');
    expect(calls.find((c) => c.url.includes('/ai/helpdesk/triage'))?.body).toEqual({
      subject: 'Laptop dead',
      description: 'It will not boot',
    });
  });

  it('shows no AI button when the organization has AI off', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status({ organizationEnabled: false }));
      if (c.url.includes('/helpdesk/categories')) return ok(categories);
      return ok([]);
    });
    renderAt('/helpdesk');
    await user.click(await screen.findByRole('button', { name: /New ticket/ }));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(within(dialog).getByRole('option', { name: 'IT' })).toBeInTheDocument();
    });
    expect(within(dialog).queryByRole('button', { name: /Suggest category/ })).toBeNull();
  });
});

describe('expense receipt reading', () => {
  it('uploads the receipt and fills only the fields it found', async () => {
    signInAs(['employees.self.access']);
    const user = userEvent.setup();
    const calls = stubFetch((c) => {
      if (c.url.includes('/ai/status')) return ok(status());
      if (c.url.includes('/ai/expenses/receipt-read'))
        return ok(
          suggestion({
            merchant: 'Spice Route',
            date: '2026-11-05',
            currency: 'INR',
            amount: '766.50',
            description: 'Team dinner',
            categoryId: null,
            notes: ['Two totals on the receipt'],
          }),
        );
      if (c.url.includes('/expenses/settings'))
        return ok({ claimWindowDays: null, defaultPayoutMethod: 'PAYROLL', currency: 'INR' });
      if (c.url.includes('/expenses/categories')) return ok([]);
      if (c.url.includes('/me/trips'))
        return ok([], { page: 1, pageSize: 50, total: 0, totalPages: 0 });
      return ok([]);
    });
    renderAt('/expenses/claims/new');
    const item = await screen.findByRole('group', { name: 'Item 1' });
    await user.upload(
      await within(item).findByLabelText('Read a receipt with AI'),
      new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], 'r.png', { type: 'image/png' }),
    );
    expect(await within(item).findByText('Two totals on the receipt')).toBeInTheDocument();
    expect(within(item).getByLabelText(/^Amount/)).toHaveValue('766.50');
    expect(within(item).getByLabelText(/^Merchant/)).toHaveValue('Spice Route');
    expect(within(item).getByText(/choose the category yourself/)).toBeInTheDocument();
    expect(calls.some((c) => c.method === 'POST' && c.url.includes('receipt-read'))).toBe(true);
  });
});
