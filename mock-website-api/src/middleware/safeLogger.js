/**
 * Minimal request logger that intentionally excludes headers, auth tokens,
 * API keys, cookies, and request bodies so credentials never enter logs.
 */
export function safeLogger(req, res, next) {
  const startedAt = Date.now();
  const safePath = String(req.originalUrl || req.url || '').split('?')[0];

  res.on('finish', () => {
    const durationMs = Date.now() - startedAt;
    console.log(
      `[${new Date().toISOString()}] ${req.method} ${safePath} -> ${res.statusCode} (${durationMs}ms)`
    );
  });

  next();
}
