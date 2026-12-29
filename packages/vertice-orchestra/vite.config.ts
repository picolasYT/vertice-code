import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// A self-contained bundle: React stays out of OpenCode's SolidJS compiler.
export default defineConfig({
  plugins: [react()],
  define: { 'process.env.NODE_ENV': '"production"' },
  build: {
    lib: { entry: 'src/index.tsx', formats: ['es'], fileName: () => 'orchestra.js', cssFileName: 'orchestra' },
    chunkSizeWarningLimit: 8000,
  },
})
