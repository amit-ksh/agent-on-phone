import { defineConfig, loadEnv, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import { resolve } from 'node:path';

/** Three entry pages: landing (/), dashboard (/app/*), design system (/design-system). */
const pages = (): Plugin => {
  const rewrite = (url = '') => {
    const path = url.split('?')[0]!;
    if (path === '/app' || (path.startsWith('/app/') && !path.includes('.'))) return '/app.html';
    if (path === '/design-system') return '/design-system.html';
    return url;
  };
  return {
    name: 'pah-pages',
    configureServer(s) { s.middlewares.use((req, _res, next) => { req.url = rewrite(req.url); next(); }); },
    configurePreviewServer(s) { s.middlewares.use((req, _res, next) => { req.url = rewrite(req.url); next(); }); },
  };
};

export default defineConfig(({ mode }) => {
  // Reads the repo-root .env so the dev proxy can attach the dashboard token; the browser never sees it.
  const env = loadEnv(mode, '../../', '');
  const target = `http://localhost:${env.PORT || 8080}`;
  const headers = env.DASHBOARD_TOKEN ? { 'x-dashboard-token': env.DASHBOARD_TOKEN } : undefined;
  return {
    plugins: [react(), pages()],
    server: { port: 5173, proxy: { '/api': { target, headers }, '/v1': target, '/mcp': target, '/privacy': target, '/terms': target } },
    build: {
      rolldownOptions: {
        // Split vendors by library so the landing page only downloads what it uses.
        output: {
          codeSplitting: {
            groups: [
              { name: 'react', test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 30 },
              { name: 'motion', test: /node_modules[\\/](motion|motion-dom|motion-utils|framer-motion)[\\/]/, priority: 20 },
              { name: 'overlays', test: /node_modules[\\/](@radix-ui|@floating-ui|cmdk|sonner|radix-ui|aria-hidden|react-remove-scroll[^\\/]*|use-sidecar|use-callback-ref|get-nonce|tslib)[\\/]/, priority: 10 },
              { name: 'data', test: /node_modules[\\/]@tanstack[\\/]/, priority: 10 },
            ],
          },
        },
        input: {
          landing: resolve(import.meta.dirname, 'index.html'),
          app: resolve(import.meta.dirname, 'app.html'),
          ds: resolve(import.meta.dirname, 'design-system.html'),
        },
      },
    },
  };
});
