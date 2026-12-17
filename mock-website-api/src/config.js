import path from 'path';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, '..');

dotenv.config({ path: path.join(projectRoot, '.env'), quiet: true });

export function loadConfig(overrides = {}) {
  const portRaw = overrides.port ?? process.env.PORT ?? '4100';
  const port = Number.parseInt(String(portRaw), 10);

  const resolvedPort = Number.isFinite(port) && port >= 0 ? port : 4100;
  const rawPublicBaseUrl = String(
    overrides.publicBaseUrl !== undefined
      ? overrides.publicBaseUrl
      : (process.env.PUBLIC_BASE_URL ?? '')
  ).trim();

  const publicBaseUrl = (rawPublicBaseUrl || `http://localhost:${resolvedPort || 4100}`).replace(
    /\/+$/,
    ''
  );

  const dataFile = path.resolve(
    projectRoot,
    overrides.dataFile ?? process.env.MOCK_DATA_FILE ?? './data/articles.json'
  );

  return {
    port: resolvedPort,
    publicBaseUrl,
    dataFile,
    bearerToken: String(overrides.bearerToken ?? process.env.MOCK_API_BEARER_TOKEN ?? '').trim(),
    apiKey: String(overrides.apiKey ?? process.env.MOCK_API_KEY ?? '').trim(),
    apiKeyHeader: String(overrides.apiKeyHeader ?? process.env.MOCK_API_KEY_HEADER ?? 'X-API-Key')
      .trim()
      .toLowerCase(),
    requireAuthOnHealth:
      overrides.requireAuthOnHealth ?? process.env.REQUIRE_AUTH_ON_HEALTH === 'true'
  };
}
