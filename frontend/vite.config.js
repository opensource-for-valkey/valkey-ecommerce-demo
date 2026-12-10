import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { port: 3000, host: '127.0.0.1' },
  // Hashed bundles go to build/static/, which infra/ uploads with a one-year cache.
  build: { outDir: 'build', assetsDir: 'static', sourcemap: false },
  css: { preprocessorOptions: { scss: { quietDeps: true, silenceDeprecations: ['import', 'global-builtin', 'color-functions', 'mixed-decls', 'legacy-js-api'] } } },
  test: {
    globals: true,
    environment: 'jsdom',
    setupFiles: './src/setupTests.js',
    css: false,
    server: { deps: { inline: [/react-router/] } },
  },
});
