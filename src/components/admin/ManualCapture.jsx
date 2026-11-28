/** Captura real de la pantalla de cada oficio. */

export default function ManualCapture({ caso }) {
  if (!caso?.id) return null;
  return (
    <figure className="jev-manual-shot">
      <div className="jev-manual-shot-mat">
        <img
          src={`/manual/casos/${caso.id}.png`}
          alt={`Pantalla de ${caso.pantalla || 'la app'}`}
        />
      </div>
      <figcaption>Captura de la app · {caso.pantalla}</figcaption>
    </figure>
  );
}
