'use strict';
const path = require('path');

const int = (v, d) => (Number.isFinite(parseInt(v, 10)) ? parseInt(v, 10) : d);

module.exports = {
  port: int(process.env.PORT, 3000),
  host: process.env.HOST || '127.0.0.1',
  // If set, every /api request (except /api/health) needs header "x-api-key: <value>"
  apiKey: process.env.API_KEY || '',
  corsOrigin: process.env.CORS_ORIGIN || '*',
  maxBodyBytes: int(process.env.MAX_BODY_BYTES, 64 * 1024),
  rateLimit: { windowMs: 60_000, max: int(process.env.RATE_LIMIT, 120) },
  requestTimeoutMs: int(process.env.REQUEST_TIMEOUT_MS, 10_000),
  staticDir: path.resolve(__dirname, '..', '..'),
  dataDir: process.env.DATA_DIR || path.resolve(__dirname, '..', 'data'),
  logLevel: process.env.LOG_LEVEL || 'info',
  steps: 96, // 15-min steps per day
  dt: 0.25, // hours per step
};
