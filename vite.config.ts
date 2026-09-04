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
    include: ['test/**/*.test.ts'],
  },
})
