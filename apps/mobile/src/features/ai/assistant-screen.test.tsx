import { fireEvent, render, screen } from '@testing-library/react-native';
import { ok, routeFetch } from '@/test/http';
import { Providers } from '@/test/wrapper';
import { AssistantScreen } from './assistant-screen';

const status = (over: object = {}) => ({
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  embeddings: false,
  organizationEnabled: true,
  canUse: true,
  canManage: false,
  dailyMessageLimit: 50,
  messagesToday: 2,
  ...over,
});

afterEach(() => {
  jest.restoreAllMocks();
});

test('says when the assistant is off for the organization', async () => {
  routeFetch({ 'GET /ai/status': ok(status({ organizationEnabled: false, canUse: false })) });
  await render(<AssistantScreen />, { wrapper: Providers });
  expect(
    await screen.findByText('The HR assistant is not turned on for your organization.'),
  ).toBeOnTheScreen();
});

test('asks a question and shows the answer with its sources', async () => {
  const conversation = {
    id: 'cv1',
    title: 'Casual leave carry forward',
    model: 'claude-opus-5-5',
    messageCount: 2,
    createdAt: '2026-12-25T10:00:00.000Z',
    updatedAt: '2026-12-25T10:00:00.000Z',
    canContinue: true,
    messages: [
      {
        id: 'm1',
        role: 'USER',
        content: 'Can I carry forward casual leave?',
        citations: [],
        tools: [],
        status: 'OK',
        createdAt: '2026-12-25T10:00:00.000Z',
      },
      {
        id: 'm2',
        role: 'ASSISTANT',
        content: 'Casual leave lapses at year end [S1].',
        citations: [
          { ref: 'S1', sourceType: 'LIBRARY_DOCUMENT', sourceId: 'd1', title: 'Leave policy' },
        ],
        tools: [],
        status: 'OK',
        createdAt: '2026-12-25T10:00:01.000Z',
      },
    ],
  };
  const http = routeFetch({
    'GET /ai/status': ok(status()),
    'GET /ai/conversations': ok([]),
    'POST /ai/conversations': ok(conversation, 201),
    'GET /ai/conversations/cv1': ok(conversation),
  });
  await render(<AssistantScreen />, { wrapper: Providers });
  expect(await screen.findByText('2 of 50 questions used today')).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText('Type a question')).toBeOnTheScreen();

  await fireEvent.changeText(
    screen.getByLabelText('Ask a question'),
    'Can I carry forward casual leave?',
  );
  await fireEvent.press(screen.getByRole('button', { name: 'Ask' }));
  expect(await screen.findByText('Casual leave lapses at year end [S1].')).toBeOnTheScreen();
  expect(screen.getByText('Sources: [S1] Leave policy')).toBeOnTheScreen();
  expect(http.find('POST', '/ai/conversations')[0]?.body).toEqual({
    message: 'Can I carry forward casual leave?',
  });
});
