import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 20073,
  },
  build: {
    // 主 bundle 曾打到 1.18MB 单 chunk（gzip 后 364KB），境内小水管首屏明显吃亏。
    // 按库拆 chunk：图表/导图/字体这些重且低频的依赖单独走，
    // 让主 chunk 只装 React + 应用代码，浏览器还能按 chunk 缓存命中。
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('node_modules')) {
            if (id.includes('klinecharts')) return 'klinecharts';
            if (id.includes('html2canvas')) return 'html2canvas';
            if (id.includes('react-markdown') || id.includes('remark-') || id.includes('micromark') || id.includes('mdast-') || id.includes('hast-') || id.includes('unist-') || id.includes('vfile') || id.includes('markdown')) return 'markdown';
            if (id.includes('lucide-react')) return 'lucide';
            return 'vendor';
          }
        },
      },
    },
  },
});
