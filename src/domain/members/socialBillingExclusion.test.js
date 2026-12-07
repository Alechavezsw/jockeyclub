import { describe, expect, it } from 'vitest';
import { isSocialBillingExcluded } from './socialBillingExclusion';
import { holderCountsFromMembers } from '../accounting/feePeriodLiquidation';

describe('reincorporación: mes calendario argentino',()=>{
  const m={memberId:'fixture-172',status:'active',tier:'socio_familiar',familyPrincipalNumber:'fixture-172',cuotaCategories:['SOCIO FAMILIAR','ABONO TENIS'],meta:{socialBillingExcluded:false,socialBillingResumeFrom:'2027-01'}};
  it('no considera enero por UTC mientras en Argentina todavía es diciembre',()=>{
    expect(isSocialBillingExcluded(m,new Date('2027-01-01T02:59:59Z'))).toBe(true);
    expect(isSocialBillingExcluded(m,new Date('2027-01-01T03:00:00Z'))).toBe(false);
    expect(isSocialBillingExcluded(m,new Date('invalid'))).toBe(true);
  });
  it('cuenta el titular retornado en la liquidación autorizada, incluso con Date',()=>{
    const december=holderCountsFromMembers([m],[],new Date('2026-12-31T12:00:00-03:00'));
    expect(december.get('socio familiar')??0).toBe(0);
    expect(december.get('abono tenis')).toBe(1);
    const january=holderCountsFromMembers([m],[],new Date('2027-01-01T12:00:00-03:00'));
    expect(january.get('socio familiar')).toBe(1);
    expect(january.get('abono tenis')).toBe(1);
  });
  it('mantiene la exclusión temporal aunque avance el calendario',()=>{
    const excluded={...m,meta:{socialBillingExcluded:true}};
    expect(isSocialBillingExcluded(excluded,new Date('2027-02-01T12:00:00-03:00'))).toBe(true);
    expect(isSocialBillingExcluded({...m,meta:{}},new Date('2027-02-01T12:00:00-03:00'))).toBe(false);
  });
});
