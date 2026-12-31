import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  plugins: [react()],
  server: { proxy: { '/api': 'http://127.0.0.1:8791' } },
  build: {
    sourcemap: false, chunkSizeWarningLimit: 600, target: 'es2022', cssCodeSplit: true,
    rolldownOptions: { output: { codeSplitting: { groups: [
      { name: 'vendor-react', test: /node_modules[\/](react|react-dom|scheduler)[\/]/, priority: 30 },
      { name: 'vendor-icons', test: /node_modules[\/]lucide-react[\/]/, priority: 20 },
    ] } } },
  },
});
