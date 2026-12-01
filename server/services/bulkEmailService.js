import OpenAI from 'openai';
import crypto from 'crypto';
import mongoose from 'mongoose';
import OutreachEmail, { OUTREACH_PROCESSING_LEASE_MS } from '../models/OutreachEmail.js';
import EmailActivity from '../models/EmailActivity.js';
import CampaignProspectAssignment from '../models/CampaignProspectAssignment.js';
import ConnectedEmailAccount from '../models/ConnectedEmailAccount.js';
import Prospect from '../models/Prospect.js';
import { gmailService } from './email/gmailService.js';
import {
  buildActiveRecipientLockKey,
  isAmbiguousGmailOutcome,
  persistConfirmedGmailDelivery
} from './email/emailAccountingHelper.js';

export const BULK_EMAIL_PURPOSES = [
  'Backlink Request',
  'Guest Post',
  'Link Insertion',
  'Collaboration',
  'Partnership',
  'Follow-up',
  'Custom',
  // Direct campaign types supported as purposes
  'Guest Posting',
  'Directory Submission',
  'Resource Page Outreach',
  'Competitor Link Acquisition',
  'Broken Link Building',
  'General Link Building',
  'Digital PR'
];

export const BULK_EMAIL_TONES = [
  'Professional',
  'Friendly',
  'Formal',
  'Persuasive',
  'Casual',
  'Natural and Human',
  'Confident'
];

export const BULK_EMAIL_LENGTHS = ['Short', 'Medium', 'Detailed'];

export const SUPPORTED_PLACEHOLDERS = [
  '{{recipient_name}}',
  '{{company_name}}',
  '{{website_domain}}',
  '{{sender_name}}',
  '{{your_website}}'
];

/**
 * Initialize OpenAI client if API key is present in environment
 */
function getOpenAIClient() {
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || apiKey === 'your_openai_api_key_here') {
    return null;
  }
  return new OpenAI({ apiKey });
}

/**
 * High-quality deterministic fallback template generator
 * Context-aware: incorporates campaign purpose, niche, keywords, and description.
 * Used when offline, during tests, or when OpenAI API key is unavailable.
 */
export function generateFallbackCommonTemplate({
  purpose = 'Backlink Request',
  tone = 'Professional',
  length = 'Medium',
  customInstructions = '',
  yourWebsite = 'our website',
  senderName = 'The Team',
  campaignName = '',
  campaignType = '',
  campaignDescription = '',
  objective = '',
  niche = '',
  targetKeywords = []
}) {
  const isShort = length === 'Short';
  const isDetailed = length === 'Detailed';
  const websiteRef = yourWebsite || 'our website';
  const signoff = senderName ? `Best regards,\n${senderName}` : 'Best regards,\nContent & Partnerships';

  // Normalize keywords array or comma-separated string
  let kwList = [];
  if (Array.isArray(targetKeywords)) {
    kwList = targetKeywords.filter((k) => k && typeof k === 'string' && k.trim()).map((k) => k.trim());
  } else if (typeof targetKeywords === 'string' && targetKeywords.trim()) {
    kwList = targetKeywords.split(',').map((k) => k.trim()).filter(Boolean);
  }
  const keywordsText = kwList.length > 0 ? kwList.slice(0, 3).join(' and ') : '';
  const cleanNiche = (niche || '').trim();

  // Normalize effective purpose/campaign type
  const effectivePurpose = campaignType || purpose;

  let subject = '';
  let body = '';

  switch (effectivePurpose) {
    case 'Guest Post':
    case 'Guest Posting':
      subject = cleanNiche
        ? `Guest contribution idea on ${cleanNiche} for {{website_domain}}`
        : `Guest contribution idea for {{website_domain}}`;
      if (isShort) {
        body = `Hi {{recipient_name}},\n\nI’ve been reading {{company_name}}'s recent publications${cleanNiche ? ` in the ${cleanNiche} space` : ''} on {{website_domain}} and would love to contribute an original, high-value guide tailored to your audience.\n\nCould I send over 2-3 specific headline ideas${keywordsText ? ` around ${keywordsText}` : ''} for your review?\n\n${signoff}`;
      } else if (isDetailed) {
        body = `Hi {{recipient_name}},\n\nI’m reaching out because I follow {{company_name}} and truly appreciate the quality of insights you publish on {{website_domain}}${cleanNiche ? ` regarding ${cleanNiche}` : ''}.\n\nWe recently published comprehensive research at ${websiteRef}${keywordsText ? ` analyzing ${keywordsText}` : ''} and I’d love to write an exclusive, in-depth guest article for your blog covering actionable strategies and real-world takeaways that your readers will find valuable.\n\nI've outlined a few headline concepts tailored specifically for your audience. Would you be open to reviewing a short outline?\n\n${signoff}`;
      } else {
        body = `Hi {{recipient_name}},\n\nI’ve been following {{company_name}} and really enjoy your content on {{website_domain}}${cleanNiche ? ` covering ${cleanNiche}` : ''}.\n\nOur team at ${websiteRef} recently explored key insights${keywordsText ? ` around ${keywordsText}` : ''}, and I’d love to write a fresh, practical guest article for your blog. Based on what resonates most with your readers, I have 2-3 specific topic proposals ready.\n\nWould you be open to taking a look at a brief pitch?\n\n${signoff}`;
      }
      break;

    case 'Broken Link Building':
      subject = `Broken link note regarding {{website_domain}}`;
      if (isShort) {
        body = `Hi {{recipient_name}},\n\nI was browsing {{website_domain}} and noticed a broken link on one of your ${cleanNiche || 'resource'} pages.\n\nWe recently published an updated, free resource on ${websiteRef} that covers the same ground. Would you like me to send over the link so your team can update it?\n\n${signoff}`;
      } else {
        body = `Hi {{recipient_name}},\n\nI was going through your articles on {{website_domain}} and really appreciated {{company_name}}'s coverage of ${cleanNiche || 'industry topics'}.\n\nWhile reading, I noticed one of the reference links on your page seems to be dead. We recently released an updated, comprehensive guide at ${websiteRef}${keywordsText ? ` with the latest findings on ${keywordsText}` : ''} that could serve as a seamless replacement.\n\nWould you be interested in taking a look?\n\n${signoff}`;
      }
      break;

    case 'Resource Page Outreach':
    case 'Link Insertion':
      subject = cleanNiche
        ? `Resource suggestion on ${cleanNiche} for {{website_domain}}`
        : `Quick resource suggestion for {{website_domain}}`;
      if (isShort) {
        body = `Hi {{recipient_name}},\n\nI came across your published guide on {{website_domain}} and noticed you cover relevant ${cleanNiche || 'industry'} solutions. We recently published an updated, free resource on ${websiteRef} that your readers would love.\n\nWould you be open to linking to it in your article?\n\n${signoff}`;
      } else if (isDetailed) {
        body = `Hi {{recipient_name}},\n\nI was reading through your insightful articles on {{website_domain}} and wanted to thank you for maintaining such a helpful resource for the community.\n\nIn your guide, you reference key benchmarks${cleanNiche ? ` in ${cleanNiche}` : ' in our space'}. We recently released an updated, data-backed guide on ${websiteRef}${keywordsText ? ` focusing on ${keywordsText}` : ''} that provides actionable step-by-step solutions and updated metrics.\n\nI think it would make a great complementary resource for your readers. Would you be open to taking a quick look?\n\n${signoff}`;
      } else {
        body = `Hi {{recipient_name}},\n\nI was exploring {{website_domain}} and really enjoyed your thorough coverage of ${cleanNiche || 'industry'} best practices.\n\nWe recently created an in-depth reference guide on ${websiteRef}${keywordsText ? ` highlighting key strategies around ${keywordsText}` : ''} with new data and actionable checklists that enriches that topic.\n\nWould you consider adding a quick link to it so your readers have access to the latest data?\n\n${signoff}`;
      }
      break;

    case 'Competitor Link Acquisition':
      subject = cleanNiche
        ? `Alternative ${cleanNiche} reference for {{company_name}}`
        : `Alternative resource for {{company_name}}'s readers`;
      body = `Hi {{recipient_name}},\n\nI came across {{company_name}}'s guide on {{website_domain}} covering ${cleanNiche || 'industry tools'}.\n\nWe recently released a comprehensive comparison and benchmark analysis on ${websiteRef}${keywordsText ? ` exploring ${keywordsText}` : ''} that offers unique insights for your readers.\n\nWould you consider adding it as an additional perspective in your article?\n\n${signoff}`;
      break;

    case 'Digital PR':
      subject = `New ${cleanNiche || 'industry'} insights for {{website_domain}}`;
      body = `Hi {{recipient_name}},\n\nI follow {{company_name}}'s coverage of ${cleanNiche || 'industry trends'} on {{website_domain}}.\n\nOur team at ${websiteRef} just completed a proprietary research study${keywordsText ? ` analyzing ${keywordsText}` : ''} with exclusive findings that your readers would find timely.\n\nWould you be interested in an early look at the data points or an exclusive quote for upcoming stories?\n\n${signoff}`;
      break;

    case 'Directory Submission':
      subject = `Directory listing submission for {{website_domain}}`;
      body = `Hi {{recipient_name}},\n\nI'm reaching out from ${websiteRef}. We've built an active platform in the ${cleanNiche || 'software'} space and would love to submit our site for inclusion in {{company_name}}'s directory on {{website_domain}}.\n\nCould you let me know the best way to submit our listing details for editorial review?\n\n${signoff}`;
      break;

    case 'Collaboration':
    case 'Partnership':
      subject = `Collaboration proposal: {{company_name}} & ${websiteRef}`;
      if (isShort) {
        body = `Hi {{recipient_name}},\n\nI admire what {{company_name}} is building at {{website_domain}}${cleanNiche ? ` in ${cleanNiche}` : ''}. I think there’s a great opportunity for our teams to collaborate on co-marketing and valuable content initiatives.\n\nWould you be open to a quick 10-minute chat this week?\n\n${signoff}`;
      } else {
        body = `Hi {{recipient_name}},\n\nI’ve been following {{company_name}}’s work on {{website_domain}} and see strong alignment between our respective audiences${cleanNiche ? ` in ${cleanNiche}` : ''}.\n\nAt ${websiteRef}, we're looking to partner with forward-thinking teams for co-marketing, shared editorial features, and reciprocal value creation${keywordsText ? ` around ${keywordsText}` : ''}.\n\nDo you have a few minutes this week to explore how we can collaborate?\n\n${signoff}`;
      }
      break;

    case 'Follow-up':
      subject = `Quick follow-up regarding {{website_domain}}`;
      body = `Hi {{recipient_name}},\n\nJust wanted to follow up quickly on my note from last week in case it got buried in your inbox.\n\nWe’d still love to collaborate with {{company_name}} or contribute to {{website_domain}} if this is something of interest.\n\nLet me know if you'd like me to send over more details!\n\n${signoff}`;
      break;

    case 'Custom':
    case 'General Link Building':
    case 'Backlink Request':
    default:
      subject = cleanNiche
        ? `Content partnership idea on ${cleanNiche} for {{website_domain}}`
        : `Content partnership idea for {{website_domain}}`;
      if (isShort) {
        body = `Hi {{recipient_name}},\n\nI came across {{company_name}} on {{website_domain}} and noticed your focus on high-quality ${cleanNiche || 'industry'} guides.\n\nWe recently created an authoritative resource on ${websiteRef}${keywordsText ? ` covering ${keywordsText}` : ''} that directly complements your content. Would you be open to referencing it in your post?\n\n${signoff}`;
      } else if (isDetailed) {
        body = `Hi {{recipient_name}},\n\nI've been following {{website_domain}} and really appreciate the actionable insights {{company_name}} shares with readers${cleanNiche ? ` on ${cleanNiche}` : ''}.\n\nWhile reading your recent articles, I noticed you frequently link to helpful industry studies. We recently completed a comprehensive analysis at ${websiteRef}${keywordsText ? ` packed with unique data points on ${keywordsText}` : ''} and practical takeaways.\n\nI believe it would add direct value to your audience as an additional reference. Would you be open to taking a look and considering a link?\n\n${signoff}`;
      } else {
        body = `Hi {{recipient_name}},\n\nI was reading through {{company_name}}'s articles on {{website_domain}} and noticed your excellent coverage of key ${cleanNiche || 'industry'} topics.\n\nWe recently published an in-depth piece on ${websiteRef}${keywordsText ? ` exploring ${keywordsText}` : ''} that provides updated data and actionable tips. I thought it might make a valuable addition to your resources.\n\nWould you be open to taking a quick look?\n\n${signoff}`;
      }
      break;
  }

  if (customInstructions && customInstructions.trim()) {
    body = body.replace(
      `Would you be open to`,
      `Specifically regarding ${customInstructions.trim().slice(0, 80)}, would you be open to`
    );
  }

  return { subject, body };
}

/**
 * Generate ONE common email template with dynamic placeholders using OpenAI or deterministic fallback
 */
export async function generateCommonTemplate({
  purpose = 'Backlink Request',
  tone = 'Professional',
  length = 'Medium',
  customInstructions = '',
  yourWebsite = '',
  senderName = '',
  campaignName = '',
  campaignType = '',
  campaignDescription = '',
  objective = '',
  niche = '',
  targetKeywords = []
}) {
  const openai = getOpenAIClient();

  if (!openai) {
    return generateFallbackCommonTemplate({
      purpose,
      tone,
      length,
      customInstructions,
      yourWebsite,
      senderName,
      campaignName,
      campaignType,
      campaignDescription,
      objective,
      niche,
      targetKeywords
    });
  }

  let kwList = [];
  if (Array.isArray(targetKeywords)) {
    kwList = targetKeywords.filter((k) => k && typeof k === 'string' && k.trim()).map((k) => k.trim());
  } else if (typeof targetKeywords === 'string' && targetKeywords.trim()) {
    kwList = targetKeywords.split(',').map((k) => k.trim()).filter(Boolean);
  }
  const keywordsFormatted = kwList.length > 0 ? kwList.join(', ') : '';

  const prompt = `You are an expert outreach copywriter for LINKORA. Generate ONE common email template for bulk link-building and outreach.

CRITICAL REQUIREMENTS:
1. Dynamic Placeholders:
   You MUST use the exact placeholder tokens:
   - {{recipient_name}} for the recipient's first name
   - {{company_name}} for the recipient's company or brand
   - {{website_domain}} for the recipient's domain name (e.g. techcrunch.com)
   - {{sender_name}} for the sender's full name
   - {{your_website}} for the sender's website domain

2. Greeting Rule:
   Start the email body strictly with:
   "Hi {{recipient_name}}," or "Hello {{recipient_name}},"
   This allows our personalization engine to cleanly fallback to a neutral greeting ("Hi there," or "Hi [Domain] Team,") if the recipient name is not known.

3. Campaign & Context:
   - Campaign Name: ${campaignName || 'N/A'}
   - Campaign Type / Purpose: ${campaignType || purpose}
   ${niche ? `- Target Niche / Industry: "${niche}"` : ''}
   ${keywordsFormatted ? `- Target Keywords / Focus: ${keywordsFormatted}` : ''}
   ${campaignDescription || objective ? `- Campaign Objective / Description: "${campaignDescription || objective}"` : ''}
   - Desired Tone: ${tone}
   - Length: ${length} (Short = 50-90 words, Medium = 100-150 words, Detailed = 160-230 words)
   - Sender Name: ${senderName || 'The Team'}
   - Sender Website: ${yourWebsite || 'our website'}
   ${customInstructions ? `- Custom Instructions from User: "${customInstructions}"` : ''}

4. Quality Rules:
   - Incorporate the campaign niche and target keywords naturally into the message.
   - Do NOT use generic buzzword clichés like "I hope this email finds you well" or "My name is X and I am writing because...".
   - Keep it natural, human, authentic, and direct.
   - Return clean plain text without Markdown asterisks or bolding.

5. JSON Output Format:
   Respond ONLY with valid JSON with two string keys:
   {
     "subject": "The email subject line containing placeholders where appropriate",
     "body": "The email body containing placeholders and clean paragraph breaks"
   }`;

  try {
    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: 'You are an outreach copywriting engine that outputs structured JSON.'
        },
        { role: 'user', content: prompt }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.7,
      max_tokens: 600
    });

    const content = response.choices?.[0]?.message?.content?.trim();
    if (content) {
      const parsed = JSON.parse(content);
      if (parsed.subject && parsed.body) {
        return {
          subject: String(parsed.subject).trim(),
          body: String(parsed.body).trim()
        };
      }
    }
  } catch (err) {
    console.warn('[bulkEmailService] OpenAI generation failed, falling back:', err.message);
  }

  return generateFallbackCommonTemplate({
    purpose,
    tone,
    length,
    customInstructions,
    yourWebsite,
    senderName,
    campaignName,
    campaignType,
    campaignDescription,
    objective,
    niche,
    targetKeywords
  });
}

/**
 * Modify an existing common email template using 1-click actions or custom instructions
 */
export async function modifyCommonTemplate({
  subject = '',
  body = '',
  action = 'Make Shorter',
  tone = '',
  customInstructions = '',
  yourWebsite = '',
  senderName = ''
}) {
  const openai = getOpenAIClient();

  if (!openai) {
    // Deterministic fallback modifier
    let newSubject = subject;
    let newBody = body;

    switch (action) {
      case 'Make Shorter': {
        const lines = newBody.split('\n\n');
        if (lines.length > 2) {
          newBody = [lines[0], lines[lines.length - 1]].join('\n\n');
        }
        break;
      }
      case 'Make Longer': {
        newBody = newBody.replace(
          '{{company_name}}',
          '{{company_name}}, particularly noting your recent impactful coverage'
        );
        break;
      }
      case 'More Professional': {
        newBody = newBody
          .replace(/Hey /g, 'Dear ')
          .replace(/love to/g, 'would appreciate the opportunity to')
          .replace(/take a look/g, 'review our proposal');
        break;
      }
      case 'More Persuasive': {
        newBody = newBody.replace(
          'Would you be open',
          'This would provide your readers with immediate, actionable value and updated data. Would you be open'
        );
        break;
      }
      case 'More Natural': {
        newBody = newBody
          .replace(/Dear /g, 'Hi ')
          .replace(/I am writing to/g, 'Wanted to quickly ask if');
        break;
      }
      case 'Improve Subject Line': {
        newSubject = `Quick thought for {{website_domain}}`;
        break;
      }
      case 'Improve Opening Line': {
        newBody = newBody.replace(
          /Hi \{\{recipient_name\}\},\n\n[^\n]+/,
          'Hi {{recipient_name}},\n\nI was just going through {{website_domain}} and really appreciated your recent work.'
        );
        break;
      }
      case 'Improve Call to Action': {
        newBody = newBody.replace(
          /Would you be open[^\n]+\n\n/i,
          'Do you have 2 minutes this week to see if this is a good fit?\n\n'
        );
        break;
      }
      case 'Change Tone': {
        if (tone) {
          newBody = `${newBody}\n\n[Adjusted for ${tone} tone]`;
        }
        break;
      }
      case 'Custom Instructions':
      default: {
        if (customInstructions) {
          newBody = `${newBody}\n\nPS: ${customInstructions}`;
        }
        break;
      }
    }

    return { subject: newSubject, body: newBody };
  }

  const prompt = `You are an expert outreach copywriter for LINKORA. Modify the provided outreach email template according to the requested action.

ORIGINAL TEMPLATE:
Subject: ${subject}
Body:
${body}

MODIFICATION REQUEST:
- Action: ${action}
${tone ? `- Target Tone: ${tone}` : ''}
${customInstructions ? `- User Instructions: "${customInstructions}"` : ''}

CRITICAL RULES:
1. You MUST PRESERVE all dynamic placeholders:
   - {{recipient_name}}
   - {{company_name}}
   - {{website_domain}}
   - {{sender_name}}
   - {{your_website}}
2. Preserve the greeting pattern ("Hi {{recipient_name}}," or "Hello {{recipient_name}},") so fallback replacement works.
3. Keep the output as clean plain text with no Markdown formatting symbols (**bold**, *italics*).
4. Return ONLY valid JSON:
   {
     "subject": "Modified subject line with placeholders",
     "body": "Modified email body with placeholders"
   }`;

  try {
    const response = await openai.chat.completions.create({
      model: 'gpt-4o-mini',
      messages: [
        {
          role: 'system',
          content: 'You are an email template editor that outputs structured JSON.'
        },
        { role: 'user', content: prompt }
      ],
      response_format: { type: 'json_object' },
      temperature: 0.6,
      max_tokens: 600
    });

    const content = response.choices?.[0]?.message?.content?.trim();
    if (content) {
      const parsed = JSON.parse(content);
      if (parsed.subject && parsed.body) {
        return {
          subject: String(parsed.subject).trim(),
          body: String(parsed.body).trim()
        };
      }
    }
  } catch (err) {
    console.warn('[bulkEmailService] OpenAI modify failed, falling back:', err.message);
  }

  return { subject, body };
}

/**
 * Cleanly personalizes subject and body for a single prospect.
 * Handles missing recipient names with natural neutral greetings.
 */
export function personalizeForProspect({
  subjectTemplate = '',
  bodyTemplate = '',
  prospect = {},
  yourWebsite = '',
  senderName = '',
  campaignName = ''
}) {
  const p = prospect.prospect || prospect;
  const domain = (p.prospectDomain || p.domain || '').trim().toLowerCase();

  // Resolve recipient contact name
  let rawName = (p.contactName || prospect.contactName || '').trim();
  if (!rawName && p.contactEmails && p.contactEmails.length > 0) {
    const firstNamed = p.contactEmails.find((c) => c && c.name && c.name.trim());
    if (firstNamed) rawName = firstNamed.name.trim();
  }

  // Derive recipient company name
  let company = (p.companyName || prospect.companyName || '').trim();
  if (!company && domain) {
    const namePart = domain.split('.')[0];
    company = namePart.charAt(0).toUpperCase() + namePart.slice(1);
  }
  if (!company) company = 'your team';

  // Resolve contact email
  let recipientEmail = (p.contactEmail || prospect.contactEmail || '').trim().toLowerCase();
  if (!recipientEmail && p.contactEmails && p.contactEmails.length > 0) {
    const firstWithEmail = p.contactEmails.find((c) => c && c.email);
    if (firstWithEmail) recipientEmail = firstWithEmail.email.trim().toLowerCase();
  }

  const effectiveYourWebsite = (yourWebsite || 'our website').trim();
  const effectiveSenderName = (senderName || 'The Team').trim();
  const effectiveDomain = domain || 'your website';

  // Support per-prospect subject or body override if user customized this specific email
  let renderedSubject = (prospect.customSubject || prospect.subject || subjectTemplate || '').trim();
  let renderedBody = (prospect.customBody || prospect.body || bodyTemplate || '').trim();

  // 1. GREETING & RECIPIENT NAME RESOLUTION:
  // If recipient name is missing or empty, replace "Hi {{recipient_name}}," with neutral greeting ("Hi there," or "Hi [Domain] Team,")
  if (rawName) {
    // Normal replacement when name exists
    renderedSubject = renderedSubject
      .replace(/\{\{\s*recipient_name\s*\}\}/gi, rawName)
      .replace(/\{\{\s*contact_name\s*\}\}/gi, rawName)
      .replace(/\{\{\s*contactName\s*\}\}/gi, rawName);

    renderedBody = renderedBody
      .replace(/\{\{\s*recipient_name\s*\}\}/gi, rawName)
      .replace(/\{\{\s*contact_name\s*\}\}/gi, rawName)
      .replace(/\{\{\s*contactName\s*\}\}/gi, rawName);
  } else {
    // Missing recipient name: use neutral greeting instead of an empty space or broken "Hi ,"
    const teamGreeting = company && company !== 'your team' ? `${company} Team` : (domain ? `${domain} Team` : 'there');

    renderedBody = renderedBody
      // Patterns: "Hi {{recipient_name}}," -> "Hi [Company] Team," or "Hi there,"
      .replace(/Hi\s+\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}\s*,/gi, `Hi ${teamGreeting},`)
      .replace(/Hello\s+\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}\s*,/gi, `Hello ${teamGreeting},`)
      .replace(/Dear\s+\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}\s*,/gi, `Dear ${teamGreeting},`)
      .replace(/Hey\s+\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}\s*,/gi, `Hey there,`)
      // Any remaining standalone {{recipient_name}}
      .replace(/\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}/gi, 'there');

    renderedSubject = renderedSubject
      .replace(/\{\{\s*(?:recipient_name|contact_name|contactName)\s*\}\}/gi, company || effectiveDomain);
  }

  // 2. COMPANY NAME & ALIASES
  renderedSubject = renderedSubject
    .replace(/\{\{\s*company_name\s*\}\}/gi, company)
    .replace(/\{\{\s*companyName\s*\}\}/gi, company)
    .replace(/\{\{\s*company\s*\}\}/gi, company);
  renderedBody = renderedBody
    .replace(/\{\{\s*company_name\s*\}\}/gi, company)
    .replace(/\{\{\s*companyName\s*\}\}/gi, company)
    .replace(/\{\{\s*company\s*\}\}/gi, company);

  // 3. WEBSITE DOMAIN & ALIASES
  renderedSubject = renderedSubject
    .replace(/\{\{\s*website_domain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*prospectDomain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*domain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*website\s*\}\}/gi, effectiveDomain);
  renderedBody = renderedBody
    .replace(/\{\{\s*website_domain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*prospectDomain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*domain\s*\}\}/gi, effectiveDomain)
    .replace(/\{\{\s*website\s*\}\}/gi, effectiveDomain);

  // 4. SENDER NAME & ALIASES
  renderedSubject = renderedSubject
    .replace(/\{\{\s*sender_name\s*\}\}/gi, effectiveSenderName)
    .replace(/\{\{\s*senderName\s*\}\}/gi, effectiveSenderName)
    .replace(/\{\{\s*sender\s*\}\}/gi, effectiveSenderName);
  renderedBody = renderedBody
    .replace(/\{\{\s*sender_name\s*\}\}/gi, effectiveSenderName)
    .replace(/\{\{\s*senderName\s*\}\}/gi, effectiveSenderName)
    .replace(/\{\{\s*sender\s*\}\}/gi, effectiveSenderName);

  // 5. YOUR WEBSITE & ALIASES
  renderedSubject = renderedSubject
    .replace(/\{\{\s*your_website\s*\}\}/gi, effectiveYourWebsite)
    .replace(/\{\{\s*websiteName\s*\}\}/gi, effectiveYourWebsite);
  renderedBody = renderedBody
    .replace(/\{\{\s*your_website\s*\}\}/gi, effectiveYourWebsite)
    .replace(/\{\{\s*websiteName\s*\}\}/gi, effectiveYourWebsite);

  // 6. CAMPAIGN NAME & ALIASES (if present in template)
  if (campaignName) {
    renderedSubject = renderedSubject
      .replace(/\{\{\s*campaignName\s*\}\}/gi, campaignName)
      .replace(/\{\{\s*campaign\s*\}\}/gi, campaignName);
    renderedBody = renderedBody
      .replace(/\{\{\s*campaignName\s*\}\}/gi, campaignName)
      .replace(/\{\{\s*campaign\s*\}\}/gi, campaignName);
  }

  // Final cleanup of any unmapped {{...}} tokens
  renderedSubject = renderedSubject.replace(/\{\{\s*[\w.-]+\s*\}\}/g, '').trim();
  renderedBody = renderedBody.replace(/\{\{\s*[\w.-]+\s*\}\}/g, '').trim();

  return {
    prospectId: String(p._id || p.id || prospect.id || ''),
    assignmentId: prospect.assignmentId ? String(prospect.assignmentId) : null,
    domain: effectiveDomain,
    companyName: company,
    recipientName: rawName || teamGreetingFallback(company, domain),
    hasName: Boolean(rawName),
    recipientEmail,
    subject: renderedSubject,
    body: renderedBody,
    isCustomized: Boolean(prospect.customSubject || prospect.customBody)
  };
}

function teamGreetingFallback(company, domain) {
  if (company && company !== 'your team') return `${company} Team`;
  if (domain) return `${domain} Team`;
  return 'Team';
}

/**
 * Format plain text into clean, modern email HTML
 */
function formatHtmlEmail(text) {
  const paragraphs = text.split(/\n\s*\n/).filter(Boolean);
  const htmlParagraphs = paragraphs.map((p) => {
    const formatted = p.replace(/\n/g, '<br />');
    return `<p style="margin: 0 0 16px 0; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; font-size: 14px; line-height: 1.6; color: #1f2937;">${formatted}</p>`;
  });

  return `<!DOCTYPE html>
<html>
<head><meta charset="utf-8" /></head>
<body style="margin: 0; padding: 20px; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background-color: #ffffff;">
${htmlParagraphs.join('\n')}
</body>
</html>`;
}

/**
 * Delay execution for rate limit pacing
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Send personalized individual emails in bulk to all selected prospects.
 * Never groups recipients in CC/BCC. Reuses existing Gmail OAuth integration.
 */
export async function sendBulkEmails({
  userId,
  websiteId,
  campaignId = null,
  subjectTemplate = '',
  bodyTemplate = '',
  prospects = [],
  senderName = '',
  yourWebsite = '',
  campaignName = '',
  allowDuplicate = false,
  batchId = null,
  quotaReserved = false,
  progressTracker = null
}) {
  if (!prospects || prospects.length === 0) {
    const err = new Error('No prospects selected for bulk sending.');
    err.status = 400;
    throw err;
  }

  // 1. Verify user's connected Gmail account
  const account = await ConnectedEmailAccount.findOne({
    userId,
    provider: 'gmail',
    status: 'connected'
  });

  if (!account) {
    const err = new Error(
      'No active Gmail account is connected. Please connect your Gmail account in Email Settings before sending.'
    );
    err.status = 400;
    err.code = 'EMAIL_NOT_CONNECTED';
    throw err;
  }

  const isLiveMongo = mongoose.connection?.readyState === 1;
  const results = [];
  const seenRecipientsInBatch = new Set();
  let sentCount = 0;
  let failedCount = 0;
  let ambiguousCount = 0;
  let duplicateCount = 0;

  // Process sequentially with 200ms delay to respect Gmail rate limits
  for (let i = 0; i < prospects.length; i++) {
    const rawProspect = prospects[i];
    const personalized = personalizeForProspect({
      subjectTemplate,
      bodyTemplate,
      prospect: rawProspect,
      yourWebsite,
      senderName: senderName || account.metadata?.name || '',
      campaignName
    });

    const recipientEmail = (personalized.recipientEmail || '').trim().toLowerCase();

    // Check if valid email address exists
    if (!recipientEmail || !recipientEmail.includes('@')) {
      failedCount++;
      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail: recipientEmail || 'missing@recipient.domain',
        status: 'failed',
        error: 'Missing or invalid recipient email address.',
        emailId: null
      });
      continue;
    }

    // Deduplicate identical recipients within the same bulk request unless explicitly allowed
    if (!allowDuplicate && seenRecipientsInBatch.has(recipientEmail)) {
      duplicateCount++;
      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail,
        status: 'skipped',
        error: 'Skipped: Duplicate recipient within this bulk send request.',
        emailId: null
      });
      continue;
    }

    // Check for duplicate, active in-flight, or ambiguous sends in persistent store
    if (!allowDuplicate && (isLiveMongo || OutreachEmail.findOne !== mongoose.Model.findOne)) {
      try {
        const pId = mongoose.Types.ObjectId.isValid(personalized.prospectId)
          ? new mongoose.Types.ObjectId(personalized.prospectId)
          : null;
        const cId = campaignId && mongoose.Types.ObjectId.isValid(campaignId)
          ? new mongoose.Types.ObjectId(campaignId)
          : null;

        const duplicateQuery = {
          userId,
          recipientEmail,
          $or: [
            { status: { $in: ['processing', 'ambiguous'] } },
            { status: 'sent', sentAt: { $gte: new Date(Date.now() - 24 * 60 * 60 * 1000) } }
          ]
        };
        if (cId) duplicateQuery.campaignId = cId;
        else if (pId) duplicateQuery.prospectId = pId;

        const existingMatch = await OutreachEmail.findOne(duplicateQuery);
        if (existingMatch) {
          seenRecipientsInBatch.add(recipientEmail);
          duplicateCount++;
          const reason =
            existingMatch.status === 'ambiguous'
              ? 'Skipped: Previous delivery outcome for this recipient is ambiguous. Verify Gmail Sent before resending.'
              : existingMatch.status === 'processing'
                ? 'Skipped: Another email to this recipient is currently being processed.'
                : 'Skipped: Outreach was already sent to this recipient in the last 24 hours to prevent duplicate emails.';
          results.push({
            prospectId: personalized.prospectId,
            assignmentId: personalized.assignmentId,
            domain: personalized.domain,
            companyName: personalized.companyName,
            recipientName: personalized.recipientName,
            recipientEmail,
            status: 'skipped',
            error: reason,
            emailId: existingMatch._id
          });
          continue;
        }
      } catch (dupErr) {
        console.warn('[bulkEmailService] Duplicate check skipped on error:', dupErr.message);
      }
    }

    const pId = mongoose.Types.ObjectId.isValid(personalized.prospectId)
      ? new mongoose.Types.ObjectId(personalized.prospectId)
      : null;

    if (!pId) {
      failedCount++;
      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail,
        status: 'failed',
        error: 'Invalid Prospect ID for outreach email.',
        emailId: null
      });
      continue;
    }

    const wId = websiteId && mongoose.Types.ObjectId.isValid(websiteId)
      ? new mongoose.Types.ObjectId(websiteId)
      : (account.websiteId || null);

    const cId = campaignId && mongoose.Types.ObjectId.isValid(campaignId)
      ? new mongoose.Types.ObjectId(campaignId)
      : null;

    const aId = personalized.assignmentId && mongoose.Types.ObjectId.isValid(personalized.assignmentId)
      ? new mongoose.Types.ObjectId(personalized.assignmentId)
      : null;

    const htmlBody = formatHtmlEmail(personalized.body);
    const processingToken = crypto.randomUUID();
    const now = new Date();
    const activeLockKey = !allowDuplicate && isLiveMongo
      ? buildActiveRecipientLockKey({ userId, campaignId: cId, prospectId: pId, recipientEmail })
      : undefined;

    const outreachRecord = new OutreachEmail({
      userId,
      websiteId: wId || pId,
      campaignId: cId,
      prospectId: pId,
      assignmentId: aId,
      connectedAccountId: account._id,
      recipientEmail,
      recipientName: personalized.recipientName,
      senderEmail: account.email,
      senderName: senderName || account.metadata?.name || '',
      subject: personalized.subject,
      bodyHtml: htmlBody,
      bodyText: personalized.body,
      status: 'processing',
      attempts: 1,
      processingToken,
      processingStartedAt: now,
      processingExpiresAt: new Date(now.getTime() + OUTREACH_PROCESSING_LEASE_MS),
      quotaStatus: quotaReserved ? 'reserved' : 'none',
      batchId: batchId || null,
      batchIndex: i,
      activeLockKey
    });

    // Step A: Claim/persist `processing` row BEFORE calling Gmail
    try {
      await outreachRecord.save();
    } catch (preSendSaveErr) {
      if (preSendSaveErr?.code === 11000) {
        // Concurrent request already holds activeLockKey for this recipient
        seenRecipientsInBatch.add(recipientEmail);
        duplicateCount++;
        results.push({
          prospectId: personalized.prospectId,
          assignmentId: personalized.assignmentId,
          domain: personalized.domain,
          companyName: personalized.companyName,
          recipientName: personalized.recipientName,
          recipientEmail,
          status: 'skipped',
          error: 'Skipped: Another concurrent send to this recipient is currently in progress.',
          emailId: null
        });
        continue;
      }

      // Database persistence failure before Gmail dispatch — abort batch so caller reconciles with DB
      preSendSaveErr.batchId = batchId;
      throw preSendSaveErr;
    }

    seenRecipientsInBatch.add(recipientEmail);

    // Step B: Dispatch via Gmail API (strictly separated from post-send persistence)
    let sendResult = null;
    let sendErr = null;
    try {
      sendResult = await gmailService.sendEmail({
        userId,
        to: recipientEmail,
        subject: personalized.subject,
        htmlBody,
        textBody: personalized.body,
        trackingId: outreachRecord.trackingId
      });

      if (isAmbiguousGmailOutcome(sendResult)) {
        const ambigErr = new Error(
          'Gmail API returned an indeterminate response without a message ID.'
        );
        ambigErr.ambiguous = true;
        ambigErr.code = 'AMBIGUOUS_DELIVERY';
        throw ambigErr;
      }
    } catch (err) {
      sendErr = err;
    }

    // Step C1: Gmail confirmed delivery — NEVER mark failed or refund quota even if DB writes fail
    if (!sendErr) {
      if (progressTracker?.retainedIds) {
        progressTracker.retainedIds.add(
          outreachRecord._id ? outreachRecord._id.toString() : `idx:${i}`
        );
      }

      const persistRes = await persistConfirmedGmailDelivery({
        outreachRecord,
        sendResult,
        processingToken: isLiveMongo ? processingToken : null
      });

      // Secondary updates in isolated try/catch so assignment/activity failures never affect quota or delivery status
      try {
        if (aId) {
          await CampaignProspectAssignment.findByIdAndUpdate(aId, {
            $set: {
              outreachStatus: 'contacted',
              contactedAt: new Date()
            },
            $inc: { emailsSentCount: 1 }
          });
        } else if (cId && pId) {
          await CampaignProspectAssignment.findOneAndUpdate(
            { campaignId: cId, prospectId: pId },
            {
              $set: {
                outreachStatus: 'contacted',
                contactedAt: new Date()
              },
              $inc: { emailsSentCount: 1 }
            }
          );
        }
      } catch (assignErr) {
        console.warn('[bulkEmailService] Failed to update assignment after delivery:', assignErr.message);
      }

      try {
        if (isLiveMongo || EmailActivity.create !== mongoose.Model.create) {
          await EmailActivity.create({
            userId,
            websiteId: outreachRecord.websiteId,
            campaignId: cId,
            prospectId: pId,
            outreachEmailId: outreachRecord._id,
            eventType: 'sent',
            description: `Outreach email sent to ${recipientEmail} via bulk automation`
          });
        }
      } catch (actErr) {
        console.warn('[bulkEmailService] Failed to record email activity:', actErr.message);
      }

      sentCount++;
      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail,
        status: 'sent',
        quotaStatus: 'consumed',
        messageId: sendResult.messageId,
        emailId: outreachRecord._id,
        dbPersistenceWarning: persistRes.persisted ? undefined : persistRes.dbError?.message
      });
    } else if (isAmbiguousGmailOutcome(sendErr)) {
      // Step C2: Ambiguous Gmail outcome — preserve `reserved` quota, block unsafe retry
      console.error(`[bulkEmailService] Ambiguous delivery outcome for ${recipientEmail}:`, sendErr.message);
      ambiguousCount++;
      if (progressTracker?.retainedIds) {
        progressTracker.retainedIds.add(
          outreachRecord._id ? outreachRecord._id.toString() : `idx:${i}`
        );
      }

      outreachRecord.status = 'ambiguous';
      outreachRecord.deliveryAmbiguityReason = sendErr.message || 'Ambiguous Gmail delivery outcome';
      outreachRecord.errorMessage = sendErr.message || 'Delivery outcome ambiguous';
      outreachRecord.processingToken = null;
      outreachRecord.processingExpiresAt = null;
      outreachRecord.activeLockKey = undefined;

      try {
        if (isLiveMongo && outreachRecord._id) {
          await OutreachEmail.findOneAndUpdate(
            { _id: outreachRecord._id, processingToken },
            {
              $set: {
                status: 'ambiguous',
                deliveryAmbiguityReason: outreachRecord.deliveryAmbiguityReason,
                errorMessage: outreachRecord.errorMessage,
                processingToken: null,
                processingExpiresAt: null
              },
              $unset: { activeLockKey: 1 }
            }
          );
        } else {
          await outreachRecord.save();
        }
      } catch (ambigSaveErr) {
        console.error('[bulkEmailService] Failed to save ambiguous state:', ambigSaveErr.message);
      }

      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail,
        status: 'ambiguous',
        ambiguous: true,
        quotaStatus: outreachRecord.quotaStatus,
        error: sendErr.message || 'Delivery outcome ambiguous; verify Gmail Sent before retrying.',
        emailId: outreachRecord._id || null
      });
    } else {
      // Step C3: Definitive failure before Gmail delivery
      console.error(`[bulkEmailService] Failed to send to ${recipientEmail}:`, sendErr.message);
      failedCount++;

      outreachRecord.status = 'failed';
      outreachRecord.errorMessage = sendErr.message || 'Send failed';
      outreachRecord.failedAt = new Date();
      outreachRecord.processingToken = null;
      outreachRecord.processingExpiresAt = null;
      outreachRecord.activeLockKey = undefined;

      if (isLiveMongo && outreachRecord._id) {
        await OutreachEmail.findOneAndUpdate(
          { _id: outreachRecord._id, processingToken },
          {
            $set: {
              status: 'failed',
              errorMessage: outreachRecord.errorMessage,
              failedAt: outreachRecord.failedAt,
              processingToken: null,
              processingExpiresAt: null
            },
            $unset: { activeLockKey: 1 }
          }
        );
      } else {
        await outreachRecord.save();
      }

      try {
        await EmailActivity.create({
          userId,
          websiteId: outreachRecord.websiteId,
          campaignId: outreachRecord.campaignId,
          prospectId: outreachRecord.prospectId,
          outreachEmailId: outreachRecord._id,
          eventType: 'failed',
          description: `Failed to send email to ${recipientEmail}: ${sendErr.message}`
        });
      } catch {
        // Ignore secondary activity error
      }

      results.push({
        prospectId: personalized.prospectId,
        assignmentId: personalized.assignmentId,
        domain: personalized.domain,
        companyName: personalized.companyName,
        recipientName: personalized.recipientName,
        recipientEmail,
        status: 'failed',
        error: sendErr.message || 'Failed to dispatch email via Gmail API',
        emailId: outreachRecord._id || null
      });
    }

    // Rate pacing between sends
    if (i < prospects.length - 1) {
      await delay(200);
    }
  }

  return {
    total: prospects.length,
    sentCount,
    failedCount,
    ambiguousCount,
    retainedCount: sentCount + ambiguousCount,
    duplicateCount,
    pendingCount: 0,
    batchId,
    results
  };
}

/**
 * Retry an individual failed email dispatch with atomic state claiming so concurrent retries
 * cannot send duplicate emails or overwrite newer state.
 */
export async function retrySingleEmail({
  userId,
  emailId,
  websiteId,
  campaignId,
  prospect,
  subject,
  body,
  recipientEmail,
  senderName,
  claimedToken = null,
  claimedRecord = null
}) {
  const account = await ConnectedEmailAccount.findOne({
    userId,
    provider: 'gmail',
    status: 'connected'
  });

  if (!account) {
    const err = new Error('No active Gmail account is connected.');
    err.status = 400;
    err.code = 'GMAIL_NOT_CONNECTED';
    throw err;
  }

  const isLiveMongo = mongoose.connection?.readyState === 1;
  let outreachRecord = claimedRecord || null;
  let processingToken = claimedToken || null;
  let ownClaim = false;

  if (!outreachRecord && emailId && mongoose.Types.ObjectId.isValid(emailId)) {
    if (isLiveMongo) {
      const now = new Date();
      const claimToken = crypto.randomUUID();
      const leaseUntil = new Date(now.getTime() + OUTREACH_PROCESSING_LEASE_MS);

      outreachRecord = await OutreachEmail.findOneAndUpdate(
        {
          _id: emailId,
          userId,
          status: { $in: ['failed', 'pending'] },
          sentAt: null,
          gmailMessageId: null,
          gmailDeliveredAt: null,
          quotaStatus: { $ne: 'refunding' }
        },
        {
          $set: {
            status: 'processing',
            processingToken: claimToken,
            processingStartedAt: now,
            processingExpiresAt: leaseUntil
          },
          $inc: { attempts: 1 }
        },
        { returnDocument: 'after' }
      );

      if (outreachRecord) {
        processingToken = claimToken;
        ownClaim = true;
      } else {
        const existing = await OutreachEmail.findOne({ _id: emailId, userId });
        if (!existing) {
          const err = new Error('Outreach email record not found.');
          err.status = 404;
          throw err;
        }
        if (existing.status === 'sent' || existing.gmailMessageId || existing.sentAt) {
          const err = new Error('This email has already been sent and cannot be retried.');
          err.status = 400;
          err.code = 'EMAIL_ALREADY_SENT';
          throw err;
        }
        if (existing.status === 'ambiguous') {
          const err = new Error(
            'Delivery outcome for this email is ambiguous; Gmail may have already delivered it.'
          );
          err.status = 409;
          err.code = 'AMBIGUOUS_DELIVERY_STATE';
          throw err;
        }
        const err = new Error('This email is currently being processed.');
        err.status = 409;
        err.code = 'EMAIL_PROCESSING';
        throw err;
      }
    } else {
      // Stubbed unit test fallback when MongoDB is not connected
      outreachRecord = await OutreachEmail.findOne({ _id: emailId, userId });
      if (outreachRecord?.status === 'sent') {
        const err = new Error('This email has already been sent and cannot be retried.');
        err.status = 400;
        throw err;
      }
      if (outreachRecord?.status === 'ambiguous') {
        const err = new Error('Delivery outcome is ambiguous and cannot be automatically retried.');
        err.status = 409;
        err.code = 'AMBIGUOUS_DELIVERY_STATE';
        throw err;
      }
      if (outreachRecord?.status === 'processing') {
        const err = new Error('This email is currently being processed.');
        err.status = 409;
        throw err;
      }
    }
  }

  const releaseClaimOnInvalid = async () => {
    if (ownClaim && isLiveMongo && outreachRecord?._id && processingToken) {
      await OutreachEmail.findOneAndUpdate(
        { _id: outreachRecord._id, processingToken },
        {
          $set: {
            status: 'failed',
            processingToken: null,
            processingExpiresAt: null
          }
        }
      );
    }
  };

  const effectiveEmail = (
    recipientEmail ||
    outreachRecord?.recipientEmail ||
    prospect?.contactEmail ||
    ''
  ).trim().toLowerCase();

  if (!effectiveEmail || !effectiveEmail.includes('@')) {
    await releaseClaimOnInvalid();
    const err = new Error('Cannot retry: Missing or invalid recipient email address.');
    err.status = 400;
    throw err;
  }

  const effectiveSubject = subject || outreachRecord?.subject || 'Outreach Inquiry';
  const effectiveBody = body || outreachRecord?.bodyText || '';
  const htmlBody = formatHtmlEmail(effectiveBody);

  if (!outreachRecord) {
    const pId = prospect?.id || prospect?._id;
    const now = new Date();
    processingToken = crypto.randomUUID();
    outreachRecord = new OutreachEmail({
      userId,
      websiteId: websiteId || (pId && mongoose.Types.ObjectId.isValid(pId) ? pId : null),
      campaignId: campaignId || null,
      prospectId: pId,
      assignmentId: prospect?.assignmentId || null,
      connectedAccountId: account._id,
      recipientEmail: effectiveEmail,
      recipientName: prospect?.recipientName || prospect?.contactName || '',
      senderEmail: account.email,
      senderName: senderName || account.metadata?.name || '',
      subject: effectiveSubject,
      bodyHtml: htmlBody,
      bodyText: effectiveBody,
      status: 'processing',
      attempts: 1,
      processingToken,
      processingStartedAt: now,
      processingExpiresAt: new Date(now.getTime() + OUTREACH_PROCESSING_LEASE_MS)
    });
    await outreachRecord.save();
  }

  // Phase A: Dispatch via Gmail API (strictly separated from post-send persistence)
  let sendResult = null;
  let sendErr = null;
  try {
    sendResult = await gmailService.sendEmail({
      userId,
      to: effectiveEmail,
      subject: effectiveSubject,
      htmlBody,
      textBody: effectiveBody,
      trackingId: outreachRecord.trackingId
    });

    if (isAmbiguousGmailOutcome(sendResult)) {
      const ambigErr = new Error(
        'Gmail API returned an indeterminate response without a message ID.'
      );
      ambigErr.ambiguous = true;
      ambigErr.code = 'AMBIGUOUS_DELIVERY';
      throw ambigErr;
    }
  } catch (err) {
    sendErr = err;
  }

  // Phase B1: Gmail confirmed delivery -> persist sent + consumed safely (never failed/refunded)
  if (!sendErr) {
    const persistRes = await persistConfirmedGmailDelivery({
      outreachRecord,
      sendResult,
      processingToken: isLiveMongo ? processingToken : null
    });

    try {
      if (outreachRecord.assignmentId) {
        await CampaignProspectAssignment.findByIdAndUpdate(outreachRecord.assignmentId, {
          $set: {
            outreachStatus: 'contacted',
            contactedAt: new Date()
          },
          $inc: { emailsSentCount: 1 }
        });
      }
    } catch (assignErr) {
      console.warn('[bulkEmailService] Retry assignment update failed after delivery:', assignErr.message);
    }

    try {
      await EmailActivity.create({
        userId,
        websiteId: outreachRecord.websiteId,
        campaignId: outreachRecord.campaignId,
        prospectId: outreachRecord.prospectId,
        outreachEmailId: outreachRecord._id,
        eventType: 'sent',
        description: `Retry successful: Email sent to ${effectiveEmail}`
      });
    } catch {
      // Activity error ignored
    }

    return {
      success: true,
      status: 'sent',
      quotaStatus: 'consumed',
      emailId: outreachRecord._id,
      messageId: sendResult.messageId,
      recipientEmail: effectiveEmail,
      dbPersistenceWarning: persistRes.persisted ? undefined : persistRes.dbError?.message
    };
  }

  // Phase B2: Ambiguous Gmail outcome -> transition to `ambiguous` (keeps reservation, never refunded)
  if (isAmbiguousGmailOutcome(sendErr)) {
    const reason = sendErr.message || 'Ambiguous Gmail delivery outcome';
    if (isLiveMongo && outreachRecord._id && processingToken) {
      await OutreachEmail.findOneAndUpdate(
        { _id: outreachRecord._id, processingToken },
        {
          $set: {
            status: 'ambiguous',
            deliveryAmbiguityReason: reason,
            errorMessage: reason,
            processingToken: null,
            processingExpiresAt: null
          }
        }
      );
    } else {
      outreachRecord.status = 'ambiguous';
      outreachRecord.deliveryAmbiguityReason = reason;
      outreachRecord.errorMessage = reason;
      await outreachRecord.save();
    }

    return {
      success: false,
      status: 'ambiguous',
      ambiguous: true,
      emailId: outreachRecord._id,
      error: reason,
      recipientEmail: effectiveEmail
    };
  }

  // Phase B3: Definitive pre-delivery failure
  if (isLiveMongo && outreachRecord._id && processingToken) {
    await OutreachEmail.findOneAndUpdate(
      { _id: outreachRecord._id, processingToken },
      {
        $set: {
          status: 'failed',
          errorMessage: sendErr.message,
          failedAt: new Date(),
          processingToken: null,
          processingExpiresAt: null
        }
      }
    );
  } else {
    outreachRecord.status = 'failed';
    outreachRecord.errorMessage = sendErr.message;
    outreachRecord.failedAt = new Date();
    await outreachRecord.save();
  }

  return {
    success: false,
    status: 'failed',
    emailId: outreachRecord._id,
    error: sendErr.message,
    recipientEmail: effectiveEmail
  };
}
