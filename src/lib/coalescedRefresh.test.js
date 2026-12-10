import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCoalescedRefresh } from './coalescedRefresh';

describe('createCoalescedRefresh', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('muchos avisos seguidos hacen una sola lectura', async () => {
    const run = vi.fn(async () => {});
    const request = createCoalescedRefresh(run, { waitMs: 1000 });
    for (let i = 0; i < 400; i += 1) request();
    await vi.advanceTimersByTimeAsync(999);
    expect(run).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('un aviso durante la lectura dispara una sola relectura al terminar', async () => {
    let finish;
    const run = vi.fn(() => new Promise((resolve) => { finish = resolve; }));
    const request = createCoalescedRefresh(run, { waitMs: 100 });
    request();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(1);
    request();
    request();
    finish();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).toHaveBeenCalledTimes(2);
    finish();
    await vi.advanceTimersByTimeAsync(1000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('si la lectura falla, la siguiente sigue funcionando', async () => {
    const run = vi.fn().mockRejectedValueOnce(new Error('red')).mockResolvedValue(undefined);
    const request = createCoalescedRefresh(run, { waitMs: 10 });
    request();
    await vi.advanceTimersByTimeAsync(10);
    request();
    await vi.advanceTimersByTimeAsync(10);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('después de stop no lee más', async () => {
    const run = vi.fn(async () => {});
    const request = createCoalescedRefresh(run, { waitMs: 10 });
    request();
    request.stop();
    request();
    await vi.advanceTimersByTimeAsync(100);
    expect(run).not.toHaveBeenCalled();
  });
});
