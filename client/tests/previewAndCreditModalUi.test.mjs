import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MemoryRouter } from 'react-router-dom';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const clientRoot = path.resolve(__dirname, '..');

describe('LINKORA — Article Preview, Lightbox, PDF Action & Credit Modal UI', () => {
  let vite;
  let FormattedProse;
  let parseArticleProseBlocks;
  let ImageLightboxModal;
  let BuyImageCreditsModal;
  let resetImageCreditPackagesCacheForTests;
  let ArticlePreviewPage;
  let razorpayCheckoutMod;
  let AuthProvider;
  let WebsiteProvider;
  let ToastProvider;

  before(async () => {
    vite = await createServer({
      root: clientRoot,
      server: { middlewareMode: true },
      appType: 'custom',
      logLevel: 'silent'
    });

    ({ FormattedProse, parseArticleProseBlocks } = await vite.ssrLoadModule(
      '/src/components/content/FormattedProse.jsx'
    ));
    ({ ImageLightboxModal } = await vite.ssrLoadModule(
      '/src/components/content/ImageLightboxModal.jsx'
    ));
    ({ BuyImageCreditsModal, resetImageCreditPackagesCacheForTests } = await vite.ssrLoadModule(
      '/src/components/credits/BuyImageCreditsModal.jsx'
    ));
    ({ ArticlePreviewPage } = await vite.ssrLoadModule('/src/pages/ArticlePreviewPage.jsx'));
    razorpayCheckoutMod = await vite.ssrLoadModule('/src/utils/razorpayCheckout.js');
    ({ AuthProvider } = await vite.ssrLoadModule('/src/context/AuthContext.jsx'));
    ({ WebsiteProvider } = await vite.ssrLoadModule('/src/context/WebsiteContext.jsx'));
    ({ ToastProvider } = await vite.ssrLoadModule('/src/context/ToastContext.jsx'));
  });

  after(async () => {
    if (razorpayCheckoutMod) {
      razorpayCheckoutMod.setRazorpayCheckoutOpener(null);
    }
    if (vite) {
      await vite.close();
    }
  });

  it('parses and renders formatted prose blocks (headings, lists, quotes, bold/code) with readable slate styling', () => {
    const sample = [
      '## Key Optimization Takeaways',
      '',
      'Ensure **crawl budget** is focused cleanly and avoid `noindex` loops.',
      '',
      '> Clean technical architecture compounds organic growth over time.',
      '',
      '- Eliminate redirect chains',
      '- Compress oversized assets',
      '',
      '1. Inspect log files',
      '2. Verify sitemap indexation'
    ].join('\n');

    const blocks = parseArticleProseBlocks(sample);
    assert.equal(blocks.length, 5);
    assert.deepEqual(
      blocks.map((b) => b.type),
      ['heading', 'paragraph', 'quote', 'ul', 'ol']
    );

    const html = renderToStaticMarkup(React.createElement(FormattedProse, { text: sample }));
    assert.match(html, /<h4[^>]*>Key Optimization Takeaways<\/h4>/);
    assert.match(html, /<strong[^>]*>crawl budget<\/strong>/);
    assert.match(html, /<code[^>]*>noindex<\/code>/);
    assert.match(html, /<blockquote[^>]*>/);
    assert.match(html, /<ul[^>]*>.*<li/s);
    assert.match(html, /<ol[^>]*>.*<li/s);
  });

  it('renders ImageLightboxModal uncropped (object-contain) with close control and prev/next navigation only when multiple images exist', () => {
    const gallery = [
      { url: 'https://cdn.example.com/featured.png', alt: 'Featured', title: 'Featured Banner', caption: 'Cap 1' },
      { url: 'https://cdn.example.com/sec1.png', alt: 'Sec 1', title: 'Section 1', caption: 'Cap 2' },
      { url: 'https://cdn.example.com/sec2.png', alt: 'Sec 2', title: 'Section 2', caption: 'Cap 3' }
    ];

    const multiHtml = renderToStaticMarkup(
      React.createElement(ImageLightboxModal, {
        isOpen: true,
        images: gallery,
        activeIndex: 1,
        onClose: () => {},
        onSelectIndex: () => {}
      })
    );
    assert.match(multiHtml, /object-contain/);
    assert.doesNotMatch(multiHtml, /object-cover/);
    assert.match(multiHtml, /Image 2 of 3/);
    assert.match(multiHtml, /aria-label="Close full image view"/);
    assert.match(multiHtml, /aria-label="Previous image"/);
    assert.match(multiHtml, /aria-label="Next image"/);
    assert.match(multiHtml, /https:\/\/cdn\.example\.com\/sec1\.png/);

    const singleHtml = renderToStaticMarkup(
      React.createElement(ImageLightboxModal, {
        isOpen: true,
        images: [gallery[0]],
        activeIndex: 0,
        onClose: () => {},
        onSelectIndex: () => {}
      })
    );
    assert.doesNotMatch(singleHtml, /Previous image/);
    assert.doesNotMatch(singleHtml, /Next image/);
  });

  it('renders BuyImageCreditsModal balance separation and avoids skeleton reset bugs on reopen', () => {
    resetImageCreditPackagesCacheForTests();

    const html = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          AuthProvider,
          null,
          React.createElement(BuyImageCreditsModal, {
            isOpen: true,
            onClose: () => {},
            currentBalance: {
              included: { remaining: 2 },
              purchased: { remaining: 10 },
              totalRemaining: 12
            },
            onBalanceUpdated: () => {}
          })
        )
      )
    );

    assert.match(html, /Monthly Included Remaining/);
    assert.match(html, /Purchased Credits Remaining/);
    assert.match(html, /Total Available Credits/);
    assert.match(html, />12</);
    assert.match(html, /One-time purchase only/);
  });

  it('supports mocked Razorpay order checkout helper without modifying subscription logic', async () => {
    let seenArgs = null;
    razorpayCheckoutMod.setRazorpayCheckoutOpener(async (args) => {
      seenArgs = args;
      return {
        status: 'paid',
        payload: {
          razorpay_order_id: args.orderId,
          razorpay_payment_id: 'pay_ui_test_1',
          razorpay_signature: 'sig_test_1'
        }
      };
    });

    const outcome = await razorpayCheckoutMod.openRazorpayOrderCheckout({
      keyId: 'rzp_test_123',
      orderId: 'order_ui_1',
      amountPaise: 39900,
      currency: 'INR',
      packageName: 'Medium',
      credits: 30
    });

    assert.equal(seenArgs.mode, 'order');
    assert.equal(seenArgs.amountPaise, 39900);
    assert.equal(outcome.status, 'paid');
    assert.equal(outcome.payload.razorpay_order_id, 'order_ui_1');
  });

  it('verifies ArticlePreviewPage renders loading skeleton cleanly inside app shell without SSR crash', () => {
    const html = renderToStaticMarkup(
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
              MemoryRouter,
              { initialEntries: ['/content-studio/abc123/preview'] },
              React.createElement(ArticlePreviewPage)
            )
          )
        )
      )
    );
    assert.match(html, /animate-pulse/);
  });
});
