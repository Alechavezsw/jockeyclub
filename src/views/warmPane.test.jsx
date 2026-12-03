/**
 * @vitest-environment jsdom
 */
import { createElement } from 'react';
import { render } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WarmPane, samePaneNode } from './warmPane.jsx';

function Caja() {
  return null;
}
function Libros() {
  return null;
}

function paintCounter() {
  const paints = { n: 0 };
  function Screen({ mark = '' }) {
    paints.n += 1;
    return <p>{mark}</p>;
  }
  return { paints, Screen };
}

describe('samePaneNode', () => {
  it('trata igual un estilo nuevo con los mismos valores', () => {
    expect(samePaneNode({ padding: '1.25rem' }, { padding: '1.25rem' })).toBe(true);
  });

  it('un estilo distinto no es el mismo', () => {
    expect(samePaneNode({ padding: '1.25rem' }, { padding: '2rem' })).toBe(false);
    expect(samePaneNode({ padding: '1.25rem' }, { padding: '1.25rem', color: '#fff' })).toBe(false);
  });

  it('un padrón distinto es otro dato y el mismo no', () => {
    const padron = Array.from({ length: 50 }, (_, i) => ({ id: i }));
    expect(samePaneNode(padron, padron)).toBe(true);
    expect(samePaneNode(padron, padron.slice())).toBe(false);
    expect(samePaneNode(padron, padron.concat({ id: 50 }))).toBe(false);
  });

  it('una lista corta se compara por contenido', () => {
    expect(samePaneNode(['Tenis', 'Pileta'], ['Tenis', 'Pileta'])).toBe(true);
    expect(samePaneNode(['Tenis'], ['Pileta'])).toBe(false);
    expect(samePaneNode([], [])).toBe(true);
    expect(samePaneNode([1, 2, 3], [1, 2, 4])).toBe(false);
    expect(samePaneNode(['a'], ['a', 'b'])).toBe(false);
  });

  it('una lista de 40 nombres iguales no obliga a redibujar', () => {
    const names = Array.from({ length: 40 }, (_, i) => `socio ${i}`);
    expect(samePaneNode(names, [...names])).toBe(true);
  });

  it('una lista de 41 ya es otro dato aunque el contenido coincida', () => {
    const names = Array.from({ length: 41 }, (_, i) => `socio ${i}`);
    expect(samePaneNode(names, [...names])).toBe(false);
  });

  it('no confunde una lista con un valor suelto', () => {
    expect(samePaneNode(['caja'], 'caja')).toBe(false);
    expect(samePaneNode([], {})).toBe(false);
    expect(samePaneNode(null, [])).toBe(false);
  });

  it('listas cortas de objetos se comparan por dentro', () => {
    expect(samePaneNode(
      [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Luis' }],
      [{ id: 'a', name: 'Ana' }, { id: 'b', name: 'Luis' }],
    )).toBe(true);
    expect(samePaneNode(
      [{ id: 'a', name: 'Ana' }],
      [{ id: 'a', name: 'Ana María' }],
    )).toBe(false);
  });

  it('los primitivos iguales quedan iguales', () => {
    expect(samePaneNode('caja', 'caja')).toBe(true);
    expect(samePaneNode(0, 0)).toBe(true);
    expect(samePaneNode(false, false)).toBe(true);
    expect(samePaneNode('', '')).toBe(true);
    expect(samePaneNode(null, null)).toBe(true);
    expect(samePaneNode(undefined, undefined)).toBe(true);
    expect(samePaneNode(Number.NaN, Number.NaN)).toBe(true);
  });

  it('los primitivos distintos no pasan', () => {
    expect(samePaneNode('caja', 'libros')).toBe(false);
    expect(samePaneNode(0, false)).toBe(false);
    expect(samePaneNode(null, undefined)).toBe(false);
    expect(samePaneNode(1, 2)).toBe(false);
    expect(samePaneNode(true, false)).toBe(false);
  });

  it('dos funciones cuentan como el mismo dato', () => {
    expect(samePaneNode(() => 1, () => 2)).toBe(true);
    expect(samePaneNode(() => 1, null)).toBe(false);
    expect(samePaneNode(() => 1, 'ir')).toBe(false);
  });

  it('un objeto con una clave de más no es el mismo', () => {
    expect(samePaneNode({ seccion: 'caja' }, { seccion: 'caja', sub: 'cash' })).toBe(false);
    expect(samePaneNode({ seccion: 'caja' }, { titulo: 'caja' })).toBe(false);
  });

  it('doce claves iguales sí, trece ya no se recorren', () => {
    const doce = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
    const otras = Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`k${i}`, i]));
    expect(samePaneNode(doce, otras)).toBe(true);
    const trece = { ...doce, extra: 1 };
    expect(samePaneNode(trece, { ...trece })).toBe(false);
  });

  it('dos pantallas del mismo tipo con los mismos datos son la misma', () => {
    const prev = createElement(Caja, { title: 'Caja', total: 10, go() {} });
    const next = createElement(Caja, { title: 'Caja', total: 10, go() {} });
    expect(samePaneNode(prev, next)).toBe(true);
  });

  it('cambia si cambia el título, el tipo o la clave', () => {
    const base = createElement(Caja, { title: 'Caja', total: 10 });
    expect(samePaneNode(base, createElement(Caja, { title: 'Libros', total: 10 }))).toBe(false);
    expect(samePaneNode(base, createElement(Libros, { title: 'Caja', total: 10 }))).toBe(false);
    expect(samePaneNode(
      createElement(Caja, { key: 'caja', title: 'Caja' }),
      createElement(Caja, { key: 'libros', title: 'Caja' }),
    )).toBe(false);
  });

  it('un envoltorio con el mismo estilo y la misma pantalla no cambia', () => {
    const armar = (titulo) => createElement(
      'div',
      { className: 'glass-card', style: { padding: '1.25rem' } },
      createElement(Caja, { title: titulo, alerts: [] }),
    );
    expect(samePaneNode(armar('Avisos'), armar('Avisos'))).toBe(true);
    expect(samePaneNode(armar('Avisos'), armar('Otro'))).toBe(false);
  });

  it('varias hijas se comparan en orden', () => {
    const fila = (...marks) => createElement(
      'div',
      null,
      ...marks.map((mark) => createElement('span', { key: mark }, mark)),
    );
    expect(samePaneNode(fila('Día', 'Mes'), fila('Día', 'Mes'))).toBe(true);
    expect(samePaneNode(fila('Día', 'Mes'), fila('Mes', 'Día'))).toBe(false);
  });
});

describe('WarmPane', () => {
  it('no redibuja si solo cambia una función y sí redibuja si cambia el padrón', () => {
    const paints = { n: 0 };
    function Screen({ members }) {
      paints.n += 1;
      return <p>{members.length}</p>;
    }
    const members = [{ id: 1 }, { id: 2 }];
    const view = (list, on = true) => (
      <WarmPane on={on}>
        <Screen members={list} go={() => list.length} />
      </WarmPane>
    );

    const { rerender } = render(view(members));
    const first = paints.n;
    expect(first).toBeGreaterThan(0);

    rerender(view(members));
    expect(paints.n).toBe(first);

    const padron = Array.from({ length: 50 }, (_, i) => ({ id: i }));
    rerender(view(padron));
    expect(paints.n).toBe(first + 1);

    rerender(view(padron, false));
    expect(paints.n).toBe(first + 1);

    const otro = padron.concat({ id: 99 });
    rerender(view(otro, false));
    expect(paints.n).toBe(first + 1);

    rerender(view(otro, true));
    expect(paints.n).toBe(first + 2);
  });

  it('no monta la pantalla hasta que se abre', () => {
    const { paints, Screen } = paintCounter();
    const { container } = render(
      <WarmPane on={false}>
        <Screen mark="Socios" />
      </WarmPane>,
    );
    expect(paints.n).toBe(0);
    expect(container.textContent).toBe('');
  });

  it('al abrirla una vez, los clics siguientes no la vuelven a armar', () => {
    const { paints, Screen } = paintCounter();
    const view = (on) => (
      <WarmPane on={on}>
        <Screen mark="Inicio" ir={() => on} />
      </WarmPane>
    );
    const { rerender } = render(view(true));
    const first = paints.n;
    for (let i = 0; i < 12; i += 1) rerender(view(true));
    expect(paints.n).toBe(first);
  });

  it('un estilo nuevo con los mismos valores no redibuja', () => {
    const { paints, Screen } = paintCounter();
    const view = () => (
      <WarmPane on>
        <div style={{ padding: '1.25rem' }}>
          <Screen mark="Avisos" />
        </div>
      </WarmPane>
    );
    const { rerender } = render(view());
    const first = paints.n;
    rerender(view());
    rerender(view());
    expect(paints.n).toBe(first);
  });

  it('cambia el texto cuando cambia un dato visible', () => {
    const { paints, Screen } = paintCounter();
    const view = (mark) => (
      <WarmPane on>
        <Screen mark={mark} />
      </WarmPane>
    );
    const { rerender, container } = render(view('Caja'));
    const first = paints.n;
    rerender(view('Libros'));
    expect(paints.n).toBe(first + 1);
    expect(container.textContent).toContain('Libros');
  });

  it('un número o un sí/no distinto sí redibuja', () => {
    const { paints, Screen } = paintCounter();
    const view = (total, abierto) => (
      <WarmPane on>
        <Screen mark={`${total}-${abierto}`} total={total} abierto={abierto} />
      </WarmPane>
    );
    const { rerender } = render(view(3, false));
    const first = paints.n;
    rerender(view(3, false));
    expect(paints.n).toBe(first);
    rerender(view(4, false));
    expect(paints.n).toBe(first + 1);
    rerender(view(4, true));
    expect(paints.n).toBe(first + 2);
  });

  it('una lista vacía nueva no redibuja y una lista corta distinta sí', () => {
    const { paints, Screen } = paintCounter();
    const view = (nombres) => (
      <WarmPane on>
        <Screen mark={nombres.join(',')} nombres={nombres} />
      </WarmPane>
    );
    const { rerender } = render(view([]));
    const first = paints.n;
    rerender(view([]));
    expect(paints.n).toBe(first);
    rerender(view(['Tenis']));
    expect(paints.n).toBe(first + 1);
    rerender(view(['Tenis']));
    expect(paints.n).toBe(first + 1);
    rerender(view(['Pileta']));
    expect(paints.n).toBe(first + 2);
  });

  it('volver a la misma pantalla no la arma de nuevo', () => {
    const { paints, Screen } = paintCounter();
    const view = (on) => (
      <WarmPane on={on}>
        <Screen mark="Cuotas" total={8} />
      </WarmPane>
    );
    const { rerender, container } = render(view(true));
    const first = paints.n;
    rerender(view(false));
    expect(container.querySelector('[hidden]')).toBeTruthy();
    expect(paints.n).toBe(first);
    rerender(view(true));
    expect(paints.n).toBe(first);
    expect(container.textContent).toContain('Cuotas');
    expect(container.querySelector('[hidden]')).toBeNull();
  });

  it('si el dato cambió mientras estaba oculta, al volver sí se actualiza', () => {
    const { paints, Screen } = paintCounter();
    const view = (on, total) => (
      <WarmPane on={on}>
        <Screen mark={`total ${total}`} total={total} />
      </WarmPane>
    );
    const { rerender, container } = render(view(true, 2));
    const first = paints.n;
    rerender(view(false, 9));
    expect(container.textContent).toContain('total 2');
    expect(paints.n).toBe(first);
    rerender(view(true, 9));
    expect(paints.n).toBe(first + 1);
    expect(container.textContent).toContain('total 9');
  });

  it('cambiar de componente reemplaza la pantalla', () => {
    const caja = paintCounter();
    const libros = paintCounter();
    const view = (cual) => (
      <WarmPane on>
        {cual === 'caja'
          ? <caja.Screen mark="Caja" />
          : <libros.Screen mark="Libros" />}
      </WarmPane>
    );
    const { rerender, container } = render(view('caja'));
    rerender(view('libros'));
    expect(container.textContent).toContain('Libros');
    expect(caja.paints.n).toBeGreaterThan(0);
    expect(libros.paints.n).toBeGreaterThan(0);
    const librosPaint = libros.paints.n;
    rerender(view('libros'));
    expect(libros.paints.n).toBe(librosPaint);
  });

  it('varias vueltas entre dos secciones dejan quieta la que no cambió', () => {
    const { paints, Screen } = paintCounter();
    const view = (mark) => (
      <WarmPane on>
        <Screen mark={mark} seccion={mark} />
      </WarmPane>
    );
    const { rerender } = render(view('Socios'));
    const first = paints.n;
    const orden = ['Cuotas', 'Caja', 'Socios', 'Cuotas', 'Socios', 'Caja', 'Caja'];
    let expected = first;
    let last = 'Socios';
    for (const mark of orden) {
      rerender(view(mark));
      if (mark !== last) expected += 1;
      last = mark;
      expect(paints.n).toBe(expected);
    }
  });
});
