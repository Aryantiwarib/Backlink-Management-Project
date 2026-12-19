import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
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

describe('LINKORA — Public Privacy Policy Page, Routing & Footer Links', () => {
  let vite;
  let PrivacyPolicyPage;
  let PRIVACY_POLICY_LAST_UPDATED;
  let PRIVACY_POLICY_URL;
  let LoginPage;
  let SignupPage;
  let MainLayout;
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

    ({
      PrivacyPolicyPage,
      PRIVACY_POLICY_LAST_UPDATED,
      PRIVACY_POLICY_URL
    } = await vite.ssrLoadModule('/src/pages/PrivacyPolicyPage.jsx'));
    ({ LoginPage } = await vite.ssrLoadModule('/src/pages/LoginPage.jsx'));
    ({ SignupPage } = await vite.ssrLoadModule('/src/pages/SignupPage.jsx'));
    ({ MainLayout } = await vite.ssrLoadModule('/src/layouts/MainLayout.jsx'));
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

  it('renders all 17 required Privacy Policy sections publicly without authentication', () => {
    const html = renderToStaticMarkup(
      React.createElement(
        MemoryRouter,
        { initialEntries: ['/privacy-policy'] },
        React.createElement(PrivacyPolicyPage)
      )
    );

    const expectedHeadings = [
      'Introduction',
      'Information We Collect',
      'Account Registration and Authentication',
      'Google Account Integration',
      'Gmail API Access and Usage',
      'Google Search Console Integration',
      'Website and SEO Data',
      'Data Storage and Security',
      'Cloud Services and Third-Party Providers',
      'Data Sharing and Disclosure',
      'Data Retention',
      'Disconnecting Google Accounts and Revoking Permissions',
      'Account and Data Deletion Requests',
      'User Rights',
      "Children&#x27;s Privacy",
      'Changes to This Privacy Policy',
      'Contact Information'
    ];

    assert.ok(html.includes('privacy-policy-page'));
    assert.ok(html.includes(PRIVACY_POLICY_LAST_UPDATED));
    assert.ok(html.includes(PRIVACY_POLICY_URL));
    assert.ok(html.includes('Return to LINKORA'));
    assert.ok(html.includes('Google API Services User Data Policy'));
    assert.ok(html.includes('Limited Use'));
    assert.ok(html.includes('webmasters.readonly'));
    assert.ok(html.includes('gmail.send'));
    assert.ok(html.includes('gmail.readonly'));
    assert.ok(html.includes('MongoDB Atlas'));
    assert.ok(html.includes('Cloudflare R2'));

    for (const heading of expectedHeadings) {
      assert.ok(html.includes(heading), `Expected heading missing: ${heading}`);
    }
  });

  it('includes Privacy Policy footer links on LoginPage, SignupPage, and MainLayout', () => {
    const wrapAuth = (node) =>
      React.createElement(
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
              React.createElement(
                DashboardProvider,
                null,
                React.createElement(MemoryRouter, null, node)
              )
            )
          )
        )
      );

    const loginHtml = renderToStaticMarkup(wrapAuth(React.createElement(LoginPage)));
    const signupHtml = renderToStaticMarkup(wrapAuth(React.createElement(SignupPage)));
    const layoutHtml = renderToStaticMarkup(wrapAuth(React.createElement(MainLayout)));

    assert.ok(loginHtml.includes('href="/privacy-policy"'));
    assert.ok(signupHtml.includes('href="/privacy-policy"'));
    assert.ok(layoutHtml.includes('href="/privacy-policy"'));
    assert.ok(layoutHtml.includes('Privacy Policy'));
  });

  it('registers /privacy-policy outside ProtectedRoute in App.jsx and preserves Nginx SPA fallback', () => {
    const appSource = fs.readFileSync(path.join(clientRoot, 'src/App.jsx'), 'utf8');
    const nginxSource = fs.readFileSync(path.join(clientRoot, 'nginx.conf'), 'utf8');

    const protectedIndex = appSource.indexOf('<Route element={<ProtectedRoute />}>');
    const privacyRouteIndex = appSource.indexOf('<Route path="/privacy-policy" element={<PrivacyPolicyPage />} />');

    assert.ok(protectedIndex > 0);
    assert.ok(privacyRouteIndex > 0 && privacyRouteIndex < protectedIndex);
    assert.ok(appSource.includes('<Route path="/login" element={<LoginPage />} />'));
    assert.ok(nginxSource.includes('try_files $uri $uri/ /index.html;'));
  });
});
