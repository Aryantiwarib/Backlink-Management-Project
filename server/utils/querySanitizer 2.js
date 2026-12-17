import mongoose from 'mongoose';

export const MAX_SEARCH_LENGTH = 120;
const FORBIDDEN_PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

function createQueryError(message, code = 'INVALID_QUERY_PARAMETER', status = 400) {
  const err = new Error(message);
  err.code = code;
  err.status = status;
  return err;
}

/**
 * Escape all regular-expression metacharacters so user input is treated strictly as literal text.
 */
export function escapeRegExp(value) {
  return String(value ?? '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Validate and normalize a user-supplied text search parameter into a bounded, escaped literal RegExp.
 * Rejects non-string operator objects (NoSQL injection) and excessive lengths (ReDoS mitigation).
 */
export function buildSafeSearchRegex(rawInput, { maxLength = MAX_SEARCH_LENGTH, flags = 'i' } = {}) {
  if (rawInput === undefined || rawInput === null) return null;
  if (typeof rawInput !== 'string') {
    throw createQueryError('Search parameter must be a plain string.', 'INVALID_QUERY_OPERATOR', 400);
  }
  const trimmed = rawInput.trim();
  if (!trimmed) return null;
  if (trimmed.length > 500) {
    throw createQueryError(
      'Search query exceeds maximum allowed length of 500 characters.',
      'SEARCH_QUERY_TOO_LONG',
      400
    );
  }
  const bounded = trimmed.slice(0, maxLength);
  return new RegExp(escapeRegExp(bounded), flags);
}

/**
 * Validate a scalar string filter (e.g. status, provider, type) and check optional allowlist.
 * Blocks object-based MongoDB operator injection (e.g. { $ne: ... }).
 */
export function sanitizeStringFilter(rawValue, allowedValues = null) {
  if (rawValue === undefined || rawValue === null) return null;
  if (typeof rawValue !== 'string') {
    throw createQueryError('Filter parameter must be a plain string.', 'INVALID_QUERY_OPERATOR', 400);
  }
  const trimmed = rawValue.trim();
  if (!trimmed || trimmed === 'all') return null;
  if (trimmed.length > 100) {
    throw createQueryError('Filter parameter is too long.', 'INVALID_QUERY_PARAMETER', 400);
  }
  if (Array.isArray(allowedValues) && !allowedValues.includes(trimmed)) {
    throw createQueryError('Unsupported filter value.', 'INVALID_QUERY_PARAMETER', 400);
  }
  return trimmed;
}

/**
 * Validate a numeric query filter (e.g. minDA, maxDA) without allowing operator objects.
 */
export function sanitizeFiniteNumberFilter(rawValue) {
  if (rawValue === undefined || rawValue === null || rawValue === '') return null;
  if (typeof rawValue === 'object') {
    throw createQueryError('Numeric filter cannot be an object.', 'INVALID_QUERY_OPERATOR', 400);
  }
  const parsed = Number(rawValue);
  if (!Number.isFinite(parsed)) {
    throw createQueryError('Invalid numeric filter parameter.', 'INVALID_QUERY_PARAMETER', 400);
  }
  return parsed;
}

/**
 * Enforce explicit sort field allowlist and bounded sort direction.
 */
export function resolveAllowlistedSort(sortBy, sortOrder, allowedFields, defaultField = 'createdAt') {
  const safeSortField =
    typeof sortBy === 'string' && Array.isArray(allowedFields) && allowedFields.includes(sortBy)
      ? sortBy
      : defaultField;
  const normalizedDir = typeof sortOrder === 'string' ? sortOrder.trim().toLowerCase() : 'desc';
  const safeSortDirection = normalizedDir === 'asc' ? 1 : -1;
  return {
    sortField: safeSortField,
    sortDirection: safeSortDirection,
    sort: { [safeSortField]: safeSortDirection }
  };
}

/**
 * Wrap Mongoose sanitizeFilter on user-supplied filter objects so untrusted nested $-operators
 * are neutralized without affecting internal trusted queries.
 */
export function sanitizeUserFilter(filterObj) {
  if (!filterObj || typeof filterObj !== 'object' || Array.isArray(filterObj)) {
    return {};
  }
  return mongoose.sanitizeFilter({ ...filterObj });
}

/**
 * Recursively scan untrusted input objects for MongoDB query operators ($...)
 * or prototype-pollution keys (__proto__, constructor, prototype).
 */
export function findForbiddenMongoKey(value, depth = 0) {
  if (!value || typeof value !== 'object' || Buffer.isBuffer(value) || value instanceof Date) {
    return null;
  }
  if (depth > 12) {
    return 'max_depth_exceeded';
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const hit = findForbiddenMongoKey(value[i], depth + 1);
      if (hit) return hit;
    }
    return null;
  }

  for (const key of Object.getOwnPropertyNames(value)) {
    if (key.startsWith('$') || FORBIDDEN_PROTOTYPE_KEYS.has(key)) {
      return key;
    }
    const nestedHit = findForbiddenMongoKey(value[key], depth + 1);
    if (nestedHit) return nestedHit;
  }
  return null;
}

/**
 * Express middleware rejecting MongoDB operator injection ($ne, $gt, $where, etc.)
 * and prototype pollution keys across req.query, req.params, and parsed JSON req.body.
 */
export function rejectNoSqlInjection(req, res, next) {
  const sources = [
    ['query', req.query],
    ['params', req.params],
    ['body', req.body]
  ];

  for (const [sourceName, payload] of sources) {
    if (!payload || Buffer.isBuffer(payload)) continue;
    const hit = findForbiddenMongoKey(payload);
    if (hit) {
      return res.status(400).json({
        success: false,
        code: 'INVALID_QUERY_OPERATOR',
        message: `Forbidden operator or property "${hit}" in ${sourceName}.`
      });
    }
  }

  return next();
}
