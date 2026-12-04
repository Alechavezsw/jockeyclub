import { isSupabaseConfigured, supabase } from '../../lib/supabase';

const LILA_FOLDER_URL = 'https://drive.google.com/drive/folders/1lWxCrO3dfbbi0zEIffJnL729iYhZ9KtZ';

export { LILA_FOLDER_URL };

function asTable(filas) {
  if (!Array.isArray(filas) || !filas.length) return { encabezado: [], filas: [] };
  if (Array.isArray(filas[0])) return { encabezado: [], filas };
  const encabezado = [...new Set(filas.flatMap((row) => Object.keys(row || {})))];
  return {
    encabezado,
    filas: filas.map((row) => encabezado.map((key) => String(row?.[key] ?? ''))),
  };
}

/** Lee la carpeta de LILA en el servidor. El navegador no llega a Drive. */
export async function searchLilaMember({ memberId, name }) {
  if (!isSupabaseConfigured || !supabase) {
    throw new Error('Hay que estar en el club para leer el archivo de LILA.');
  }
  const consulta = [memberId, name, 'saldo grupo familiar'].filter(Boolean).join(' ');
  const { data, error } = await supabase.functions.invoke('lila-archivo', {
    body: { consulta },
  });
  if (error) {
    let detail = 'No se pudo leer la carpeta de LILA.';
    try {
      const body = typeof error.context?.json === 'function' ? await error.context.json() : null;
      if (body?.error) detail = body.error;
    } catch {
      /* el mensaje genérico alcanza */
    }
    if (/failed to fetch|network/i.test(error.message || '')) {
      detail = 'No se pudo llegar al archivo de LILA. Reintentá en un momento.';
    }
    throw new Error(data?.error || detail);
  }
  if (data?.error) throw new Error(data.error);
  const table = asTable(data?.filas);
  return {
    archivo: data?.archivo || '',
    aviso: data?.aviso || '',
    total: Number(data?.total) || table.filas.length,
    carpeta: LILA_FOLDER_URL,
    ...table,
  };
}
