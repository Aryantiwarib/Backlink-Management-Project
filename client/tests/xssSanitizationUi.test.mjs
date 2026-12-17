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

describe('Security Batch 3: Frontend XSS Prevention, URL Sanitization & Router v7 Compatibility', () => {
  let vite;
  let sanitizeSafeHttpUrl;
  let sanitizeExternalSiteUrl;
  let sanitizeImageUrl;
  let sanitizeHtmlContent;
  let MarkdownMessage;
  let FormattedProse;
  let ToastProvider;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({
      sanitizeSafeHttpUrl,
      sanitizeExternalSiteUrl,
      sanitizeImageUrl,
      sanitizeHtmlContent
    } = await vite.ssrLoadModule('/src/utils/urlSanitizer.js'));
    ({ MarkdownMessage } = await vite.ssrLoadModule('/src/components/assistant/MarkdownMessage.jsx'));
    ({ FormattedProse } = await vite.ssrLoadModule('/src/components/content/FormattedProse.jsx'));
    ({ ToastProvider } = await vite.ssrLoadModule('/src/context/ToastContext.jsx'));
  });

  after(async () => {
    if (vite) {
      await vite.close();
    }
  });

  it('blocks javascript:, vbscript:, data:text/html, data:image/svg+xml, and control-char URLs while preserving safe HTTP(S) and base64 raster images', () => {
    assert.equal(sanitizeSafeHttpUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeSafeHttpUrl('  JaVaScRiPt:alert(1)'), null);
    assert.equal(sanitizeSafeHttpUrl('java\u0000script:alert(1)'), null);
    assert.equal(sanitizeSafeHttpUrl('vbscript:msgbox(1)'), null);
    assert.equal(sanitizeSafeHttpUrl('data:text/html,<script>alert(1)</script>'), null);
    assert.equal(sanitizeSafeHttpUrl('//attacker.example/steal'), null);
    assert.equal(sanitizeSafeHttpUrl('/\\attacker.example/steal'), null);

    assert.equal(sanitizeSafeHttpUrl('https://example.com/path?a=1'), 'https://example.com/path?a=1');
    assert.equal(sanitizeSafeHttpUrl('http://localhost:4100/blog/post'), 'http://localhost:4100/blog/post');
    assert.equal(sanitizeSafeHttpUrl('/articles/guide'), '/articles/guide');

    assert.equal(sanitizeExternalSiteUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeExternalSiteUrl('example.com/contact'), 'https://example.com/contact');

    assert.equal(sanitizeImageUrl('javascript:alert(1)'), null);
    assert.equal(sanitizeImageUrl('data:image/svg+xml,<svg onload=alert(1)>'), null);
    assert.equal(sanitizeImageUrl('data:image/png;base64,iVBORw0KGgo='), 'data:image/png;base64,iVBORw0KGgo=');
    assert.equal(
      sanitizeImageUrl('https://pub-123.r2.dev/article.png'),
      'https://pub-123.r2.dev/article.png'
    );
  });

  it('neutralizes raw script and event-handler HTML via sanitizeHtmlContent', () => {
    const cleaned = sanitizeHtmlContent('<p>Hello</p><script>alert(1)</script><img src=x onerror=alert(2)>');
    assert.ok(!/<script/i.test(cleaned));
    assert.ok(!/onerror=/i.test(cleaned));
    assert.match(cleaned, /Hello/);
  });

  it('neutralizes malicious Markdown links and HTML tags in MarkdownMessage and FormattedProse while preserving formatting', () => {
    const assistantHtml = renderToStaticMarkup(
      React.createElement(MarkdownMessage, {
        content: [
          '### SEO Guide',
          'Visit [Trusted Site](https://example.com/seo) or [Evil Link](javascript:alert(1)).',
          '<script>alert(9)</script> <img src=x onerror=alert(10)>',
          '**Bold insight** with `npm run build`.'
        ].join('\n\n')
      })
    );

    assert.ok(!/href="javascript:/i.test(assistantHtml));
    assert.ok(!/<script>alert/i.test(assistantHtml));
    assert.ok(!/<img\b/i.test(assistantHtml));
    assert.match(assistantHtml, /href="https:\/\/example\.com\/seo"/);
    assert.match(assistantHtml, /Evil Link/);
    assert.match(assistantHtml, /<strong[^>]*>Bold insight<\/strong>/);

    const proseHtml = renderToStaticMarkup(
      React.createElement(FormattedProse, {
        text: 'Intro with [Docs](https://docs.example.org) and [XSS](javascript:alert(2)) and **key term**.'
      })
    );
    assert.ok(!/href="javascript:/i.test(proseHtml));
    assert.match(proseHtml, /href="https:\/\/docs\.example\.org\/?"/);
    assert.match(proseHtml, /XSS/);
    assert.match(proseHtml, /key term/);
  });

  it('renders React Router v7 routes cleanly without errors', () => {
    const wrapperHtml = renderToStaticMarkup(
      React.createElement(
        QueryClientProvider,
        { client: queryClient },
        React.createElement(
          ToastProvider,
          null,
          React.createElement(
            MemoryRouter,
            { initialEntries: ['/content-studio'] },
            React.createElement('div', null, 'Router OK')
          )
        )
      )
    );
    assert.match(wrapperHtml, /Router OK/);
  });
});
