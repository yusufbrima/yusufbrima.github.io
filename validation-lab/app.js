'use strict';

const byId = (id) => document.getElementById(id);
const decimal = (value) => value === null ? '—' : value.toFixed(3);
const count = (value) => value.toLocaleString('en');
const percent = (value) => value === null ? '—' : `${(value * 100).toFixed(1)}%`;
const ratio = (numerator, denominator) => denominator ? numerator / denominator : null;
const featureLabels = { age: 'Age', lactate: 'Lactate', heart_rate: 'Heart rate', resp_rate: 'Respiratory rate' };
const palette = ['#55dded', '#b5f47e', '#fba279', '#b7a4ff', '#f89acf', '#f3d47b', '#7ea8f5', '#e4f1ff'];
const printPalette = ['#067887', '#457420', '#a74c29', '#6347a8', '#a33674', '#8b5e11', '#3d68a3', '#4b586d'];
const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]
));
const interval = (low, high, format) => low === null ? '' : ` (${format(low)}–${format(high)})`;

function selectedCounts(cohort, index) {
  const [tp, fp, fn, tn, low, high] = cohort.thresholds[index];
  return {
    tp, fp, fn, tn, low, high,
    sensitivity: ratio(tp, tp + fn),
    specificity: ratio(tn, tn + fp),
  };
}

function renderFinding(sites) {
  const reference = sites.find((site) => site.reference);
  const target = sites.find((site) => site.id === 'c');
  const difference = target.auroc - reference.auroc;
  const sign = difference < 0 ? '−' : '+';
  byId('auc-drop').innerHTML = `${sign}${decimal(Math.abs(difference))}<span> AUROC change</span>`;
  byId('finding-bars').innerHTML = [reference, target].map((site) => `
    <div class="finding-row"><span>${site.name}</span>
      <div class="finding-track" aria-hidden="true"><span style="width:${site.auroc * 100}%;--bar-color:${site.id === 'a' ? palette[0] : palette[2]}"></span></div>
      <strong>${decimal(site.auroc)}</strong>
    </div>`).join('');
}

const select = byId('cohort');
const slider = byId('threshold');
const canvas = byId('curve');
const buttons = [...document.querySelectorAll('[data-chart]')];
const refreshPlot = connectPlot(canvas, byId('plot-tooltip'), byId('plot-marker'));
let active;
let example;
let loadingExample = false;
let view = 'roc';

if ('IntersectionObserver' in window) {
  const workflow = byId('workflow-steps');
  const visibleFraction = 0.2;
  const observer = new IntersectionObserver(([{ intersectionRatio }]) => {
    workflow.classList.toggle('is-visible', intersectionRatio >= visibleFraction);
  }, { threshold: visibleFraction });
  observer.observe(workflow);
}

function chartCohorts() {
  const { sites, data } = active;
  if (select.value !== 'all') return [data.cohorts.find(({ id }) => id === select.value)];
  return sites.length ? sites : [data.cohorts[0]];
}

function selectedCohort() {
  return active.data.cohorts.find(({ id }) => id === select.value);
}

function renderDrift() {
  const { data, sites } = active;
  const reference = sites.find((site) => site.reference);
  const others = sites.filter((site) => !site.reference);
  const features = data.features ?? Object.keys(featureLabels);
  byId('drift-panel').hidden = !others.length || !features.length;
  if (byId('drift-panel').hidden) return;
  byId('drift-caption').textContent = `Population Stability Index (PSI) against ${reference.name}. Higher values indicate more shift.`;
  byId('drift-header').innerHTML = `<tr><th scope="col">Feature</th>${others.map((site) => `<th scope="col">${escapeHtml(site.name)}</th>`).join('')}</tr>`;
  byId('drift-rows').innerHTML = features.map((key, index) => {
    const name = data.features ? key : featureLabels[key];
    return `<tr><th scope="row">${escapeHtml(name)}</th>${others.map((site) => {
      const value = data.features ? site.shift[index] : site.shift[key];
      return `<td ${value >= 0.25 ? 'class="drift-high"' : ''}>${decimal(value)}</td>`;
    }).join('')}</tr>`;
  }).join('');
}

function renderStats(values) {
  byId('stats').innerHTML = values.map(([label, value, note]) => `<div class="stat"><dt>${label}</dt><dd>${value}<br><small>${note}</small></dd></div>`).join('');
}

function renderBinary(cohort, data, sites) {
  const index = Number(slider.value) - data.thresholdMin;
  const threshold = `${slider.value}%`;
  const { tp, fp, fn, tn, sensitivity, specificity } = selectedCounts(cohort, index);
  byId('threshold-value').value = threshold;
  slider.setAttribute('aria-valuetext', threshold);
  renderStats([
    ['AUROC', decimal(cohort.auroc), cohort.auroc === null ? 'Requires both outcomes' : 'Ranking performance'],
    ['Average precision', decimal(cohort.averagePrecision), `Baseline ${decimal(cohort.positives / cohort.n)}`],
    ['Brier score', decimal(cohort.brier), 'Lower is better'],
    ['Sensitivity', percent(sensitivity), `${count(tp)} of ${count(cohort.positives)} cases flagged`],
  ]);

  byId('matrix-caption').textContent = `${cohort.name} at a ${threshold} decision threshold`;
  byId('matrix-heading').innerHTML = '<tr><td></td><th scope="col">Flagged</th><th scope="col">Clear</th></tr>';
  byId('matrix').innerHTML = `
    <tr><th scope="row">Event</th><td><strong>${count(tp)}</strong>Detected</td><td class="error"><strong>${count(fn)}</strong>Missed</td></tr>
    <tr><th scope="row">No event</th><td class="error"><strong>${count(fp)}</strong>False alerts</td><td><strong>${count(tn)}</strong>True negatives</td></tr>`;
  byId('matrix-summary').textContent = `Specificity ${percent(specificity)} · Precision ${percent(ratio(tp, tp + fp))}`;

  byId('site-heading').innerHTML = tableHeaders(['Site', 'Records', 'AUROC (95% CI)', 'Observed prevalence', 'Mean predicted risk', 'Sensitivity']);
  byId('site-description').textContent = 'See how ranking, calibration and sensitivity change across sites.';
  byId('site-rows').innerHTML = sites.map((site) => {
    const name = `${escapeHtml(site.name)}${site.reference ? ' <small>(reference)</small>' : ''}`;
    return `<tr${site.id === cohort.id ? ' class="active"' : ''}><th scope="row">${name}</th>
      <td>${count(site.n)}</td><td>${decimal(site.auroc)} <small>${interval(...site.aurocCI, decimal)}</small></td>
      <td>${percent(site.positives / site.n)}</td><td>${percent(site.meanScore)}</td>
      <td>${percent(selectedCounts(site, index).sensitivity)}</td></tr>`;
  }).join('');

  const groups = data.groups[cohort.id] ?? [];
  byId('groups-panel').hidden = groups.length === 0;
  byId('group-title').textContent = 'Subgroup sensitivity';
  byId('group-heading').innerHTML = tableHeaders([data.subgroupName ?? 'Recorded sex', 'Positive cases', 'Sensitivity (95% CI)']);
  byId('group-caption').textContent = `${cohort.name} at ${threshold}. Positive counts and intervals show how much data each estimate uses.`;
  byId('group-rows').innerHTML = groups.map((group) => {
    const result = selectedCounts(group, index);
    return `<tr><th scope="row">${escapeHtml(group.name)}</th><td>${count(group.positives)}</td>
      <td>${percent(result.sensitivity)} <small>${interval(result.low, result.high, percent)}</small></td></tr>`;
  }).join('');
}

function renderMetrics() {
  const { data, sites, task } = active;
  if (task === 'binary') {
    renderBinary(selectedCohort(), data, sites);
  } else {
    renderTask(task, selectedCohort(), data, sites);
  }
  byId('detail-panels').hidden = byId('groups-panel').hidden && byId('drift-panel').hidden;
}

function plotConfig(chart) {
  const { task, sites } = active;
  if (task !== 'binary') return taskPlot(task, chart, selectedCohort(), sites);
  const series = chartCohorts().map((site) => chart === 'roc' ? {
    label: `${site.name} · ${decimal(site.auroc)}`, colorIndex: site.colorIndex, points: site.roc,
  } : calibrationSeries(site.calibration, site.name, site.colorIndex));
  return probabilityPlot(chart, series.filter(({ points }) => points.length));
}

function renderChart() {
  const { title, description, series, note, ...config } = plotConfig(view);
  byId('chart-title').textContent = title;
  byId('chart-description').textContent = description;
  byId('chart-legend').innerHTML = series.map(({ label, colorIndex }) => `
    <span class="legend-item" style="--series-color:${palette[colorIndex % palette.length]}">${escapeHtml(label)}</span>`).join('');
  byId('chart-summary').textContent = note;
  byId('plot-instructions').hidden = !series.length;
  refreshPlot({ ...config, series });
}

function mount(data, uploaded = false) {
  const task = data.task ?? 'binary';
  const profile = taskProfiles[task];
  const sites = data.cohorts.filter(({ id }) => id !== 'all');
  sites.forEach((site, index) => { site.colorIndex = index; });
  data.cohorts[0].colorIndex = 0;
  active = { data, sites, uploaded, task };
  select.replaceChildren(...data.cohorts.map(({ id, name }) => new Option(name, id)));
  byId('threshold-control').hidden = task !== 'binary';
  byId('matrix-panel').hidden = task === 'regression' || task === 'survival';
  byId('class-panel').hidden = true;
  view = profile.charts[0][0];
  buttons.forEach((button, index) => {
    const [value, name] = profile.charts[index];
    button.dataset.chart = value;
    button.textContent = name;
    button.setAttribute('aria-pressed', String(index === 0));
  });
  slider.min = data.thresholdMin;
  slider.max = data.thresholdMax;
  slider.value = data.thresholdMin === 0 ? 50 : 25;
  byId('range-min').textContent = `${data.thresholdMin}% · More alerts`;
  byId('range-max').textContent = `${data.thresholdMax}% · Fewer alerts`;
  const classes = task === 'multiclass' ? ` · ${count(data.labels.length)} classes` : '';
  byId('cohort-size').textContent = `${profile.name}${classes} · ${count(data.cohorts[0].n)} records · ${uploaded ? 'Your CSV' : 'Synthetic example'}`;
  byId('sites-panel').hidden = sites.length === 0;
  byId('load-example').hidden = !uploaded && task === 'binary';
  byId('result-actions').hidden = false;
  byId('load-status').hidden = true;
  byId('dashboard').hidden = false;
  renderDrift();
  renderMetrics();
  renderChart();
}

select.addEventListener('change', () => {
  renderMetrics();
  renderChart();
});
slider.addEventListener('input', renderMetrics);
for (const button of buttons) {
  button.addEventListener('click', () => {
    view = button.dataset.chart;
    for (const option of buttons) option.setAttribute('aria-pressed', String(option === button));
    renderChart();
  });
}
function showExample() {
  if (!example || (!byId('dashboard').hidden && !active?.uploaded && active?.task === 'binary')) return;
  if (!fileInput.files.length) {
    sourceRequest += 1;
    openFile(null);
    taskInput.value = 'binary';
    updateUploadTask();
  }
  loadingExample = false;
  mount(example);
}
byId('hero-example').addEventListener('click', showExample);
byId('load-example').addEventListener('click', showExample);

fetch('./analysis.json')
  .then((response) => {
    if (!response.ok) throw new Error(`Evaluation data returned ${response.status}`);
    return response.json();
  })
  .then((data) => {
    example = data;
    renderFinding(data.cohorts.filter(({ id }) => id !== 'all'));
    if (!active && !loadingExample && !fileInput.files.length) mount(data);
  })
  .catch((error) => {
    if (!active && !loadingExample && !fileInput.files.length) {
      byId('load-status').textContent = 'The example results could not load. You can still validate your own CSV.';
    }
    console.error(error);
  });

const fileInput = byId('csv-file');
const mappingForm = byId('mapping');
const taskInput = byId('task');
const classColumns = byId('class-columns');
const columnRoles = {
  truth: ['truth', 'outcome', 'sepsis', 'label', 'target', 'y_true', 'actual', 'diagnosis', 'lvef_true', 'observed'],
  score: ['prediction', 'probability', 'score', 'risk_score', 'predicted_probability', 'y_score', 'y_pred', 'lvef_pred', 'predicted'],
  site: ['site', 'hospital', 'center', 'location'],
  subgroup: ['subgroup', 'subgroups', 'sex', 'group', 'age_group', 'bmi_group'],
  time: ['time', 'follow_up', 'followup', 'duration', 'months', 'days', 'time_to_event'],
};
const samples = {
  binary: 'synthetic-predictions.csv', multiclass: 'synthetic-multiclass.csv',
  regression: 'synthetic-regression.csv', survival: 'synthetic-survival.csv',
};
const uploadCopy = {
  binary: ['Outcome', 'Probability', 'Include a binary outcome (0 or 1) and a predicted probability (0 to 1).'],
  multiclass: ['Outcome class', 'Probability', 'Include an outcome class and one probability column per class.'],
  regression: ['Observed value', 'Predicted value', 'Include one numeric observed value and one numeric prediction per row.'],
  survival: ['Event status', 'Risk score', 'Include follow-up time, event status (1 observed, 0 censored), and a risk score. Higher scores should indicate earlier events.'],
};
const minimumValidationBusyMs = 1250;
let worker;
let header;
let sourceRequest = 0;
let validationStartedAt = null;

function uploadStatus(text, error = false) {
  const status = byId('upload-status');
  status.hidden = false;
  status.classList.toggle('error-text', error);
  status.textContent = text;
}

function columnOptions(field, values) {
  field.replaceChildren(new Option(field.required ? 'Select a column' : 'None', ''),
    ...values.map((name, index) => new Option(name, String(index))));
}

function updateClassLimit() {
  const rows = [...classColumns.children];
  byId('add-class').disabled = rows.length >= 12;
  for (const row of rows) row.querySelector('button').disabled = rows.length <= 3;
}

function addClassRow(name = '', column = '') {
  const row = document.createElement('div');
  row.className = 'class-row';
  const label = document.createElement('label');
  label.textContent = 'Class label';
  const entry = document.createElement('input');
  entry.type = 'text';
  entry.value = name;
  entry.required = true;
  label.append(entry);
  const probability = document.createElement('label');
  probability.textContent = 'Probability column';
  const field = document.createElement('select');
  field.required = true;
  columnOptions(field, header);
  field.value = column;
  probability.append(field);
  const remove = document.createElement('button');
  remove.type = 'button';
  remove.className = 'button secondary';
  remove.textContent = 'Remove';
  remove.addEventListener('click', () => { row.remove(); updateClassLimit(); });
  row.append(label, probability, remove);
  classColumns.append(row);
  updateClassLimit();
}

function mapColumns() {
  const task = taskInput.value;
  const normalized = header.map((name) => name.toLowerCase().replace(/[^a-z\d]+/g, '_'));
  for (const [role, aliases] of Object.entries(columnRoles)) {
    const field = byId(`${role}-column`);
    columnOptions(field, header);
    const matches = task === 'survival' && role === 'truth' ? ['event', 'event_status', 'death', 'status', ...aliases] : aliases;
    const suggested = matches.map((match) => normalized.indexOf(match)).find((index) => index >= 0);
    if (suggested !== undefined) field.value = String(suggested);
  }

  classColumns.replaceChildren();
  if (task !== 'multiclass') return;
  header.forEach((name, index) => {
    const match = /^(?:prob_|probability_)(.+)$/i.exec(name);
    if (match && classColumns.children.length < 12) addClassRow(match[1], String(index));
  });
  while (classColumns.children.length < 3) addClassRow();
}

function updateUploadTask() {
  const task = taskInput.value;
  const [truthLabel, scoreLabel, help] = uploadCopy[task];
  byId('truth-label').textContent = truthLabel;
  byId('score-label').textContent = scoreLabel;
  byId('file-help').textContent = `${help} A site and subgroup column are optional.`;
  byId('score-field').hidden = task === 'multiclass';
  byId('score-column').required = task !== 'multiclass';
  byId('time-field').hidden = task !== 'survival';
  byId('time-column').required = task === 'survival';
  byId('class-mapping').hidden = task !== 'multiclass';
  byId('sample-download').href = `./${samples[task]}`;
  if (header) mapColumns();
}

function showResultsStatus(message) {
  byId('load-status').textContent = message;
  byId('load-status').hidden = false;
  byId('dashboard').hidden = true;
  byId('result-actions').hidden = true;
}

function setValidationBusy(busy, lockTask = false) {
  validationStartedAt = busy ? performance.now() : null;
  mappingForm.disabled = busy;
  taskInput.disabled = busy && lockTask;
  byId('run-validation').setAttribute('aria-busy', String(busy));
  byId('validation-spinner').hidden = !busy;
  byId('validation-label').textContent = busy ? 'Running validation…' : 'Run validation';
}

function openFile(file, sample = null) {
  worker?.terminate();
  worker = undefined;
  header = undefined;
  mappingForm.hidden = true;
  setValidationBusy(false);
  byId('upload-status').hidden = true;
  if (!file) return;
  uploadStatus('Reading column headers…');
  try {
    worker = new Worker('./validator.js');
  } catch {
    const message = 'This browser could not start the local validator. Reload the page to try again.';
    uploadStatus(message, true);
    if (sample) showResultsStatus(message);
    loadingExample = false;
    return;
  }
  const current = worker;
  current.onmessage = async ({ data }) => {
    if (worker !== current) return;
    if (validationStartedAt !== null) {
      const remaining = minimumValidationBusyMs - (performance.now() - validationStartedAt);
      if (remaining > 0) {
        await new Promise((resolve) => setTimeout(resolve, remaining));
        if (worker !== current) return;
      }
    }
    setValidationBusy(false);
    if (data.type === 'columns') {
      header = data.header;
      mapColumns();
      mappingForm.hidden = false;
      uploadStatus(`${count(data.rows)} rows loaded. Check the column mapping and run validation.`);
      if (sample) runValidation(false);
    } else if (data.type === 'result') {
      loadingExample = false;
      mount(data.analysis, !sample);
      uploadStatus(`Validation complete. ${count(data.analysis.cohorts[0].n)} records evaluated.`);
      if (!sample || sample.focusReport) byId('results-title').focus();
    } else {
      uploadStatus(data.message, true);
      if (sample && loadingExample) showResultsStatus(data.message);
      loadingExample = false;
    }
  };
  current.onerror = () => {
    if (worker !== current) return;
    mappingForm.hidden = true;
    setValidationBusy(false);
    const message = 'The local validator could not start. Reload the page to try again.';
    uploadStatus(message, true);
    if (sample) showResultsStatus(message);
    loadingExample = false;
  };
  current.postMessage({ type: 'open', file });
}

function runValidation(lockTask = true) {
  if (!worker || mappingForm.hidden || mappingForm.disabled) return;
  const task = taskInput.value;
  const columnIndex = (field) => field.value === '' ? null : Number(field.value);
  const mapping = { task };
  for (const role of Object.keys(columnRoles)) {
    mapping[role] = columnIndex(byId(`${role}-column`));
  }
  mapping.classes = task === 'multiclass' ? [...classColumns.children].map((row) => ({
    name: row.querySelector('input').value.trim(), column: columnIndex(row.querySelector('select')),
  })) : [];
  mapping.features = byId('include-features').checked;
  setValidationBusy(true, lockTask);
  uploadStatus('Running validation…');
  worker.postMessage({ type: 'validate', mapping });
}

taskInput.addEventListener('change', () => {
  updateUploadTask();
  if (!fileInput.files.length) loadExample(false);
});
byId('add-class').addEventListener('click', () => {
  addClassRow();
  classColumns.lastElementChild.querySelector('input').focus();
});
fileInput.addEventListener('change', () => {
  sourceRequest += 1;
  if (loadingExample) showResultsStatus('Run validation to see results for your CSV.');
  loadingExample = false;
  openFile(fileInput.files[0]);
});
byId('upload-form').addEventListener('submit', (event) => {
  event.preventDefault();
  runValidation();
});
async function loadExample(focusReport) {
  const task = taskInput.value;
  const request = ++sourceRequest;
  fileInput.value = '';
  openFile(null);
  if (!focusReport && task === 'binary' && example) {
    loadingExample = false;
    mount(example);
    return;
  }
  loadingExample = true;
  byId('cohort-size').textContent = taskProfiles[task].name;
  showResultsStatus(`Loading the ${taskProfiles[task].name.toLowerCase()} example…`);
  uploadStatus('Loading the example CSV…');
  try {
    const response = await fetch(`./${samples[task]}`);
    if (!response.ok) throw new Error(`Example returned ${response.status}`);
    const content = await response.blob();
    if (request !== sourceRequest) return;
    openFile(new File([content], samples[task], { type: 'text/csv' }), { focusReport });
  } catch {
    if (request !== sourceRequest) return;
    loadingExample = false;
    const message = 'The example CSV could not load. Try again or choose your own file.';
    uploadStatus(message, true);
    showResultsStatus(message);
  }
}
byId('sample-run').addEventListener('click', () => loadExample(true));
updateUploadTask();
if (taskInput.value !== 'binary' && !fileInput.files.length) loadExample(false);

function reportChart(chart, index, interactions) {
  const config = plotConfig(chart);
  const { title, note, series } = config;
  if (!series.length) return `<section><h2>${title}</h2><p>${escapeHtml(note)}</p></section>`;

  const image = document.createElement('canvas');
  const width = 680;
  const height = 320;
  const targets = drawPlot(image, config, { printable: true, width, height });
  interactions[index] = targets.map(({ x, y, label, point }) => [
    x / width, y / height, [label, ...config.describe(point)],
  ]);
  const labels = series.map(({ label, colorIndex }) => `<span style="color:${printPalette[colorIndex % printPalette.length]}">${escapeHtml(label)}</span>`).join('');
  return `<section><h2 id="title-${index}">${title}</h2><div class="report-plot" data-index="${index}" role="img" tabindex="0" aria-labelledby="title-${index}" aria-describedby="instructions">
    <img src="${image.toDataURL()}" alt=""><span class="marker" aria-hidden="true" hidden></span><span class="tooltip" role="status" hidden></span></div>
    <p class="legend">${labels}</p><p>${escapeHtml(note)}</p></section>`;
}

function reportPanel(id) {
  const panel = byId(id);
  if (panel.hidden) return '';
  const matrixSummary = id === 'matrix-panel' ? byId('matrix-summary').outerHTML : '';
  return `<section>${panel.querySelector('h3').outerHTML}${panel.querySelector('p').outerHTML}${panel.querySelector('table').outerHTML}${matrixSummary}</section>`;
}

byId('download-report').addEventListener('click', () => {
  const { task, uploaded } = active;
  const cohort = selectedCohort();
  const profile = taskProfiles[task];
  const methods = {
    binary: 'Records are flagged when the predicted probability meets or exceeds the selected threshold. AUROC confidence intervals use 400 bootstrap resamples. Sensitivity intervals use the Wilson method.',
    multiclass: 'Predictions use the class with the highest probability. AUROC is computed one-vs-rest and macro averages weight the included classes equally. Probabilities within rounding tolerance are normalized to sum to one.',
    regression: 'MAE and RMSE summarize prediction error. R² compares squared error with variation around the mean observed value. Bias and residuals are predicted minus observed.',
    survival: 'Harrell’s C-index uses pairs with an observed earlier event and strictly different follow-up times. Tied risks receive half credit. Kaplan–Meier estimates account for right-censoring.',
  };
  const calibrationMethod = 'Calibration uses ten equal-width bins with at least five observations in each displayed bin.';
  const interactions = {};
  const charts = profile.charts.map(([chart], index) => reportChart(chart, index, interactions)).join('');
  const embeddedPoints = JSON.stringify(interactions).replaceAll('<', '\\u003c');
  const report = `<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Validation Lab Report</title>
<style>
  *{box-sizing:border-box}body{max-width:56rem;margin:30px auto;padding:0 18px;color:#131d2e;font:16px/1.55 system-ui,sans-serif}
  h1{font-size:2.2rem;margin:4px 0}h2,h3{font-size:1.25rem;margin-bottom:5px}p{margin:5px 0 12px;color:#465164}
  section{margin:22px 0;border-top:1px solid #dce4ec;padding-top:8px;break-inside:avoid;overflow-x:auto}
  table{width:100%;border-collapse:collapse;text-align:left;font-size:.88rem}td,th{padding:7px;border-bottom:1px solid #dce4ec;overflow-wrap:anywhere}
  thead{background:#eaf0f6}img{width:100%;max-width:680px;display:block}dt{font-weight:650}dd{margin:0 0 12px}
  .legend{display:flex;flex-wrap:wrap;gap:6px 15px;font-weight:650}.matrix strong{display:block;font-size:1.2rem}
  .report-plot{position:relative;max-width:680px;cursor:crosshair}.report-plot:focus-visible{outline:3px solid #1a7987;outline-offset:3px}
  .marker,.tooltip{position:absolute;pointer-events:none}.marker{width:10px;height:10px;border:2px solid #465164;border-radius:50%;background:white;transform:translate(-50%,-50%)}
  .tooltip{max-width:min(235px,90%);padding:7px 9px;white-space:pre-line;overflow-wrap:anywhere;background:#101b2c;color:#edf6ff;border-radius:6px;font-size:.8125rem}
  @media print{body{max-width:none;margin:0;padding:0}section{overflow:visible}#instructions,.marker,.tooltip{display:none}}
</style></head><body><header><h1>Validation Lab Report</h1>
<p>${profile.name} · ${uploaded ? 'Uploaded predictions' : 'Synthetic example'} · ${escapeHtml(cohort.name)} · ${count(cohort.n)} records${task === 'binary' ? ` · ${slider.value}% decision threshold` : ''}</p></header>
<section><h2>Key metrics</h2>${byId('stats').outerHTML}</section>
${reportPanel('matrix-panel')}<p id="instructions">Hover or tap the plots to inspect points. When a plot has focus, use the left and right arrow keys.</p>${charts}
${reportPanel('class-panel')}${reportPanel('sites-panel')}${reportPanel('groups-panel')}${reportPanel('drift-panel')}
<section><h2>Methods</h2><p>${methods[task]} ${task === 'binary' || task === 'multiclass' ? calibrationMethod : ''} A dash indicates that the metric cannot be estimated for the available outcomes.</p></section>
<script id="points" type="application/json">${embeddedPoints}</script><script>
const inspect = ${inspectPlot.toString()};
const points = JSON.parse(document.getElementById('points').textContent);
for (const plot of document.querySelectorAll('.report-plot')) {
  let width, height, targets;
  const resolve = () => {
    if (plot.clientWidth !== width || plot.clientHeight !== height) {
      width = plot.clientWidth;
      height = plot.clientHeight;
      targets = points[plot.dataset.index].map(([column, row, lines]) => ({ x: column * width, y: row * height, lines }));
    }
    return targets;
  };
  const clear = inspect(plot, plot.querySelector('.tooltip'), plot.querySelector('.marker'), resolve, (target) => target.lines);
  new ResizeObserver(clear).observe(plot);
}
</script></body></html>`;
  const url = URL.createObjectURL(new Blob([report], { type: 'text/html;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'validation-lab-report.html';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
