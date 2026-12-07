'use strict';
class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

// Minimal validators; each collects errors into `errs`.
function num(errs, name, v, { min, max, def, int } = {}) {
  if (v === undefined || v === null || v === '') return def;
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n)) { errs.push(`${name} must be a number`); return def; }
  if (int && !Number.isInteger(n)) errs.push(`${name} must be an integer`);
  if (min !== undefined && n < min) errs.push(`${name} must be >= ${min}`);
  if (max !== undefined && n > max) errs.push(`${name} must be <= ${max}`);
  return n;
}
function oneOf(errs, name, v, list, def) {
  if (v === undefined || v === null || v === '') return def;
  if (!list.includes(v)) errs.push(`${name} must be one of: ${list.join(', ')}`);
  return v;
}
function check(errs) {
  if (errs.length) throw new HttpError(400, 'Validation failed', errs);
}

module.exports = { HttpError, num, oneOf, check };
