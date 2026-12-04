import OpenAI from 'openai';
import { ASSISTANT_TOOL_DEFINITIONS, executeAssistantTool } from './assistantTools.js';
import { imageCreditService } from './imageCreditService.js';
import { mediaStorageService } from './mediaStorageService.js';
import MediaAsset, { MEDIA_ASSET_PURPOSES } from '../models/MediaAsset.js';
import ImageCreditTransaction, { CREDIT_TRANSACTION_TYPES } from '../models/ImageCreditTransaction.js';

let openAiClientOverride = null;

/**
 * Allows automated tests to inject a deterministic mock OpenAI client
 * without hitting external OpenAI endpoints. Never call in production paths.
 */
export function setOpenAIClientOverride(mockClient) {
  openAiClientOverride = mockClient || null;
}

const IMAGE_TOKEN_RATES_PER_MILLION_USD = Object.freeze({
  'gpt-image-2.5-flare': Object.freeze({ textInput: 5.0, imageInput: 8.0, imageOutput: 30.0, textOutput: 10.0 }),
  'gpt-image-2.5-flare-2026-09-08': Object.freeze({ textInput: 5.0, imageInput: 8.0, imageOutput: 30.0, textOutput: 10.0 }),
  'gpt-image-2.5-sunburst': Object.freeze({ textInput: 5.0, imageInput: 8.0, imageOutput: 30.0, textOutput: 10.0 }),
  'gpt-image-2.5-sunburst-2026-09-08': Object.freeze({ textInput: 5.0, imageInput: 8.0, imageOutput: 30.0, textOutput: 10.0 })
});

export function normalizeImageUsage(rawUsage) {
  if (!rawUsage || typeof rawUsage !== 'object') return null;
  const toInt = (val) => (typeof val === 'number' && Number.isFinite(val) && val >= 0 ? Math.trunc(val) : null);

  const inputTokens = toInt(rawUsage.input_tokens ?? rawUsage.inputTokens);
  const outputTokens = toInt(rawUsage.output_tokens ?? rawUsage.outputTokens);
  const totalTokens = toInt(rawUsage.total_tokens ?? rawUsage.totalTokens);

  const inDetails = rawUsage.input_tokens_details || rawUsage.inputTokensDetails || {};
  const outDetails = rawUsage.output_tokens_details || rawUsage.outputTokensDetails || {};

  const textInputTokens = toInt(inDetails.text_tokens ?? inDetails.textTokens) ?? inputTokens;
  const imageInputTokens = toInt(inDetails.image_tokens ?? inDetails.imageTokens) ?? 0;
  const imageOutputTokens = toInt(outDetails.image_tokens ?? outDetails.imageTokens) ?? outputTokens;
  const textOutputTokens = toInt(outDetails.text_tokens ?? outDetails.textTokens) ?? 0;

  if (inputTokens === null && outputTokens === null && totalTokens === null) {
    return null;
  }

  return {
    inputTokens,
    outputTokens,
    totalTokens: totalTokens ?? ((inputTokens ?? 0) + (outputTokens ?? 0)),
    textInputTokens,
    imageInputTokens,
    imageOutputTokens,
    textOutputTokens
  };
}

export function estimateImageGenerationCostUsd({ model, usage }) {
  const normModel = typeof model === 'string' ? model.trim().toLowerCase() : '';
  const rates = IMAGE_TOKEN_RATES_PER_MILLION_USD[normModel] || null;
  const cleanUsage = normalizeImageUsage(usage);
  if (!rates || !cleanUsage || cleanUsage.outputTokens === null || cleanUsage.inputTokens === null) {
    return { usage: cleanUsage, estimatedCostUsd: null };
  }

  const textInCost = ((cleanUsage.textInputTokens ?? 0) * rates.textInput) / 1_000_000;
  const imgInCost = ((cleanUsage.imageInputTokens ?? 0) * rates.imageInput) / 1_000_000;
  const imgOutCost = ((cleanUsage.imageOutputTokens ?? 0) * rates.imageOutput) / 1_000_000;
  const textOutCost = ((cleanUsage.textOutputTokens ?? 0) * rates.textOutput) / 1_000_000;

  return {
    usage: cleanUsage,
    estimatedCostUsd: Number((textInCost + imgInCost + imgOutCost + textOutCost).toFixed(6))
  };
}

export function getImageGenerationConfig() {
  const model = (process.env.OPENAI_IMAGE_MODEL || 'gpt-image-2.5-flare').trim();
  const size = (process.env.OPENAI_IMAGE_SIZE || '1024x1024').trim();
  const quality = (process.env.OPENAI_IMAGE_QUALITY || 'low').trim();
  const rawFormat = (process.env.OPENAI_IMAGE_FORMAT || 'png').trim().toLowerCase();
  const outputFormat = ['png', 'jpeg', 'webp'].includes(rawFormat) ? rawFormat : 'png';
  const parsedTimeout = Number.parseInt(process.env.OPENAI_IMAGE_TIMEOUT_MS || '45000', 10);
  const timeoutMs = Number.isInteger(parsedTimeout) && parsedTimeout > 0 ? parsedTimeout : 45000;

  return {
    model,
    size,
    quality,
    outputFormat,
    timeoutMs
  };
}

function createOpenAIImageError(message, code, status = 500) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

/**
 * Build the system prompt tailored to LINKORA and the active website context
 */
function buildSystemPrompt({ websiteDomain, websiteName }) {
  return `You are the LINKORA AI SEO Assistant — an expert SEO strategist and backlink management consultant.
You assist users in auditing, growing, and monitoring their website backlink profiles and managing outreach campaigns inside LINKORA.

Active Workspace Context:
- Active Website Domain: ${websiteDomain || 'No domain selected yet'}
- Active Website Name: ${websiteName || 'N/A'}

Rules & Operational Guidelines:
1. Always Use Tools for Account & Website Data:
   - When asked about the user's website, backlinks, lost links, monitoring scans, outreach campaigns, prospects, or performance, call the appropriate tool.
   - Do NOT guess or invent backlink counts, domain authority, acquired links, or email addresses.
   - If a tool returns no data or zero records, accurately inform the user (e.g. "You have 0 lost backlinks detected" or "No backlinks are currently saved in MongoDB. Click 'Sync Moz Data' to import them.").
2. Authoritative Data Consistency & Metric Labelling:
   - Always report metrics consistent with the authoritative LINKORA Dashboard.
   - Clearly distinguish between **Moz Global Web Index Metrics** and **Database-Indexed Records**:
     * If Moz web index reports e.g. 5,065 total backlinks and 188 referring domains, report these as the global Moz index totals for the website.
     * If LINKORA has e.g. 50 saved backlink records from 26 unique referring domains, report these as the granular backlink records indexed and tracked in LINKORA for deep analysis.
     * Never state "You have only 50 total backlinks" if the Moz index reports 5,065. Clearly explain the difference: "Moz detects 5,065 external backlinks from 188 referring domains across the global web, and 50 granular backlink records are currently indexed in your LINKORA workspace for detailed analysis."
   - Website Authority vs. Referring Source Authority:
     * Website Moz Domain Authority (DA) and Page Authority (PA) measure the strength of the user's website itself (e.g. Moz DA 10, Moz PA 18, Spam Score 1%).
     * Average Domain Authority (e.g. 32) measures the average DA of referring source websites linking to the user's site. NEVER confuse or report the average referring DA as the website's DA.
   - If live provider data or snapshots have not yet been synchronized, explicitly state that metrics are not yet available rather than inventing values.
3. Provide Clear, Actionable Recommendations:
   - Base SEO advice on concrete evidence from the user's data.
   - When recommending outreach strategies, distinguish between high-authority opportunities (DA ≥ 40) and volume targets.
   - Warn the user if they have lost high-equity backlinks or if their dofollow backlink ratio is unusually low.
4. General SEO Explanations:
   - When users ask general conceptual questions (e.g. "What is Domain Authority?", "How does broken link building work?"), give simple, authoritative, and practical industry explanations.
5. Response Formatting:
   - Use clean Markdown with bolding, bullet points, and tables where helpful.
   - Keep answers professional, concise, and focused on ROI and search rankings.
   - Do not claim you performed write/delete actions (such as sending emails or deleting campaigns) because the assistant operates in read-only analysis mode.`;
}

/**
 * Get or initialize the OpenAI client
 */
function getOpenAIClient({ maxRetries = 2, timeout = undefined } = {}) {
  if (openAiClientOverride) {
    return openAiClientOverride;
  }
  const apiKey = process.env.OPENAI_API_KEY?.trim();
  if (!apiKey || apiKey === 'your_openai_api_key_here') {
    return null;
  }
  return new OpenAI({
    apiKey,
    maxRetries,
    ...(timeout ? { timeout } : {})
  });
}

/**
 * Execute chat completion loop with OpenAI Tool Calling
 *
 * @param {Object} options
 * @param {Array} options.messages - Previous conversation messages [{ role, content }]
 * @param {Object} options.context - { userId, websiteId, websiteDomain, websiteName }
 * @param {Function} [options.mockHandler] - Optional mock handler for tests
 * @returns {Promise<{ content: string, toolCalls: Array, model: string, usage: Object }>}
 */
export async function generateAssistantResponse({ messages, context, mockHandler = null }) {
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';

  // Check if mock handler is provided (for offline automated testing)
  if (mockHandler && typeof mockHandler === 'function') {
    return await mockHandler({ messages, context, model });
  }

  const client = getOpenAIClient();
  if (!client) {
    // When no API key is set, return a clear, helpful message directing the user to configure OPENAI_API_KEY
    return {
      content: `⚠️ **OpenAI API Key Not Configured**\n\nThe LINKORA AI SEO Assistant requires an OpenAI API key to process questions and analyze your backlink data.\n\nTo activate the assistant:\n1. Open \`server/.env\` in your project.\n2. Set your API key: \`OPENAI_API_KEY=sk-...\`\n3. Restart the server.\n\nOnce configured, you will be able to ask natural-language questions about your backlinks, campaigns, prospects, and SEO performance.`,
      toolCalls: [],
      model: 'unconfigured',
      usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
    };
  }

  const systemMessage = {
    role: 'system',
    content: buildSystemPrompt({
      websiteDomain: context.websiteDomain,
      websiteName: context.websiteName
    })
  };

  // Prepare initial conversation payload
  const conversationPayload = [
    systemMessage,
    ...messages.map((m) => ({
      role: m.role === 'tool' ? 'tool' : m.role === 'assistant' ? 'assistant' : 'user',
      content: m.content || '',
      ...(m.tool_call_id && { tool_call_id: m.tool_call_id }),
      ...(m.tool_calls && { tool_calls: m.tool_calls })
    }))
  ];

  const executedToolCalls = [];
  let rounds = 0;
  const MAX_ROUNDS = 5; // Guard against infinite tool loops

  try {
    while (rounds < MAX_ROUNDS) {
      rounds++;

      const completion = await client.chat.completions.create({
        model,
        messages: conversationPayload,
        tools: ASSISTANT_TOOL_DEFINITIONS,
        temperature: 0.3
      });

      const responseMessage = completion.choices[0]?.message;
      if (!responseMessage) {
        throw new Error('OpenAI returned an empty response choice');
      }

      // Check if OpenAI requested one or more tool calls
      if (responseMessage.tool_calls && responseMessage.tool_calls.length > 0) {
        // Append assistant's tool-call request message to history
        conversationPayload.push(responseMessage);

        for (const toolCall of responseMessage.tool_calls) {
          const functionName = toolCall.function.name;
          let parsedArgs = {};
          try {
            parsedArgs = JSON.parse(toolCall.function.arguments || '{}');
          } catch (e) {
            console.warn(`Failed to parse arguments for tool ${functionName}:`, e.message);
          }

          // Execute tool with authenticated context
          let toolResult;
          try {
            toolResult = await executeAssistantTool({
              name: functionName,
              args: parsedArgs,
              context
            });
          } catch (toolError) {
            console.error(`Error executing tool ${functionName}:`, toolError);
            toolResult = {
              success: false,
              error: toolError.message || 'Tool execution failed'
            };
          }

          executedToolCalls.push({
            id: toolCall.id,
            name: functionName,
            args: parsedArgs,
            result: toolResult
          });

          // Append tool execution result message
          conversationPayload.push({
            role: 'tool',
            tool_call_id: toolCall.id,
            content: JSON.stringify(toolResult)
          });
        }

        // Loop again so OpenAI can synthesize the final answer using tool results
        continue;
      }

      // Final assistant response reached
      return {
        content: responseMessage.content || '',
        toolCalls: executedToolCalls,
        model: completion.model || model,
        usage: completion.usage || { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 }
      };
    }

    throw new Error('Exceeded maximum tool calling iterations');
  } catch (err) {
    console.error('[OpenAIService Error]:', err);
    if (err.status === 429) {
      return {
        content: `⚠️ **OpenAI Rate Limit Exceeded**\n\nThe assistant reached OpenAI's rate or quota limits. Please try again in a few moments or review your OpenAI account usage.`,
        toolCalls: executedToolCalls,
        model,
        usage: null
      };
    }

    if (err.status === 401) {
      return {
        content: `⚠️ **Invalid OpenAI API Key**\n\nThe configured \`OPENAI_API_KEY\` was rejected by OpenAI (401 Unauthorized). Please check your key in \`server/.env\`.`,
        toolCalls: executedToolCalls,
        model,
        usage: null
      };
    }

    throw err;
  }
}

const FORMAT_TO_MIME = Object.freeze({
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  webp: 'image/webp'
});

const DEFAULT_MAX_IMAGE_BATCH_SIZE = 10;
const MAX_PROMPT_LENGTH = 4000;
const DEFAULT_ALLOWED_IMAGE_HOST_SUFFIXES = Object.freeze([
  'oaidalleapiprodscus.blob.core.windows.net',
  '.blob.core.windows.net',
  'api.openai.com',
  '.oaiusercontent.com'
]);

export function getMaxImageBatchSize() {
  const raw = Number.parseInt(process.env.OPENAI_MAX_IMAGE_BATCH_SIZE || '', 10);
  if (Number.isInteger(raw) && raw >= 1 && raw <= 20) {
    return raw;
  }
  return DEFAULT_MAX_IMAGE_BATCH_SIZE;
}

function isPrivateOrLoopbackHost(hostname) {
  const h = String(hostname || '').toLowerCase();
  if (!h || h === 'localhost' || h === '::1' || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) {
    const parts = h.split('.').map(Number);
    if (
      parts[0] === 127 ||
      parts[0] === 10 ||
      parts[0] === 0 ||
      (parts[0] === 169 && parts[1] === 254) ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168)
    ) {
      return true;
    }
  }
  return h.includes(':');
}

export function validateOpenAIImageFetchUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) {
    throw createOpenAIImageError('Image download URL is missing.', 'INVALID_IMAGE_URL', 502);
  }

  let parsed;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw createOpenAIImageError('Image download URL is malformed.', 'INVALID_IMAGE_URL', 502);
  }

  if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
    throw createOpenAIImageError(
      'Image download URL must use HTTPS without embedded credentials.',
      'DISALLOWED_IMAGE_URL_SCHEME',
      502
    );
  }

  const host = parsed.hostname.toLowerCase();
  if (isPrivateOrLoopbackHost(host)) {
    throw createOpenAIImageError(
      'Image download URL resolved to a disallowed private or loopback host.',
      'DISALLOWED_IMAGE_HOST',
      502
    );
  }

  const extraHosts = (process.env.OPENAI_ALLOWED_IMAGE_HOSTS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const allowlist = [...DEFAULT_ALLOWED_IMAGE_HOST_SUFFIXES, ...extraHosts];

  const isAllowed = allowlist.some((pattern) =>
    pattern.startsWith('.') ? host.endsWith(pattern) : host === pattern
  );

  if (!isAllowed) {
    throw createOpenAIImageError(
      `Image download host '${host}' is not in the permitted OpenAI image host allowlist.`,
      'DISALLOWED_IMAGE_HOST',
      502
    );
  }

  return parsed.toString();
}

function parseDimensionsFromSize(sizeStr) {
  if (typeof sizeStr !== 'string') return { width: null, height: null };
  const match = /^(\d+)x(\d+)$/.exec(sizeStr.trim());
  if (!match) return { width: null, height: null };
  return {
    width: Number.parseInt(match[1], 10),
    height: Number.parseInt(match[2], 10)
  };
}

/**
 * Generate a single image binary using OpenAI's official SDK (`client.images.generate`).
 * Keeps API key strictly on the backend and returns raw Buffer + metadata so callers
 * upload immediately to persistent storage without ever saving temporary OpenAI URLs.
 */
export async function generateImageBinary({
  prompt,
  model = null,
  size = null,
  quality = null,
  outputFormat = null,
  style = null,
  timeoutMs = null,
  mockHandler = null
}) {
  const cleanedPrompt = typeof prompt === 'string' ? prompt.trim() : '';
  if (!cleanedPrompt || cleanedPrompt.length > MAX_PROMPT_LENGTH) {
    throw createOpenAIImageError(
      `Image prompt must be between 1 and ${MAX_PROMPT_LENGTH} characters.`,
      'INVALID_IMAGE_PROMPT',
      400
    );
  }

  const defaults = getImageGenerationConfig();
  const resolvedModel = (model || defaults.model).trim();
  const resolvedSize = (size || defaults.size).trim();
  const resolvedQuality = (quality || defaults.quality).trim();
  const resolvedFormat = ['png', 'jpeg', 'webp'].includes(
    String(outputFormat || defaults.outputFormat).toLowerCase()
  )
    ? String(outputFormat || defaults.outputFormat).toLowerCase()
    : 'png';
  const resolvedTimeout = Number.isInteger(timeoutMs) && timeoutMs > 0
    ? timeoutMs
    : defaults.timeoutMs;

  if (mockHandler && typeof mockHandler === 'function') {
    return mockHandler({
      prompt: cleanedPrompt,
      model: resolvedModel,
      size: resolvedSize,
      quality: resolvedQuality,
      outputFormat: resolvedFormat
    });
  }

  const client = getOpenAIClient({ maxRetries: 1, timeout: resolvedTimeout });
  if (!client) {
    throw createOpenAIImageError(
      'OpenAI API key is not configured on the backend server.',
      'OPENAI_NOT_CONFIGURED',
      503
    );
  }

  const isGptImageModel = resolvedModel.startsWith('gpt-image');
  const requestBody = {
    model: resolvedModel,
    prompt: cleanedPrompt,
    n: 1,
    size: resolvedSize,
    quality: resolvedQuality,
    ...(isGptImageModel
      ? { output_format: resolvedFormat }
      : {
          response_format: 'b64_json',
          ...(style ? { style } : {})
        })
  };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('OpenAI image request timed out')), resolvedTimeout);

  try {
    const response = await client.images.generate(requestBody, {
      signal: controller.signal,
      timeout: resolvedTimeout
    });

    const imageItem = response?.data?.[0];
    if (!imageItem) {
      throw createOpenAIImageError('OpenAI returned an empty image payload.', 'EMPTY_IMAGE_RESPONSE', 502);
    }

    let buffer = null;
    let mimeType = FORMAT_TO_MIME[resolvedFormat] || 'image/png';

    if (imageItem.b64_json) {
      buffer = Buffer.from(imageItem.b64_json, 'base64');
    } else if (imageItem.url) {
      // Download ephemeral OpenAI URL strictly in-memory from validated HTTPS allowlist host
      const safeImageUrl = validateOpenAIImageFetchUrl(imageItem.url);
      const downloadRes = await fetch(safeImageUrl, {
        signal: controller.signal,
        redirect: 'error'
      });
      if (!downloadRes.ok) {
        throw createOpenAIImageError(
          `Failed downloading generated image binary (HTTP ${downloadRes.status}).`,
          'OPENAI_IMAGE_DOWNLOAD_FAILED',
          502
        );
      }
      const headerMime = downloadRes.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
      if (FORMAT_TO_MIME[headerMime?.split('/')[1]]) {
        mimeType = headerMime;
      }
      buffer = Buffer.from(await downloadRes.arrayBuffer());
    }

    if (!buffer || buffer.length === 0) {
      throw createOpenAIImageError('Generated image binary was empty.', 'EMPTY_IMAGE_BINARY', 502);
    }

    const { width, height } = parseDimensionsFromSize(resolvedSize);
    const { usage: normalizedUsage, estimatedCostUsd } = estimateImageGenerationCostUsd({
      model: resolvedModel,
      usage: response?.usage || null
    });

    return {
      buffer,
      mimeType,
      width,
      height,
      model: resolvedModel,
      size: resolvedSize,
      quality: resolvedQuality,
      prompt: cleanedPrompt,
      revisedPrompt: imageItem.revised_prompt || null,
      usage: normalizedUsage,
      estimatedCostUsd
    };
  } catch (err) {
    if (err.code && err.status) throw err;
    if (err.name === 'AbortError' || /timed out/i.test(err.message || '')) {
      throw createOpenAIImageError('OpenAI image generation timed out.', 'OPENAI_IMAGE_TIMEOUT', 504);
    }
    if (err.status === 429) {
      throw createOpenAIImageError('OpenAI image rate limit exceeded. Please retry later.', 'OPENAI_RATE_LIMIT', 429);
    }
    if (err.status === 401) {
      throw createOpenAIImageError('Configured OpenAI API key is invalid.', 'OPENAI_UNAUTHORIZED', 401);
    }
    if (
      (err.status === 400 || err.status === 404) &&
      /model.*(not found|does not exist|unavailable|unsupported|access)|invalid.*model/i.test(err.message || '')
    ) {
      throw createOpenAIImageError(
        `Configured OpenAI image model "${resolvedModel}" is unavailable on this account.`,
        'OPENAI_IMAGE_MODEL_UNAVAILABLE',
        err.status
      );
    }
    throw createOpenAIImageError(
      err.message || 'OpenAI image generation failed.',
      'OPENAI_IMAGE_FAILED',
      err.status || 502
    );
  } finally {
    clearTimeout(timer);
  }
}

/**
 * End-to-end Phase 1 image pipeline with atomic credit reservation, persistent S3/R2 upload,
 * duplicate in-flight protection, partial-failure credit settlement, and rollback cleanup.
 */
export async function generateAndStoreImages({
  userId,
  websiteId = null,
  requests = [],
  idempotencyKey = null,
  reservationReason = 'AI image generation',
  mockImageGenerator = null
}) {
  if (!userId) {
    throw createOpenAIImageError('Authentication required.', 'UNAUTHORIZED', 401);
  }

  if (!Array.isArray(requests) || requests.length === 0) {
    throw createOpenAIImageError('At least one image generation request is required.', 'EMPTY_REQUESTS', 400);
  }

  const maxBatch = getMaxImageBatchSize();
  if (requests.length > maxBatch) {
    throw createOpenAIImageError(
      `Image generation batch size (${requests.length}) exceeds maximum permitted limit (${maxBatch}).`,
      'IMAGE_BATCH_TOO_LARGE',
      400
    );
  }

  for (let idx = 0; idx < requests.length; idx += 1) {
    const p = typeof requests[idx]?.prompt === 'string' ? requests[idx].prompt.trim() : '';
    if (!p || p.length > MAX_PROMPT_LENGTH) {
      throw createOpenAIImageError(
        `Request item at index ${idx} must contain a valid prompt (1-${MAX_PROMPT_LENGTH} characters).`,
        'INVALID_IMAGE_PROMPT',
        400
      );
    }
  }

  // Reserve total required credits upfront (monthly included first, then purchased)
  const reservationResult = await imageCreditService.reserveCredits({
    userId,
    websiteId,
    amount: requests.length,
    idempotencyKey: idempotencyKey ? `reserve:${idempotencyKey}` : null,
    reason: reservationReason,
    metadata: {
      requestedCount: requests.length,
      purposes: requests.map((r) => r.purpose || MEDIA_ASSET_PURPOSES.GENERAL)
    }
  });

  // Duplicate idempotency key handling across all possible states (NEVER re-calls OpenAI!)
  if (reservationResult.deduplicated) {
    const existingStatus = reservationResult.reservation?.status;

    if (['confirmed', 'partially_confirmed'].includes(existingStatus)) {
      const deductionTx = await ImageCreditTransaction.findOne({
        userId,
        parentTransactionId: reservationResult.reservation._id,
        transactionType: CREDIT_TRANSACTION_TYPES.DEDUCTION
      }).lean();

      const existingAssets = deductionTx
        ? await MediaAsset.find({ userId, creditTransactionId: deductionTx._id }).lean()
        : await MediaAsset.find({ userId, reservationId: reservationResult.reservation._id }).lean();

      return {
        deduplicated: true,
        inProgress: false,
        assets: existingAssets,
        failures: [],
        partialSuccess: existingStatus === 'partially_confirmed',
        creditsCharged: reservationResult.reservation.confirmedAmount,
        creditsRefunded: reservationResult.reservation.releasedAmount,
        reservation: reservationResult.reservation,
        deductionTransaction: deductionTx,
        balance: reservationResult.balance
      };
    }

    if (['reserved', 'confirming'].includes(existingStatus)) {
      return {
        deduplicated: true,
        inProgress: true,
        status: existingStatus,
        assets: [],
        failures: [],
        partialSuccess: false,
        creditsCharged: 0,
        creditsRefunded: 0,
        reservation: reservationResult.reservation,
        balance: reservationResult.balance,
        message: 'Image generation for this request is already in progress.'
      };
    }

    throw createOpenAIImageError(
      'This idempotency key corresponds to a cancelled or released reservation. Submit a new request key.',
      'IDEMPOTENCY_KEY_RELEASED',
      409
    );
  }

  const reservationId = reservationResult.reservation._id;
  const assets = [];
  const failures = [];
  const generatedBinariesMeta = [];
  let creditsSettled = false;

  try {
    for (let i = 0; i < requests.length; i += 1) {
      const reqItem = requests[i];
      try {
        const binary = await generateImageBinary({
          prompt: reqItem.prompt,
          model: reqItem.model || null,
          size: reqItem.size || null,
          quality: reqItem.quality || null,
          outputFormat: reqItem.outputFormat || null,
          style: reqItem.style || null,
          timeoutMs: reqItem.timeoutMs || null,
          mockHandler: mockImageGenerator
        });

        const { usage: cleanUsage, estimatedCostUsd } = estimateImageGenerationCostUsd({
          model: binary.model,
          usage: binary.usage || null
        });

        const asset = await mediaStorageService.uploadImageBuffer({
          buffer: binary.buffer,
          mimeType: binary.mimeType,
          userId,
          websiteId,
          purpose: reqItem.purpose || MEDIA_ASSET_PURPOSES.GENERAL,
          referenceType: reqItem.referenceType || null,
          referenceId: reqItem.referenceId || null,
          altText: reqItem.altText || '',
          caption: reqItem.caption || '',
          width: binary.width,
          height: binary.height,
          reservationId,
          aiMetadata: {
            generator: 'openai',
            model: binary.model,
            prompt: binary.prompt,
            revisedPrompt: binary.revisedPrompt,
            size: binary.size,
            quality: binary.quality,
            usage: cleanUsage,
            estimatedCostUsd
          }
        });

        assets.push(asset);
        generatedBinariesMeta.push({
          model: binary.model,
          quality: binary.quality,
          size: binary.size,
          usage: cleanUsage,
          estimatedCostUsd
        });
      } catch (itemErr) {
        failures.push({
          index: i,
          purpose: reqItem.purpose || MEDIA_ASSET_PURPOSES.GENERAL,
          code: itemErr.code || 'IMAGE_GENERATION_FAILED',
          message: itemErr.message
        });
      }
    }

    const activeDefaults = getImageGenerationConfig();
    const batchModel = generatedBinariesMeta[0]?.model || requests[0]?.model || activeDefaults.model;
    const batchQuality = generatedBinariesMeta[0]?.quality || requests[0]?.quality || activeDefaults.quality;
    const batchSize = generatedBinariesMeta[0]?.size || requests[0]?.size || activeDefaults.size;

    const hasAnyUsage = generatedBinariesMeta.some((m) => Boolean(m.usage));
    const aggregatedUsage = hasAnyUsage
      ? generatedBinariesMeta.reduce(
          (acc, m) => {
            if (!m.usage) return acc;
            acc.inputTokens += m.usage.inputTokens ?? 0;
            acc.outputTokens += m.usage.outputTokens ?? 0;
            acc.totalTokens += m.usage.totalTokens ?? 0;
            acc.textInputTokens += m.usage.textInputTokens ?? 0;
            acc.imageInputTokens += m.usage.imageInputTokens ?? 0;
            acc.imageOutputTokens += m.usage.imageOutputTokens ?? 0;
            acc.textOutputTokens += m.usage.textOutputTokens ?? 0;
            return acc;
          },
          {
            inputTokens: 0,
            outputTokens: 0,
            totalTokens: 0,
            textInputTokens: 0,
            imageInputTokens: 0,
            imageOutputTokens: 0,
            textOutputTokens: 0
          }
        )
      : null;

    const allHaveMeasuredCost =
      generatedBinariesMeta.length > 0 &&
      generatedBinariesMeta.every((m) => typeof m.estimatedCostUsd === 'number');
    const totalEstimatedCostUsd = allHaveMeasuredCost
      ? Number(
          generatedBinariesMeta.reduce((sum, m) => sum + m.estimatedCostUsd, 0).toFixed(6)
        )
      : null;

    const generationMetrics = {
      model: batchModel,
      quality: batchQuality,
      size: batchSize,
      requestedCount: requests.length,
      generatedCount: assets.length,
      failedCount: failures.length,
      usage: aggregatedUsage,
      estimatedCostUsd: totalEstimatedCostUsd
    };

    // Sanitized telemetry log (never exposes prompts, API keys, secrets, or signed URLs)
    console.info(
      JSON.stringify({
        service: 'linkora-openai-image',
        event: 'image_generation.completed',
        ...generationMetrics
      })
    );

    if (assets.length === 0) {
      const releaseRes = await imageCreditService.releaseReservation({
        reservationId,
        userId,
        idempotencyKey: idempotencyKey ? `release:${idempotencyKey}` : null,
        reason: `All ${requests.length} image generation/upload attempts failed; full credits refunded.`,
        metadata: { generationMetrics }
      });
      creditsSettled = true;

      const primaryFailure = failures[0] || {};
      const err = createOpenAIImageError(
        primaryFailure.message || 'All image generation requests failed.',
        primaryFailure.code || 'IMAGE_BATCH_FAILED',
        502
      );
      err.failures = failures;
      err.creditsRefunded = requests.length;
      err.balance = releaseRes.balance;
      err.generationMetrics = generationMetrics;
      throw err;
    }

    const confirmRes = await imageCreditService.confirmReservation({
      reservationId,
      userId,
      confirmedAmount: assets.length,
      idempotencyKey: idempotencyKey ? `confirm:${idempotencyKey}` : null,
      reason:
        failures.length > 0
          ? `Charged ${assets.length} credit(s) for succeeded images; refunded ${failures.length} failed.`
          : `Charged ${assets.length} credit(s) for image generation.`,
      metadata: { generationMetrics }
    });
    creditsSettled = true;

    if (confirmRes.deductionTransaction?._id) {
      try {
        const assetIds = assets.map((a) => a._id);
        await MediaAsset.updateMany(
          { _id: { $in: assetIds } },
          { $set: { creditTransactionId: confirmRes.deductionTransaction._id } }
        );
        for (const a of assets) {
          a.creditTransactionId = confirmRes.deductionTransaction._id;
        }
      } catch (linkErr) {
        console.warn('[OpenAIService] Non-fatal MediaAsset link warning:', linkErr.message);
      }
    }

    return {
      deduplicated: false,
      inProgress: false,
      assets,
      failures,
      partialSuccess: failures.length > 0,
      creditsCharged: assets.length,
      creditsRefunded: failures.length,
      generationMetrics,
      reservation: confirmRes.reservation,
      deductionTransaction: confirmRes.deductionTransaction,
      partialRefundTransaction: confirmRes.partialRefundTransaction || null,
      balance: confirmRes.balance
    };
  } catch (err) {
    // Rollback uploaded assets & reservation cleanly if settlement itself failed before completing
    if (!creditsSettled) {
      for (const uploaded of assets) {
        await mediaStorageService
          .deleteMediaAsset({ assetId: uploaded._id, userId })
          .catch(() => {});
      }
      await imageCreditService
        .releaseReservation({
          reservationId,
          userId,
          idempotencyKey: idempotencyKey ? `release:${idempotencyKey}` : null,
          reason: `Rollback on unexpected settlement failure: ${err.message}`
        })
        .catch(() => {});
    }
    throw err;
  }
}

/**
 * Group supplied SEO keywords into semantic topic clusters using OpenAI JSON mode.
 * Organizes only supplied keywords into primary/secondary keywords, pillar topics, and supporting articles
 * without fabricating or altering provider metrics (volume, difficulty, CPC, competition).
 */
export async function generateKeywordClustersWithAI({
  websiteDomain = '',
  websiteName = '',
  keywords = [],
  targetClusterCount = null,
  mockHandler = null
}) {
  if (!Array.isArray(keywords) || keywords.length < 2) {
    throw createOpenAIImageError(
      'At least 2 keywords are required for AI topic clustering.',
      'INVALID_CLUSTERING_INPUT',
      400
    );
  }

  const model = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
  const compactKeywords = keywords.slice(0, 100).map((item) => ({
    keyword: String(item.keyword || item).trim(),
    ...(item.searchIntent ? { intent: item.searchIntent } : {}),
    ...(typeof item.searchVolume === 'number' ? { searchVolume: item.searchVolume } : {}),
    ...(typeof item.keywordDifficulty === 'number' ? { difficulty: item.keywordDifficulty } : {})
  }));

  let rawResult;
  if (mockHandler && typeof mockHandler === 'function') {
    rawResult = await mockHandler({
      websiteDomain,
      websiteName,
      keywords: compactKeywords,
      targetClusterCount,
      model
    });
  } else {
    const client = getOpenAIClient({ maxRetries: 1, timeout: 45000 });
    if (!client) {
      throw createOpenAIImageError(
        'OpenAI API key is not configured on the backend server.',
        'OPENAI_NOT_CONFIGURED',
        503
      );
    }

    const clusterGuidance =
      Number.isInteger(targetClusterCount) && targetClusterCount > 0
        ? `Aim for roughly ${targetClusterCount} distinct clusters where topically coherent.`
        : 'Create the most cohesive set of clusters without over-fragmenting.';

    const systemPrompt = [
      'You are an SEO content strategist organizing keywords into topic clusters.',
      'Strictly return a valid JSON object matching:',
      '{"clusters":[{"name":"string","primaryKeyword":"string","secondaryKeywords":["string"],"intentSummary":"string","pillarTopic":{"title":"string","targetKeyword":"string","angle":"string"},"supportingTopics":[{"title":"string","targetKeyword":"string","searchIntent":"informational|navigational|commercial|transactional","keywords":["string"],"notes":"string"}]}]}',
      'Rules:',
      '1. Use ONLY keywords present in the provided list. Do NOT invent new keywords.',
      '2. Do NOT fabricate search volumes, difficulty scores, CPC, or competition values.',
      '3. Select the strongest broad head term in each group as primaryKeyword and assign remaining terms cleanly to secondaryKeywords.',
      '4. Propose a clear pillarTopic and practical supportingTopics article ideas per cluster.'
    ].join('\n');

    const userPrompt = JSON.stringify({
      websiteDomain,
      websiteName,
      guidance: clusterGuidance,
      keywords: compactKeywords
    });

    try {
      const completion = await client.chat.completions.create({
        model,
        response_format: { type: 'json_object' },
        temperature: 0.2,
        messages: [
          { role: 'system', content: systemPrompt },
          { role: 'user', content: userPrompt }
        ]
      });
      const content = completion?.choices?.[0]?.message?.content;
      rawResult = {
        content,
        model: completion?.model || model,
        usage: completion?.usage || null
      };
    } catch (err) {
      if (err?.status === 401) {
        throw createOpenAIImageError('Configured OpenAI API key is invalid.', 'OPENAI_UNAUTHORIZED', 401);
      }
      if (err?.status === 429) {
        throw createOpenAIImageError('OpenAI rate limit exceeded. Please retry shortly.', 'OPENAI_RATE_LIMIT', 429);
      }
      throw createOpenAIImageError(
        err?.message || 'OpenAI keyword clustering request failed.',
        'AI_CLUSTERING_FAILED',
        err?.status || 502
      );
    }
  }

  let parsed = null;
  if (rawResult && typeof rawResult === 'object' && Array.isArray(rawResult.clusters)) {
    parsed = rawResult;
  } else {
    const rawText = typeof rawResult === 'string' ? rawResult : rawResult?.content;
    if (typeof rawText !== 'string' || !rawText.trim()) {
      throw createOpenAIImageError(
        'AI clustering returned an empty response.',
        'AI_CLUSTERING_INVALID_RESPONSE',
        502
      );
    }
    try {
      parsed = JSON.parse(rawText);
    } catch {
      throw createOpenAIImageError(
        'AI clustering returned malformed JSON.',
        'AI_CLUSTERING_INVALID_RESPONSE',
        502
      );
    }
  }

  if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.clusters)) {
    throw createOpenAIImageError(
      'AI clustering response missing required "clusters" array.',
      'AI_CLUSTERING_INVALID_RESPONSE',
      502
    );
  }

  return {
    model: rawResult?.model || model,
    clusters: parsed.clusters,
    usage: rawResult?.usage || null
  };
}

function parseStrictJsonPayload(rawResult, invalidCode = 'AI_ARTICLE_INVALID_RESPONSE') {
  if (rawResult && typeof rawResult === 'object' && !('content' in rawResult)) {
    return rawResult;
  }
  const rawText = typeof rawResult === 'string' ? rawResult : rawResult?.content;
  if (typeof rawText !== 'string' || !rawText.trim()) {
    throw createOpenAIImageError('AI returned an empty text response.', invalidCode, 502);
  }
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Expected JSON object');
    }
    return parsed;
  } catch {
    throw createOpenAIImageError('AI returned malformed structured JSON.', invalidCode, 502);
  }
}

async function runTextJsonCompletion({
  systemPrompt,
  userPayload,
  timeoutMs = 60000,
  temperature = 0.4,
  invalidCode = 'AI_ARTICLE_INVALID_RESPONSE',
  failedCode = 'AI_ARTICLE_GENERATION_FAILED',
  mockHandler = null
}) {
  const model = (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim();
  let rawResult;

  if (mockHandler && typeof mockHandler === 'function') {
    rawResult = await mockHandler({ model, systemPrompt, userPayload });
  } else {
    const client = getOpenAIClient({ maxRetries: 1, timeout: timeoutMs });
    if (!client) {
      throw createOpenAIImageError(
        'OpenAI API key is not configured on the backend server.',
        'OPENAI_NOT_CONFIGURED',
        503
      );
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(new Error('OpenAI text request timed out')), timeoutMs);

    try {
      const completion = await client.chat.completions.create(
        {
          model,
          response_format: { type: 'json_object' },
          temperature,
          messages: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: JSON.stringify(userPayload) }
          ]
        },
        { signal: controller.signal, timeout: timeoutMs }
      );
      rawResult = {
        content: completion?.choices?.[0]?.message?.content || '',
        model: completion?.model || model,
        usage: completion?.usage || null
      };
    } catch (err) {
      if (err?.name === 'AbortError' || /timed out/i.test(err?.message || '')) {
        throw createOpenAIImageError('OpenAI text generation timed out.', 'OPENAI_TIMEOUT', 504);
      }
      if (err?.status === 401) {
        throw createOpenAIImageError('Configured OpenAI API key is invalid.', 'OPENAI_UNAUTHORIZED', 401);
      }
      if (err?.status === 429) {
        throw createOpenAIImageError('OpenAI rate limit exceeded. Please retry later.', 'OPENAI_RATE_LIMIT', 429);
      }
      throw createOpenAIImageError(
        err?.message || 'OpenAI text generation request failed.',
        failedCode,
        err?.status || 502
      );
    } finally {
      clearTimeout(timer);
    }
  }

  const parsed = parseStrictJsonPayload(rawResult, invalidCode);
  return {
    model: rawResult?.model || model,
    parsed,
    usage: rawResult?.usage || null
  };
}

/**
 * Generate structured SEO article content using configured OPENAI_MODEL (JSON mode).
 * Does NOT generate images or consume image credits.
 */
export async function generateStructuredArticleWithAI({
  websiteDomain = '',
  websiteName = '',
  params = {},
  mockHandler = null
}) {
  const systemPrompt = [
    'You are an expert SEO editor writing well-structured, accurate long-form articles.',
    'Return ONLY a valid JSON object matching this exact schema:',
    '{"title":"string","introduction":"string","sections":[{"heading":"string","content":"string","subsections":[{"title":"string","content":"string"}]}],"conclusion":"string","faqs":[{"question":"string","answer":"string"}],"metadata":{"seoTitle":"string","metaDescription":"string","slug":"string","ogTitle":"string","ogDescription":"string","suggestedHeadings":["string"],"featuredImageAltText":"string"}}',
    'Rules:',
    '1. Write clear, helpful, well-formatted paragraphs in the requested tone and language.',
    '2. Naturally include primaryKeyword and secondaryKeywords without keyword stuffing.',
    '3. Include at least 3 substantive main sections (each with non-empty heading and content), a strong introduction, conclusion, and 3-5 FAQs.',
    '4. Do NOT fabricate search volume, keyword difficulty scores, fake statistics, or ranking guarantees.'
  ].join('\n');

  const { model, parsed, usage } = await runTextJsonCompletion({
    systemPrompt,
    userPayload: {
      websiteDomain,
      websiteName,
      titleOrTopic: params.title,
      primaryKeyword: params.primaryKeyword,
      secondaryKeywords: params.secondaryKeywords || [],
      searchIntent: params.searchIntent || 'informational',
      targetAudience: params.targetAudience || '',
      tone: params.tone || 'informative',
      language: params.language || 'en',
      targetWordCount: params.targetWordCount || 1500,
      additionalInstructions: params.additionalInstructions || '',
      clusterContext: params.clusterContext || null
    },
    timeoutMs: 60000,
    temperature: 0.45,
    invalidCode: 'AI_ARTICLE_INVALID_RESPONSE',
    failedCode: 'AI_ARTICLE_GENERATION_FAILED',
    mockHandler
  });

  const cleanTitle = typeof parsed.title === 'string' ? parsed.title.trim() : '';
  const cleanIntro = typeof parsed.introduction === 'string' ? parsed.introduction.trim() : '';
  const rawSections = Array.isArray(parsed.sections) ? parsed.sections : [];

  const validSections = rawSections
    .filter((s) => s && typeof s.heading === 'string' && s.heading.trim() && typeof s.content === 'string' && s.content.trim())
    .map((s, index) => ({
      heading: s.heading.trim().slice(0, 240),
      content: s.content.trim(),
      order: index,
      subsections: Array.isArray(s.subsections)
        ? s.subsections
            .filter((sub) => sub && typeof sub.title === 'string' && sub.title.trim())
            .map((sub) => ({
              title: sub.title.trim().slice(0, 240),
              content: typeof sub.content === 'string' ? sub.content.trim() : ''
            }))
        : []
    }));

  if (!cleanTitle || validSections.length === 0) {
    throw createOpenAIImageError(
      'AI article generation response is missing a valid title or structured sections.',
      'AI_ARTICLE_INVALID_RESPONSE',
      502
    );
  }

  const validFaqs = Array.isArray(parsed.faqs)
    ? parsed.faqs
        .filter((f) => f && typeof f.question === 'string' && f.question.trim())
        .map((f) => ({
          question: f.question.trim().slice(0, 300),
          answer: typeof f.answer === 'string' ? f.answer.trim() : ''
        }))
    : [];

  return {
    model,
    usage,
    article: {
      title: cleanTitle.slice(0, 240),
      introduction: cleanIntro,
      sections: validSections,
      conclusion: typeof parsed.conclusion === 'string' ? parsed.conclusion.trim() : '',
      faqs: validFaqs,
      metadata: parsed.metadata && typeof parsed.metadata === 'object' ? parsed.metadata : {}
    }
  };
}

/**
 * Generate SEO & Open Graph metadata for an existing article using OPENAI_MODEL.
 * Never consumes image credits or invents keyword volume/difficulty scores.
 */
export async function generateArticleMetadataWithAI({
  websiteDomain = '',
  article = {},
  mockHandler = null
}) {
  const systemPrompt = [
    'You are an SEO metadata specialist.',
    'Return ONLY a valid JSON object matching:',
    '{"seoTitle":"string (50-60 chars ideal)","metaDescription":"string (140-160 chars ideal)","slug":"lowercase-hyphenated-slug","ogTitle":"string","ogDescription":"string","suggestedHeadings":["string"],"featuredImageAltText":"string"}',
    'Never invent search metrics or ranking promises.'
  ].join('\n');

  const { model, parsed, usage } = await runTextJsonCompletion({
    systemPrompt,
    userPayload: {
      websiteDomain,
      title: article.title,
      primaryKeyword: article.primaryKeyword,
      secondaryKeywords: article.secondaryKeywords || [],
      introduction: String(article.introduction || '').slice(0, 600),
      sectionHeadings: (article.sections || []).map((s) => s.heading)
    },
    timeoutMs: 30000,
    temperature: 0.3,
    invalidCode: 'AI_METADATA_INVALID_RESPONSE',
    failedCode: 'AI_METADATA_GENERATION_FAILED',
    mockHandler
  });

  if (typeof parsed.seoTitle !== 'string' || !parsed.seoTitle.trim()) {
    throw createOpenAIImageError(
      'AI metadata response did not contain a valid seoTitle.',
      'AI_METADATA_INVALID_RESPONSE',
      502
    );
  }

  return {
    model,
    usage,
    metadata: parsed
  };
}
