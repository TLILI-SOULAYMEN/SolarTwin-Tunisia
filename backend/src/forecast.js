'use strict';
const { N } = require('./simulation');

const SIGMA = { Persistance: 0.55, XGBoost: 0.28, LSTM: 0.18 };
const MODELS = Object.keys(SIGMA);

// Emulated predictors (growing noise: persistence > XGBoost > LSTM).
function forecast(day, model = 'XGBoost', noise = 1) {
  const pers = model === 'Persistance';
  return day.sun.map((v, i) =>
    Math.max(0, (pers ? v * 0.8 : v) + (pers ? day.noiseP[i] : day.noiseUnit[i]) * SIGMA[model] * noise * (v > 0 ? 1 : 0))
  );
}

function metrics(actual, pred) {
  let ae = 0, se = 0, sum = 0, sst = 0;
  actual.forEach((v, i) => {
    const e = pred[i] - v;
    ae += Math.abs(e);
    se += e * e;
    sum += v;
  });
  const mean = sum / N;
  actual.forEach((v) => (sst += (v - mean) ** 2));
  return { mae: ae / N, rmse: Math.sqrt(se / N), r2: sst ? 1 - se / sst : 0 };
}

module.exports = { forecast, metrics, MODELS, SIGMA };
