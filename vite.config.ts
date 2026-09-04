/// <reference types="vitest" />
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// base is overridable so the same build works on GitHub Pages (/<repo>/) and root hosts
export default defineConfig({
  plugins: [react()],
  base: process.env.VITE_BASE ?? '/',
  build: {
    rollupOptions: {
      output: {
        // MapLibre is most of the bundle and changes far less often than the
        // app; splitting it keeps app updates cheap for returning visitors.
        manualChunks: { maplibre: ['maplibre-gl'] },
      },
    },
  },
  test: {
    environment: 'node',
    // .tsx is included so a component test cannot be silently skipped: React
    // and happy-dom are both already available.
    include: ['test/**/*.test.{ts,tsx}'],
    coverage: {
      provider: 'v8',
      // Without `all`, files with no test at all never appear in the report —
      // which is exactly the set worth watching.
      all: true,
      include: ['src/**'],
      exclude: ['src/main.tsx', 'src/**/*.d.ts'],
      reporter: ['text', 'html'],
      // Set just under what the suite currently reaches, to be ratcheted up.
      // The overall line figure is held down by the React components and
      // MapView, which the browser e2e covers instead — everything else sits
      // at 96-100%.
      thresholds: { lines: 65, statements: 65, functions: 88, branches: 84 },
    },
  },
})
