import { describe, expect, it } from 'vitest';
import { deskActionFromAsk, safeDeskAction } from './deskActions';

const garcia = { memberId: '100689', fullName: 'Cintia Paola García' };

describe('acciones del chat', () => {
  it('abre la ficha o el cobro solo si se lo piden', () => {
    expect(deskActionFromAsk('abrime la ficha de 100689', garcia)?.path).toBe('/panel/members/100689');
    expect(deskActionFromAsk('llevame a cobrar a García', garcia)?.path).toBe('/panel/members/100689?cobrar=1');
    expect(deskActionFromAsk('cómo se cobra una cuota', garcia)).toBeNull();
    expect(deskActionFromAsk('explicame la mora', garcia)).toBeNull();
  });

  it('lleva a la pantalla pedida y rechaza un destino raro', () => {
    expect(deskActionFromAsk('llevame a reservas')?.path).toBe('/panel/bookings');
    expect(deskActionFromAsk('andá a la pileta')?.path).toBe('/entrada-pileta');
    expect(safeDeskAction({ path: 'https://evil.example/panel/caja', tipo: 'ir_caja' })).toBeNull();
    expect(safeDeskAction({ path: '/panel/members/100689?cobrar=1&x=1' })).toBeNull();
    expect(safeDeskAction({
      tipo: 'abrir_ficha',
      path: '/panel/members/100689',
      etiqueta: 'Te abro la ficha.',
    })?.path).toBe('/panel/members/100689');
  });
});
