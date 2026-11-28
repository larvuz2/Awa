/*
 * This Source Code Form is subject to the terms of the Mozilla Public
 * License, v. 2.0. If a copy of the MPL was not distributed with this
 * file, You can obtain one at https://mozilla.org/MPL/2.0/.
 */

/**
 * Vite configuration of the site: a two-page app whose landing page (`index.html`) and app
 * (`app/index.html`) are separate entries, so a visitor to the landing page downloads none of the
 * app. `@awa/core` is consumed as TypeScript source from the workspace.
 *
 * The app draws its own routes under `/app/` (`/app/billing`), so the development and preview
 * servers answer any such path that is not a file with the app's page, as Netlify's rewrite does
 * in production ({@link appRoutes}).
 * @module
 */
import path from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Connect, type Plugin } from 'vite';

const root = import.meta.dirname;

/** Rewrites a page request under `/app/` with no file extension to the app's page. */
const rewriteAppRoutes: Connect.NextHandleFunction = (req, _res, next) => {
  const url = req.url ?? '';
  const pathname = url.split('?')[0];
  if (/^\/app\/.+/.test(pathname) && !/\.[a-z0-9]+$/i.test(pathname) && req.headers.accept?.includes('text/html')) {
    req.url = `/app/index.html${url.slice(pathname.length)}`;
  }
  next();
};

/** Serves the app's client-side routes in development and preview, like the production rewrite. */
function appRoutes(): Plugin {
  return {
    name: 'awa-app-routes',
    configureServer(server) {
      server.middlewares.use(rewriteAppRoutes);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewriteAppRoutes);
    },
  };
}

export default defineConfig({
  plugins: [appRoutes(), react(), tailwindcss()],
  build: {
    rollupOptions: {
      input: {
        main: path.join(root, 'index.html'),
        app: path.join(root, 'app/index.html'),
      },
    },
  },
  server: { port: 5173 },
});
