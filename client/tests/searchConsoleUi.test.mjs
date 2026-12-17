import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Feature 47: Google Search Console Dashboard UI', () => {
  let vite;
  let GoogleSearchConsoleView;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({ GoogleSearchConsoleView } = await vite.ssrLoadModule(
      '/src/components/analytics/GoogleSearchConsoleSection.jsx'
    ));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  it('renders disconnected state with minimal webmasters.readonly CTA', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoogleSearchConsoleView, {
        website: { _id: 'w1', domain: 'example.com' },
        statusData: { configured: true, connected: false, status: 'disconnected' },
        loadingStatus: false
      })
    );

    assert.ok(html.includes('Connect Google Search Console'));
    assert.ok(html.includes('webmasters.readonly'));
    assert.ok(html.includes('Not Connected'));
  });

  it('renders connected property selector showing Domain and URL-prefix properties', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoogleSearchConsoleView, {
        website: { _id: 'w1', domain: 'example.com' },
        statusData: {
          configured: true,
          connected: true,
          status: 'connected',
          selectedProperty: null
        },
        propertiesData: {
          properties: [
            { siteUrl: 'sc-domain:example.com', propertyType: 'domain', permissionLevel: 'siteOwner', matchesWebsiteDomain: true },
            { siteUrl: 'https://example.com/', propertyType: 'url_prefix', permissionLevel: 'siteFullUser', matchesWebsiteDomain: true }
          ],
          unverifiedCount: 1
        },
        pendingPropertyUrl: 'sc-domain:example.com'
      })
    );

    assert.ok(html.includes('Search Console Property Mapping'));
    assert.ok(html.includes('sc-domain:example.com'));
    assert.ok(html.includes('https://example.com/'));
    assert.ok(html.includes('Link Property'));
    assert.ok(html.includes('1 unverified Search Console property was hidden'));
  });

  it('renders full analytics KPIs, chart container, queries, pages, and sanitizes unsafe page links', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoogleSearchConsoleView, {
        website: { _id: 'w1', domain: 'example.com' },
        statusData: {
          configured: true,
          connected: true,
          status: 'connected',
          selectedProperty: {
            siteUrl: 'sc-domain:example.com',
            propertyType: 'domain',
            permissionLevel: 'siteOwner'
          }
        },
        selectedRange: '28d',
        analyticsData: {
          hasData: true,
          dataStatus: 'complete',
          notice: 'Finalized Search Console metrics through 2026-12-15.',
          reportingDelayDays: 2,
          lastSyncedAt: '2026-12-17T08:00:00.000Z',
          dateRange: { range: '28d', startDate: '2026-11-18', endDate: '2026-12-15' },
          totals: {
            clicks: 4210,
            impressions: 95400,
            ctrPercent: 4.41,
            position: 11.3
          },
          timeseries: [
            { date: '2026-12-14', clicks: 210, impressions: 4500 },
            { date: '2026-12-15', clicks: 240, impressions: 4900 }
          ],
          topQueries: [
            { query: 'linkora seo tool', clicks: 520, impressions: 4200, ctrPercent: 12.38, position: 2.4 }
          ],
          topPages: [
            { page: 'https://example.com/guide', clicks: 610, impressions: 5100, ctrPercent: 11.96, position: 3.1 },
            { page: 'javascript:alert(1)', clicks: 10, impressions: 50, ctrPercent: 20, position: 8.0 }
          ]
        }
      })
    );

    assert.ok(html.includes('4.2K') || html.includes('4,210'));
    assert.ok(html.includes('4.41%'));
    assert.ok(html.includes('11.3'));
    assert.ok(html.includes('gsc-trend-chart'));
    assert.ok(html.includes('linkora seo tool'));
    assert.ok(html.includes('https://example.com/guide'));
    assert.equal(html.includes('href="javascript:alert(1)"'), false);
    assert.ok(html.includes('Last 7 days'));
    assert.ok(html.includes('Last 6 months'));
  });

  it('shows Unavailable KPI labels instead of fabricated zeros when GSC has no data', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoogleSearchConsoleView, {
        website: { _id: 'w1', domain: 'example.com' },
        statusData: {
          configured: true,
          connected: true,
          status: 'connected',
          selectedProperty: { siteUrl: 'sc-domain:example.com', propertyType: 'domain' }
        },
        analyticsData: {
          hasData: false,
          dataStatus: 'unavailable',
          notice: 'No Search Console data is available for this property yet.',
          dateRange: { range: '28d', startDate: '2026-11-18', endDate: '2026-12-15' },
          totals: { clicks: null, impressions: null, ctrPercent: null, position: null },
          timeseries: [],
          topQueries: [],
          topPages: []
        }
      })
    );

    assert.ok(html.includes('Unavailable'));
    assert.ok(html.includes('No Search Console data is available'));
  });

  it('displays actionable 403 property listing errors instead of claiming no verified properties exist', () => {
    const html = renderToStaticMarkup(
      React.createElement(GoogleSearchConsoleView, {
        website: { _id: 'w1', domain: 'example.com' },
        statusData: {
          configured: true,
          connected: true,
          status: 'connected',
          selectedProperty: null
        },
        propertiesError: {
          code: 'GSC_API_NOT_ENABLED',
          message:
            'Google Search Console API (searchconsole.googleapis.com) is not enabled in the Google Cloud Console project for this OAuth app.',
          data: { details: { reasons: ['accessNotConfigured'] } }
        }
      })
    );

    assert.ok(html.includes('gsc-properties-error'));
    assert.ok(html.includes('searchconsole.googleapis.com'));
    assert.ok(html.includes('Unable to load Search Console properties'));
    assert.equal(html.includes('No verified Search Console properties found in this Google account'), false);
  });
});
