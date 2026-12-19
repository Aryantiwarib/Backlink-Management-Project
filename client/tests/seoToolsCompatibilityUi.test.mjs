import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';
import { QueryClientProvider } from '@tanstack/react-query';
import { queryClient } from '../src/config/queryClient.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Frontend Neutral SEO Labels & DataForSEO UI Compatibility', () => {
  let vite;
  let SeoToolsPage;
  let AnalyticsOverviewTab;
  let BacklinkAnalyticsTab;
  let BacklinkTable;
  let ProspectingSummaryCards;
  let KpiCards;
  let ToastProvider;
  let AuthProvider;
  let WebsiteProvider;
  let DashboardProvider;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({ SeoToolsPage } = await vite.ssrLoadModule('/src/pages/SeoToolsPage.jsx'));
    ({ AnalyticsOverviewTab } = await vite.ssrLoadModule('/src/components/analytics/AnalyticsOverviewTab.jsx'));
    ({ BacklinkAnalyticsTab } = await vite.ssrLoadModule('/src/components/analytics/BacklinkAnalyticsTab.jsx'));
    ({ BacklinkTable } = await vite.ssrLoadModule('/src/components/backlinks/BacklinkTable.jsx'));
    ({ ProspectingSummaryCards } = await vite.ssrLoadModule('/src/components/prospecting/ProspectingSummaryCards.jsx'));
    ({ KpiCards } = await vite.ssrLoadModule('/src/components/dashboard/KpiCards.jsx'));
    ({ ToastProvider } = await vite.ssrLoadModule('/src/context/ToastContext.jsx'));
    ({ AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx'));
    ({ WebsiteProvider } = await vite.ssrLoadModule('/src/context/WebsiteContext.jsx'));
    ({ DashboardProvider } = await vite.ssrLoadModule('/src/context/DashboardContext.jsx'));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  function wrapProviders(node) {
    return React.createElement(
      QueryClientProvider,
      { client: queryClient },
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          AuthProvider,
          null,
          React.createElement(
            WebsiteProvider,
            null,
            React.createElement(DashboardProvider, null, React.createElement(MemoryRouter, null, node))
          )
        )
      )
    );
  }

  it('renders SeoToolsPage defaulting to DataForSEO credentials prompt until providerStatus resolves', () => {
    const html = renderToStaticMarkup(wrapProviders(React.createElement(SeoToolsPage)));
    assert.ok(html.includes('Search Console'));
    assert.ok(html.includes('DataForSEO v3 Live API'));
  });

  it('renders neutral Domain Authority / Rating & SEO Index labels across analytics, backlinks, and prospecting', () => {
    const overviewHtml = renderToStaticMarkup(
      React.createElement(AnalyticsOverviewTab, {
        overviewData: {
          netBacklinks: { current: 10, previous: 5, change: 5 },
          period: { label: 'Last 30 Days' },
          kpis: {
            totalBacklinks: { current: 1200 },
            referringDomains: { current: 140 },
            domainAuthority: { current: 42 },
            pageAuthority: { current: null },
            newBacklinks: { current: 12 },
            lostBacklinks: { current: 2 },
            activeCampaigns: { current: 1 },
            qualifiedProspects: { current: 4 }
          }
        },
        onSelectTab: () => {}
      })
    );
    assert.ok(overviewHtml.includes('Domain Authority / Rating'));
    assert.ok(overviewHtml.includes('External SEO Index links'));
    assert.equal(overviewHtml.includes('Moz Domain Authority'), false);

    const tableHtml = renderToStaticMarkup(
      wrapProviders(
        React.createElement(BacklinkTable, {
          backlinks: [],
          hasActiveFilters: false,
          website: { domain: 'example.com' }
        })
      )
    );
    assert.ok(tableHtml.includes('Go to SEO Tools &amp; Sync SEO Data'));
    assert.equal(tableHtml.includes('Sync Moz Data'), false);

    const summaryHtml = renderToStaticMarkup(
      React.createElement(ProspectingSummaryCards, {
        stats: { totalSaved: 5, avgDomainAuthority: 48, avgOpportunityScore: 72 },
        loading: false
      })
    );
    assert.ok(summaryHtml.includes('SEO Index'));
    assert.equal(summaryHtml.includes('Moz API'), false);

    const backlinkAnalyticsHtml = renderToStaticMarkup(
      React.createElement(BacklinkAnalyticsTab, {
        backlinkData: { growthTrend: [], linkTypes: [] }
      })
    );
    assert.ok(backlinkAnalyticsHtml.includes('Historical SEO Index snapshot progression'));
    assert.ok(KpiCards);
  });
});
