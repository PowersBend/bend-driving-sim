import { defineConfig } from 'vite'
import { VitePWA } from 'vite-plugin-pwa'

// GitHub Pages serves a project from /repo-name/, and the workflow knows that name. A "name.github.io" repo is
// served from the root. Anywhere else, a relative base works under any path.
const repo = process.env.GITHUB_REPOSITORY?.split('/')[1]
const base = !repo ? './' : repo.toLowerCase().endsWith('.github.io') ? '/' : `/${repo}/`

export default defineConfig({
  // Lets a test read the baked tiles.
  assetsInclude: ['**/*.glb'],
  base,
  plugins: [
    VitePWA({
      // A new version waits until every open copy is closed, so an update never interrupts a drive.
      registerType: 'prompt',
      injectRegister: 'script-defer',
      manifest: {
        name: 'Bend Driving Instructor',
        short_name: 'Bend Driving',
        description: 'Practice driving in Bend, Oregon, by the Oregon rules of the road.',
        start_url: './',
        scope: './',
        display: 'standalone',
        background_color: '#18222c',
        theme_color: '#18222c',
        icons: [
          { src: 'icons/icon-192.png', sizes: '192x192', type: 'image/png' },
          { src: 'icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          { src: 'icons/icon-maskable-512.png', sizes: '512x512', type: 'image/png', purpose: 'maskable' },
        ],
      },
      workbox: {
        // Everything the game loads, so all of the map works offline.
        globPatterns: ['**/*.{html,js,css,svg,png,glb,json}'],
        maximumFileSizeToCacheInBytes: 8 * 1024 * 1024,
        cleanupOutdatedCaches: true,
      },
    }),
  ],
})
