'use strict';
const cfg = require('./config');
const { generateDay } = require('./simulation');
const { forecast, metrics, MODELS } = require('./forecast');
const A = require('./anomaly');
const { optimize } = require('./optimizer');
const { HttpError, num, oneOf, check } = require('./validate');

const r3 = (a) => a.map((v) => +v.toFixed(4));
const LIMITS = {
  Données: "Qualité et quantité : capteurs défaillants, historique court, saisonnalité mal couverte.",
  'Boîte noire': "Un LSTM est difficile à expliquer à un exploitant ou à un régulateur.",
  Coût: "Capteurs, stockage, calcul et maintenance des modèles : l'économie doit couvrir ces frais.",
  Apports: 'Meilleure précision, automatisation de la décision, intégration des renouvelables, détection précoce des pannes.',
};

function parseFaults(errs, list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) { errs.push('faults must be an array'); return []; }
  if (list.length > 20) errs.push('faults: max 20 entries');
  return list.slice(0, 20).map((f, k) => {
    const p = `faults[${k}]`;
    if (!f || typeof f !== 'object') { errs.push(`${p} must be an object`); return null; }
    const type = oneOf(errs, `${p}.type`, f.type, A.FAULT_TYPES);
    if (!type) { errs.push(`${p}.type is required`); return null; }
    const start = num(errs, `${p}.start`, f.start, { min: 0, max: cfg.steps - 1, int: true, def: 32 });
    const length = num(errs, `${p}.length`, f.length, { min: 1, max: cfg.steps, int: true, def: A.DEFAULT_LEN[type] });
    return { type, start, length };
  }).filter(Boolean);
}

function build(store) {
  const routes = [];
  const add = (method, path, handler) => routes.push({ method, path, handler });

  add('GET', '/api/health', () => ({
    status: 200, body: { status: 'ok', uptimeS: Math.round(process.uptime()), time: new Date().toISOString(), version: '1.0.0' },
  }));

  add('GET', '/api/meta', () => ({
    status: 200,
    body: {
      dataNotice: 'Simulated data, not STEG data. Tariffs are fictional.',
      steps: cfg.steps, stepMinutes: 15, models: MODELS, faultTypes: A.FAULT_TYPES,
      endpoints: routes.map((r) => `${r.method} ${r.path}`),
    },
  }));

  add('GET', '/api/data', ({ query }) => {
    const e = [];
    const seed = num(e, 'seed', query.seed, { min: 1, max: 2 ** 31 - 2, int: true, def: 7 }); check(e);
    const d = generateDay(seed);
    return { status: 200, body: { seed, solarKw: r3(d.sun), loadKw: r3(d.load) } };
  });

  add('GET', '/api/forecast', ({ query }) => {
    const e = [];
    const seed = num(e, 'seed', query.seed, { min: 1, max: 2 ** 31 - 2, int: true, def: 7 });
    const model = oneOf(e, 'model', query.model, MODELS, 'XGBoost');
    const noise = num(e, 'noise', query.noise, { min: 0, max: 3, def: 1 }); check(e);
    const d = generateDay(seed);
    const p = forecast(d, model, noise);
    return { status: 200, body: { seed, model, noise, actualKw: r3(d.sun), forecastKw: r3(p), metrics: metrics(d.sun, p) } };
  });

  add('GET', '/api/forecast/compare', ({ query }) => {
    const e = [];
    const seed = num(e, 'seed', query.seed, { min: 1, max: 2 ** 31 - 2, int: true, def: 7 });
    const noise = num(e, 'noise', query.noise, { min: 0, max: 3, def: 1 }); check(e);
    const d = generateDay(seed);
    const ranking = MODELS.map((m) => ({ model: m, ...metrics(d.sun, forecast(d, m, noise)) })).sort((a, b) => a.rmse - b.rmse);
    return { status: 200, body: { seed, noise, ranking } };
  });

  add('POST', '/api/anomalies', ({ body, query }) => {
    const b = body || {};
    const e = [];
    const seed = num(e, 'seed', b.seed, { min: 1, max: 2 ** 31 - 2, int: true, def: 7 });
    const model = oneOf(e, 'model', b.model, MODELS, 'XGBoost');
    const noise = num(e, 'noise', b.noise, { min: 0, max: 3, def: 1 });
    const threshold = num(e, 'threshold', b.threshold, { min: 1, max: 8, def: 3 });
    const faults = parseFaults(e, b.faults);
    const log = oneOf(e, 'logIncidents', String(b.logIncidents ?? 'false'), ['true', 'false'], 'false'); check(e);
    const d = generateDay(seed);
    const pred = forecast(d, model, noise);
    const { actual, mask } = A.injectFaults(d.sun, faults);
    const det = A.detect(actual, pred, threshold);
    const alerts = A.toAlerts(det.flags, det.z, mask);
    if (log === 'true') {
      alerts.filter((a) => a.confirmed || a.severity !== 'medium').forEach((a) =>
        store.add({ type: 'anomaly', severity: a.severity, message: `Alert ${a.from}-${a.to} (z=${a.maxZ})`, step: a.startStep }));
    }
    return {
      status: 200,
      body: {
        seed, model, noise, threshold, faults,
        actualKw: r3(actual), forecastKw: r3(pred), flags: det.flags, groundTruth: mask,
        scores: det.flags && A.score(det.flags, mask, d.sun), alerts,
        maintenance: [...new Set(faults.map((f) => f.type))].map((t) => ({ type: t, advice: A.MAINTENANCE[t] })),
      },
    };
  });

  add('POST', '/api/optimize', ({ body }) => {
    const b = body || {};
    const e = [];
    const seed = num(e, 'seed', b.seed, { min: 1, max: 2 ** 31 - 2, int: true, def: 7 });
    const bt = b.tariffs && typeof b.tariffs === 'object' ? b.tariffs : {};
    const params = {
      capacityKwh: num(e, 'capacityKwh', b.capacityKwh, { min: 0.5, max: 1000, def: undefined }),
      powerKw: num(e, 'powerKw', b.powerKw, { min: 0.1, max: 500, def: undefined }),
      efficiency: num(e, 'efficiency', b.efficiency, { min: 0.5, max: 1, def: undefined }),
      initialSoc: num(e, 'initialSoc', b.initialSoc, { min: 0, max: 1000, def: undefined }),
      feedInTariff: num(e, 'feedInTariff', b.feedInTariff, { min: 0, max: 5, def: undefined }),
      tariffs: {
        night: num(e, 'tariffs.night', bt.night, { min: 0, max: 5, def: undefined }),
        day: num(e, 'tariffs.day', bt.day, { min: 0, max: 5, def: undefined }),
        peak: num(e, 'tariffs.peak', bt.peak, { min: 0, max: 5, def: undefined }),
      },
    };
    check(e);
    Object.keys(params).forEach((k) => params[k] === undefined && delete params[k]);
    Object.keys(params.tariffs).forEach((k) => params.tariffs[k] === undefined && delete params.tariffs[k]);
    const d = generateDay(seed);
    const r = optimize(d.sun, d.load, params);
    const slim = (s) => ({ ...s, log: undefined });
    return {
      status: 200,
      body: {
        seed, params: r.params, savingPct: r.savingPct,
        baseline: slim(r.baseline), optimized: slim(r.optimized),
        schedule: r.optimized.log.map((x) => ({ ...x, solarKw: +x.solarKw.toFixed(3), loadKw: +x.loadKw.toFixed(3),
          batteryKw: +x.batteryKw.toFixed(3), gridKw: +x.gridKw.toFixed(3), socKwh: +x.socKwh.toFixed(3) })),
      },
    };
  });

  add('GET', '/api/limits', () => ({ status: 200, body: LIMITS }));

  add('GET', '/api/incidents', ({ query }) => {
    const e = [];
    const status = oneOf(e, 'status', query.status, ['open', 'acknowledged', 'resolved']);
    const limit = num(e, 'limit', query.limit, { min: 1, max: 500, int: true, def: 100 }); check(e);
    return { status: 200, body: { items: store.list({ status, limit }) } };
  });

  add('POST', '/api/incidents', ({ body }) => {
    const b = body || {};
    const e = [];
    const type = typeof b.type === 'string' && b.type.length <= 50 ? b.type : (e.push('type (string<=50) required'), '');
    const message = typeof b.message === 'string' && b.message.length && b.message.length <= 500 ? b.message : (e.push('message (string<=500) required'), '');
    const severity = oneOf(e, 'severity', b.severity, ['medium', 'high', 'critical'], 'medium');
    const step = num(e, 'step', b.step, { min: 0, max: cfg.steps - 1, int: true }); check(e);
    return { status: 201, body: store.add({ type, severity, message, step }) };
  });

  add('PATCH', '/api/incidents/:id', ({ body, params }) => {
    const e = [];
    const status = oneOf(e, 'status', (body || {}).status, ['open', 'acknowledged', 'resolved']);
    if (!status) e.push('status is required'); check(e);
    const it = store.setStatus(params.id, status);
    if (!it) throw new HttpError(404, 'Incident not found');
    return { status: 200, body: it };
  });

  add('DELETE', '/api/incidents/:id', ({ params }) => {
    if (!store.remove(params.id)) throw new HttpError(404, 'Incident not found');
    return { status: 204, body: null };
  });

  return routes;
}

function match(routes, method, pathname) {
  let pathMatched = false;
  for (const r of routes) {
    const rp = r.path.split('/'), pp = pathname.split('/');
    if (rp.length !== pp.length) continue;
    const params = {};
    const ok = rp.every((seg, i) => (seg.startsWith(':') ? ((params[seg.slice(1)] = decodeURIComponent(pp[i])), true) : seg === pp[i]));
    if (!ok) continue;
    pathMatched = true;
    if (r.method === method) return { route: r, params };
  }
  return { route: null, pathMatched };
}

module.exports = { build, match };
