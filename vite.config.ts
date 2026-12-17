import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, loadEnv } from 'vite';
import { validateFrontendSupabaseConfig } from './frontend/src/services/supabaseConfigValidation.ts';

export default defineConfig(({ mode }) => {
  const fileEnv = loadEnv(mode, process.cwd(), '');

  return {
    plugins: [
      react(),
      tailwindcss(),
      // Fail-closed frontend Supabase env validation on production builds; blocks accidental service_role exposure
      {
        name: 'validate-frontend-supabase-env',
        apply: 'build',
        buildStart() {
          const appMode = (process.env.APP_MODE ?? fileEnv.APP_MODE ?? '').trim().toLowerCase();
          const requireSupabase =
            appMode === 'production' ||
            (process.env.VITE_REQUIRE_SUPABASE ?? fileEnv.VITE_REQUIRE_SUPABASE ?? '').trim().toLowerCase() === 'true';
          const viteUrl = (process.env.VITE_SUPABASE_URL ?? fileEnv.VITE_SUPABASE_URL ?? '').trim();
          const viteKey = (process.env.VITE_SUPABASE_ANON_KEY ?? fileEnv.VITE_SUPABASE_ANON_KEY ?? '').trim();

          if (!requireSupabase && !viteUrl && !viteKey) {
            // Preview builds without cloud credentials are allowed and fall back to preview auth
            return;
          }

          const validationError = validateFrontendSupabaseConfig(viteUrl, viteKey, {
            requireConfigured: requireSupabase,
          });
          if (validationError) {
            throw new Error(`[PugyoLink] ${validationError}`);
          }
        },
      },
      // Copies frontend/src/assets into dist/ so root-relative URLs like
      // "/frontend/src/assets/images/..." still resolve in production builds.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(import.meta.dirname, 'dist');
          const srcAssets = path.resolve(import.meta.dirname, 'frontend/src/assets');
          const distAssets = path.resolve(distDir, 'frontend/src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(import.meta.dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
