'use strict';
// Deterministic synthetic day (96 x 15 min). SIMULATED data - not STEG data.
const { steps: N } = require('./config');

const hourOf = (i) => i / 4;

function makeRng(seed) {
  let s = ((Math.floor(seed) % 2147483646) + 2147483646) % 2147483646 || 1;
  const rnd = () => (s = (s * 16807) % 2147483647) / 2147483647;
  const gs = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.73;
  return { rnd, gs };
}

function generateDay(seed = 7) {
  const { rnd, gs } = makeRng(seed);
  const sun = [];
  const load = [];
  let cl = 0.85;
  for (let i = 0; i < N; i++) {
    cl = Math.min(1, Math.max(0.35, cl + gs() * 0.05));
    const h = hourOf(i);
    sun.push(h > 6 && h < 19 ? 5 * Math.sin((Math.PI * (h - 6)) / 13) * cl : 0);
    load.push(
      Math.max(0.2, 0.6 + 0.5 * Math.exp(-((h - 8) ** 2) / 2) + 0.9 * Math.exp(-((h - 20) ** 2) / 3) + gs() * 0.06)
    );
  }
  const noiseUnit = Array.from({ length: N }, gs);
  const noiseP = Array.from({ length: N }, gs);
  return { sun, load, noiseUnit, noiseP, rnd, gs };
}

module.exports = { generateDay, makeRng, hourOf, N };
