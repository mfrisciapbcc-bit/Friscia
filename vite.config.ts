import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

/**
 * The drawing viewer's PDF engine (pdf.js) fetches a few data files while it works:
 * the 14 standard fonts and the character maps that CAD-plotted sheets rely on when
 * they don't embed their fonts, and the decoders for scanned sheets. They are copied
 * next to the app (dist/pdfjs/…) so nothing is loaded from another site and the app
 * still works from any folder on a static host. In development the same files are
 * read straight from node_modules (see src/lib/pdf.ts).
 */
const PDF_DATA_DIRS = ['cmaps', 'standard_fonts', 'wasm', 'iccs'];

interface NodeFs {
  cpSync: (from: string, to: string, opts: { recursive: boolean }) => void;
}

function pdfData(): Plugin {
  let outDir = 'dist';
  let isBuild = false;
  return {
    name: 'groundwork-pdf-data',
    configResolved(config) {
      // An absolute --outDir is used as given; a relative one is under the project folder.
      outDir = config.build.outDir.startsWith('/') ? config.build.outDir : `${config.root}/${config.build.outDir}`;
      isBuild = config.command === 'build';
    },
    async closeBundle() {
      if (!isBuild) return;
      // Node's file tools, loaded by name at run time because the project does not carry Node's type definitions.
      const fs = (await import(/* @vite-ignore */ ['node', 'fs'].join(':'))) as NodeFs;
      const from = decodeURIComponent(new URL('./node_modules/pdfjs-dist/', import.meta.url).pathname);
      for (const dir of PDF_DATA_DIRS) fs.cpSync(`${from}${dir}`, `${outDir}/pdfjs/${dir}`, { recursive: true });
    },
  };
}

// Modes:
//   (default)  production build. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY
//              to turn on team mode (shared database + sign-in).
//   preview    in-memory routing so the app can run inside a sandboxed preview frame.
//   teamtest   team mode wired to tests/fake-supabase.ts, for automated tests only.
//              TEAMTEST_SUPABASE_URL (optional) sets the address the build believes is
//              Supabase, so the assistant's relay can be a real one running elsewhere
//              (tests/e2e/assistant-live.cjs). Default: https://fake.supabase.test.
// The config runs under Node; this file is type-checked without Node's types.
const testSupabaseUrl = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TEAMTEST_SUPABASE_URL || 'https://fake.supabase.test';

export default defineConfig(({ mode }) => ({
  base: './',
  plugins: [react(), tailwindcss(), pdfData()],
  resolve:
    mode === 'teamtest'
      ? { alias: { '@supabase/supabase-js': decodeURIComponent(new URL('./tests/fake-supabase.ts', import.meta.url).pathname) } }
      : undefined,
  define:
    mode === 'teamtest'
      ? {
          'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(testSupabaseUrl),
          'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('fake-anon-key'),
        }
      : undefined,
  // The PDF engine's background worker is a JavaScript module; keep it one when bundling.
  worker: { format: 'es' },
  build: {
    outDir: mode === 'preview' ? 'dist-preview' : mode === 'teamtest' ? 'dist-teamtest' : 'dist',
  },
}));
