/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Builds the control plane into `dist/main.js` with esbuild.
 *
 * `@awa/core` is TypeScript source with `.ts` imports and a JSON import of the catalog, so it is
 * bundled in. Every package the control plane depends on stays external and is installed beside
 * the bundle: the Agent SDK in particular resolves its platform's `claude` binary from its own
 * optional dependency at run time, which a bundle would break.
 * @module
 */
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';

const manifest = JSON.parse(await readFile(new URL('./package.json', import.meta.url), 'utf8'));

await build({
  entryPoints: ['src/main.ts'],
  outfile: 'dist/main.js',
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  sourcemap: true,
  external: Object.keys(manifest.dependencies ?? {}),
  banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);" },
  logLevel: 'info',
});
