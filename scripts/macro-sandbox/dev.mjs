import { createServer } from 'vite';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configuracion } from './proveedor.mjs';
import { macroSandbox } from './middleware.mjs';

const raiz = realpathSync(fileURLToPath(new URL('../../', import.meta.url)));
const puerto = 4381;
const origen = 'http://127.0.0.1:' + puerto;

try {
  const correo = process.argv[2] && realpathSync(process.argv[2]);
  if (correo) {
    const ruta = relative(raiz, correo);
    if (!isAbsolute(ruta) && !ruta.startsWith('..' + sep)) {
      throw new Error('Guardá el correo fuera de la carpeta del proyecto y volvé a iniciar Connect.');
    }
  }
  const config = configuracion(process.env, correo);
  const dir = join(homedir(), '.connect-macro-sandbox', 'portal', config.comercio);
  const middleware = macroSandbox({ config, dir, origen });
  const vite = await createServer({
    root: raiz,
    mode: 'macro-sandbox',
    envDir: false,
    envPrefix: [],
    define: { 'import.meta.env.CONNECT_MACRO_TEST': 'true' },
    server: { host: '127.0.0.1', port: puerto, strictPort: true, cors: false, open: '/pruebas/macro' },
    plugins: [{
      name: 'connect-macro-sandbox',
      configureServer(server) { server.middlewares.use(middleware); },
    }],
  });
  await vite.listen();
  console.log('Prueba de Macro en Connect: ' + origen + '/pruebas/macro');
} catch (e) {
  console.error(e.code ? 'Revisá la ruta del correo y que esté libre el puerto 4381.' : e.message);
  process.exitCode = 1;
}
