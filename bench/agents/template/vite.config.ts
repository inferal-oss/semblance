import { defineConfig } from 'vite'
import { semblance } from '@semblance-dev/semblance/node'

export default defineConfig({
  optimizeDeps: {
    exclude: ['@semblance-dev/semblance', '@semblance-dev/rdf-engine-wat', '@semblance-dev/rdf-engine-rust', 'oxigraph'],
    include: ['@semblance-dev/semblance > n3'],
  },
  plugins: [semblance()],
})
