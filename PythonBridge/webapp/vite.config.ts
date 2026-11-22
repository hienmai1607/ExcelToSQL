import {defineConfig} from 'vite';
// cssCodeSplit=false keeps one stylesheet in today's cascade order while JavaScript is split per page.
export default defineConfig({
  base: '/workbench/',
  server: {proxy: {'/api': 'http://127.0.0.1:8000'}},
  build: {outDir: 'dist', cssCodeSplit: false}
});
