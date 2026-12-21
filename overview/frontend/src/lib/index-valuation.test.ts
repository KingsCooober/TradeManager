import { describe, expect, it } from 'vitest';
import {
	bookBandPosition,
	latestValue,
	percentileBands,
	quantile,
	rankInSample,
	spreadPercentileLabel,
	valuationLevel,
} from './index-valuation';

describe('index valuation helpers', () => {
	it('classifies PE percentile into low / mid / high', () => {
		expect(valuationLevel(0)).toBe('low');
		expect(valuationLevel(30)).toBe('low');
		expect(valuationLevel(30.1)).toBe('mid');
		expect(valuationLevel(69.9)).toBe('mid');
		expect(valuationLevel(70)).toBe('high');
		expect(valuationLevel(undefined)).toBe('unknown');
		expect(valuationLevel(Number.NaN)).toBe('unknown');
	});

	it('labels spread percentile without turning it into trading advice', () => {
		expect(spreadPercentileLabel(80)).toBe('股债差处历史高位区');
		expect(spreadPercentileLabel(50)).toBe('股债差居中');
		expect(spreadPercentileLabel(10)).toBe('股债差处历史低位区');
		expect(spreadPercentileLabel(undefined)).toBe('历史分位不可用');
	});

	it('computes quantiles with linear interpolation', () => {
		const sorted = [1, 2, 3, 4, 5];
		expect(quantile(sorted, 0)).toBe(1);
		expect(quantile(sorted, 1)).toBe(5);
		expect(quantile(sorted, 0.5)).toBe(3);
		expect(quantile(sorted, 0.25)).toBe(2);
		expect(quantile([], 0.5)).toBeNull();
	});

	it('builds percentile bands only with enough samples', () => {
		expect(percentileBands([1, 2, 3])).toBeNull();
		const values = Array.from({ length: 20 }, (_, index) => index + 1);
		const bands = percentileBands(values)!;
		expect(bands.p20).toBeCloseTo(4.8, 5);
		expect(bands.p50).toBeCloseTo(10.5, 5);
		expect(bands.p80).toBeCloseTo(16.2, 5);
		// 非有限值不能污染分位带
		expect(percentileBands([...values, Number.NaN, Infinity])!.p50).toBeCloseTo(10.5, 5);
	});

	it('reads the latest usable value and ignores trailing gaps', () => {
		expect(latestValue([1, 2, undefined])).toBe(2);
		expect(latestValue([1, 2, null, 3])).toBe(3);
		expect(latestValue([undefined, null])).toBeNull();
	});

	it('ranks the current value inside its own sample', () => {
		const sample = Array.from({ length: 20 }, (_, index) => index);
		expect(rankInSample(sample, 19)).toBe(100);
		expect(rankInSample(sample, -1)).toBe(0);
		expect(rankInSample([1, 2, 3], 2)).toBeNull();
	});

	it('places PE against the book band without inventing a band', () => {
		expect(bookBandPosition(8.4, 8.3, 8.5)).toBe('inside');
		expect(bookBandPosition(8.2, 8.3, 8.5)).toBe('below');
		expect(bookBandPosition(9, 8.3, 8.5)).toBe('above');
		expect(bookBandPosition(11.8, undefined, undefined)).toBe('unknown');
		expect(bookBandPosition(undefined, 8.3, 8.5)).toBe('unknown');
	});
});
