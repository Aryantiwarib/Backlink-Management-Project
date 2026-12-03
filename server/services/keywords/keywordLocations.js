export const COUNTRY_LOCATIONS = Object.freeze([
  { code: 'US', name: 'United States', locationCode: 2840 },
  { code: 'IN', name: 'India', locationCode: 2356 },
  { code: 'GB', name: 'United Kingdom', locationCode: 2826 },
  { code: 'CA', name: 'Canada', locationCode: 2124 },
  { code: 'AU', name: 'Australia', locationCode: 2036 },
  { code: 'DE', name: 'Germany', locationCode: 2276 },
  { code: 'FR', name: 'France', locationCode: 2250 },
  { code: 'ES', name: 'Spain', locationCode: 2724 },
  { code: 'IT', name: 'Italy', locationCode: 2380 },
  { code: 'NL', name: 'Netherlands', locationCode: 2528 },
  { code: 'SG', name: 'Singapore', locationCode: 2702 },
  { code: 'AE', name: 'United Arab Emirates', locationCode: 2784 },
  { code: 'BR', name: 'Brazil', locationCode: 2076 }
]);

export const SUPPORTED_LANGUAGES = Object.freeze([
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Spanish' },
  { code: 'fr', name: 'French' },
  { code: 'de', name: 'German' },
  { code: 'hi', name: 'Hindi' },
  { code: 'pt', name: 'Portuguese' },
  { code: 'it', name: 'Italian' },
  { code: 'nl', name: 'Dutch' }
]);

const COUNTRY_MAP = new Map(COUNTRY_LOCATIONS.map((c) => [c.code, c]));
const LANGUAGE_MAP = new Map(SUPPORTED_LANGUAGES.map((l) => [l.code, l]));

export function resolveCountryOption(countryInput = 'US') {
  const code = String(countryInput || 'US').trim().toUpperCase();
  return COUNTRY_MAP.get(code) || null;
}

export function resolveLanguageOption(languageInput = 'en') {
  const code = String(languageInput || 'en').trim().toLowerCase();
  return LANGUAGE_MAP.get(code) || null;
}
