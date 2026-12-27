import { resolveApiUrl } from './api-url';

const LOCAL = 'http://localhost:3100/api/v1';

test('a phone reaches the local API through the address of the Expo dev server', () => {
  expect(resolveApiUrl(LOCAL, '192.168.1.4:8082')).toBe('http://192.168.1.4:3100/api/v1');
  expect(resolveApiUrl('http://127.0.0.1:3100/api/v1', '10.0.2.2:8081')).toBe(
    'http://10.0.2.2:3100/api/v1',
  );
});

test('leaves the address alone without a dev server, through a tunnel, or when it is not local', () => {
  expect(resolveApiUrl(LOCAL, undefined)).toBe(LOCAL);
  expect(resolveApiUrl(LOCAL, 'abc-8081.exp.direct')).toBe(LOCAL);
  const hosted = 'https://localhost.example.com/api/v1';
  expect(resolveApiUrl(hosted, '192.168.1.4:8081')).toBe(hosted);
});
