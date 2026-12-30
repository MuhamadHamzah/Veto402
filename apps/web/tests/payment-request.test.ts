import { describe, expect, it } from 'vitest';
import { allowsPayment, raiseLimits, readPaymentRequest } from '@/lib/payment-request';

const limits = (perTxCap: string, dailyCap: string, spentInWindow = '0') => ({
  perTxCap,
  dailyCap,
  spentInWindow,
});

describe('A payment that an agent asks for', () => {
  it.each([
    ['a new allowance, for ten such payments', undefined, { perTxCap: '5', dailyCap: '50' }],
    ['the limit per payment', limits('4', '100'), { perTxCap: '5', dailyCap: '100' }],
    ['a used-up daily limit', limits('9', '100', '98'), { perTxCap: '9', dailyCap: '103' }],
    ['both limits', limits('2', '4', '4'), { perTxCap: '5', dailyCap: '9' }],
  ])('needs %s', (_, current, raised) => {
    expect(allowsPayment(current, '5')).toBe(false);
    expect(raiseLimits(current, '5')).toEqual(raised);
  });

  it('needs nothing when the limits allow it', () => {
    const current = limits('5', '100', '95');
    expect(allowsPayment(current, '5')).toBe(true);
    expect(raiseLimits(current, '5')).toEqual({ perTxCap: '5', dailyCap: '100' });
  });

  it('is read from a link only when it is complete', () => {
    const link = 'merchant=G1&asset=C1&amount=100&site=shop.example';
    const read = (query: string) => readPaymentRequest(new URLSearchParams(query));
    expect(read(link)).toEqual({ merchant: 'G1', asset: 'C1', amount: '100', site: 'shop.example' });
    const more = { item: 'Trading signals', path: '/signals', id: 'ab', purpose: 'Weather data' };
    expect(read(`${link}&${new URLSearchParams(more)}&unsure=1`)).toMatchObject({ ...more, unsure: true });
    expect(read(`${link}&unsure=yes`)!.unsure).toBeUndefined();
    expect(read(`${link}&item=${'x'.repeat(999)}`)!.item).toHaveLength(600);
    expect(read(link.replace('&asset=C1', ''))).toBeNull();
    expect(read(link.replace('100', '-1'))).toBeNull();
  });
});
