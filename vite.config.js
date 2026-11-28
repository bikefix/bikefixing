import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (!id.includes('node_modules')) return
          if (id.includes('@firebase/firestore') || id.includes('firebase/compat/firestore')) {
            return 'firebase-firestore'
          }
          if (id.includes('@firebase/') || id.includes('/firebase/')) {
            return 'firebase-core'
          }
          if (id.includes('typesense')) {
            return 'typesense'
          }
          if (id.includes('leaflet')) {
            return 'leaflet'
          }
        }
      }
    }
  }
})
