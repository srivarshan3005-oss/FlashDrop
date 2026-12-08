const NS = 'http://www.w3.org/2000/svg';

/** Tiny dependency-free sparkline. Values are bytes per second; the scale follows the largest value. */
export function sparkline(values: readonly number[], w = 240, h = 48, label = 'Speed over time'): SVGSVGElement {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('class', 'spark');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', label);
  svg.setAttribute('preserveAspectRatio', 'none');
  if (values.length < 2) return svg;
  const max = Math.max(...values, 1);
  const step = w / (values.length - 1);
  const pts = values.map((v, i) => `${(i * step).toFixed(1)},${(h - 2 - (v / max) * (h - 6)).toFixed(1)}`);
  const area = document.createElementNS(NS, 'path');
  area.setAttribute('class', 'a');
  area.setAttribute('d', `M0,${h} L${pts.join(' L')} L${w},${h} Z`);
  const line = document.createElementNS(NS, 'path');
  line.setAttribute('class', 'l');
  line.setAttribute('d', `M${pts.join(' L')}`);
  svg.append(area, line);
  return svg;
}
