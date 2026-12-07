'use strict';
const { N, hourOf } = require('./simulation');
const { dt } = require('./config');

const DEFAULTS = {
  capacityKwh: 10, powerKw: 3, efficiency: 0.95, initialSoc: 2, feedInTariff: 0.08,
  tariffs: { night: 0.15, day: 0.25, peak: 0.35 }, // fictional TND/kWh
};

function mergeParams(p = {}) {
  return { ...DEFAULTS, ...p, tariffs: { ...DEFAULTS.tariffs, ...(p.tariffs || {}) } };
}

function simulate(sun, load, opt, params) {
  const { capacityKwh: CAP, powerKw: PW, efficiency: EF, feedInTariff: FIT, tariffs } = params;
  const priceAt = (i) => {
    const h = hourOf(i);
    return h >= 18 && h < 22 ? tariffs.peak : h >= 22 || h < 6 ? tariffs.night : tariffs.day;
  };
  let soc = Math.min(CAP, params.initialSoc), cost = 0, solarUsed = 0, imported = 0, exported = 0;
  const log = [];
  for (let i = 0; i < N; i++) {
    const s = sun[i], l = load[i], pr = priceAt(i);
    let net = s - l, b = 0;
    if (opt) {
      if (net > 0) { b = Math.min(net, PW, (CAP - soc) / (dt * EF)); net -= b; }
      else if (pr >= tariffs.peak || (pr >= tariffs.day && soc > 0.6 * CAP)) {
        b = -Math.min(-net, PW, (soc * EF) / dt); net -= b;
      } else if (pr <= tariffs.night && soc < 0.6 * CAP) {
        const c = Math.min(PW, (0.6 * CAP - soc) / (dt * EF)); b = c; net -= c;
      }
      soc = Math.min(CAP, Math.max(0, soc + (b > 0 ? b * dt * EF : (b * dt) / EF)));
    }
    const g = -net;
    cost += g > 0 ? g * dt * pr : g * dt * FIT;
    imported += Math.max(0, g) * dt;
    exported += Math.max(0, -g) * dt;
    solarUsed += Math.min(s, l) * dt + (opt && b > 0 && s > l ? Math.min(b, s - l) * dt : 0);
    log.push({ step: i, solarKw: s, loadKw: l, batteryKw: b, gridKw: g, socKwh: soc, price: pr });
  }
  const totalSolar = sun.reduce((a, v) => a + v, 0) * dt;
  return {
    costTnd: cost, selfConsumption: totalSolar ? solarUsed / totalSolar : 0,
    importKwh: imported, exportKwh: exported, log,
  };
}

function optimize(sun, load, p) {
  const params = mergeParams(p);
  const baseline = simulate(sun, load, false, params);
  const optimized = simulate(sun, load, true, params);
  const savingPct = baseline.costTnd ? (100 * (baseline.costTnd - optimized.costTnd)) / Math.abs(baseline.costTnd) : 0;
  return { params, baseline, optimized, savingPct };
}

module.exports = { optimize, mergeParams, DEFAULTS };
