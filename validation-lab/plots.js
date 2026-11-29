'use strict';

const axisPercent = (value) => `${Math.round(value * 100)}%`;
const exactPercent = (value) => `${(value * 100).toFixed(1)}%`;
const axisNumber = (value) => {
  if (value === 0) return '0';
  const magnitude = Math.abs(value);
  return magnitude >= 10000 || magnitude < 0.01 ? value.toExponential(1) : String(Number(value.toPrecision(4)));
};

function plotExtent(values) {
  const low = Math.min(...values);
  const high = Math.max(...values);
  const padding = low === high ? Math.abs(low) * 0.05 || 1 : (high - low) * 0.04;
  return [low - padding, high + padding];
}

function drawPlot(canvas, config, { printable = false, width = canvas.clientWidth, height = canvas.clientHeight } = {}) {
  if (!width || !height) return [];
  const scale = printable ? 2 : window.devicePixelRatio || 1;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext('2d');
  if (!context) return [];
  context.scale(canvas.width / width, canvas.height / height);
  const graph = { left: 71, top: 15, right: width - 28, bottom: height - 46 };
  const [xMin, xMax] = config.xDomain ?? [0, 1];
  const [yMin, yMax] = config.yDomain ?? [0, 1];
  const x = (value) => graph.left + ((value - xMin) / (xMax - xMin)) * (graph.right - graph.left);
  const y = (value) => graph.bottom - ((value - yMin) / (yMax - yMin)) * (graph.bottom - graph.top);
  const colors = printable ? printPalette : palette;

  function line(points, color, lineWidth, dash = [], steps = false) {
    context.beginPath();
    context.strokeStyle = color;
    context.lineWidth = lineWidth;
    context.setLineDash(dash);
    points.forEach(([px, py], index) => {
      if (index === 0) {
        context.moveTo(x(px), y(py));
      } else {
        if (steps) context.lineTo(x(px), y(points[index - 1][1]));
        context.lineTo(x(px), y(py));
      }
    });
    context.stroke();
  }

  context.font = '12px system-ui, sans-serif';
  const textColor = printable ? '#465164' : '#a8b8ce';
  const gridColor = printable ? '#dce4ec' : '#26374e';
  context.fillStyle = textColor;
  for (let tick = 0; tick <= 4; tick += 1) {
    const horizontal = tick === 4 ? xMax : xMin + (xMax - xMin) * tick / 4;
    const vertical = tick === 4 ? yMax : yMin + (yMax - yMin) * tick / 4;
    line([[xMin, vertical], [xMax, vertical]], gridColor, 1);
    line([[horizontal, yMin], [horizontal, yMax]], gridColor, 1);
    context.textAlign = 'center';
    context.fillText(config.formatX(horizontal), x(horizontal), graph.bottom + 17);
    context.textAlign = 'right';
    context.fillText(config.formatY(vertical), graph.left - 7, y(vertical) + 4);
  }
  if (config.reference) line(config.reference, printable ? '#66768d' : '#8196af', 1.4, [4, 4]);

  const targets = [];
  for (const series of config.series) {
    const { points, colorIndex, label, type, lineWidth = 2.25 } = series;
    const color = colors[colorIndex % colors.length];
    const dash = colorIndex < colors.length ? [] : colorIndex < 2 * colors.length ? [7, 3] : [2, 3];
    if (type !== 'scatter') line(points, color, lineWidth, dash, type === 'step');
    context.fillStyle = color;
    for (const point of points) {
      const screenX = x(point[0]);
      const screenY = y(point[1]);
      if (type === 'scatter' || type === 'markers') {
        context.beginPath();
        context.globalAlpha = type === 'scatter' ? 0.6 : 1;
        context.arc(screenX, screenY, type === 'scatter' ? 2.5 : 3.45, 0, 2 * Math.PI);
        context.fill();
        context.globalAlpha = 1;
      }
      targets.push({ x: screenX, y: screenY, point, label });
    }
  }

  context.fillStyle = textColor;
  context.textAlign = 'center';
  context.fillText(config.xLabel, (graph.left + graph.right) / 2, height - 6);
  context.save();
  context.translate(13, (graph.top + graph.bottom) / 2);
  context.rotate(-Math.PI / 2);
  context.fillText(config.yLabel, 0, 0);
  context.restore();
  return targets;
}

function inspectPlot(surface, tooltip, marker, readTargets, describe) {
  let selected = -1;

  function highlight(index) {
    if (selected === index) return;
    selected = index;
    tooltip.hidden = selected < 0;
    marker.hidden = tooltip.hidden;
    if (selected < 0) return;
    const target = readTargets()[selected];
    marker.style.left = `${target.x}px`;
    marker.style.top = `${target.y}px`;
    tooltip.textContent = describe(target).join('\n');
    tooltip.style.left = `${Math.max(4, Math.min(surface.clientWidth - tooltip.offsetWidth - 4, target.x + 12))}px`;
    tooltip.style.top = `${Math.max(0, target.y - tooltip.offsetHeight - 7)}px`;
  }

  function inspectPointer(event, maxDistance) {
    const rect = surface.getBoundingClientRect();
    const px = event.clientX - rect.left;
    const py = event.clientY - rect.top;
    let nearest = -1;
    let distance = maxDistance ** 2;
    readTargets().forEach((target, index) => {
      const square = (target.x - px) ** 2 + (target.y - py) ** 2;
      if (square < distance) {
        nearest = index;
        distance = square;
      }
    });
    highlight(nearest);
  }

  surface.addEventListener('pointermove', (event) => inspectPointer(event, 32));
  surface.addEventListener('pointerdown', (event) => inspectPointer(event, 50));
  surface.addEventListener('pointerleave', (event) => { if (event.pointerType !== 'touch') highlight(-1); });
  surface.addEventListener('blur', () => highlight(-1));
  surface.addEventListener('keydown', (event) => {
    const { length } = readTargets();
    if (!length) return;
    if (event.key === 'Escape') {
      highlight(-1);
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowLeft') {
      event.preventDefault();
      const direction = event.key === 'ArrowRight' ? 1 : -1;
      const start = selected < 0 ? (direction === 1 ? -1 : 0) : selected;
      highlight((start + direction + length) % length);
    }
  });
  return () => highlight(-1);
}

function connectPlot(canvas, tooltip, marker) {
  let config;
  let targets = [];
  const clear = inspectPlot(canvas, tooltip, marker, () => targets, (target) => [target.label, ...config.describe(target.point)]);
  function render(next = config) {
    config = next;
    if (!config) return;
    clear();
    canvas.hidden = config.series.length === 0;
    targets = canvas.hidden ? [] : drawPlot(canvas, config);
  }
  new ResizeObserver(() => render()).observe(canvas);
  return render;
}
