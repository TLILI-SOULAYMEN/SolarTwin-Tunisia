'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const cfg = require('./config');
const { build, match } = require('./routes');
const { IncidentStore } = require('./store');
const { HttpError } = require('./validate');

const LEVELS = { debug: 0, info: 1, warn: 2, error: 3 };
const log = (lvl, msg, extra = {}) => {
  if (LEVELS[lvl] >= (LEVELS[cfg.logLevel] ?? 1)) console.log(JSON.stringify({ t: new Date().toISOString(), lvl, msg, ...extra }));
};

const SEC_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'no-referrer',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; img-src 'self' data:",
};
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  const timer = setInterval(() => { const now = Date.now(); for (const [k, v] of hits) if (v.reset <= now) hits.delete(k); }, windowMs);
  timer.unref();
  return (key) => {
    const now = Date.now();
    let h = hits.get(key);
    if (!h || h.reset <= now) { h = { n: 0, reset: now + windowMs }; hits.set(key, h); }
    h.n++;
    return { ok: h.n <= max, remaining: Math.max(0, max - h.n), reset: Math.ceil((h.reset - now) / 1000) };
  };
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const type = (req.headers['content-type'] || '').split(';')[0].trim();
    if (type && type !== 'application/json') return reject(new HttpError(415, 'Content-Type must be application/json'));
    let size = 0, tooBig = false; const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { if (!tooBig) { tooBig = true; chunks.length = 0; reject(new HttpError(413, 'Payload too large')); } return; } // drain, don't buffer
      chunks.push(c);
    });
    req.on('end', () => {
      if (tooBig) return;
      if (!size) return resolve({});
      try {
        const v = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (v === null || typeof v !== 'object' || Array.isArray(v)) throw 0;
        resolve(v);
      } catch { reject(new HttpError(400, 'Invalid JSON body (object expected)')); }
    });
    req.on('error', reject);
  });
}

function safeEqual(a, b) {
  const x = Buffer.from(a), y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  const rel = pathname === '/' ? 'index.html' : decodeURIComponent(pathname).replace(/^[/\\]+/, '');
  const full = path.resolve(cfg.staticDir, rel);
  // only index.html and assets, no traversal, never backend/ or dotfiles
  const inRoot = full.startsWith(cfg.staticDir + path.sep);
  const blocked = /(^|[\\/])(backend|node_modules|\.[^\\/]*)([\\/]|$)/.test(path.relative(cfg.staticDir, full));
  if (!inRoot || blocked || !fs.existsSync(full) || !fs.statSync(full).isFile()) return false;
  const ext = path.extname(full).toLowerCase();
  if (!MIME[ext]) return false;
  res.writeHead(200, { 'Content-Type': MIME[ext], ...SEC_HEADERS });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(full).pipe(res);
  return true;
}

function createServer(options = {}) {
  const store = options.store || new IncidentStore(cfg.dataDir);
  const routes = build(store);
  const limiter = createRateLimiter(options.rateLimit || cfg.rateLimit);
  const apiKey = options.apiKey ?? cfg.apiKey;

  const server = http.createServer(async (req, res) => {
    const id = crypto.randomUUID();
    const t0 = process.hrtime.bigint();
    const url = new URL(req.url, 'http://localhost');
    const send = (status, body, extra = {}) => {
      const payload = body === null ? '' : JSON.stringify(body);
      res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Request-Id': id,
        'Access-Control-Allow-Origin': cfg.corsOrigin, 'Access-Control-Allow-Headers': 'Content-Type, X-API-Key',
        'Access-Control-Allow-Methods': 'GET,POST,PATCH,DELETE,OPTIONS', Vary: 'Origin', ...SEC_HEADERS, ...extra,
      });
      res.end(payload);
    };
    res.on('finish', () => log('info', 'request', {
      id, method: req.method, path: url.pathname, status: res.statusCode, ms: +(Number(process.hrtime.bigint() - t0) / 1e6).toFixed(1),
    }));
    req.setTimeout(cfg.requestTimeoutMs, () => req.destroy());

    try {
      if (!url.pathname.startsWith('/api/')) {
        if (serveStatic(req, res, url.pathname)) return;
        return send(404, { error: 'Not found' });
      }
      if (req.method === 'OPTIONS') return send(204, null);

      const ip = req.socket.remoteAddress || 'unknown';
      const rl = limiter(ip);
      const rlh = { 'X-RateLimit-Remaining': String(rl.remaining), 'X-RateLimit-Reset': String(rl.reset) };
      if (!rl.ok) return send(429, { error: 'Too many requests' }, { ...rlh, 'Retry-After': String(rl.reset) });

      if (apiKey && url.pathname !== '/api/health') {
        const k = String(req.headers['x-api-key'] || '');
        if (!safeEqual(k, apiKey)) return send(401, { error: 'Invalid or missing API key' }, rlh);
      }

      const m = match(routes, req.method, url.pathname);
      if (!m.route) return m.pathMatched ? send(405, { error: 'Method not allowed' }, rlh) : send(404, { error: 'Not found' }, rlh);

      const query = Object.fromEntries(url.searchParams);
      const body = ['POST', 'PATCH', 'PUT'].includes(req.method) ? await readBody(req, cfg.maxBodyBytes) : undefined;
      const out = await m.route.handler({ query, body, params: m.params, req });
      return send(out.status, out.body, rlh);
    } catch (err) {
      if (err instanceof HttpError) return send(err.status, { error: err.message, details: err.details });
      log('error', 'unhandled', { id, err: String(err && err.stack || err) });
      if (!res.headersSent) send(500, { error: 'Internal server error', requestId: id });
    }
  });
  server.requestTimeout = cfg.requestTimeoutMs;
  server.headersTimeout = cfg.requestTimeoutMs;
  server.keepAliveTimeout = 5000;
  return { server, store };
}

module.exports = { createServer };

if (require.main === module) {
  const { server } = createServer();
  server.listen(cfg.port, cfg.host, () => log('info', 'listening', { url: `http://${cfg.host}:${cfg.port}`, auth: !!cfg.apiKey }));
  const shutdown = (sig) => {
    log('info', 'shutting down', { sig });
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 5000).unref();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('unhandledRejection', (e) => log('error', 'unhandledRejection', { err: String(e) }));
}
