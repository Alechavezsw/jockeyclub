import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import MemberLookupPanel from './MemberLookupPanel';
import { combineMemberLookup, directoryQueryReady } from './memberLookup';

const ana = { memberId: '111741', name: 'Ana Laura Frau', documentNumber: '30111222', status: 'active', phone: '2644556677' };
const luis = { memberId: '900202', name: 'Luis Gómez', documentNumber: '28999888', status: 'active' };

describe('memberLookup', () => {
  it('exige 2 letras o 3 dígitos y no lista el padrón vacío', () => {
    expect(directoryQueryReady('')).toBe(false);
    expect(directoryQueryReady('a')).toBe(false);
    expect(directoryQueryReady('1')).toBe(false);
    expect(directoryQueryReady('12')).toBe(true);
    expect(directoryQueryReady('an')).toBe(true);
    expect(directoryQueryReady('123')).toBe(true);
    expect(combineMemberLookup([ana, luis], [], '')).toEqual([]);
    expect(combineMemberLookup([ana, luis], [], 'a')).toEqual([]);
  });

  it('usa las mismas coincidencias del padrón y prioriza número o DNI exacto', () => {
    expect(combineMemberLookup([ana, luis], [], 'frau').map((row) => row.memberId)).toEqual(['111741']);
    expect(combineMemberLookup([ana, luis], [], '30111222').map((row) => row.memberId)).toEqual(['111741']);
    expect(combineMemberLookup([ana, luis], [], '264455').map((row) => row.memberId)).toEqual(['111741']);
    const ranked = combineMemberLookup(
      [luis, ana],
      [],
      '111741',
    );
    expect(ranked[0].memberId).toBe('111741');
  });

  it('suma al socio que todavía no está en memoria', () => {
    const remote = { memberId: '125000', name: 'Marta Ruiz', documentNumber: '27111000', status: 'active' };
    expect(combineMemberLookup([ana], [remote], 'marta').map((row) => row.memberId)).toEqual(['125000']);
  });

  it('la pantalla vacía no imprime el padrón', () => {
    const html = renderToStaticMarkup(createElement(MemberLookupPanel, {
      members: [ana, luis],
      onOpenProfile: () => {},
    }));
    expect(html).toContain('Buscar socio');
    expect(html).toContain('2 letras o 2 dígitos');
    expect(html).not.toContain('Ana Laura');
    expect(html).not.toContain('Luis');
    expect(html).not.toContain('900202');
  });
});

it('encuentra el apellido después de más de 24 homónimos, en cualquier orden', () => {
  const rows = Array.from({ length: 100 }, (_, i) => ({ memberId: String(i + 1000), name: 'María Alonso ' + i, status: 'active' }));
  const last = { memberId: '2099', name: 'Zulueta María', status: 'active' };
  expect(combineMemberLookup([...rows, last], [], 'maria zulu')).toEqual([last]);
});

it('encuentra el teléfono alternativo sin unir los dígitos de dos líneas', () => {
  const row = { ...ana, phone: '2644001111', phoneAlt: '2995552222' };
  expect(combineMemberLookup([row], [], '299555')).toEqual([row]);
  expect(combineMemberLookup([row], [], '2644001111299')).toEqual([]);
});
