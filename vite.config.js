import { fileURLToPath, URL } from 'node:url'
import fs from 'node:fs'
import { defineConfig } from 'vite'

function bikefixPrecacheManifestPlugin() {
  return {
    name: 'bikefix-precache-manifest',
    generateBundle(_options, bundle) {
      const assets = Object.keys(bundle)
        .filter((fileName) => {
          if (!/\.(js|css|svg|png|ico|webmanifest)$/.test(fileName)) return false
          // Exclude heavy optional map assets from eager first-visit precache;
          // the service worker caches them on demand when a map is opened.
          if (/leaflet-/i.test(fileName)) return false
          // Exclude optional locale JSON chunks from eager precache; they are
          // fetched and cached on demand when the user selects that language.
          const entry = bundle[fileName]
          if (entry?.facadeModuleId && /[/\\]src[/\\]i18n[/\\]locales[/\\]/.test(entry.facadeModuleId)) {
            return false
          }
          return true
        })
        .map((fileName) => `/${fileName.replace(/^\/+/, '')}`)
        .sort()
      this.emitFile({
        type: 'asset',
        fileName: 'precache-manifest.json',
        source: JSON.stringify({ assets }, null, 2)
      })
      // Emit the service worker with a cache name derived from the asset list
      // (asset filenames carry content hashes), so every deploy with changed
      // assets ships a changed sw.js: the browser installs it and precaches the
      // new chunks even when the app version was not bumped (--no-bump deploys).
      try {
        const templatePath = fileURLToPath(new URL('./public/sw.js', import.meta.url))
        const template = fs.readFileSync(templatePath, 'utf8')
        let hash = 0x811c9dc5
        for (const asset of assets) {
          for (let i = 0; i < asset.length; i++) {
            hash ^= asset.charCodeAt(i)
            hash = Math.imul(hash, 0x01000193)
          }
          hash ^= 0x0a
          hash = Math.imul(hash, 0x01000193)
        }
        const cacheName = `bikefix-${(hash >>> 0).toString(16).padStart(8, '0')}`
        const swSource = template.replace(/'bikefix-v[^']*'/, `'${cacheName}'`)
        this.emitFile({ type: 'asset', fileName: 'sw.js', source: swSource })
      } catch {
        // public/sw.js is copied as-is if the template cannot be read
      }
    }
  }
}

function stripShebangPlugin() {
  return {
    name: 'bikefix-strip-shebang',
    transform(code) {
      if (code.startsWith('#!')) {
        return {
          code: code.replace(/^#![^\r\n]*/, (match) => ' '.repeat(match.length)),
          map: null
        }
      }
    }
  }
}

export default defineConfig({
  plugins: [stripShebangPlugin(), bikefixPrecacheManifestPlugin()],
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url))
    }
  },
  test: {
    include: ['src/**/*.{test,spec}.{js,mjs,cjs,ts,mts,cts,jsx,tsx}'],
    testTimeout: 15000
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/src/sync/')) {
            return 'sync-core'
          }
          if (!id.includes('node_modules')) return
          if (id.includes('@firebase/firestore') || id.includes('firebase/firestore')) {
            return 'firebase-firestore'
          }
          if (id.includes('@firebase/') || id.includes('/firebase/')) {
            return 'firebase-core'
          }
          if (id.includes('leaflet')) {
            return 'leaflet'
          }
        }
      }
    }
  }
})
