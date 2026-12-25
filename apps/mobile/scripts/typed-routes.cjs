// Regenerates Expo Router's typed routes (.expo/types/router.d.ts) without starting Metro,
// so `tsc` checks links against the routes that exist now — locally and in CI alike.
const path = require('node:path');

const root = path.resolve(__dirname, '..');
process.env.EXPO_ROUTER_APP_ROOT = path.join(root, 'src', 'app');
const typedRoutes = require(
  require.resolve('@expo/router-server/build/typed-routes', {
    paths: [require.resolve('expo-router/package.json', { paths: [root] })],
  }),
);
typedRoutes.regenerateDeclarations(path.join(root, '.expo', 'types'), {});
