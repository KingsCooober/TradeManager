import { describe, expect, it } from 'vitest';
import {
	buffettBand,
	buffettBandLabels,
	formatAmount,
	formatMonthLabel,
	formatRate,
	formatSignedPercent,
	latestItem,
	latestValue,
	lastIndexWhere,
	previousValue,
} from './liquidity';

describe('liquidity helpers', () => {
	it('classifies Buffett index against the book thresholds', () => {
		expect(buffettBand(90)).toBe('low');
		expect(buffettBand(120)).toBe('low'); // 书里是「超过 120%」才小心
		expect(buffettBand(120.1)).toBe('caution');
		expect(buffettBand(130)).toBe('caution');
		expect(buffettBand(131)).toBe('very-caution');
		expect(buffettBand(150)).toBe('very-caution');
		expect(buffettBand(151)).toBe('extreme');
		expect(buffettBand(undefined)).toBe('unknown');
		expect(buffettBand(Number.NaN)).toBe('unknown');
	});

	it('labels every band without claiming a prediction', () => {
		for (const band of ['low', 'caution', 'very-caution', 'extreme', 'unknown'] as const) {
			expect(buffettBandLabels[band]).toBeTruthy();
		}
		expect(buffettBandLabels.caution).toContain('120%');
		expect(buffettBandLabels.extreme).toContain('150%');
	});

	it('finds the latest usable value even when trailing points are missing', () => {
		const rows: Array<{ month: string; value?: number }> = [
			{ month: '2026-09', value: 5.2 },
			{ month: '2026-10', value: 4.8 },
			{ month: '2026-11' },
			{ month: '2026-12' },
		];
		expect(latestValue(rows, (row) => row.value)).toBe(4.8);
		expect(lastIndexWhere(rows, (row) => typeof row.value === 'number')).toBe(1);
		expect(latestItem(rows, (row) => typeof row.value === 'number')?.month).toBe('2026-10');
		expect(latestValue([], () => 1)).toBeNull();
	});

	it('returns the previous usable value for month-over-month comparison', () => {
		const rows: Array<{ month: string; value?: number }> = [
			{ month: '2026-08', value: 6.0 },
			{ month: '2026-09' },
			{ month: '2026-10', value: 7.1 },
			{ month: '2026-11' },
		];
		expect(previousValue(rows, (row) => row.value)).toBe(6.0);
		expect(previousValue(rows.slice(0, 1), (row) => row.value)).toBeNull();
	});

	it('formats rates, percentages and amounts honestly', () => {
		expect(formatRate(3)).toBe('3.00%');
		expect(formatRate(1.5054)).toBe('1.51%');
		expect(formatRate(undefined)).toBe('--');
		expect(formatSignedPercent(7.1)).toBe('+7.1%');
		expect(formatSignedPercent(-0.4)).toBe('-0.4%');
		expect(formatSignedPercent(0)).toBe('0.0%');
		expect(formatAmount(3610439.85)).toBe('361.04 万亿');
		expect(formatAmount(-5846)).toBe('-5,846 亿');
		expect(formatAmount(undefined)).toBe('--');
		expect(formatMonthLabel('2026-11')).toBe('26/11');
		expect(formatMonthLabel('nope')).toBe('nope');
	});
});
