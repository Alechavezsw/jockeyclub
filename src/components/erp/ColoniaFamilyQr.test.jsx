// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import ColoniaFamilyQr from './ColoniaFamilyQr';
import { repos } from '../../data/bootstrap';

vi.mock('../../data/bootstrap', () => ({repos:{
  coloniaFamilyCandidates:vi.fn(), coloniaPrepareFamilyQr:vi.fn(),
}}));
vi.mock('../MercadoPagoCheckout', () => ({default:({label}) => <button>{label}</button>}));
afterEach(cleanup);

it('Caja prepara el QR por la suma de los hermanos elegidos y el concepto seleccionado', async () => {
  repos.coloniaFamilyCandidates.mockResolvedValue([
    {id:'uno',name:'Alumna Uno',amount:390000},{id:'dos',name:'Alumno Dos',amount:50000},
  ]);
  repos.coloniaPrepareFamilyQr.mockResolvedValue({id:'familia',primaryId:'uno',amount:440000,scope:'todo'});
  render(<ColoniaFamilyQr enrollmentId="uno" scope="todo" />);
  fireEvent.click(screen.getByRole('button',{name:/Elegir hermanos/}));
  expect((await screen.findByLabelText(/Alumna Uno/)).checked).toBe(true);
  expect(screen.getByRole('button',{name:/Preparar cobro/}).disabled).toBe(true);
  fireEvent.click(screen.getByLabelText(/Alumno Dos/));
  fireEvent.click(screen.getByRole('button',{name:/Preparar cobro familiar.*440.000/}));
  await screen.findByRole('button',{name:/Generar QR familiar.*440.000/});
  expect(repos.coloniaPrepareFamilyQr).toHaveBeenCalledWith(['uno','dos'],'todo',440000);
});
