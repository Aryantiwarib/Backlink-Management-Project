import { loadConfig } from './src/config.js';
import { createMockWebsiteApp } from './src/app.js';

const config = loadConfig();
const { app, store } = createMockWebsiteApp(config);

await store.ensureInitialized();

const server = app.listen(config.port, () => {
  console.log(
    `Mock Website API listening on http://localhost:${config.port} (publicBaseUrl=${config.publicBaseUrl}, dataFile=${config.dataFile})`
  );
  if (!config.bearerToken && !config.apiKey) {
    console.warn(
      'WARNING: Neither MOCK_API_BEARER_TOKEN nor MOCK_API_KEY is set. Authenticated endpoints will return 503 until configured.'
    );
  }
});

function shutdown() {
  server.close(() => process.exit(0));
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
