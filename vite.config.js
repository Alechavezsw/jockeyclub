import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { withFiestasShareHead } from './src/domain/fiestas/shareMeta.js'

// /powerpoint es una página estática (public/powerpoint/index.html), no una ruta de la app.
// En producción lo resuelve vercel.json; acá hace lo mismo en dev y en preview.
const powerpointRoute = () => {
  const rewrite = (req, _res, next) => {
    if (/^\/powerpoint\/?(\?.*)?$/.test(req.url || '')) req.url = '/powerpoint/index.html'
    next()
  }
  return {
    name: 'powerpoint-route',
    configureServer(server) { server.middlewares.use(rewrite) },
    configurePreviewServer(server) { server.middlewares.use(rewrite) },
  }
}

// /fiestas se comparte en redes: los lectores de enlaces no ejecutan JS, así que esa ruta sale de
// fiestas.html (index.html con su título, descripción e imagen). En el build se emite el archivo
// (vercel.json manda /fiestas ahí); en dev, el index.html que se sirve para /fiestas ya trae el <head>.
const fiestasSharePage = () => ({
  name: 'fiestas-share-page',
  enforce: 'post',
  transformIndexHtml(html, ctx) {
    if (/^\/fiestas\/?(\?.*)?$/.test(ctx.originalUrl || '')) return withFiestasShareHead(html)
    return html
  },
  generateBundle(_options, bundle) {
    const index = bundle['index.html']
    if (!index) return
    this.emitFile({ type: 'asset', fileName: 'fiestas.html', source: withFiestasShareHead(String(index.source)) })
  },
})

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), powerpointRoute(), fiestasSharePage()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: 'lucide', test: /[\\/]node_modules[\\/]lucide-react[\\/]/, priority: 20 },
            { name: 'supabase', test: /[\\/]node_modules[\\/]@supabase[\\/]/, priority: 20 },
            // Excel y los generadores de PDF se cargan al exportar (src/lib/office.js).
            {
              name: 'xlsx',
              test: /[\\/]node_modules[\\/]xlsx[\\/]/,
              priority: 30,
              includeDependenciesRecursively: false,
            },
            // Solo el motor de la interfaz se comparte con el ingreso público.
            // Lectores QR, códigos de barras y dependencias de exportación quedan en sus módulos.
            { name: 'vendor', test: /[\\/]node_modules[\\/](react|react-dom|react-router|react-router-dom|scheduler)[\\/]/, priority: 10 },
          ],
        },
      },
    },
  },
  test: {
    // Unitarios en paralelo; PostgreSQL embebido en serie (puertos + EBUSY al borrar data dir).
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: ['src/**/*.test.{js,jsx}'],
          exclude: ['src/**/*.pg.test.js', '**/node_modules/**'],
          setupFiles: ['src/test/setup.js'],
          hookTimeout: 60000,
          env: {
            VITE_SUPABASE_URL: '',
            VITE_SUPABASE_ANON_KEY: '',
          },
        },
      },
      {
        test: {
          name: 'pg',
          environment: 'node',
          include: ['src/**/*.pg.test.js'],
          setupFiles: ['src/test/setup.pg.js'],
          fileParallelism: false,
          hookTimeout: 180000,
          testTimeout: 180000,
          env: {
            VITE_SUPABASE_URL: '',
            VITE_SUPABASE_ANON_KEY: '',
          },
        },
      },
    ],
  },
})
