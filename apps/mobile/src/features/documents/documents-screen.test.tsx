import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import { fail, ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { DocumentsScreen } from './documents-screen';

const letter = (over: object) => ({
  id: 'd1',
  title: 'Appointment letter',
  category: 'APPOINTMENT',
  template: { id: 't', name: 'Appointment', version: 1 },
  employee: { id: 'e1', employeeCode: 'E1', displayName: 'Asha Rao' },
  offer: null,
  sha256: 'x',
  status: 'AWAITING_ACCEPTANCE',
  signers: [],
  canAccept: true,
  hasCertificate: false,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});
const policy = {
  id: 'p1',
  title: 'Code of conduct',
  category: 'Policy',
  description: null,
  requiresAcknowledgement: true,
  status: 'PUBLISHED',
  version: 2,
  fileName: 'conduct.pdf',
  size: 100,
  publishedAt: '2026-12-01T00:00:00.000Z',
  audience: { companyId: null, departmentId: null },
  acknowledgedAt: null,
  stats: null,
};

afterEach(() => {
  jest.restoreAllMocks();
});

test('accepts a letter and acknowledges a policy; other people’s letters are not listed', async () => {
  let accepted = false;
  const http = routeFetch({
    'GET /me/employee': ok({ id: 'e1' }),
    'GET /documents': () =>
      ok([
        letter({ status: accepted ? 'ACCEPTED' : 'AWAITING_ACCEPTANCE', canAccept: !accepted }),
        letter({
          id: 'd2',
          title: 'Someone else’s letter',
          canAccept: false,
          status: 'FINAL',
          employee: { id: 'e9', employeeCode: 'E9', displayName: 'Other' },
        }),
      ]),
    'GET /library': ok([policy]),
    'GET /me/employee/documents': ok([]),
    'POST /documents/d1/accept': () => {
      accepted = true;
      return ok({ id: 'd1' });
    },
    'POST /library/p1/acknowledge': ok({ id: 'p1' }),
  });
  await render(<DocumentsScreen />, { wrapper: Providers });

  expect(await screen.findByText('Waiting for you to accept. Read it first.')).toBeOnTheScreen();
  expect(screen.queryByText('Someone else’s letter')).toBeNull();

  await fireEvent.press(screen.getByRole('button', { name: 'Accept' }));
  expect(await screen.findByText('Accepted')).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole('button', { name: 'I have read it' }));
  await waitFor(() => {
    expect(http.find('POST', '/library/p1/acknowledge')).toHaveLength(1);
  });
});

test('declining needs a reason', async () => {
  const http = routeFetch({
    'GET /me/employee': fail(404, 'Not linked'),
    'GET /documents': ok([letter({})]),
    'GET /library': ok([]),
    'GET /me/employee/documents': ok([]),
    'POST /documents/d1/decline': ok({ id: 'd1' }),
  });
  await render(<DocumentsScreen />, { wrapper: Providers });
  await fireEvent.press(await screen.findByRole('button', { name: 'Decline…' }));
  const decline = screen.getByRole('button', { name: 'Decline' });
  await fireEvent.press(decline);
  expect(http.find('POST', '/documents/d1/decline')).toHaveLength(0);

  await fireEvent.changeText(screen.getByLabelText('Reason for declining'), 'Wrong start date');
  await fireEvent.press(screen.getByRole('button', { name: 'Decline' }));
  await waitFor(() => {
    expect(http.find('POST', '/documents/d1/decline')[0]?.body).toEqual({
      reason: 'Wrong start date',
    });
  });
});
