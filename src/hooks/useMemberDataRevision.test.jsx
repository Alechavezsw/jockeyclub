// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { publishMemberDataChange } from '../data/memberDataEvents';
import { useMemberDataRevision } from './useMemberDataRevision';

beforeEach(() => vi.useFakeTimers());
afterEach(() => { cleanup(); vi.useRealTimers(); });

function Revision({ member, label }) {
  const revision = useMemberDataRevision(member);
  return <span data-testid={label}>{revision}</span>;
}

it('la cuenta abierta reacciona al plan remoto con el mismo saldo y la otra cuenta conserva su revisión', async () => {
  const holder = { id: 'live-holder', memberId: '12811', outstandingBalance: 574000 };
  render(<>
    <Revision member={holder} label="holder" />
    <Revision member={{ id: 'live-other', memberId: '11891' }} label="other" />
    <Revision label="all" />
  </>);
  const holderBefore = screen.getByTestId('holder').textContent;
  const otherBefore = screen.getByTestId('other').textContent;
  const allBefore = screen.getByTestId('all').textContent;
  await act(async () => {
    publishMemberDataChange('member_payment_plans', { new: { member_id: holder.id } });
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(screen.getByTestId('holder').textContent).not.toBe(holderBefore);
  expect(screen.getByTestId('other').textContent).toBe(otherBefore);
  expect(screen.getByTestId('all').textContent).not.toBe(allBefore);
});

it('un refresco global alcanza a una cuenta que se abrió después de avisos de otras fichas', async () => {
  render(<Revision member={{ id: 'later-id', memberId: '800' }} label="later" />);
  const before = screen.getByTestId('later').textContent;
  await act(async () => {
    publishMemberDataChange('refresh');
    await vi.advanceTimersByTimeAsync(150);
  });
  expect(screen.getByTestId('later').textContent).not.toBe(before);
});
