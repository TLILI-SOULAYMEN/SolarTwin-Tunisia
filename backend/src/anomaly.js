'use strict';
const { N } = require('./simulation');

const FAULT_TYPES = ['stuck', 'soil', 'drop', 'spike'];
const MAINTENANCE = {
  stuck: 'Valeur figée : vérifier câblage/capteur, ajouter un test de variance nulle.',
  soil: 'Rendement en baisse progressive : planifier un nettoyage, suivre le ratio réel/prévu.',
  drop: "Production quasi nulle : contrôler l'onduleur et les protections, alerte immédiate.",
  spike: 'Valeur aberrante isolée : filtrer, vérifier la mesure avant toute action.',
};
const DEFAULT_LEN = { stuck: 14, soil: 14, drop: 10, spike: 3 };

function injectFaults(sun, faults) {
  const a = sun.slice();
  const mask = Array(N).fill(false);
  for (const f of faults) {
    const end = Math.min(N, f.start + f.length);
    for (let i = f.start; i < end; i++) {
      mask[i] = true;
      if (f.type === 'stuck') a[i] = sun[f.start];
      else if (f.type === 'soil') a[i] = sun[i] * (1 - (0.45 * (i - f.start + 1)) / f.length);
      else if (f.type === 'drop') a[i] = sun[i] * 0.05;
      else a[i] = sun[i] + 2.8;
    }
  }
  return { actual: a, mask };
}

const median = (x) => [...x].sort((u, v) => u - v)[N >> 1];

// Robust z-score (MAD) on forecast residuals.
function detect(actual, pred, threshold) {
  const r = actual.map((v, i) => v - pred[i]);
  const m0 = median(r);
  const mad = median(r.map((v) => Math.abs(v - m0))) * 1.4826 + 1e-6;
  const z = r.map((v) => Math.abs(v - m0) / mad);
  return { residuals: r, z, flags: z.map((v) => v > threshold), mad, median: m0 };
}

function score(flags, mask, sun) {
  let tp = 0, fp = 0, fn = 0;
  flags.forEach((f, i) => {
    if (f && mask[i]) tp++;
    else if (f) fp++;
    else if (mask[i] && Math.abs(sun[i]) > 0) fn++;
  });
  const precision = tp + fp ? tp / (tp + fp) : 0;
  const recall = tp + fn ? tp / (tp + fn) : 0;
  const f1 = precision + recall ? (2 * precision * recall) / (precision + recall) : 0;
  const daylight = sun.filter((v) => v > 0).length;
  const alarmsDay = flags.filter((f, i) => f && sun[i] > 0).length;
  const health = Math.max(0, 100 - (100 * alarmsDay) / daylight);
  return { tp, fp, fn, precision, recall, f1, falseAlarms: fp, health };
}

// Group consecutive flagged steps into alert events with severity.
function toAlerts(flags, z, faultMask) {
  const alerts = [];
  let cur = null;
  flags.forEach((f, i) => {
    if (f) {
      if (!cur) cur = { start: i, end: i, maxZ: z[i] };
      else { cur.end = i; cur.maxZ = Math.max(cur.maxZ, z[i]); }
    } else if (cur) { alerts.push(cur); cur = null; }
  });
  if (cur) alerts.push(cur);
  const t = (i) => `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`;
  return alerts.map((a) => ({
    from: t(a.start), to: t(a.end), startStep: a.start, endStep: a.end,
    maxZ: +a.maxZ.toFixed(2),
    severity: a.maxZ > 10 ? 'critical' : a.maxZ > 5 ? 'high' : 'medium',
    confirmed: faultMask.slice(a.start, a.end + 1).some(Boolean),
  }));
}

module.exports = { FAULT_TYPES, MAINTENANCE, DEFAULT_LEN, injectFaults, detect, score, toAlerts };
