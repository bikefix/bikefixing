import { fileURLToPath, URL } from 'node:url'
import { defineConfig } from 'vite'

function bikefixPrecacheManifestPlugin() {
  return {
    name: 'bikefix-precache-manifest',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((fileName) => /\.(js|css|svg|png|ico|webmanifest)$/.test(fileName))
        .map((fileName) => `/${fileName.replace(/^\/+/, '')}`)
        .sort()
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify({ assets }, null, 2)
      })
    }
  }
}

export default defineConfig({
  plugins: [bikefixPrecacheManifestPlugin()],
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
