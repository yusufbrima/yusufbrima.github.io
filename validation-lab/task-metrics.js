'use strict';

function mean(values) {
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function multiclassMetrics(rows, labels, detailed) {
  const size = labels.length;
  const matrix = Array.from({ length: size }, () => Array(size).fill(0));
  const correct = [];
  let squaredError = 0;
  for (const { truth, probabilities } of rows) {
    let predicted = 0;
    for (let index = 0; index < size; index += 1) {
      if (probabilities[index] > probabilities[predicted]) predicted = index;
      squaredError += (probabilities[index] - Number(index === truth)) ** 2;
    }
    matrix[truth][predicted] += 1;
    if (detailed) correct.push({ truth: Number(predicted === truth), score: probabilities[predicted] });
  }
  const perClass = labels.map((name, index) => {
    const tp = matrix[index][index];
    const support = matrix[index].reduce((sum, value) => sum + value, 0);
    const predicted = matrix.reduce((sum, row) => sum + row[index], 0);
    const precision = predicted ? tp / predicted : null;
    const recall = support ? tp / support : null;
    const f1 = (support || predicted) ? (2 * tp) / (support + predicted) : null;
    let curve;
    if (detailed) {
      const scores = rows.map(({ truth, probabilities }) => ({ truth: Number(truth === index), score: probabilities[index] }));
      scores.sort((a, b) => b.score - a.score);
      curve = ranking(scoreGroups(scores), support, rows.length - support);
    }
    return { name, tp, support, precision, recall, f1, auroc: curve?.auroc ?? null, roc: curve?.roc ?? [] };
  });
  const aucs = perClass.map(({ auroc }) => auroc).filter((value) => value !== null);
  const f1s = perClass.map(({ f1 }) => f1).filter((value) => value !== null);
  const metrics = {
    accuracy: perClass.reduce((sum, { tp }) => sum + tp, 0) / rows.length,
    f1: f1s.length ? mean(f1s) : null,
    auroc: aucs.length ? mean(aucs) : null,
    brier: squaredError / rows.length,
  };
  return detailed ? { metrics, matrix, perClass, calibration: calibrationPoints(correct) } : { metrics };
}

function regressionMetrics(rows, detailed) {
  const origin = rows[0].truth;
  const averageOffset = mean(rows.map(({ truth }) => truth - origin));
  let squared = 0;
  let absolute = 0;
  let variation = 0;
  let sum = 0;
  for (const { truth, score } of rows) {
    const error = score - truth;
    squared += error ** 2;
    absolute += Math.abs(error);
    variation += (truth - origin - averageOffset) ** 2;
    sum += error;
  }
  const metrics = {
    mae: absolute / rows.length,
    rmse: Math.sqrt(squared / rows.length),
    r2: variation ? 1 - squared / variation : null,
    bias: sum / rows.length,
  };
  if (!detailed) return { metrics };
  const stride = Math.max(1, Math.ceil(rows.length / 600));
  const points = rows.filter((_, index) => index % stride === 0).map(({ truth, score }) => [truth, score]);
  return { metrics, points };
}

function concordance(rows) {
  const risks = [...new Set(rows.map(({ score }) => score))].sort((a, b) => a - b);
  const rank = new Map(risks.map((score, index) => [score, index + 1]));
  const tree = new Uint32Array(risks.length + 1);
  const sorted = [...rows].sort((a, b) => b.time - a.time);
  const prefix = (index) => {
    let total = 0;
    for (; index > 0; index -= index & -index) total += tree[index];
    return total;
  };
  let pairs = 0;
  let matched = 0;
  let start = 0;
  while (start < sorted.length) {
    let end = start + 1;
    while (end < sorted.length && sorted[end].time === sorted[start].time) end += 1;
    for (let index = start; index < end; index += 1) {
      if (sorted[index].truth === 1) {
        const r = rank.get(sorted[index].score);
        const below = prefix(r - 1);
        pairs += start;
        matched += below + (prefix(r) - below) / 2;
      }
    }
    for (let index = start; index < end; index += 1) {
      for (let r = rank.get(sorted[index].score); r < tree.length; r += r & -r) tree[r] += 1;
    }
    start = end;
  }
  return { cIndex: pairs ? matched / pairs : null, pairs };
}

function kaplanMeier(rows) {
  if (!rows.length) return [];
  const sorted = [...rows].sort((a, b) => a.time - b.time);
  const points = [[0, 1]];
  let survival = 1;
  let start = 0;
  while (start < sorted.length) {
    const time = sorted[start].time;
    let end = start;
    let events = 0;
    while (end < sorted.length && sorted[end].time === time) {
      events += sorted[end].truth;
      end += 1;
    }
    if (events) {
      survival *= 1 - events / (sorted.length - start);
      points.push([time, survival]);
    }
    start = end;
  }
  const lastTime = sorted.at(-1).time;
  if (lastTime > points.at(-1)[0]) points.push([lastTime, survival]);
  return points;
}

function survivalMetrics(rows, detailed) {
  const metrics = {
    ...concordance(rows),
    events: rows.reduce((sum, row) => sum + row.truth, 0),
    medianFollowup: percentile(rows.map(({ time }) => time).sort((a, b) => a - b), 0.5),
  };
  if (!detailed) return { metrics };
  const riskMedian = percentile(rows.map(({ score }) => score).sort((a, b) => a - b), 0.5);
  return {
    metrics, riskMedian, overall: kaplanMeier(rows),
    lowerRisk: kaplanMeier(rows.filter(({ score }) => score < riskMedian)),
    higherRisk: kaplanMeier(rows.filter(({ score }) => score >= riskMedian)),
  };
}

function summarizeTask(task, rows, labels, detailed = true) {
  if (task === 'binary') return summarize(rows);
  if (task === 'multiclass') return { n: rows.length, ...multiclassMetrics(rows, labels, detailed) };
  if (task === 'regression') return { n: rows.length, ...regressionMetrics(rows, detailed) };
  return { n: rows.length, ...survivalMetrics(rows, detailed) };
}
