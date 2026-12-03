import { dataForSeoKeywordProvider } from './dataForSeoKeywordProvider.js';

const PROVIDERS = new Map([
  [dataForSeoKeywordProvider.id, dataForSeoKeywordProvider]
]);

export function registerKeywordProvider(provider) {
  if (!provider || !provider.id || typeof provider.searchKeywords !== 'function') {
    throw new Error('Keyword provider must define id and searchKeywords().');
  }
  PROVIDERS.set(provider.id, provider);
}

export function getActiveKeywordProvider() {
  const configuredId = (process.env.KEYWORD_PROVIDER || 'dataforseo').trim().toLowerCase();
  return PROVIDERS.get(configuredId) || dataForSeoKeywordProvider;
}

export function getKeywordProviderStatus() {
  const active = getActiveKeywordProvider();
  return {
    ...active.getStatus(),
    availableProviders: Array.from(PROVIDERS.keys())
  };
}
