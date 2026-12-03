import { describe, expect, it } from 'vitest';
import { searchSession } from './sessionSearch';

const tabs = ['members', 'dues', 'accounting', 'operation', 'staff'];
const accountingTabs = ['expenses', 'fixed_expenses', 'member_discounts', 'suppliers', 'cash'];

describe('searchSession', () => {
  it('parte la frase y encuentra secciones y herramientas', () => {
    const titles = searchSession({ query: 'gastos socios', tabs, accountingTabs }).map((row) => row.title);
    expect(titles).toContain('Gastos');
    expect(titles).toContain('Socios');
    expect(titles).toContain('Descuentos extras');
  });

  it('no mezcla socios cuando la frase no es un nombre', () => {
    const rows = searchSession({
      query: 'gastos socios',
      tabs,
      accountingTabs,
      members: [{ memberId: '1', name: 'Manuel Alejandro Chavez' }],
    });
    expect(rows.some((row) => row.kind === 'member')).toBe(false);
  });

  it('encuentra a un socio por nombre parcial', () => {
    const rows = searchSession({
      query: 'manuel chavez',
      tabs,
      accountingTabs,
      members: [{ memberId: '9', name: 'Manuel Alejandro Chavez' }],
    });
    expect(rows[0]?.path).toBe('/panel/members/9');
  });

  it('encuentra el buscador de socios', () => {
    const rows = searchSession({ query: 'buscar socio', tabs, accountingTabs });
    expect(rows.some((row) => row.path === '/panel/members_search')).toBe(true);
  });

  it('encuentra bajas y licencias bajo Socios', () => {
    const rows = searchSession({ query: 'bajas licencias', tabs, accountingTabs });
    expect(rows.some((row) => row.path === '/panel/members_bajas')).toBe(true);
  });

  it('encuentra el escritorio Tenis bajo Socios', () => {
    const rows = searchSession({ query: 'tenis abono', tabs, accountingTabs });
    expect(rows.some((row) => row.path === '/panel/members_tenis')).toBe(true);
  });
});
