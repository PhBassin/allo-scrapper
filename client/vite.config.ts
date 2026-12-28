import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    sourcemap: false, // Disable source maps in production
    minify: 'esbuild', // Ensure minification is enabled
  },
  server: {
    proxy: {
      '/api': {
        // Set by docker-compose.dev.yml. No VITE_ prefix: that would expose it to the browser code.
        target: process.env.API_PROXY_TARGET || 'http://localhost:3000',
        changeOrigin: true,
        secure: false,
      },
    },
  },
})
