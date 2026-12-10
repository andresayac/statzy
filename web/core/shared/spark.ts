// ---- pt-sparkline --------------------------------------------------------

export const SVG = 'http://www.w3.org/2000/svg';

/** Draws a trend line (and its area) to fit width × height, with its last point marked. */
export function drawSpark(svg, points, slots, width, height, color, area) {
  while (svg.firstChild) svg.removeChild(svg.firstChild);
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  const pad = 3;
  let min = Infinity;
  let max = -Infinity;
  points.forEach(function (p) {
    if (p.v < min) min = p.v;
    if (p.v > max) max = p.v;
  });
  const step = slots > 1 ? (width - pad * 2) / (slots - 1) : 0;
  const xy = points.map(function (p) {
    // A line that never moves is drawn through the middle.
    const y = max === min ? height / 2 : pad + (height - pad * 2) * (1 - (p.v - min) / (max - min));
    return [pad + p.i * step, y];
  });
  const d = xy.map(function (q, i) { return (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1); }).join(' ');
  if (area) {
    const fill = document.createElementNS(SVG, 'path');
    const bottom = (height - pad).toFixed(1);
    fill.setAttribute('d', d + ' L' + xy[xy.length - 1][0].toFixed(1) + ' ' + bottom + ' L' + xy[0][0].toFixed(1) + ' ' + bottom + ' Z');
    fill.setAttribute('fill', color);
    fill.setAttribute('fill-opacity', '0.12');
    svg.appendChild(fill);
  }
  const line = document.createElementNS(SVG, 'path');
  line.setAttribute('d', d);
  line.setAttribute('fill', 'none');
  line.setAttribute('stroke', color);
  line.setAttribute('stroke-width', '1.75');
  line.setAttribute('stroke-linejoin', 'round');
  line.setAttribute('stroke-linecap', 'round');
  svg.appendChild(line);
  const end = xy[xy.length - 1];
  const dot = document.createElementNS(SVG, 'circle');
  dot.setAttribute('cx', end[0].toFixed(1));
  dot.setAttribute('cy', end[1].toFixed(1));
  dot.setAttribute('r', '2.75');
  dot.setAttribute('fill', color);
  svg.appendChild(dot);
}
