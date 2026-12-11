import { beforeEach, afterEach, describe, it, expect } from 'vitest';
import { setRuntimeTierCatalog } from '../members/tiers';
import { memberCombinedMpCheckout, memberTennisMpCheckout } from './portalCombinedCheckout';

const memberFixture = (socialPending=70000, tennisPending=12000, hasLedger=true) => ({
  id: 'fixture-mixed-member',
  memberId: 'fixture-mixed',
  name: 'Socio sintético',
  tier: 'socio_familiar',
  status: 'active',
  cuotaCategories: ['SOCIO FAMILIAR', 'ABONO TENIS'],
  outstandingBalance: socialPending + tennisPending,
  nextDueDate: '2026-12-10',
  duesOpenPeriods: [{dueOn:'2026-12-10',capital:82000,
    capitalOpen:socialPending+tennisPending,lateBase:socialPending}],
  ...(hasLedger ? {feeLedgerLines:[
    {id:'fixture-social',type:'Cuota (SOCIO FAMILIAR)',date:'2026-12-01',
      amount:70000,pending:socialPending,collected:70000-socialPending},
    {id:'fixture-tennis',type:'Cuota (ABONO TENIS)',date:'2026-12-01',
      amount:12000,pending:tennisPending,collected:12000-tennisPending},
  ]} : {}),
});

describe('Portal: pago independiente de tenis desde los meses liquidados', () => {
  const today = new Date('2026-12-14T12:00:00-03:00');

  it('el saldo social pagado no bloquea tenis ni agrega mora al abono', () => {
    const member = memberFixture(0, 12000);
    expect(memberTennisMpCheckout(member, today)).toEqual({
      amount: 12000,
      items: [{ scope: 'abono_tenis', dueOn: '2026-12-10', capital: 12000, surcharge: 0 }],
    });
  });

  it('cobra el remanente de tenis y no lo infla al abono completo', () => {
    const member = memberFixture(0, 3500);
    expect(memberTennisMpCheckout(member, today)).toMatchObject({ amount: 3500,
      items: [{ capital: 3500, surcharge: 0 }] });
  });

  it('prioriza un libro vigente vacío sobre el pendiente de un snapshot anterior', () => {
    const stale = memberFixture(0, 12000);
    const member = { ...stale, feeLedgerLines: [], meta: { feeLedgerLines: stale.feeLedgerLines } };
    expect(memberTennisMpCheckout(member, today)).toBeNull();
  });

  it('ignora reservas de cancha, meses futuros y abonos ya pagados', () => {
    const member = memberFixture(0, 0);
    member.feeLedgerLines.push(
      { type: 'Reserva de cancha tenis', date: '2026-12-01', pending: 5000 },
      { type: 'Cuota (ABONO TENIS)', date: '2027-01-01', pending: 12000 },
    );
    expect(memberTennisMpCheckout(member, today)).toBeNull();
  });

  it('no inventa un mes de tenis por la categoría o el próximo vencimiento', () => {
    expect(memberTennisMpCheckout({ ...memberFixture(0, 12000, false), nextDueDate: '2026-12-10' }, today)).toBeNull();
  });
});

beforeEach(() => setRuntimeTierCatalog([
  {id:'socio_familiar',name:'SOCIO FAMILIAR',monthlyDues:70000,sortOrder:1},
  {id:'abono_tenis',name:'ABONO TENIS',monthlyDues:12000,sortOrder:2},
]));
afterEach(() => setRuntimeTierCatalog(null));

describe('Portal: el socio paga todo con un QR único y dos conceptos', () => {
  it('cotiza $82.000 con $70.000 cuota y $12.000 tenis, sin recargo anticipado', () => {
    const result=memberCombinedMpCheckout(memberFixture(),new Date('2026-12-05T12:00:00-03:00'));
    expect(result).toMatchObject({
      amount:82000,creditApplied:0,social:70000,tennis:12000,
      periods:['2026-12-10'],
    });
    expect(result.quote.items).toEqual([
      {scope:'abono_tenis',dueOn:'2026-12-10',capital:12000,surcharge:0},
      {scope:'cuota_social',dueOn:'2026-12-10',capital:70000,surcharge:0},
    ]);
  });

  it('después del vencimiento aplica mora únicamente a cuota social', () => {
    const result=memberCombinedMpCheckout(memberFixture(),new Date('2026-12-14T12:00:00-03:00'));
    expect(result.amount).toBe(89000);
    expect(result.social).toBe(77000);
    expect(result.tennis).toBe(12000);
    expect(result.quote.items.find(r=>r.scope==='abono_tenis').surcharge).toBe(0);
    expect(result.quote.items.find(r=>r.scope==='cuota_social').surcharge).toBe(7000);
  });

  it('si sólo hay un concepto abierto, no intenta cobrarlo por el circuito conjunto', () => {
    expect(memberCombinedMpCheckout(memberFixture(70000,0),new Date('2026-12-05T12:00:00-03:00'))).toBeNull();
    expect(memberCombinedMpCheckout(memberFixture(0,12000),new Date('2026-12-05T12:00:00-03:00'))).toBeNull();
  });

  it('sin libro de conceptos no inventa deuda ni genera QR conjunto', () => {
    expect(memberCombinedMpCheckout(memberFixture(70000,12000,false),new Date('2026-12-05T12:00:00-03:00'))).toBeNull();
  });

  it('cuota parcial + tenis total da una sola operación de $42.000', () => {
    const result=memberCombinedMpCheckout(memberFixture(30000,12000),new Date('2026-12-05T12:00:00-03:00'));
    expect(result).toMatchObject({amount:42000,social:30000,tennis:12000});
  });
});
