'use strict';

const taskProfiles = {
  binary: { name: 'Binary classification', charts: [['roc', 'ROC'], ['calibration', 'Calibration']] },
  multiclass: {
    name: 'Multiclass classification', charts: [['roc', 'ROC by class'], ['calibration', 'Calibration']],
    metrics: [
      ['accuracy', 'Accuracy', percentValue, 'Correct predictions'],
      ['f1', 'Macro F1', decimalValue, 'Unweighted mean across classes'],
      ['auroc', 'Macro AUROC', decimalValue, 'Mean one-vs-rest AUROC'],
      ['brier', 'Brier score', decimalValue, 'Sum of squared probability errors'],
    ],
    groupMetrics: ['accuracy', 'f1'],
  },
  regression: {
    name: 'Regression', charts: [['scatter', 'Observed vs predicted'], ['residual', 'Residuals']],
    metrics: [
      ['mae', 'MAE', decimalValue, 'Mean absolute error'],
      ['rmse', 'RMSE', decimalValue, 'Root mean squared error'],
      ['r2', 'R²', decimalValue, 'Variance explained'],
      ['bias', 'Mean bias', decimalValue, 'Predicted minus observed'],
    ],
    groupMetrics: ['mae', 'bias'],
  },
  survival: {
    name: 'Survival analysis', charts: [['survival', 'Overall'], ['risk', 'By risk']],
    metrics: [
      ['cIndex', 'Harrell’s C-index', decimalValue, 'Concordance on comparable pairs'],
      ['events', 'Observed events', countValue, 'Excludes censored records'],
      ['pairs', 'Comparable pairs', countValue, 'Earlier time has an observed event'],
      ['medianFollowup', 'Median follow-up', decimalValue, 'In the CSV time units'],
    ],
    groupMetrics: ['cIndex', 'events'],
  },
};

function percentValue(value) { return percent(value); }
function decimalValue(value) { return decimal(value); }
function countValue(value) { return count(value); }

function tableHeaders(labels) {
  return `<tr>${labels.map((label) => `<th scope="col">${escapeHtml(label)}</th>`).join('')}</tr>`;
}

function renderTask(task, cohort, data, sites) {
  const profile = taskProfiles[task];
  renderStats(profile.metrics.map(([key, name, format, note]) => [name, format(cohort.metrics[key]), note]));
  const comparison = (rows, metrics) => rows.map((row) => `<tr${row.id === cohort.id ? ' class="active"' : ''}>
    <th scope="row">${escapeHtml(row.name)}${row.reference ? ' <small>(reference)</small>' : ''}</th>
    <td>${count(row.n)}</td>${metrics.map(([key, , format]) => `<td>${format(row.metrics[key])}</td>`).join('')}</tr>`).join('');
  byId('site-heading').innerHTML = tableHeaders(['Site', 'Records', ...profile.metrics.map((metric) => metric[1])]);
  byId('site-description').textContent = 'Compare evaluation metrics across sites at the same operating conditions.';
  byId('site-rows').innerHTML = comparison(sites, profile.metrics);

  const groups = data.groups[cohort.id] ?? [];
  byId('groups-panel').hidden = !groups.length;
  byId('group-title').textContent = 'Subgroup performance';
  byId('group-caption').textContent = `Metrics for ${cohort.name}. Record counts show how much data each estimate uses.`;
  const groupMetrics = profile.metrics.filter(([key]) => profile.groupMetrics.includes(key));
  byId('group-heading').innerHTML = tableHeaders([data.subgroupName ?? 'Subgroup', 'Records', ...groupMetrics.map((metric) => metric[1])]);
  byId('group-rows').innerHTML = comparison(groups, groupMetrics);

  byId('class-panel').hidden = task !== 'multiclass';
  if (task === 'multiclass') {
    byId('class-caption').textContent = `${cohort.name}. Predictions use the class with the highest probability.`;
    byId('class-rows').innerHTML = cohort.perClass.map(({ name, support, precision, recall, f1, auroc }) => `
      <tr><th scope="row">${escapeHtml(name)}</th><td>${count(support)}</td><td>${percent(precision)}</td>
      <td>${percent(recall)}</td><td>${decimal(f1)}</td><td>${decimal(auroc)}</td></tr>`).join('');
    byId('matrix').innerHTML = cohort.matrix.map((row, index) => `
      <tr><th scope="row">${escapeHtml(data.labels[index])}</th>${row.map((value, column) => `
        <td${index !== column && value > 0 ? ' class="error"' : ''}><strong>${count(value)}</strong></td>`).join('')}</tr>`).join('');
    byId('matrix-heading').innerHTML = tableHeaders(['Observed / Predicted', ...data.labels]);
    byId('matrix-caption').textContent = `${cohort.name}. Rows are observed classes and columns are predicted classes.`;
    byId('matrix-summary').textContent = 'The diagonal shows correct predictions.';
  }
}

function probabilityPlot(chart, series, topLabel = false) {
  if (chart === 'roc') {
    return {
      title: topLabel ? 'One-vs-rest ROC' : 'ROC curve',
      description: topLabel ? 'Each class is compared with all other classes.' : 'Compare how well scores rank positive cases.',
      note: series.length ? 'The dashed diagonal marks chance-level ranking.' : 'An ROC curve requires both outcomes in the cohort.',
      series, xLabel: 'False positive rate', yLabel: 'True positive rate', formatX: axisPercent, formatY: axisPercent,
      reference: [[0, 0], [1, 1]], describe: ([x, y]) => [`False positive rate ${exactPercent(x)}`, `True positive rate ${exactPercent(y)}`],
    };
  }
  return {
    title: topLabel ? 'Top-label calibration' : 'Calibration curve',
    description: topLabel ? 'Compare model confidence with how often the top prediction is correct.' : 'Compare predicted risk with observed event rates.',
    note: series.length ? 'The dashed diagonal marks perfect calibration.' : 'No score bin contains the five records needed to plot a calibration point.',
    series, xLabel: topLabel ? 'Mean confidence' : 'Mean predicted risk', yLabel: topLabel ? 'Observed accuracy' : 'Observed event rate',
    formatX: axisPercent, formatY: axisPercent, reference: [[0, 0], [1, 1]],
    describe: ([x, y, n]) => [`Predicted ${exactPercent(x)}`, `Observed ${exactPercent(y)}`, `${count(n)} records in bin`],
  };
}

function calibrationSeries(records, label, colorIndex) {
  return { label, colorIndex, type: 'markers', points: records.map(({ predicted, observed, n }) => [predicted, observed, n]) };
}

function taskPlot(task, chart, cohort, sites) {
  const cohorts = cohort.id === 'all' ? [cohort, ...sites] : [cohort];
  const comparingSites = cohorts.length > 1;
  const cohortStyle = (entry) => ({
    label: entry.name,
    colorIndex: entry.id === 'all' ? 0 : entry.colorIndex + 1,
    lineWidth: comparingSites && entry.id === 'all' ? 3.5 : undefined,
  });
  if (task === 'multiclass') {
    const series = chart === 'roc' ? cohort.perClass.map((entry, index) => ({
      label: `${entry.name} · ${decimal(entry.auroc)}`, colorIndex: index, points: entry.roc,
    })) : cohorts.map((entry) => {
      const { label, colorIndex, lineWidth } = cohortStyle(entry);
      return { ...calibrationSeries(entry.calibration, label, colorIndex), lineWidth };
    });
    const config = probabilityPlot(chart, series.filter(({ points }) => points.length), true);
    if (chart === 'calibration' && comparingSites && config.series.length) {
      config.note += ' All records pools the sites. Each curve omits bins with fewer than five records.';
    }
    return config;
  }
  if (task === 'regression') {
    const residual = chart === 'residual';
    const points = residual ? cohort.points.map(([observed, predicted]) => [observed, predicted - observed]) : cohort.points;
    const xDomain = residual ? plotExtent(points.map(([x]) => x)) : plotExtent(points.flat());
    const yDomain = residual ? plotExtent([0, ...points.map(([, y]) => y)]) : xDomain;
    return {
      title: residual ? 'Residuals by observed value' : 'Observed vs predicted',
      description: residual ? 'Inspect error magnitude and patterns across the observed range.' : 'Inspect agreement between model estimates and observed values.',
      note: `${count(points.length)} of ${count(cohort.n)} records plotted. The dashed line marks ${residual ? 'zero error' : 'exact agreement'}.`,
      series: [{ label: cohort.name, colorIndex: 0, type: 'scatter', points }],
      xLabel: 'Observed value', yLabel: residual ? 'Predicted − observed' : 'Predicted value',
      xDomain, yDomain, formatX: axisNumber, formatY: axisNumber,
      reference: residual ? [[xDomain[0], 0], [xDomain[1], 0]] : [[xDomain[0], xDomain[0]], [xDomain[1], xDomain[1]]],
      describe: ([x, y]) => [`Observed ${axisNumber(x)}`, `${residual ? 'Residual' : 'Predicted'} ${axisNumber(y)}`],
    };
  }
  const risk = chart === 'risk';
  const series = (risk ? [
    { label: 'Lower risk', colorIndex: 0, points: cohort.lowerRisk },
    { label: 'Higher risk', colorIndex: 2, points: cohort.higherRisk },
  ] : cohorts.map((entry) => ({ ...cohortStyle(entry), points: entry.overall })))
    .filter(({ points }) => points.length).map((line) => ({ ...line, type: 'step' }));
  const end = cohort.overall.at(-1)[0];
  return {
    title: risk ? 'Kaplan–Meier by predicted risk' : 'Kaplan–Meier survival',
    description: 'Estimate the probability of remaining event-free over follow-up.',
    note: risk ? `The higher-risk group starts at the cohort median risk score (${axisNumber(cohort.riskMedian)}). Equal scores stay in the same group.`
      : `${comparingSites ? 'All records pools the sites. ' : ''}Survival estimates drop at observed events. Censored records contribute until their recorded follow-up ends.`,
    series, xLabel: 'Follow-up time', yLabel: 'Event-free probability', formatX: axisNumber, formatY: axisPercent,
    xDomain: [0, end || 1], describe: ([x, y]) => [`Follow-up ${axisNumber(x)}`, `Event-free ${exactPercent(y)}`],
  };
}
