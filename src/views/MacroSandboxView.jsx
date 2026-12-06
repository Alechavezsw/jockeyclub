import { useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';

const api = '/api/pruebas/macro';
const moneda = new Intl.NumberFormat('es-AR', { style: 'currency', currency: 'ARS' });

async function consultarApi(ruta) {
  const response = await fetch(api + ruta, { cache: 'no-store', credentials: 'same-origin' });
  const datos = await response.json();
  if (!response.ok) throw new Error(datos.error || 'Connect no pudo completar la consulta.');
  return datos;
}

export default function MacroSandboxView() {
  const [params, setParams] = useSearchParams();
  const ref = params.get('orden');
  const [preparada, setPreparada] = useState(null);
  const [ocupado, setOcupado] = useState(false);
  const [resultado, setResultado] = useState(null);
  const [error, setError] = useState('');
  const enviada = useRef(null);
  const consultar = async () => {
    setOcupado(true);
    setError('');
    setResultado(null);
    try {
      if (ref) {
        setResultado(await consultarApi('/estado?orden=' + encodeURIComponent(ref)));
      } else {
        const orden = await consultarApi('/preparar');
        setPreparada(orden);
        setParams({ orden: orden.ref });
      }
    } catch (e) {
      setError(e.message);
    } finally {
      setOcupado(false);
    }
  };
  const puedeAbrir = ref && preparada?.ref === ref;
  return (
    <section className="fade-in pay-hist" style={{ maxWidth: 620, width: '100%', margin: '2rem auto', padding: '1rem' }}>
      <header className="pay-hist-head">
        <div>
          <p className="page-subtitle">Jockey Connect · Entorno de prueba</p>
          <h1 className="page-title">Probar Macro Click de Pago</h1>
          <p>Generá una orden ficticia por $100,01. Podés consultar su estado sin afectar Caja ni la cuenta de un socio.</p>
        </div>
      </header>
      <div className="pay-hist-kpi">
        {ref && <p>Referencia de la orden<br /><strong style={{ fontSize: '1rem', overflowWrap: 'anywhere' }}>{ref}</strong></p>}
        {puedeAbrir && (
          <form method="post" target="_blank" rel="noopener" action={api + '/abrir?orden=' + encodeURIComponent(ref)}
            onSubmit={event => {
              if (enviada.current === ref) return event.preventDefault();
              enviada.current = ref;
              // El navegador envía el formulario antes de quitarlo de la pantalla.
              setTimeout(() => setPreparada(null), 0);
            }}>
            <input type="hidden" name="token" value={preparada.token} />
            <button className="btn btn-primary" type="submit">Abrir Macro por {moneda.format(preparada.centavos / 100)}</button>
            <p>El formulario del banco se abre en otra pestaña.</p>
          </form>
        )}
        <button type="button" className="btn btn-secondary" disabled={ocupado} onClick={consultar}>
          {ocupado ? 'Consultando…' : ref ? 'Consultar estado en Macro' : 'Preparar orden de prueba'}
        </button>
        {error && <p role="alert">{error}</p>}
        {resultado && resultado.ref === ref && (
          <div role="status">
            <p>Estado informado por Macro: <b>{resultado.estado}</b> · {moneda.format(resultado.centavos / 100)}</p>
            <p>{resultado.confirmada ? 'Macro confirmó el cobro de prueba.' : 'Sin acreditación confirmada.'}</p>
          </div>
        )}
      </div>
      {ref && <button type="button" className="btn btn-ghost" disabled={ocupado} onClick={() => {
        setPreparada(null); setResultado(null); setError(''); setParams({});
      }}>Preparar otra prueba</button>}
      <Link className="btn btn-ghost" to="/cuenta">Volver a Estado Contable</Link>
    </section>
  );
}
