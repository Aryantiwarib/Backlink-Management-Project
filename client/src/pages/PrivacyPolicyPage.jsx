import React from 'react';
import { Link } from 'react-router-dom';
import {
  Link2,
  ArrowLeft,
  ShieldCheck,
  Lock,
  Mail,
  Search,
  Database,
  Server,
  Trash2,
  FileText
} from 'lucide-react';

export const PRIVACY_POLICY_LAST_UPDATED = 'December 19, 2026';
export const PRIVACY_POLICY_URL = 'https://linkora.sannainnovations.com/privacy-policy';

const CONTACT_EMAIL = import.meta.env?.VITE_PRIVACY_CONTACT_EMAIL?.trim() || '';

const POLICY_SECTIONS = [
  {
    id: 'introduction',
    number: '1',
    title: 'Introduction',
    paragraphs: [
      'This Privacy Policy explains how LINKORA ("LINKORA", "we", "us", or "our") collects, uses, stores, protects, and discloses information when you access or use the LINKORA SEO & Backlink Management platform available at https://linkora.sannainnovations.com (the "Service").',
      'LINKORA is a web-based workspace for managing websites, monitoring backlinks, organizing link-building campaigns and outreach, conducting SEO and keyword research, creating and scheduling articles, and viewing Google Search Console analytics.'
    ]
  },
  {
    id: 'information-we-collect',
    number: '2',
    title: 'Information We Collect',
    paragraphs: [
      'Depending on which features of LINKORA you use, we collect only the information needed to operate your workspace:'
    ],
    bullets: [
      'Account information: full name, email address, hashed password (for email/password accounts), authentication provider type (local or Google), optional Google profile identifier and avatar URL, and account role/status.',
      'Workspace and SEO records: website domains and URLs, ownership verification tokens, backlink records, campaigns, link prospects, outreach contact names/emails/notes, keyword research results, topic clusters, generated/edited articles, scheduled publication records, and uploaded or generated media metadata.',
      'Email outreach metadata: connected Gmail address, basic Google profile name/avatar, email templates, drafted or sent outreach recipients, subjects, rendered message content, Gmail message/thread IDs, open/click event timestamps, and follow-up schedules.',
      'Google Search Console metadata: connected Search Console property identifiers (Domain and URL-prefix properties), permission level, sync timestamps, and Search Analytics metrics (clicks, impressions, average CTR, average position, daily trend rows, top queries, and top pages).',
      'Publishing integration credentials: WordPress site URLs, usernames, and Application Passwords, or Custom API endpoints, header names, API keys/Bearer tokens, and publish history logs.',
      'Billing metadata: subscription plan identifier, billing cycle, usage quota counters, discount token redemptions, and Razorpay subscription/order/payment reference identifiers (masked payment references; full card or bank details are handled directly by Razorpay).',
      'Session and security data: HTTP session identifiers, CSRF tokens, temporary single-use OAuth state nonces, and standard server request metadata required for rate limiting and security enforcement.'
    ]
  },
  {
    id: 'account-registration',
    number: '3',
    title: 'Account Registration and Authentication',
    paragraphs: [
      'You can create a LINKORA account using an email address and password or via "Continue with Google". For password-based accounts, passwords are hashed using bcryptjs before storage and are never stored in plain text.',
      'Sessions are authenticated via secure Express sessions persisted in MongoDB (7-day expiration) or signed bearer authentication tokens with server-side revocation checks. Authenticated requests are protected with CSRF validation and strict per-user ownership checks on every website, campaign, article, and integration record.'
    ]
  },
  {
    id: 'google-account-integration',
    number: '4',
    title: 'Google Account Integration',
    paragraphs: [
      'LINKORA separates Google integrations into distinct, optional OAuth 2.0 consent flows so you only grant permissions for the specific features you choose to connect:',
      'Each OAuth authorization request uses a cryptographically signed, session-bound, single-use state parameter validated on callback to prevent cross-site request forgery, replay, and account-linking attacks. LINKORA has not completed formal Google OAuth verification where unverified app notices apply, and will present consent screens accurately reflecting the scopes requested.'
    ],
    bullets: [
      'Google Sign-In (Authentication): uses basic profile and verified email information strictly to authenticate your LINKORA account or link Google login to a matching verified email address.',
      'Gmail Outreach Connection: separate OAuth flow connected from the Outreach workspace to send outreach emails from your Gmail account.',
      'Google Search Console Connection: separate OAuth flow connected from the Analytics workspace with read-only Search Console scope.'
    ]
  },
  {
    id: 'gmail-api-usage',
    number: '5',
    title: 'Gmail API Access and Usage',
    highlight: 'limited-use',
    paragraphs: [
      'When you connect a Gmail account in LINKORA Outreach, we request the following Google OAuth permissions: https://www.googleapis.com/auth/gmail.send, https://www.googleapis.com/auth/gmail.readonly, https://www.googleapis.com/auth/userinfo.email, and https://www.googleapis.com/auth/userinfo.profile.',
      'How Gmail data is actually used in LINKORA:',
      'LINKORA’s use and transfer to any other app of information received from Google APIs adheres to the Google API Services User Data Policy, including the Limited Use requirements. Specifically, LINKORA does not use Gmail data for advertising, does not sell Gmail data to third parties or data brokers, does not permit unauthorized human reading of Gmail data, and does not feed raw Gmail mailbox messages into third-party AI training.'
    ],
    bullets: [
      'Gmail sending permission (gmail.send): Used strictly to transmit outreach emails and user-scheduled follow-ups triggered directly by you from the LINKORA Outreach composer, bulk outreach tool, or follow-up scheduler via Gmail API users.messages.send.',
      'Gmail reading permission (gmail.readonly): Requested as part of the Gmail OAuth integration scope for future thread/reply status verification; in the current implementation, LINKORA does not automatically download, index, scan, or analyze your personal Gmail inbox messages.',
      'Basic profile & email (userinfo.email, userinfo.profile): Used once during connection to identify and display the connected Gmail sender address, display name, and avatar inside your LINKORA Outreach settings.',
      'Email outreach tracking: LINKORA stores outreach records (recipient, subject, message body, Gmail message/thread IDs) and, when sending tracked emails, records open and click timestamps using signed tracking identifiers.'
    ]
  },
  {
    id: 'google-search-console',
    number: '6',
    title: 'Google Search Console Integration',
    paragraphs: [
      'LINKORA’s Google Search Console integration requests only the single read-only OAuth scope: https://www.googleapis.com/auth/webmasters.readonly (with offline access to refresh expired tokens without repeated sign-ins). No write or property-modification Search Console scopes are requested.',
      'Data retrieved through this integration is used exclusively to:'
    ],
    bullets: [
      'List your verified Search Console properties (Domain and URL-prefix properties) so you can select and link the matching property to an owned LINKORA website.',
      'Retrieve organic search performance reports (total clicks, total impressions, average CTR, average position, daily performance timeseries, top queries, and top pages) across supported date ranges (7 days, 28 days, 3 months, 6 months, or custom range).',
      'Temporarily cache normalized Search Console analytics payloads in MongoDB for up to 60 minutes per query window to reduce redundant API calls while preserving accurate sync timestamps and reporting-delay indicators.'
    ]
  },
  {
    id: 'website-and-seo-data',
    number: '7',
    title: 'Website and SEO Data',
    paragraphs: [
      'All websites, backlink records, campaigns, prospects, keyword research snapshots, topic clusters, generated articles, scheduled publications, and analytics reports inside LINKORA are scoped strictly to the authenticated user account that created them.',
      'When you configure automated publishing to an external WordPress site or Custom API endpoint, URL validation and SSRF safeguards block private/internal IP ranges before outbound publishing requests are sent.'
    ]
  },
  {
    id: 'data-storage-security',
    number: '8',
    title: 'Data Storage and Security',
    paragraphs: [
      'We implement technical and organizational safeguards aligned with the architecture of LINKORA to protect stored data and credentials:'
    ],
    bullets: [
      'Database security: Application data is persisted in MongoDB Atlas. Passwords use bcryptjs salted hashing; sensitive integration secrets (Gmail OAuth access/refresh tokens, Search Console access/refresh tokens, WordPress Application Passwords, and Custom API keys/tokens) are encrypted at rest using AES-256-GCM with server-side environment keys.',
      'Zero credential exposure: Decrypted OAuth tokens and publishing passwords/API keys are excluded from default database projections and are never returned to the frontend browser or logged in plaintext.',
      'Transport & web protections: Production traffic operates over HTTPS with Helmet security headers (including HSTS, CSP, frame protections, and referrer policy), strict CORS origin allowlists, NoSQL query sanitization middleware, HTML/URL XSS sanitization, HttpOnly session cookies, CSRF token enforcement, and rate limiting.'
    ]
  },
  {
    id: 'third-party-providers',
    number: '9',
    title: 'Cloud Services and Third-Party Providers',
    paragraphs: [
      'LINKORA relies on the following external infrastructure and API providers to deliver requested platform functionality:'
    ],
    bullets: [
      'MongoDB Atlas: Managed cloud database storing account records, workspaces, campaigns, encrypted credentials, sessions, and analytics caches.',
      'Cloudflare R2: S3-compatible object storage used for storing and serving uploaded or AI-generated article media assets.',
      'Google APIs (Google Sign-In, Gmail API, Google Search Console API): Used only when initiated or connected by the user for authentication, outreach sending, or Search Console reporting.',
      'OpenAI API: Used only when a user invokes AI-assisted features (AI SEO Assistant, AI email drafting/modification, AI article generation, or AI image generation). LINKORA does not send raw Gmail inbox contents or Google OAuth tokens to OpenAI.',
      'Moz API / DataForSEO: Used to retrieve external domain authority, backlink metrics, SEO snapshots, and keyword research data for domains queried by the user.',
      'Razorpay: Payment processor used for paid subscription billing and one-time image credit purchases, verified via HMAC webhook and checkout signature validation.',
      'User-configured publishing destinations: Your own WordPress websites or Custom REST API servers when you explicitly publish or schedule articles to them.'
    ]
  },
  {
    id: 'data-sharing',
    number: '10',
    title: 'Data Sharing and Disclosure',
    paragraphs: [
      'We do not sell, rent, or trade your personal information, SEO workspace data, or Google API data. Information is shared with third parties only in the specific situations described below:',
      'No mobile information or Google Workspace/Search Console user data is shared with third parties for marketing or promotional purposes.'
    ],
    bullets: [
      'Service providers acting on your instruction: Infrastructure and API providers listed in Section 9 receive only the minimum payload required to execute the action you requested (for example, submitting a domain to Moz/DataForSEO for SEO metrics, sending an email via Google’s Gmail API to the prospect you selected, or pushing a post to your connected WordPress/Custom API endpoint).',
      'Legal compliance & safety: Information may be disclosed if required by applicable law, valid legal process, or to investigate fraud, abuse, or security incidents.'
    ]
  },
  {
    id: 'data-retention',
    number: '11',
    title: 'Data Retention',
    paragraphs: [
      'LINKORA retains data according to functional necessity and automated expiration schedules built into the platform:'
    ],
    bullets: [
      'Account and workspace data (websites, campaigns, prospects, backlinks, outreach history, articles, and billing/usage logs) are retained while your account remains active or until removed.',
      'Authenticated Express sessions expire after 7 days of inactivity/lifetime and are automatically removed by MongoDB TTL indexes.',
      'Single-use OAuth states, revoked-token markers, and Search Console cached analytics expire automatically via MongoDB TTL indexes (Search Console analytics cache TTL is 60 minutes).',
      'Disconnected Google OAuth access tokens and refresh tokens are purged immediately from MongoDB upon disconnection.'
    ]
  },
  {
    id: 'disconnecting-google',
    number: '12',
    title: 'Disconnecting Google Accounts and Revoking Permissions',
    paragraphs: [
      'You remain in full control of any Google account connected to LINKORA and may revoke access at any time through either method below:'
    ],
    bullets: [
      'Inside LINKORA: Use "Disconnect" in Outreach -> Email Settings (for Gmail) or "Disconnect Account" / "Unlink" in Analytics -> Search Console. Disconnecting immediately clears stored encrypted access and refresh tokens, removes linked Search Console property selections, and clears Search Console cache entries for your user account.',
      'From Google: Visit your Google Account security settings at https://myaccount.google.com/permissions, locate LINKORA, and click "Remove Access". Once revoked, LINKORA will mark the connection as revoked and purge stored tokens on its next verification attempt.'
    ]
  },
  {
    id: 'deletion-requests',
    number: '13',
    title: 'Account and Data Deletion Requests',
    paragraphs: [
      'Within LINKORA, authenticated users can directly unlink Google accounts, remove WordPress and Custom API connections, and delete individual workspace items such as websites, campaigns, backlinks, email templates, and scheduled publications.',
      'At this time, automated one-click deletion of an entire LINKORA user account and its historical billing/usage records is not offered directly inside the user interface. To request permanent deletion of your LINKORA account and associated personal data (subject to any billing or legal recordkeeping obligations), please contact us using the channel in Section 17 from the email address registered to your account.'
    ]
  },
  {
    id: 'user-rights',
    number: '14',
    title: 'User Rights',
    paragraphs: [
      'Depending on your jurisdiction, you may have rights to access, correct, export, restrict, or request deletion of your personal data, as well as to withdraw consent for optional Google integrations.',
      'Within LINKORA, you can export articles (HTML, Markdown, DOCX, PDF) and analytics reports (CSV/PDF where supported by your plan), update publishing settings, or disconnect Google accounts at any time. For requests you cannot perform directly in the interface, contact us using the details in Section 17.'
    ]
  },
  {
    id: 'childrens-privacy',
    number: '15',
    title: "Children's Privacy",
    paragraphs: [
      'LINKORA is a business and SEO software platform intended for professional users and is not directed to children under the age of 13 (or the equivalent minimum age required by applicable local law). We do not knowingly collect personal information from children. If you believe a child has provided personal data through the Service, please contact us so we can delete the information promptly.'
    ]
  },
  {
    id: 'changes-to-policy',
    number: '16',
    title: 'Changes to This Privacy Policy',
    paragraphs: [
      'We may update this Privacy Policy periodically to reflect improvements to LINKORA, new integrations, or changes in legal and API compliance requirements. Any updates will be published at https://linkora.sannainnovations.com/privacy-policy with an updated "Last Updated" date at the top of this page.'
    ]
  },
  {
    id: 'contact-information',
    number: '17',
    title: 'Contact Information',
    paragraphs: [
      CONTACT_EMAIL
        ? `For privacy questions, Google API data inquiries, or account deletion requests related to LINKORA (https://linkora.sannainnovations.com), please contact us at ${CONTACT_EMAIL}.`
        : 'For privacy questions, Google API data inquiries, or account deletion requests related to LINKORA (https://linkora.sannainnovations.com), please contact the platform administrator via the verified Support / Developer Contact email published on our Google OAuth consent screen.'
    ]
  }
];

export const PrivacyPolicyPage = () => {
  return (
    <div
      className="min-h-screen bg-[#0B0D10] text-text-primary relative overflow-hidden flex flex-col"
      data-testid="privacy-policy-page"
    >
      {/* Subtle Background Accent Glows matching LINKORA dark theme */}
      <div className="absolute top-0 left-1/2 -translate-x-1/2 w-[640px] h-[360px] bg-emerald-500/5 rounded-full blur-3xl pointer-events-none" />
      <div className="absolute bottom-20 right-10 w-[320px] h-[320px] bg-blue-500/5 rounded-full blur-3xl pointer-events-none" />

      {/* Public Top Navigation Bar */}
      <header className="border-b border-white/[0.06] bg-[#0B0D10]/90 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-4">
          <Link to="/" className="flex items-center gap-2.5 group">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-br from-emerald-400 to-emerald-600 flex items-center justify-center shadow-glow-brand">
              <Link2 className="w-4 h-4 text-black stroke-[2.5]" />
            </div>
            <span className="font-extrabold text-lg tracking-wider text-text-primary">
              LINK<span className="text-emerald-400">ORA</span>
            </span>
          </Link>

          <div className="flex items-center gap-2.5">
            <Link
              to="/login"
              className="px-3 py-1.5 rounded-xl text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-white/[0.04] transition-colors"
            >
              Sign in
            </Link>
            <Link
              to="/"
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-500/15 hover:bg-emerald-500/25 text-emerald-400 border border-emerald-500/30 transition-colors"
            >
              <ArrowLeft className="w-3.5 h-3.5" />
              <span>Return to LINKORA</span>
            </Link>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="flex-1 max-w-4xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-12 relative z-10 space-y-6">
        {/* Hero Card */}
        <div className="surface-card rounded-2xl p-6 sm:p-8 border border-white/[0.08] bg-[#15191E] shadow-elevated space-y-4">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/25 font-semibold">
              <ShieldCheck className="w-3.5 h-3.5" />
              Public Legal & Data Notice
            </span>
            <span className="text-text-muted font-mono text-[11px]">
              Last Updated: {PRIVACY_POLICY_LAST_UPDATED}
            </span>
          </div>

          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-text-primary">
            LINKORA Privacy Policy
          </h1>

          <p className="text-sm text-text-secondary leading-relaxed">
            This Privacy Policy describes how{' '}
            <span className="text-text-primary font-medium">https://linkora.sannainnovations.com</span>{' '}
            handles account credentials, website and SEO analytics, Cloudflare R2 media assets, and Google OAuth integrations (Google Sign-In, Gmail Outreach, and Google Search Console).
          </p>

          {/* Quick Architecture Highlights */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2">
            <div className="p-3 rounded-xl bg-[#0B0D10] border border-white/[0.06] flex items-start gap-2.5">
              <Lock className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs">
                <div className="font-semibold text-text-primary">AES-256-GCM Encrypted</div>
                <div className="text-text-muted mt-0.5">OAuth tokens & publishing secrets encrypted at rest</div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#0B0D10] border border-white/[0.06] flex items-start gap-2.5">
              <Mail className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs">
                <div className="font-semibold text-text-primary">Gmail Limited Use</div>
                <div className="text-text-muted mt-0.5">Used solely for user-initiated outreach sending</div>
              </div>
            </div>
            <div className="p-3 rounded-xl bg-[#0B0D10] border border-white/[0.06] flex items-start gap-2.5">
              <Search className="w-4 h-4 text-emerald-400 flex-shrink-0 mt-0.5" />
              <div className="text-xs">
                <div className="font-semibold text-text-primary">Search Console Read-Only</div>
                <div className="text-text-muted mt-0.5">Strict webmasters.readonly analytics scope</div>
              </div>
            </div>
          </div>
        </div>

        {/* Table of Contents */}
        <nav
          aria-label="Privacy Policy sections"
          className="surface-card rounded-2xl p-5 border border-white/[0.06] bg-[#111419]"
        >
          <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider text-text-muted mb-3">
            <FileText className="w-3.5 h-3.5 text-emerald-400" />
            <span>Contents</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-x-4 gap-y-1.5 text-xs">
            {POLICY_SECTIONS.map((section) => (
              <a
                key={section.id}
                href={`#${section.id}`}
                className="text-text-secondary hover:text-emerald-400 transition-colors truncate py-0.5"
              >
                {section.number}. {section.title}
              </a>
            ))}
          </div>
        </nav>

        {/* Policy Sections */}
        <div className="space-y-4">
          {POLICY_SECTIONS.map((section) => (
            <section
              key={section.id}
              id={section.id}
              className="surface-card rounded-2xl p-6 border border-white/[0.06] bg-[#15191E] space-y-3 scroll-mt-20"
            >
              <h2 className="text-base sm:text-lg font-bold text-text-primary flex items-center gap-2">
                <span className="inline-flex items-center justify-center w-6 h-6 rounded-lg bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 text-xs font-mono flex-shrink-0">
                  {section.number}
                </span>
                <span>{section.title}</span>
              </h2>

              {section.paragraphs?.map((text, idx) => (
                <p key={idx} className="text-xs sm:text-sm text-text-secondary leading-relaxed">
                  {text}
                </p>
              ))}

              {section.bullets && (
                <ul className="space-y-2 pt-1">
                  {section.bullets.map((bullet, idx) => (
                    <li
                      key={idx}
                      className="flex items-start gap-2.5 text-xs sm:text-sm text-text-secondary leading-relaxed"
                    >
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 mt-2 flex-shrink-0" />
                      <span>{bullet}</span>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          ))}
        </div>

        {/* Bottom Return Action */}
        <div className="p-5 rounded-2xl bg-[#111419] border border-white/[0.06] flex flex-col sm:flex-row items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 text-xs text-text-muted">
            <Database className="w-4 h-4 text-emerald-400 flex-shrink-0" />
            <span>
              Policy URL:{' '}
              <code className="text-text-secondary font-mono">{PRIVACY_POLICY_URL}</code>
            </span>
          </div>

          <Link
            to="/"
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-500 hover:bg-emerald-400 text-black transition-colors"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>Return to LINKORA</span>
          </Link>
        </div>
      </main>

      {/* Public Footer */}
      <footer className="border-t border-white/[0.06] py-5 px-4 sm:px-6 text-xs text-text-muted relative z-10">
        <div className="max-w-4xl mx-auto flex flex-col sm:flex-row items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Server className="w-3.5 h-3.5 text-emerald-400" />
            <span className="font-semibold text-text-secondary">LINKORA</span>
            <span>• SEO & Backlink Management Platform</span>
          </div>
          <div className="flex items-center gap-4">
            <Link to="/login" className="hover:text-emerald-400 transition-colors">
              Sign in
            </Link>
            <Link to="/signup" className="hover:text-emerald-400 transition-colors">
              Create account
            </Link>
            <span className="text-emerald-400 font-medium">Privacy Policy</span>
          </div>
        </div>
      </footer>
    </div>
  );
};

export default PrivacyPolicyPage;
