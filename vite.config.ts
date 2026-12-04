import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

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
  plugins: [react(), tailwindcss()],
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
  build: {
    outDir: mode === 'preview' ? 'dist-preview' : mode === 'teamtest' ? 'dist-teamtest' : 'dist',
  },
}));
