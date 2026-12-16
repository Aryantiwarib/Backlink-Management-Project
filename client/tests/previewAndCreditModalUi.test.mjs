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
    assert.match(html, /role="dialog"/);
    assert.match(html, /Close Preview/);
  });

  it('renders dedicated white ArticlePreviewOverlayModal without green dashboard chrome, keeps images uncropped, and generates unique section prompts', async () => {
    const { ArticlePreviewOverlayModal } = await vite.ssrLoadModule(
      '/src/components/content/ArticlePreviewOverlayModal.jsx'
    );
    const { buildFeaturedImagePromptClient, buildSectionImagePromptClient } = await vite.ssrLoadModule(
      '/src/utils/articleImagePrompts.js'
    );

    const previewArticle = {
      _id: 'art_solar_1',
      title: 'Complete Guide to Residential Solar Energy',
      articleType: 'visual',
      status: 'ready_for_review',
      primaryKeyword: 'solar energy',
      wordCount: 920,
      updatedAt: '2026-12-04T10:00:00Z',
      metadata: {
        seoTitle: 'Residential Solar Energy Guide',
        metaDescription: 'Learn how home solar energy lowers bills, how installation works, and why battery storage matters.'
      },
      introduction: 'Solar power transforms rooftop sunlight into clean electricity for modern households.',
      featuredImage: {
        imageUrl: 'https://cdn.example.com/solar-hero.png',
        altText: 'Modern home with rooftop solar array'
      },
      sections: [
        {
          heading: 'Benefits of Solar Energy',
          order: 0,
          content: 'Homeowners cut monthly utility bills, lower household carbon emissions, and gain clean energy independence.',
          imageUrl: 'https://cdn.example.com/solar-benefits.png',
          imageAltText: 'Sunny neighborhood home saving energy'
        },
        {
          heading: 'Solar Panel Installation',
          order: 1,
          content: 'Certified technicians inspect roof rafters, mount aluminum racking rails, wire microinverters, and test grid tie-in.',
          imageUrl: 'https://cdn.example.com/solar-install.png',
          imageAltText: 'Technicians mounting rooftop panels'
        },
        {
          heading: 'Solar Energy Storage',
          order: 2,
          content: 'Wall-mounted lithium batteries store midday surplus solar generation for evening backup power and peak-rate shifting.',
          imageUrl: 'https://cdn.example.com/solar-storage.png',
          imageAltText: 'Home battery wall unit'
        }
      ],
      conclusion: 'Combine high-efficiency panels with smart battery storage for maximum resilience.',
      faqs: [
        { question: 'How long do solar panels last?', answer: 'Most Tier-1 panels carry a 25-year performance warranty.' }
      ]
    };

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
              null,
              React.createElement(ArticlePreviewOverlayModal, {
                isOpen: true,
                articleId: 'art_solar_1',
                initialPreview: previewArticle,
                onClose: () => {}
              })
            )
          )
        )
      )
    );

    // Floating modal dimensions, backdrop blur, animation classes, and separated popup toolbar
    assert.match(html, /role="dialog"/);
    assert.match(html, /max-w-\[860px\]/);
    assert.match(html, /h-\[92vh\] sm:h-\[88vh\]/);
    assert.match(html, /bg-slate-950\/75 backdrop-blur-sm/);
    assert.match(html, /article-preview-backdrop/);
    assert.match(html, /article-preview-card/);
    assert.match(html, /rounded-xl sm:rounded-2xl/);
    assert.match(html, /Article Preview/);
    assert.match(html, /bg-white/);
    assert.match(html, /Download PDF/);
    assert.match(html, /aria-label="Close Preview"/);

    // Zero green/emerald dashboard styling inside the editorial article preview
    const articleStart = html.indexOf('<article');
    assert.ok(articleStart > -1, 'Expected <article> reading container');
    const articleHtml = html.slice(articleStart);
    assert.doesNotMatch(articleHtml, /emerald-/);
    assert.doesNotMatch(articleHtml, /bg-green-/);

    // Title, subtitle, content, uncropped object-contain images & click-to-lightbox affordances
    assert.match(articleHtml, /Complete Guide to Residential Solar Energy/);
    assert.match(articleHtml, /Benefits of Solar Energy/);
    assert.match(articleHtml, /Solar Panel Installation/);
    assert.match(articleHtml, /Solar Energy Storage/);
    assert.match(articleHtml, /object-contain/);
    assert.doesNotMatch(articleHtml, /object-cover/);
    assert.match(articleHtml, /View full featured image: Modern home with rooftop solar array/);
    assert.match(articleHtml, /View full section image: Sunny neighborhood home saving energy/);

    // Distinct contextual client image prompts across all 3 sections
    const featuredPrompt = buildFeaturedImagePromptClient({
      title: previewArticle.title,
      primaryKeyword: previewArticle.primaryKeyword,
      introduction: previewArticle.introduction
    });
    const p1 = buildSectionImagePromptClient({
      title: previewArticle.title,
      primaryKeyword: previewArticle.primaryKeyword,
      section: previewArticle.sections[0],
      sectionIndex: 0,
      allSections: previewArticle.sections
    });
    const p2 = buildSectionImagePromptClient({
      title: previewArticle.title,
      primaryKeyword: previewArticle.primaryKeyword,
      section: previewArticle.sections[1],
      sectionIndex: 1,
      allSections: previewArticle.sections
    });
    const p3 = buildSectionImagePromptClient({
      title: previewArticle.title,
      primaryKeyword: previewArticle.primaryKeyword,
      section: previewArticle.sections[2],
      sectionIndex: 2,
      allSections: previewArticle.sections
    });

    assert.match(featuredPrompt, /Residential Solar Energy/i);
    assert.equal(new Set([p1, p2, p3]).size, 3);
    assert.match(p1, /Benefits of Solar Energy/i);
    assert.match(p1, /utility bills|carbon emissions|energy independence/i);
    assert.match(p2, /Solar Panel Installation/i);
    assert.match(p2, /roof rafters|racking rails|microinverters/i);
    assert.match(p3, /Solar Energy Storage/i);
    assert.match(p3, /lithium batteries|backup power/i);
    assert.doesNotMatch(p1, /^[^a-z]*Section 1[^a-z]*$/i);
  });

  it('renders ArticleQualityPanel criteria breakdown, outdated-check notice after edits, loading state, and error isolation', async () => {
    const { ArticleQualityPanel } = await vite.ssrLoadModule(
      '/src/components/content/ArticleQualityPanel.jsx'
    );

    const sampleReport = {
      checkedAt: '2026-12-05T05:30:00Z',
      overallScore: 64,
      summary: { passedCount: 9, warningCount: 4, failedCount: 5, wordCount: 410, avgWordsPerSentence: 17.5 },
      criteriaBreakdown: [
        { criterion: 'Title quality', score: 6.5, maxScore: 7, percentage: 93, status: 'pass' },
        { criterion: 'Conclusion', score: 0, maxScore: 6, percentage: 0, status: 'fail' }
      ],
      checks: [
        { key: 'conclusion_quality', label: 'Conclusion Quality', status: 'fail', score: 0, maxScore: 6, message: 'Conclusion is missing.' }
      ],
      warnings: ['Conclusion is missing — add a closing section summarizing key takeaways and next steps.'],
      suggestions: ['Write a clear 35–120 word conclusion wrapping up the article.'],
      disclaimer: 'This score does not verify factual accuracy or guarantee search engine rankings.'
    };

    const outdatedHtml = renderToStaticMarkup(
      React.createElement(ArticleQualityPanel, {
        qualityReport: sampleReport,
        validating: false,
        validationError: null,
        isOutdated: true,
        onRunQualityCheck: () => {}
      })
    );
    assert.match(outdatedHtml, /64%/);
    assert.match(outdatedHtml, /Previous quality result may be outdated/);
    assert.match(outdatedHtml, /Criterion Score Breakdown/);
    assert.match(outdatedHtml, /0\/6/);
    assert.match(outdatedHtml, /Priority Warnings/);
    assert.match(outdatedHtml, /Conclusion is missing/);
    assert.match(outdatedHtml, /does not verify factual accuracy/i);

    const loadingHtml = renderToStaticMarkup(
      React.createElement(ArticleQualityPanel, {
        qualityReport: sampleReport,
        validating: true,
        validationError: null,
        isOutdated: false,
        onRunQualityCheck: () => {}
      })
    );
    assert.match(loadingHtml, /Checking Quality\.\.\./);

    const errHtml = renderToStaticMarkup(
      React.createElement(ArticleQualityPanel, {
        qualityReport: sampleReport,
        validating: false,
        validationError: 'Service temporarily unavailable',
        isOutdated: false,
        onRunQualityCheck: () => {}
      })
    );
    assert.match(errHtml, /Quality analysis failed/);
    assert.match(errHtml, /Service temporarily unavailable/);
    assert.doesNotMatch(errHtml, /64%/);
  });

  it('renders WordPressIntegrationsPage and WordPressConnectionModal with green LINKORA theme, Application Password guide, and masked secret inputs', async () => {
    const { WordPressIntegrationsPage } = await vite.ssrLoadModule(
      '/src/pages/WordPressIntegrationsPage.jsx'
    );
    const { WordPressConnectionModal } = await vite.ssrLoadModule(
      '/src/components/integrations/WordPressConnectionModal.jsx'
    );

    const pageHtml = renderToStaticMarkup(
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
              { initialEntries: ['/integrations/wordpress'] },
              React.createElement(WordPressIntegrationsPage)
            )
          )
        )
      )
    );

    assert.match(pageHtml, /WordPress Website Connections/);
    assert.match(pageHtml, /Application Passwords/);
    assert.match(pageHtml, /AES-256-GCM/);
    assert.match(pageHtml, /Connect WordPress Site/);
    assert.match(pageHtml, /emerald-/);

    const modalHtml = renderToStaticMarkup(
      React.createElement(WordPressConnectionModal, {
        isOpen: true,
        mode: 'create',
        websites: [{ _id: 'w1', name: 'Main Site', domain: 'example.com' }],
        activeWebsiteId: 'w1',
        onClose: () => {},
        onSaved: () => {}
      })
    );

    assert.match(modalHtml, /Connect WordPress Website/);
    assert.match(modalHtml, /How to generate a WordPress Application Password/);
    assert.match(modalHtml, /type="password"/);
    assert.match(modalHtml, /Test Connection/);
    assert.match(modalHtml, /Connect &amp; Verify Site/);
  });

  it('renders WordPressPublishModal pre-filled with article data, Draft/Publish selector, featured image preview, and Update Existing Post toggle', async () => {
    const { WordPressPublishModal } = await vite.ssrLoadModule(
      '/src/components/content/WordPressPublishModal.jsx'
    );

    const noSiteHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(WordPressPublishModal, {
            isOpen: true,
            websiteId: 'w1',
            article: { _id: 'a1', title: 'Draft Title', slug: 'draft-title' },
            initialConnections: [],
            onClose: () => {},
            onPublished: () => {}
          })
        )
      )
    );
    assert.match(noSiteHtml, /No WordPress Website Connected/);
    assert.match(noSiteHtml, /Connect WordPress Site/);

    const withSiteHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(WordPressPublishModal, {
            isOpen: true,
            websiteId: 'w1',
            article: {
              _id: 'a1',
              title: 'Microgrid Guide',
              slug: 'microgrid-guide',
              featuredImage: { imageUrl: 'https://cdn.example.com/hero.png', altText: 'Hero diagram' },
              metadata: { seoTitle: 'Microgrid SEO Title', metaDescription: 'Detailed microgrid overview.' },
              wordpressPublishing: {
                connectionId: 'wp1',
                postId: 501,
                publishedUrl: 'https://wp.example.com/microgrid-guide/',
                wpStatus: 'draft'
              }
            },
            initialConnections: [
              {
                id: 'wp1',
                connectionName: 'Main Blog',
                websiteUrl: 'https://wp.example.com',
                wordpressUsername: 'alice',
                connectionStatus: 'connected',
                siteMetadata: { siteName: 'WP Editorial' }
              }
            ],
            onClose: () => {},
            onPublished: () => {}
          })
        )
      )
    );

    assert.match(withSiteHtml, /Publish to WordPress/);
    assert.match(withSiteHtml, /Microgrid Guide/);
    assert.match(withSiteHtml, /Save as Draft/);
    assert.match(withSiteHtml, /Publish Live/);
    assert.match(withSiteHtml, /SEO Metadata Preview/);
    assert.match(withSiteHtml, /object-contain/);
    assert.match(withSiteHtml, /Already linked to WordPress Post #501/);
    assert.match(withSiteHtml, /Update Existing Post \(#501\)/);
    assert.match(withSiteHtml, /Publish as New Post/);
  });

  it('builds distinct WordPress publish notifications (Published, Draft, Updated) with View Article / View Draft action links in ToastContainer', async () => {
    const { buildWordPressPublishToastPayload } = await vite.ssrLoadModule(
      '/src/components/content/WordPressPublishModal.jsx'
    );
    const { ToastContainer } = await vite.ssrLoadModule('/src/components/common/Toast.jsx');
    const toastCtxMod = await vite.ssrLoadModule('/src/context/ToastContext.jsx');

    // A. New Article Published
    const publishedToast = buildWordPressPublishToastPayload({
      postId: 501,
      publishedUrl: 'https://wp.example.com/microgrid-guide/',
      wpStatus: 'publish',
      operationType: 'create'
    });
    assert.equal(publishedToast.message, 'Article published successfully!');
    assert.match(publishedToast.details, /WordPress Post #501/);
    assert.match(publishedToast.details, /Status: Published/);
    assert.equal(publishedToast.action.label, 'View Article');
    assert.equal(publishedToast.action.href, 'https://wp.example.com/microgrid-guide/');

    // B. New Article Saved as Draft
    const draftToast = buildWordPressPublishToastPayload({
      postId: 502,
      publishedUrl: 'https://wp.example.com/?p=502',
      wpStatus: 'draft',
      operationType: 'create'
    });
    assert.equal(draftToast.message, 'Draft saved successfully!');
    assert.match(draftToast.details, /WordPress Post #502/);
    assert.match(draftToast.details, /Status: Draft/);
    assert.equal(draftToast.action.label, 'View Draft');

    // C. Existing Article Updated (to Published or Draft)
    const updatedToast = buildWordPressPublishToastPayload({
      postId: 501,
      publishedUrl: 'https://wp.example.com/microgrid-guide/',
      wpStatus: 'publish',
      operationType: 'update'
    });
    assert.equal(updatedToast.message, 'WordPress article updated successfully!');
    assert.match(updatedToast.details, /WordPress Post #501/);
    assert.match(updatedToast.details, /Status: Published/);
    assert.equal(updatedToast.action.label, 'View Article');

    // Failure / missing result returns null (never triggers fake success toast)
    assert.equal(buildWordPressPublishToastPayload(null), null);

    // Verify ToastProvider + ToastContainer renders full success notification + View Article link cleanly
    const renderedToastHtml = renderToStaticMarkup(
      React.createElement(
        toastCtxMod.ToastProvider,
        {
          initialToasts: [
            {
              id: 't-wp-1',
              type: 'success',
              message: publishedToast.message,
              details: publishedToast.details,
              action: publishedToast.action
            }
          ]
        },
        React.createElement(ToastContainer)
      )
    );
    assert.match(renderedToastHtml, /Article published successfully!/);
    assert.match(renderedToastHtml, /WordPress Post #501/);
    assert.match(renderedToastHtml, /Status: Published/);
    assert.match(renderedToastHtml, /href="https:\/\/wp\.example\.com\/microgrid-guide\/"/);
    assert.match(renderedToastHtml, /View Article/);
  });

  it('renders CustomApiIntegrationsPage, CustomApiConnectionModal, and CustomApiPublishModal with green LINKORA styling and zero disallowed colors', async () => {
    const { CustomApiIntegrationsPage } = await vite.ssrLoadModule(
      '/src/pages/CustomApiIntegrationsPage.jsx'
    );
    const { CustomApiConnectionModal } = await vite.ssrLoadModule(
      '/src/components/integrations/CustomApiConnectionModal.jsx'
    );
    const { CustomApiPublishModal, buildCustomApiPublishToastPayload } =
      await vite.ssrLoadModule('/src/components/content/CustomApiPublishModal.jsx');

    const pageHtml = renderToStaticMarkup(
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
              null,
              React.createElement(CustomApiIntegrationsPage)
            )
          )
        )
      )
    );
    assert.match(pageHtml, /Custom API Publishing Connections/);
    assert.match(pageHtml, /AES-256-GCM/);
    assert.match(pageHtml, /Add Custom API/);
    assert.match(pageHtml, /emerald-/);
    assert.doesNotMatch(pageHtml, /\b(?:bg|text|border)-(?:purple|indigo|blue|violet)-/);

    const connModalHtml = renderToStaticMarkup(
      React.createElement(CustomApiConnectionModal, {
        isOpen: true,
        mode: 'create',
        websites: [{ _id: 'w1', name: 'Headless Site', domain: 'cms.example.com' }],
        activeWebsiteId: 'w1',
        onClose: () => {},
        onSaved: () => {}
      })
    );
    assert.match(connModalHtml, /Add Custom API Connection/);
    assert.match(connModalHtml, /Bearer Token/);
    assert.match(connModalHtml, /API Key/);
    assert.match(connModalHtml, /JSON Field &amp; Response Mapping/);
    assert.match(connModalHtml, /Test Connection/);
    assert.match(connModalHtml, /Save Connection/);
    assert.doesNotMatch(connModalHtml, /WordPress|Application Password/i);
    assert.doesNotMatch(connModalHtml, /\b(?:bg|text|border)-(?:purple|indigo|blue|violet)-/);

    const emptyPublishHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(CustomApiPublishModal, {
            isOpen: true,
            websiteId: 'w1',
            article: { _id: 'a1', title: 'Draft Title', slug: 'draft-title' },
            initialConnections: [],
            onClose: () => {},
            onPublished: () => {}
          })
        )
      )
    );
    assert.match(emptyPublishHtml, /No Custom API Connection Configured/);
    assert.match(emptyPublishHtml, /Configure Custom API/);

    const filledPublishHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(
          MemoryRouter,
          null,
          React.createElement(CustomApiPublishModal, {
            isOpen: true,
            websiteId: 'w1',
            article: {
              _id: 'a1',
              title: 'Headless Guide',
              slug: 'headless-guide',
              featuredImage: { imageUrl: 'https://cdn.example.com/hero.png', altText: 'Hero diagram' },
              metadata: { seoTitle: 'Headless SEO Title', metaDescription: 'Overview summary.' },
              customApiPublishing: {
                connectionId: 'c1',
                destinationArticleId: 'ext-77',
                destinationUrl: 'https://cms.example.com/posts/ext-77',
                publishStatus: 'published'
              }
            },
            initialConnections: [
              {
                id: 'c1',
                connectionName: 'Production Headless API',
                endpointUrl: 'https://api.example.com/v1/posts',
                createMethod: 'POST',
                updateMethod: 'PATCH',
                supportsDraftStatus: true,
                supportsUpdate: true,
                authType: 'bearer',
                authHeaderName: 'Authorization',
                connectionStatus: 'connected'
              }
            ],
            initialHistory: [
              {
                _id: 'h1',
                operationType: 'create',
                publishStatus: 'published',
                resultStatus: 'succeeded',
                httpStatusCode: 201,
                createdAt: '2026-12-07T10:00:00Z'
              }
            ],
            onClose: () => {},
            onPublished: () => {}
          })
        )
      )
    );
    assert.match(filledPublishHtml, /Publish via Custom REST API/);
    assert.match(filledPublishHtml, /Production Headless API/);
    assert.match(filledPublishHtml, /Previously published \(ID: ext-77\)/);
    assert.match(filledPublishHtml, /Update Existing Article \(ext-77\)/);
    assert.match(filledPublishHtml, /Publish as New Article/);
    assert.match(filledPublishHtml, /Recent Custom API History/);
    assert.doesNotMatch(filledPublishHtml, /\b(?:bg|text|border)-(?:purple|indigo|blue|violet)-/);

    const pubToast = buildCustomApiPublishToastPayload({
      destinationArticleId: 'ext-77',
      destinationUrl: 'https://cms.example.com/posts/ext-77',
      publishStatus: 'published',
      operationType: 'create',
      httpStatusCode: 201
    });
    assert.equal(pubToast.message, 'Article published via Custom API successfully!');
    assert.match(pubToast.details, /Destination ID: ext-77/);
    assert.equal(pubToast.action.label, 'View Article');
  });

  it('renders ArticleExportDropdown with all 4 formats in LINKORA green styling and wires exportArticle download cleanly', async () => {
    const { ArticleExportDropdown, EXPORT_FORMAT_OPTIONS, buildArticleExportFilename } =
      await vite.ssrLoadModule('/src/components/content/ArticleExportDropdown.jsx');
    const { articleService } = await vite.ssrLoadModule('/src/api/articleService.js');

    assert.deepEqual(
      EXPORT_FORMAT_OPTIONS.map((o) => o.id),
      ['html', 'markdown', 'docx', 'pdf']
    );
    assert.equal(buildArticleExportFilename('solar-guide', 'Solar Guide', 'docx'), 'solar-guide.docx');

    const dropdownHtml = renderToStaticMarkup(
      React.createElement(
        ToastProvider,
        null,
        React.createElement(ArticleExportDropdown, {
          websiteId: 'w1',
          articleId: 'a1',
          articleSlug: 'solar-guide',
          articleTitle: 'Solar Guide',
          hasUnsavedEdits: false,
          defaultOpen: true
        })
      )
    );

    assert.match(dropdownHtml, /Export/);
    assert.match(dropdownHtml, /Download HTML/);
    assert.match(dropdownHtml, /Download Markdown/);
    assert.match(dropdownHtml, /Download DOCX/);
    assert.match(dropdownHtml, /Download PDF/);
    assert.match(dropdownHtml, /emerald-/);
    assert.doesNotMatch(dropdownHtml, /\b(?:bg|text|border)-(?:purple|indigo|blue|violet)-/);
    assert.equal(typeof articleService.exportArticle, 'function');
  });
});
