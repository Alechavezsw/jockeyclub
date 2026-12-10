import { afterEach, describe, expect, it, vi } from 'vitest';
import { invalidateMembersListCache, listMembers, recoverFamilyPrincipalMigration } from './repos/members.js';

const mock = vi.hoisted(() => ({ from:vi.fn(), rpc:vi.fn() }));
vi.mock('../lib/supabase', () => ({ isSupabaseConfigured:true, supabase:{from:mock.from,rpc:mock.rpc} }));
const id='11111111-1111-4111-8111-111111111111';
const oldRow={id,member_number:'99901',full_name:'Fixture',status:'active',tier:'socio_familiar',outstanding_balance:0};
const newRow={...oldRow,social_billing_excluded:true,outstanding_balance:70000};
function deferred() {
  let resolve;
  const promise = new Promise(r=>{resolve=r;});
  return {promise,resolve};
}
afterEach(()=>{invalidateMembersListCache();vi.resetAllMocks();});
describe('padrón: invalidación tras recuperar titular',()=>{
  it('descarta una consulta anterior y no pierde marca de exclusión ni saldo nuevo', async()=>{
    const prior=deferred();let calls=0;
    mock.from.mockImplementation(table=>{
      const req={
        select:(_cols,opts)=>{req.head=opts?.head;return req;},
        or:()=>req, order:()=>req,
        range:()=>table==='member_card_vault'?Promise.resolve({data:[],error:null}):
          (++calls===1?prior.promise:Promise.resolve({data:[newRow],count:1,error:null})),
        then:(resolve,reject)=>Promise.resolve({count:1,data:[],error:null}).then(resolve,reject),
      };
      return req;
    });
    mock.rpc.mockResolvedValue({data:{balance_after:70000,status:'active'},error:null});
    const batches=vi.fn();
    const oldRequest=listMembers({onBatch:batches});
    expect(calls).toBe(1);
    await recoverFamilyPrincipalMigration(id,{action:'recover',reason:'Prueba autorizada',evidence:'Acta sintética',expectedBalance:70000,expectedUpdatedAt:'2026-12-07T00:00:00Z',requestId:'fixture-172'});
    const fresh=await listMembers();
    expect(fresh[0]).toMatchObject({outstandingBalance:70000,socialBillingExcluded:true});
    prior.resolve({data:[oldRow],count:1,error:null});
    const oldResult=await oldRequest;
    expect(oldResult).toEqual(fresh);
    expect(batches.mock.calls.every(([rows])=>rows.every(row=>row.socialBillingExcluded===true))).toBe(true);
    expect(await listMembers()).toEqual(fresh);
    expect(calls).toBe(2);
  });
});
