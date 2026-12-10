import { defineConfig } from 'vite';

/**
 * The core plugin's script: web/core built into the one classic script the frame loads like any plugin's
 * (plugins/core/index.js, beside its plugin.json). It is kept in the repository, so the plugin folder works as it
 * is; test/core-build.test.ts fails when it is not the build of the sources (pnpm run build:core).
 */
export default defineConfig({
  publicDir: false,
  logLevel: 'warn',
  build: {
    outDir: 'plugins/core',
    // The folder holds the plugin's manifest and sample data too.
    emptyOutDir: false,
    target: 'es2020',
    minify: true,
    reportCompressedSize: false,
    rollupOptions: {
      input: 'web/core/index.ts',
      output: {
        format: 'iife',
        entryFileNames: 'index.js',
        // After minifying, which would take it out.
        postBanner: '/*! Statzy core components. Built from web/core: pnpm run build:core. */',
        // Strict, as the hand-written script was: ES modules are, and a classic script is only when it says so.
        intro: "'use strict';",
      },
    },
  },
});
