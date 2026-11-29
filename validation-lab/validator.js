'use strict';

importScripts('./task-metrics.js');

const MAX_ROWS = 50000;
const MAX_COLUMNS = 100;
const MAX_BYTES = 10 * 1024 * 1024;
const BOOTSTRAPS = 400;
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

function parseCsv(text) {
  const records = [];
  let row = [];
  let value = '';
  let quoted = false;
  let closed = false;
  let line = 1;
  let recordLine = 1;

  function endField() {
    row.push(value.trim());
    value = '';
    closed = false;
  }

  function endRecord() {
    endField();
    if (row.some(Boolean)) records.push({ line: recordLine, cells: row });
    if (records.length > MAX_ROWS + 1) throw new Error(`Use a CSV with at most ${MAX_ROWS.toLocaleString('en')} data rows.`);
    row = [];
  }

  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      if (quoted && text[i + 1] === '"') {
        value += '"';
        i += 1;
      } else if (quoted) {
        quoted = false;
        closed = true;
      } else if (!closed && !value.trim()) {
        value = '';
        quoted = true;
      } else {
        throw new Error(`Unexpected quote on line ${line}. Quote an entire field and use doubled quotes inside it.`);
      }
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && text[i + 1] === '\n') i += 1;
      if (quoted) value += '\n';
      else endRecord();
      line += 1;
      if (!quoted) recordLine = line;
    } else if (quoted) {
      value += char;
    } else if (char === ',') {
      endField();
    } else if (!closed) {
      value += char;
    } else if (char !== ' ' && char !== '\t') {
      throw new Error(`Expected a comma after the quoted field on line ${line}.`);
    }
  }
  if (quoted) throw new Error(`A quoted field starting in the record on line ${recordLine} is incomplete.`);
  endRecord();

  const header = records.shift()?.cells;
  if (!header || header.length < 2 || records.length === 0) {
    throw new Error('Use a comma-separated CSV with a header, at least two columns, and data rows.');
  }
  if (header.length > MAX_COLUMNS) throw new Error(`Use a CSV with ${MAX_COLUMNS} columns or fewer.`);
  if (header.some((name) => !name) || new Set(header).size !== header.length) {
    throw new Error('Every column must have a unique, nonempty header.');
  }
  for (const record of records) {
    if (record.cells.length !== header.length) {
      throw new Error(`Line ${record.line} has ${record.cells.length} columns. The header has ${header.length}.`);
    }
  }
  return { header, records };
}

function bucketBy(rows, field, maximum) {
  const buckets = new Map();
  for (const row of rows) {
    const key = row[field];
    if (!buckets.has(key)) {
      if (buckets.size === maximum) throw new Error(`The ${field} column has more than ${maximum} distinct values. Choose a column with fewer categories.`);
      buckets.set(key, []);
    }
    buckets.get(key).push(row);
  }
  return buckets;
}

function percentile(sorted, fraction) {
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

function wilson(successes, total) {
  if (!total) return [null, null];
  const z = 1.96;
  const rate = successes / total;
  const denom = 1 + z ** 2 / total;
  const center = (rate + z ** 2 / (2 * total)) / denom;
  const spread = z * Math.sqrt(rate * (1 - rate) / total + z ** 2 / (4 * total ** 2)) / denom;
  return [Math.max(0, center - spread), Math.min(1, center + spread)];
}

function thresholdCounts(rows) {
  const positives = rows.reduce((sum, row) => sum + row.truth, 0);
  return Array.from({ length: 101 }, (_, cutoff) => {
    let tp = 0;
    let fp = 0;
    const threshold = cutoff / 100;
    for (const row of rows) {
      if (row.score >= threshold) {
        tp += row.truth;
        fp += 1 - row.truth;
      }
    }
    return [tp, fp, positives - tp, rows.length - positives - fp, ...wilson(tp, positives)];
  });
}

function scoreGroups(sorted) {
  const groups = [];
  let previous;
  sorted.forEach(({ truth, score }, index) => {
    if (score !== previous) groups.push({ start: index, end: index, positives: 0, negatives: 0 });
    const group = groups.at(-1);
    group.end += 1;
    group.positives += truth;
    group.negatives += 1 - truth;
    previous = score;
  });
  return groups;
}

function ranking(groups, positiveTotal, negativeTotal) {
  if (!positiveTotal || !negativeTotal) return { auroc: null, averagePrecision: null, roc: [] };
  let tp = 0;
  let fp = 0;
  let concordance = 0;
  let averagePrecision = 0;
  const roc = [[0, 0]];
  const stride = Math.max(1, Math.ceil(groups.length / 119));
  groups.forEach(({ positives, negatives }, index) => {
    concordance += negatives * (tp + positives / 2);
    tp += positives;
    fp += negatives;
    averagePrecision += (positives / positiveTotal) * (tp / (tp + fp));
    if ((index + 1) % stride === 0 || index + 1 === groups.length) {
      roc.push([fp / negativeTotal, tp / positiveTotal]);
    }
  });
  return { auroc: concordance / (positiveTotal * negativeTotal), averagePrecision, roc };
}

function bootstrapAuc(sorted, groups, positives) {
  if (positives === 0 || positives === sorted.length) return [null, null];
  const weights = new Uint32Array(sorted.length);
  const aucs = [];
  let state = 7;
  for (let sample = 0; sample < BOOTSTRAPS; sample += 1) {
    weights.fill(0);
    for (let draw = 0; draw < sorted.length; draw += 1) {
      state ^= state << 13;
      state ^= state >>> 17;
      state ^= state << 5;
      weights[Math.floor((state >>> 0) / 4294967296 * sorted.length)] += 1;
    }
    let tp = 0;
    let fp = 0;
    let concordance = 0;
    for (const { start, end } of groups) {
      let groupTP = 0;
      let groupFP = 0;
      for (let i = start; i < end; i += 1) {
        if (sorted[i].truth === 1) groupTP += weights[i];
        else groupFP += weights[i];
      }
      concordance += groupFP * (tp + groupTP / 2);
      tp += groupTP;
      fp += groupFP;
    }
    if (tp && fp) aucs.push(concordance / (tp * fp));
  }
  if (!aucs.length) return [null, null];
  aucs.sort((a, b) => a - b);
  return [percentile(aucs, 0.025), percentile(aucs, 0.975)];
}

function calibrationPoints(rows) {
  const bins = Array.from({ length: 10 }, () => ({ n: 0, scoreSum: 0, positives: 0 }));
  for (const { truth, score } of rows) {
    const bin = bins[Math.min(9, Math.floor(score * 10))];
    bin.n += 1;
    bin.scoreSum += score;
    bin.positives += truth;
  }
  return bins.filter((bin) => bin.n >= 5).map((bin) => ({
    predicted: bin.scoreSum / bin.n, observed: bin.positives / bin.n, n: bin.n,
  }));
}

function summarize(rows) {
  const n = rows.length;
  let positives = 0;
  let scoreSum = 0;
  let error = 0;
  for (const { truth, score } of rows) {
    positives += truth;
    scoreSum += score;
    error += (score - truth) ** 2;
  }
  const sorted = [...rows].sort((a, b) => b.score - a.score);
  const groups = scoreGroups(sorted);
  return {
    n, positives, ...ranking(groups, positives, n - positives),
    aurocCI: bootstrapAuc(sorted, groups, positives),
    brier: error / n,
    meanScore: scoreSum / n,
    calibration: calibrationPoints(rows),
    thresholds: thresholdCounts(rows),
  };
}

function populationShift(reference, target) {
  const unique = new Set(reference);
  let key = (value) => value;
  if (unique.size > 10) {
    const sorted = [...reference].sort((a, b) => a - b);
    const cutoffs = [...new Set(Array.from({ length: 11 }, (_, i) => percentile(sorted, i / 10)))].slice(1, -1);
    key = (value) => {
      const index = cutoffs.findIndex((cutoff) => value < cutoff);
      return index === -1 ? cutoffs.length : index;
    };
  }
  const frequencies = (values) => {
    const counts = new Map();
    for (const value of values) {
      const bin = key(value);
      counts.set(bin, (counts.get(bin) ?? 0) + 1);
    }
    return counts;
  };
  const base = frequencies(reference);
  const comparison = frequencies(target);
  let psi = 0;
  for (const bin of new Set([...base.keys(), ...comparison.keys()])) {
    const r = Math.max(0.0001, (base.get(bin) ?? 0) / reference.length);
    const t = Math.max(0.0001, (comparison.get(bin) ?? 0) / target.length);
    psi += (t - r) * Math.log(t / r);
  }
  return psi;
}

function numeric(value) {
  return NUMBER.test(value) && Number.isFinite(Number(value));
}

function validate({ header, records }, { task, truth, score, time, classes, site, subgroup, features }) {
  const selected = [truth, site, subgroup];
  if (task === 'multiclass') {
    if (classes.length < 3 || classes.length > 12 || classes.some(({ name, column }) => !name || column === null)) {
      throw new Error('Map a probability column and class label for each of 3 to 12 classes.');
    }
    if (new Set(classes.map(({ name }) => name)).size !== classes.length) throw new Error('Class labels must be unique.');
    selected.push(...classes.map(({ column }) => column));
  } else {
    selected.push(score);
  }
  if (task === 'survival') selected.push(time);
  const required = task === 'multiclass' ? [truth] : task === 'survival' ? [truth, score, time] : [truth, score];
  if (required.includes(null)) throw new Error('Choose a column for every required input.');
  const assigned = selected.filter((index) => index !== null);
  if (new Set(assigned).size !== assigned.length) throw new Error('Choose a different column for each role.');
  const columns = [];
  if (features) {
    for (let index = 0; index < header.length && columns.length < 8; index += 1) {
      if (!assigned.includes(index) && records.every(({ cells }) => numeric(cells[index]) && Math.abs(Number(cells[index])) <= 1e100)) {
        columns.push(index);
      }
    }
  }
  const labels = task === 'multiclass' ? classes.map(({ name }) => name) : [];

  function readNumber(cells, column, line, min, max) {
    const value = Number(cells[column]);
    if (!numeric(cells[column]) || value < min || value > max) {
      const range = min === 0 && max === 1 ? 'a probability from 0 to 1'
        : min === 0 ? 'a nonnegative follow-up time' : 'a finite numeric value within ±1e100';
      throw new Error(`Line ${line}: “${header[column]}” must contain ${range}.`);
    }
    return value;
  }

  const rows = records.map(({ cells, line }) => {
    if (site !== null && !cells[site]) throw new Error(`Line ${line}: the site is blank.`);
    if (subgroup !== null && !cells[subgroup]) throw new Error(`Line ${line}: the subgroup is blank.`);
    const row = {
      site: site === null ? null : cells[site], subgroup: subgroup === null ? null : cells[subgroup],
      features: columns.map((index) => Number(cells[index])),
    };
    if (task === 'multiclass') {
      row.truth = labels.indexOf(cells[truth]);
      if (row.truth === -1) throw new Error(`Line ${line}: “${cells[truth]}” has no mapped class probability.`);
      row.probabilities = classes.map(({ column }) => readNumber(cells, column, line, 0, 1));
      const total = row.probabilities.reduce((sum, value) => sum + value, 0);
      if (Math.abs(total - 1) > 0.01 + Number.EPSILON) throw new Error(`Line ${line}: class probabilities must add up to 1 (within 0.01 for rounding).`);
      row.probabilities = row.probabilities.map((value) => value / total);
    } else if (task === 'regression') {
      row.truth = readNumber(cells, truth, line, -1e100, 1e100);
      row.score = readNumber(cells, score, line, -1e100, 1e100);
    } else {
      if (cells[truth] !== '0' && cells[truth] !== '1') {
        throw new Error(`Line ${line}: “${header[truth]}” must contain 0 or 1.`);
      }
      row.truth = Number(cells[truth]);
      row.score = task === 'binary' ? readNumber(cells, score, line, 0, 1)
        : readNumber(cells, score, line, -1e100, 1e100);
      if (task === 'survival') row.time = readNumber(cells, time, line, 0, 1e100);
    }
    return row;
  });
  if (task === 'binary' && (!rows.some((row) => row.truth === 0) || !rows.some((row) => row.truth === 1))) {
    throw new Error('The outcome column must include both a positive case (1) and a negative case (0).');
  }
  if (task === 'survival' && !rows.some((row) => row.truth === 1)) throw new Error('Include at least one observed event (1).');

  const sites = site === null ? [] : [...bucketBy(rows, 'site', 20)];
  if (subgroup !== null) bucketBy(rows, 'subgroup', 20);
  const overall = { id: 'all', name: 'All records', ...summarizeTask(task, rows, labels) };
  const groups = {};
  const cohorts = [overall];
  if (subgroup !== null) groups.all = summarizeGroups(rows, task, labels);
  const reference = sites[0]?.[1];
  sites.forEach(([name, siteRows], index) => {
    const id = `site-${index}`;
    const shift = columns.map((_, feature) => populationShift(
      reference.map((row) => row.features[feature]), siteRows.map((row) => row.features[feature]),
    ));
    cohorts.push({ id, name, reference: index === 0, shift, ...summarizeTask(task, siteRows, labels) });
    if (subgroup !== null) groups[id] = summarizeGroups(siteRows, task, labels);
  });

  return {
    task, labels, thresholdMin: 0, thresholdMax: 100, cohorts, groups,
    subgroupName: subgroup === null ? null : header[subgroup],
    features: columns.map((index) => header[index]),
  };
}

function summarizeGroups(rows, task, labels) {
  return [...bucketBy(rows, 'subgroup', 20)].map(([name, subgroup]) => {
    if (task === 'binary') {
      return { name, positives: subgroup.reduce((sum, row) => sum + row.truth, 0), thresholds: thresholdCounts(subgroup) };
    }
    return { name, ...summarizeTask(task, subgroup, labels, false) };
  });
}

let parsed;
self.onmessage = async ({ data }) => {
  try {
    if (data.type === 'open') {
      const { file } = data;
      if (file.size > MAX_BYTES) throw new Error('Choose a CSV file of 10 MB or less.');
      parsed = parseCsv((await file.text()).replace(/^\uFEFF/, ''));
      self.postMessage({ type: 'columns', header: parsed.header, rows: parsed.records.length });
    } else if (data.type === 'validate' && parsed) {
      self.postMessage({ type: 'result', analysis: validate(parsed, data.mapping) });
    }
  } catch (error) {
    self.postMessage({ type: 'error', message: error.message });
  }
};
