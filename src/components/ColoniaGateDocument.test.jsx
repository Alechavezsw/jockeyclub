// @vitest-environment jsdom
import { afterEach,expect,it,vi } from 'vitest';
import { cleanup,fireEvent,render,screen } from '@testing-library/react';
import ColoniaGateDocument from './ColoniaGateDocument';
import { coloniaGateDocument } from '../data/repos/colonia';

vi.mock('../data/repos/colonia',()=>({coloniaGateDocument:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('consultar identifica al alumno y sólo el segundo botón confirma el presente del día',async()=>{
  const pupil={student:'Alumna de prueba',enrollment_id:'inscripcion',marked:false,day:'2026-12-07'};
  coloniaGateDocument.mockResolvedValueOnce(pupil).mockResolvedValueOnce({...pupil,marked:true,status:'presente'});
  render(<ColoniaGateDocument operatorName="Portería"/>);
  fireEvent.click(screen.getByText(/Asistencia de Colonia por DNI/));
  fireEvent.change(screen.getByLabelText(/DNI del alumno/),{target:{value:'99.009.941'}});
  fireEvent.click(screen.getByRole('button',{name:'Buscar inscripción'}));
  expect(await screen.findByText('Alumna de prueba')).toBeTruthy();
  expect(coloniaGateDocument).toHaveBeenCalledWith('99009941',null,'Portería');
  fireEvent.click(screen.getByRole('button',{name:/Marcar presente/}));
  expect(await screen.findByText(/Alumna de prueba · Presente registrado/)).toBeTruthy();
  expect(coloniaGateDocument).toHaveBeenLastCalledWith('99009941',pupil,'Portería');
  expect(screen.queryByRole('button',{name:/Marcar presente/})).toBeNull();
});
it('muestra una identidad ambigua y permite reintentar después de un error de conexión',async()=>{
  coloniaGateDocument.mockRejectedValueOnce(new Error('Conexión interrumpida')).mockResolvedValueOnce({reason:'identity_review'});
  render(<ColoniaGateDocument/>);
  fireEvent.click(screen.getByText(/Asistencia de Colonia por DNI/));
  fireEvent.change(screen.getByLabelText(/DNI del alumno/),{target:{value:'99009941'}});
  fireEvent.click(screen.getByRole('button',{name:'Buscar inscripción'}));
  expect((await screen.findByRole('alert')).textContent).toContain('Conexión interrumpida');
  fireEvent.click(screen.getByRole('button',{name:'Buscar inscripción'}));
  expect(await screen.findByText(/identidad requieren revisión/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:/Marcar presente/})).toBeNull();
});
