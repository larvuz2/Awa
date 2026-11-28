/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Generated evidence art: small SVG images, as `data:` URIs, for library items the agent keeps
 * when no real screenshot exists (the demo, the paper market, a report it wrote).
 *
 * Every image is 320 by 200 (16:10, the library's thumbnail) in AWA's palette: midnight frames,
 * mist pages, and violet, sunset, amber, and dawn for the marks that matter. The same input always
 * draws the same image: decoration that varies (bar heights, a sparkline's noise) comes from a
 * {@link createRng} seeded by the title, so a snapshot replayed later shows the same thumbnail.
 * A screenshot carries an `AWA · paper` tag in its corner, so a generated page is never mistaken
 * for a capture of a real site.
 *
 * The URI is percent-encoded only where a data URI needs it rather than base64, which keeps the
 * strings a third smaller and readable in a snapshot.
 * @module
 */
import { CATALOG } from '../catalog.ts';
import { createRng, hashSeed, type Rng } from './rng.ts';

const C = CATALOG.colors;
const W = 320;
const H = 200;
const FONT = `font-family="Inter,ui-sans-serif,system-ui,sans-serif"`;

/** The page a screenshot shows. */
export type ScreenshotVariant = 'page' | 'listing' | 'storefront' | 'market' | 'dashboard';

/** What a generated screenshot shows. */
export interface ScreenshotArt {
  variant: ScreenshotVariant;
  title: string;
  /** The address bar's host, for example `gumroad.com/discover`. */
  host: string;
  /** Up to four short lines of detail. */
  lines?: string[];
  /** A headline figure: a price, a probability, a balance. */
  figure?: string;
  /** Values for the chart, any scale. */
  points?: number[];
}

/** Escapes text for SVG. */
function esc(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/** Cuts text to `n` characters. */
function clip(text: string, n: number): string {
  return text.length > n ? `${text.slice(0, n - 1)}…` : text;
}

/** Text at a point. */
function t(x: number, y: number, text: string, size: number, fill: string, extra = ''): string {
  return `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" ${extra}>${esc(text)}</text>`;
}

/**
 * Wraps SVG markup as a `data:` URI.
 *
 * @param svg A complete `<svg>` element.
 * @returns `data:image/svg+xml;charset=utf-8,…`.
 */
export function svgDataUri(svg: string): string {
  const body = svg
    .replace(/\s{2,}/g, ' ')
    .replace(/"/g, "'")
    .replace(/[\r\n%#()<>?[\\\]^`{|}]|[^\x20-\x7E]/gu, (c) => encodeURIComponent(c));
  return `data:image/svg+xml;charset=utf-8,${body}`;
}

/** The gradient definitions every image shares. */
const DEFS =
  `<defs><linearGradient id="g" x1="0" x2="1" y1="0" y2="1"><stop offset="0" stop-color="${C.violet}"/>` +
  `<stop offset=".6" stop-color="${C.sunset}"/><stop offset="1" stop-color="${C.amber}"/></linearGradient>` +
  `<linearGradient id="a" x1="0" x2="0" y1="0" y2="1"><stop offset="0" stop-color="${C.violet}" stop-opacity=".45"/>` +
  `<stop offset="1" stop-color="${C.violet}" stop-opacity="0"/></linearGradient></defs>`;

function svg(inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" ${FONT}>${DEFS}${inner}</svg>`;
}

/** Points scaled into a box, as polyline coordinates. */
function scale(points: readonly number[], x: number, y: number, w: number, h: number): [number, number][] {
  const vals = points.length > 1 ? points : [0, ...points, 0].slice(0, 2);
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  return vals.map((v, i) => [
    Math.round((x + (i * w) / (vals.length - 1)) * 10) / 10,
    Math.round((y + h - ((v - lo) / span) * h) * 10) / 10,
  ]);
}

/** A line with a soft area under it. */
function lineChart(points: readonly number[], x: number, y: number, w: number, h: number, stroke: string): string {
  const xy = scale(points, x, y, w, h);
  const line = xy.map(([a, b]) => `${a},${b}`).join(' ');
  const [lx, ly] = xy[xy.length - 1];
  return (
    `<polygon points="${x},${y + h} ${line} ${x + w},${y + h}" fill="url(#a)"/>` +
    `<polyline points="${line}" fill="none" stroke="${stroke}" stroke-width="2" stroke-linejoin="round"/>` +
    `<circle cx="${lx}" cy="${ly}" r="3" fill="${C.amber}"/>`
  );
}

/** A random walk with drift, for decoration. */
function walk(rng: Rng, n: number, drift: number): number[] {
  const out = [100];
  for (let i = 1; i < n; i++) out.push(out[i - 1] + drift + rng.range(-3, 3));
  return out;
}

/** A browser window around a page. */
function browser(host: string, page: string): string {
  return (
    `<rect width="${W}" height="${H}" rx="10" fill="${C.midnight}"/>` +
    `<circle cx="14" cy="11" r="3.2" fill="${C.sunset}"/><circle cx="25" cy="11" r="3.2" fill="${C.amber}"/>` +
    `<circle cx="36" cy="11" r="3.2" fill="${C.dawn}"/>` +
    `<rect x="50" y="4" width="220" height="14" rx="7" fill="#1E1E2C"/>` +
    t(60, 14.5, clip(host, 40), 8, C.mist, 'opacity=".75"') +
    `<rect x="6" y="22" width="${W - 12}" height="${H - 28}" rx="6" fill="${C.mist}"/>` +
    page +
    `<rect x="${W - 70}" y="${H - 20}" width="58" height="12" rx="6" fill="${C.midnight}" opacity=".85"/>` +
    t(W - 63, H - 11, 'AWA · paper', 7, C.dawn)
  );
}

/** Grey bars standing in for body text. */
function textBars(rng: Rng, x: number, y: number, w: number, rows: number): string {
  let out = '';
  for (let i = 0; i < rows; i++) out += `<rect x="${x}" y="${y + i * 9}" width="${Math.round(w * rng.range(0.55, 1))}" height="4" rx="2" fill="#D9DBE3"/>`;
  return out;
}

/**
 * A screenshot of a page the agent read or acted on.
 *
 * @returns A `data:` URI.
 */
export function screenshotArt(a: ScreenshotArt): string {
  const rng = createRng(hashSeed(`${a.variant}:${a.title}`));
  const lines = (a.lines ?? []).slice(0, 4);
  const ink = C.midnight;
  let page = '';
  switch (a.variant) {
    case 'listing':
    case 'storefront': {
      page += `<rect x="18" y="34" width="112" height="78" rx="6" fill="url(#g)"/>`;
      page += `<rect x="30" y="48" width="60" height="6" rx="3" fill="${C.mist}" opacity=".9"/>`;
      page += `<rect x="30" y="60" width="84" height="4" rx="2" fill="${C.mist}" opacity=".6"/>`;
      page += `<rect x="30" y="68" width="70" height="4" rx="2" fill="${C.mist}" opacity=".6"/>`;
      page += t(142, 46, clip(a.title, 26), 11, ink, 'font-weight="700"');
      page += t(142, 66, a.figure ?? '$19', 16, C.violet, 'font-weight="800"');
      page += t(142, 80, '★★★★★', 9, C.amber);
      lines.forEach((l, i) => {
        page += t(142, 94 + i * 11, clip(l, 30), 8, '#4A4B5C');
      });
      const bars = a.points?.length ? a.points : Array.from({ length: 12 }, () => rng.range(2, 10));
      const max = Math.max(...bars) || 1;
      const bw = 270 / bars.length;
      bars.forEach((b, i) => {
        const h = Math.max(2, (b / max) * 44);
        page += `<rect x="${(25 + i * bw).toFixed(1)}" y="${(172 - h).toFixed(1)}" width="${(bw - 3).toFixed(1)}" height="${h.toFixed(1)}" rx="2" fill="${i === bars.length - 1 ? C.sunset : C.violet}" opacity="${i === bars.length - 1 ? 1 : 0.55}"/>`;
      });
      page += t(25, 124, a.variant === 'listing' ? 'Sold comparables, last 12 weeks' : 'Sales, last 12 weeks', 7.5, '#7A7B8C');
      break;
    }
    case 'market': {
      page += t(18, 42, clip(a.title, 44), 11, ink, 'font-weight="700"');
      const yes = a.figure ?? `${rng.int(30, 80)}¢`;
      page += `<rect x="18" y="52" width="70" height="22" rx="11" fill="${C.violet}"/>` + t(30, 67, `YES ${yes}`, 10, C.mist, 'font-weight="700"');
      page += `<rect x="94" y="52" width="62" height="22" rx="11" fill="#E3E4EA"/>` + t(106, 67, 'NO', 10, '#4A4B5C', 'font-weight="700"');
      lines.forEach((l, i) => {
        page += t(168, 60 + i * 11, clip(l, 26), 8, '#4A4B5C');
      });
      page += `<line x1="18" y1="160" x2="302" y2="160" stroke="#D9DBE3"/>`;
      page += lineChart(a.points?.length ? a.points : walk(rng, 28, 0.4), 18, 92, 284, 68, C.violet);
      break;
    }
    case 'dashboard': {
      const kpis = lines.length ? lines.slice(0, 3) : ['Revenue', 'Orders', 'Conversion'];
      kpis.forEach((k, i) => {
        const x = 18 + i * 96;
        page += `<rect x="${x}" y="32" width="88" height="40" rx="6" fill="#FFFFFF" stroke="#E3E4EA"/>`;
        page += t(x + 8, 46, clip(k, 18), 7.5, '#7A7B8C');
        page += t(x + 8, 64, i === 0 && a.figure ? a.figure : `${rng.int(2, 98)}${i === 2 ? '%' : ''}`, 13, i === 0 ? C.violet : ink, 'font-weight="800"');
      });
      page += `<rect x="18" y="80" width="284" height="92" rx="6" fill="#FFFFFF" stroke="#E3E4EA"/>`;
      page += t(26, 94, clip(a.title, 40), 8.5, ink, 'font-weight="700"');
      page += lineChart(a.points?.length ? a.points : walk(rng, 24, 0.8), 26, 102, 268, 62, C.sunset);
      break;
    }
    case 'page': {
      page += t(18, 44, clip(a.title, 40), 12, ink, 'font-weight="800"');
      page += textBars(rng, 18, 54, 280, 4);
      page += `<rect x="18" y="94" width="284" height="${18 + lines.length * 11}" rx="6" fill="${C.dawn}"/>`;
      page += `<rect x="18" y="94" width="4" height="${18 + lines.length * 11}" fill="${C.amber}"/>`;
      lines.forEach((l, i) => {
        page += t(30, 108 + i * 11, clip(l, 50), 8, ink);
      });
      page += textBars(rng, 18, 128 + lines.length * 11, 280, Math.max(0, 4 - lines.length));
      if (a.figure) page += t(220, 44, a.figure, 12, C.violet, 'font-weight="800"');
      break;
    }
  }
  return svgDataUri(svg(browser(a.host, page)));
}

/** What a generated report card shows. */
export interface ReportArt {
  title: string;
  subtitle?: string;
  /** Up to five label and value rows. */
  rows: [string, string][];
  /** A stamp across the corner: `VERIFIED`, `UNVERIFIED`, `BLOCKED`. */
  stamp?: string;
}

/**
 * A report card: a heading band and a few figures.
 *
 * @returns A `data:` URI.
 */
export function reportArt(a: ReportArt): string {
  const stampColor = a.stamp === 'VERIFIED' ? C.violet : a.stamp ? C.sunset : C.amber;
  let inner = `<rect width="${W}" height="${H}" rx="10" fill="${C.midnight}"/>`;
  inner += `<rect width="${W}" height="54" rx="10" fill="url(#g)"/><rect y="44" width="${W}" height="10" fill="url(#g)"/>`;
  inner += t(18, 26, clip(a.title, 38), 13, C.mist, 'font-weight="800"');
  if (a.subtitle) inner += t(18, 42, clip(a.subtitle, 52), 8.5, C.dawn);
  a.rows.slice(0, 5).forEach(([label, value], i) => {
    const y = 74 + i * 24;
    inner += `<rect x="14" y="${y - 12}" width="292" height="20" rx="5" fill="${i % 2 ? '#14141F' : '#191927'}"/>`;
    inner += t(24, y + 2, clip(label, 30), 9, C.mist, 'opacity=".75"');
    inner += t(296, y + 2, clip(value, 18), 10, value.startsWith('−') ? C.sunset : C.dawn, 'font-weight="700" text-anchor="end"');
  });
  if (a.stamp) {
    inner += `<g transform="rotate(-12 262 32)"><rect x="214" y="20" width="96" height="22" rx="4" fill="none" stroke="${stampColor}" stroke-width="2"/>`;
    inner += t(262, 35, a.stamp, 10, stampColor, 'font-weight="800" text-anchor="middle" letter-spacing="1"') + '</g>';
  }
  return svgDataUri(svg(inner));
}

/** What a generated chart shows. */
export interface ChartArt {
  title: string;
  /** The series in cents, oldest first. */
  points: number[];
  /** The headline: the latest value or the change. */
  figure?: string;
  subtitle?: string;
}

/**
 * A chart of a strategy's or the treasury's result over time.
 *
 * @returns A `data:` URI.
 */
export function chartArt(a: ChartArt): string {
  const pts = a.points.length > 1 ? a.points : [0, a.points[0] ?? 0];
  const up = pts[pts.length - 1] >= pts[0];
  let inner = `<rect width="${W}" height="${H}" rx="10" fill="${C.midnight}"/>`;
  inner += t(18, 26, clip(a.title, 34), 12, C.mist, 'font-weight="800"');
  if (a.subtitle) inner += t(18, 40, clip(a.subtitle, 50), 8, C.mist, 'opacity=".6"');
  if (a.figure) inner += t(302, 28, a.figure, 15, up ? C.dawn : C.sunset, 'font-weight="800" text-anchor="end"');
  for (let i = 0; i < 4; i++) inner += `<line x1="18" x2="302" y1="${60 + i * 36}" y2="${60 + i * 36}" stroke="#23233A" stroke-dasharray="2 4"/>`;
  const lo = Math.min(...pts);
  const hi = Math.max(...pts);
  if (lo < 0 && hi > 0) {
    const y = 60 + 108 - ((0 - lo) / (hi - lo)) * 108;
    inner += `<line x1="18" x2="302" y1="${y.toFixed(1)}" y2="${y.toFixed(1)}" stroke="${C.mist}" stroke-opacity=".35"/>`;
  }
  inner += lineChart(pts, 18, 60, 284, 108, up ? C.violet : C.sunset);
  inner += `<rect x="18" y="180" width="${Math.round(284 * Math.min(1, pts.length / 30))}" height="3" rx="1.5" fill="url(#g)"/>`;
  return svgDataUri(svg(inner));
}
