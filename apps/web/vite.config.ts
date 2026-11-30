import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

/**
 * Web estática: el resultado de `npm run build` (carpeta dist) se sube tal cual al servidor.
 * `base: './'` permite publicarla en cualquier carpeta (p. ej. public_html/estacion/).
 * No hay API propia: el navegador habla con DSTP2xWebPrtServer en el PC del operario.
 */
/** Misma política que public/.htaccess, para probar la versión compilada con `npm run preview`. */
const CSP =
  "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; " +
  "connect-src 'self' http://127.0.0.1:* http://localhost:* http://[::1]:*; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'";

export default defineConfig({
  base: './',
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    port: 5173,
    strictPort: true,
  },
  preview: { host: '127.0.0.1', port: 4173, strictPort: true, headers: { 'Content-Security-Policy': CSP } },
  build: {
    // exceljs (carga masiva) va en un archivo aparte que sólo se descarga al usarla.
    chunkSizeWarningLimit: 1200,
  },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
