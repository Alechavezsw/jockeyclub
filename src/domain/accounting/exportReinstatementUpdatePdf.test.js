
import { beforeEach, expect, it, vi } from 'vitest';
import { downloadReinstatementUpdatePdf } from './exportReinstatementUpdatePdf';
const saved=vi.hoisted(()=>[]);
vi.mock('../../lib/office.js',async importOriginal=>{
  const original=await importOriginal();
  return {...original,loadJsPdf:async()=>{
    const {jsPDF}=await original.loadJsPdf();
    return {jsPDF:class {
      constructor(options){
        const doc=new jsPDF(options);
        doc.save=name=>saved.push({name,bytes:new Uint8Array(doc.output('arraybuffer')),pages:doc.getNumberOfPages()});
        return doc;
      }
    }};
  }};
});
vi.mock('../reports/pdfBrand.js',async importOriginal=>({...await importOriginal(),loadClubLogoDataUrl:async()=>null}));
beforeEach(()=>{saved.length=0});
it('genera un PDF real de actualización con jsPDF y AutoTable, no un recibo de pago',async()=>{
  const row=(period,cap,surcharge)=>({period,dueOn:period+'-10',source:'manual',status:'full',
    originalCapital:0,originalSurcharge:0,originalTotal:0,capital:cap,surcharge,total:cap+surcharge,adjustment:cap+surcharge,reason:'Cuota agregada por Administración'});
  const rows=[row('2026-09',70000,0),row('2026-10',40000,4000)];
  const update={available:true,rows,capitalTotal:110000,surchargeTotal:4000,unallocatedBalance:0,creditsPreserved:0,
    adjustment:114000,balanceAfter:114000,reason:'Propuesta verificada'};
  const name=await downloadReinstatementUpdatePdf({member:{memberNumber:'90001',name:'Socio ficticio'},balance:0,update,asOf:new Date('2026-12-10T12:00:00Z')});
  expect(name).toBe('actualizacion-deuda-90001-2026-12-10.pdf');
  expect(saved).toHaveLength(1);
  expect(saved[0].name).toBe(name);
  expect(new TextDecoder().decode(saved[0].bytes.slice(0,5))).toBe('%PDF-');
  expect(saved[0].bytes.length).toBeGreaterThan(1000);
  expect(saved[0].pages).toBeGreaterThan(0);
  const text=new TextDecoder('windows-1252').decode(saved[0].bytes);
  expect(text).toContain('114.000');
  expect(text).toContain('70.000');
  expect(text).toContain('40.000');
  expect(text).toContain('no acredita pago');
});
