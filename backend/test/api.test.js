'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const os = require('os');
const fs = require('fs');
const path = require('path');
const { createServer } = require('../src/server');
const { IncidentStore } = require('../src/store');
const { generateDay } = require('../src/simulation');
const { forecast, metrics } = require('../src/forecast');
const A = require('../src/anomaly');
const { optimize } = require('../src/optimizer');

async function start(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'st-'));
  const { server } = createServer({ store: new IncidentStore(dir), ...opts });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (m, p, body, headers = {}) => {
    const res = await fetch(base + p, { method: m, headers: { 'content-type': 'application/json', ...headers }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    return { status: res.status, headers: res.headers, json: text ? JSON.parse(text) : null };
  };
  return { base, call, close: () => new Promise((r) => server.close(r)) };
}

test('simulation is deterministic and physical', () => {
  const a = generateDay(7), b = generateDay(7), c = generateDay(8);
  assert.deepEqual(a.sun, b.sun);
  assert.notDeepEqual(a.sun, c.sun);
  assert.equal(a.sun.length, 96);
  assert.ok(a.sun.every((v) => v >= 0 && v <= 5));
  assert.equal(a.sun[0], 0);
});

test('better models have lower error', () => {
  const d = generateDay(7);
  const m = (n) => metrics(d.sun, forecast(d, n, 1)).rmse;
  assert.ok(m('LSTM') < m('XGBoost') && m('XGBoost') < m('Persistance'));
  assert.equal(metrics(d.sun, d.sun).rmse, 0);
});

test('anomaly detector finds an inverter drop', () => {
  const d = generateDay(7);
  const { actual, mask } = A.injectFaults(d.sun, [{ type: 'drop', start: 40, length: 10 }]);
  const det = A.detect(actual, forecast(d, 'XGBoost', 1), 3);
  const s = A.score(det.flags, mask, d.sun);
  assert.ok(s.recall > 0.7, 'recall ' + s.recall);
  assert.ok(A.toAlerts(det.flags, det.z, mask).some((x) => x.confirmed));
});

test('optimizer saves money and respects battery limits', () => {
  const d = generateDay(7);
  const r = optimize(d.sun, d.load);
  assert.ok(r.optimized.costTnd < r.baseline.costTnd);
  for (const x of r.optimized.log) {
    assert.ok(x.socKwh >= -1e-9 && x.socKwh <= 10 + 1e-9);
    assert.ok(Math.abs(x.batteryKw) <= 3 + 1e-9);
  }
});

test('API: health, forecast, validation, 404/405', async () => {
  const s = await start();
  try {
    assert.equal((await s.call('GET', '/api/health')).json.status, 'ok');
    const f = await s.call('GET', '/api/forecast?model=LSTM&noise=0.5');
    assert.equal(f.status, 200);
    assert.equal(f.json.forecastKw.length, 96);
    assert.equal(f.headers.get('x-content-type-options'), 'nosniff');
    const bad = await s.call('GET', '/api/forecast?model=nope&noise=99');
    assert.equal(bad.status, 400);
    assert.equal(bad.json.details.length, 2);
    assert.equal((await s.call('GET', '/api/nothing')).status, 404);
    assert.equal((await s.call('DELETE', '/api/health')).status, 405);
  } finally { await s.close(); }
});

test('API: anomalies and optimize', async () => {
  const s = await start();
  try {
    const a = await s.call('POST', '/api/anomalies', { faults: [{ type: 'spike', start: 50 }, { type: 'soil', start: 30 }], threshold: 3 });
    assert.equal(a.status, 200);
    assert.equal(a.json.maintenance.length, 2);
    assert.ok(a.json.scores.f1 >= 0);
    assert.equal((await s.call('POST', '/api/anomalies', { faults: [{ type: 'bogus' }] })).status, 400);
    const o = await s.call('POST', '/api/optimize', { capacityKwh: 20, powerKw: 5 });
    assert.equal(o.status, 200);
    assert.equal(o.json.params.capacityKwh, 20);
    assert.equal(o.json.schedule.length, 96);
    assert.equal((await s.call('POST', '/api/optimize', { capacityKwh: -1 })).status, 400);
  } finally { await s.close(); }
});

test('API: incidents CRUD', async () => {
  const s = await start();
  try {
    const c = await s.call('POST', '/api/incidents', { type: 'manual', message: 'check inverter', severity: 'high', step: 10 });
    assert.equal(c.status, 201);
    const id = c.json.id;
    assert.equal((await s.call('PATCH', `/api/incidents/${id}`, { status: 'resolved' })).json.status, 'resolved');
    assert.equal((await s.call('GET', '/api/incidents?status=resolved')).json.items.length, 1);
    assert.equal((await s.call('DELETE', `/api/incidents/${id}`)).status, 204);
    assert.equal((await s.call('DELETE', `/api/incidents/${id}`)).status, 404);
    assert.equal((await s.call('POST', '/api/incidents', { type: 'x' })).status, 400);
  } finally { await s.close(); }
});

test('API: bad JSON, wrong content type, oversized body', async () => {
  const s = await start();
  try {
    const post = (body, ct = 'application/json') => fetch(s.base + '/api/anomalies', { method: 'POST', headers: { 'content-type': ct }, body });
    assert.equal((await post('{bad')).status, 400);
    assert.equal((await post('[1]')).status, 400);
    assert.equal((await post('x', 'text/plain')).status, 415);
    assert.equal((await post(JSON.stringify({ pad: 'x'.repeat(70000) }))).status, 413);
  } finally { await s.close(); }
});

test('API key and rate limit', async () => {
  const s = await start({ apiKey: 'secret' });
  try {
    assert.equal((await s.call('GET', '/api/health')).status, 200);
    assert.equal((await s.call('GET', '/api/limits')).status, 401);
    assert.equal((await s.call('GET', '/api/limits', null, { 'x-api-key': 'secret' })).status, 200);
  } finally { await s.close(); }
  const s2 = await start({ rateLimit: { windowMs: 60000, max: 3 } });
  try {
    const codes = [];
    for (let i = 0; i < 5; i++) codes.push((await s2.call('GET', '/api/limits')).status);
    assert.deepEqual(codes, [200, 200, 200, 429, 429]);
  } finally { await s2.close(); }
});

test('static: serves index.html, blocks backend source', async () => {
  const s = await start();
  try {
    const home = await fetch(s.base + '/');
    assert.equal(home.status, 200);
    assert.match(await home.text(), /SolarTwin/);
    for (const p of ['/backend/src/config.js', '/package.json', '/%2e%2e/README.md', '/backend/data/incidents.json'])
      assert.notEqual((await fetch(s.base + p)).status, 200, p);
  } finally { await s.close(); }
});
