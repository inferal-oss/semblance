import { resolve } from 'node:path'
import { mergeConfig } from 'vite'
import base from '../../vite.config.ts'

// The extension, unpacked, in dist/: chrome://extensions, Developer mode, Load unpacked.
const here = import.meta.dirname
const shared = base as { resolve?: object; optimizeDeps?: object }
export default mergeConfig(
  { resolve: shared.resolve, optimizeDeps: shared.optimizeDeps },
  {
    root: here,
    base: './',
    build: {
      target: 'chrome120',
      outDir: resolve(here, 'dist'),
      emptyOutDir: true,
      rollupOptions: {
        input: { devtools: resolve(here, 'devtools.html'), panel: resolve(here, 'panel.html'), background: resolve(here, 'src/background.ts') },
        // The manifest names the service worker.
        output: { entryFileNames: (chunk: { name: string }) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js') },
      },
    },
  },
)
