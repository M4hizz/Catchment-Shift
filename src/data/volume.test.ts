import { describe, expect, it } from 'vitest';
import { cubicMetresToLitres, formatLitreCount, formatLitreCountRounded, formatLitres, formatLitresRounded, litresToCubicMetres } from './volume';

describe('water volume interface units', () => {
  it('converts between litres and the model cubic metres', () => {
    expect(cubicMetresToLitres(25)).toBe(25000);
    expect(litresToCubicMetres(25000)).toBe(25);
  });

  it('formats full and compact litre labels', () => {
    expect(formatLitres(144)).toBe('144,000 L');
    expect(formatLitres(40, true)).toBe('40k L');
    expect(`${formatLitreCount(12, true)} of ${formatLitres(40, true)} stored`).toBe('12k of 40k L stored');
    expect(`${formatLitreCountRounded(12.018, 1000)} of ${formatLitres(40)} stored`).toBe('12,000 of 40,000 L stored');
    expect(formatLitres(171.5)).toBe('171,500 L');
    expect(formatLitresRounded(27.982, 1000)).toBe('28,000 L');
  });
});