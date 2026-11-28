/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Tests of the generated evidence art.
 * @module
 */
import { expect, test } from 'vitest';
import { chartArt, reportArt, screenshotArt } from './art.ts';

const variants = ['page', 'listing', 'storefront', 'market', 'dashboard'] as const;

test('every image is a compact, safely encoded SVG data URI', () => {
  const uris = [
    ...variants.map((variant) => screenshotArt({ variant, title: 'Zero-Based Budget <Planner> & "more"', host: 'gumroad.com', lines: ['1,284 sales', 'Top 3 €14'], figure: '$12' })),
    reportArt({ title: 'Week', rows: [['Net', '+$12.00'], ['Loss', '−$3.00']], stamp: 'UNVERIFIED' }),
    chartArt({ title: 'Treasury', points: [100_000, 100_400, 99_800, 101_200], figure: '+$12.00' }),
  ];
  for (const uri of uris) {
    expect(uri.startsWith('data:image/svg+xml;charset=utf-8,')).toBe(true);
    const body = uri.slice(uri.indexOf(',') + 1);
    expect(body).not.toMatch(/[<>#"\s]{2}|[<>#"]|[^\x20-\x7E]/u);
    expect(uri.length).toBeLessThan(6_000);
    const svg = decodeURIComponent(body);
    expect(svg).toContain('viewBox=\'0 0 320 200\'');
    expect(svg).not.toContain('<Planner>');
  }
});

test('the same input draws the same image', () => {
  const a = { variant: 'listing' as const, title: 'Keyboard', host: 'm.example' };
  expect(screenshotArt(a)).toBe(screenshotArt(a));
  expect(screenshotArt(a)).not.toBe(screenshotArt({ ...a, title: 'Mouse' }));
});

test('a chart of one point or a falling series still draws', () => {
  expect(chartArt({ title: 'One', points: [5] })).toContain('svg');
  expect(decodeURIComponent(chartArt({ title: 'Down', points: [10, 5, 1] }))).toContain('#FF4B6E');
});
