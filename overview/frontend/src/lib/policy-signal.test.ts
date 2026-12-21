import { describe, expect, it } from 'vitest';
import type { PolicyCounts, PolicyEvent } from './backend';
import {
	directionTone,
	easingAndTightening,
	eventsOfKind,
	latestEventOf,
	pmiTone,
	stanceFromCounts,
	stanceLabels,
} from './policy-signal';

const counts = (overrides: Partial<PolicyCounts> = {}): PolicyCounts => ({
	reserve_cuts: 0, reserve_raises: 0, lpr_cuts: 0, lpr_raises: 0, ...overrides,
});

describe('policy signal helpers', () => {
	it('derives stance purely from the counts', () => {
		expect(stanceFromCounts(counts({ reserve_cuts: 1 }))).toBe('easing');
		expect(stanceFromCounts(counts({ lpr_cuts: 2, lpr_raises: 1 }))).toBe('easing');
		expect(stanceFromCounts(counts({ lpr_raises: 1, reserve_raises: 1 }))).toBe('tightening');
		expect(stanceFromCounts(counts({ reserve_cuts: 1, lpr_raises: 1 }))).toBe('neutral');
		expect(stanceFromCounts(counts())).toBe('neutral');
		expect(stanceFromCounts(null)).toBe('unknown');
	});

	it('has a label for every stance', () => {
		for (const stance of ['easing', 'tightening', 'neutral', 'unknown'] as const) {
			expect(stanceLabels[stance]).toBeTruthy();
		}
	});

	it('totals easing and tightening moves without double counting', () => {
		const total = easingAndTightening(counts({ reserve_cuts: 1, reserve_raises: 0, lpr_cuts: 2, lpr_raises: 1 }));
		expect(total).toEqual({ easing: 3, tightening: 1, total: 4 });
		expect(easingAndTightening(null)).toEqual({ easing: 0, tightening: 0, total: 0 });
	});

	it('filters events by kind and picks the latest one', () => {
		const events: PolicyEvent[] = [
			{ date: '2026-12-21', kind: 'lpr', direction: 'easing', title: '五年期以上 LPR 下调 5 个基点' },
			{ date: '2025-05-20', kind: 'lpr', direction: 'easing', title: '一年期 LPR 下调 10 个基点' },
			{ date: '2025-05-15', kind: 'rrr', direction: 'easing', title: '降准 0.5 个百分点' },
		];
		expect(eventsOfKind(events, 'lpr')).toHaveLength(2);
		expect(eventsOfKind(events, 'rrr')).toHaveLength(1);
		expect(latestEventOf(events, 'rrr')?.date).toBe('2025-05-15');
		expect(latestEventOf(events, 'unknown')).toBeNull();
		expect(eventsOfKind(null, 'lpr')).toEqual([]);
	});

	it('tones events by direction without inventing sentiment', () => {
		expect(directionTone('easing')).toBe('easing');
		expect(directionTone('tightening')).toBe('tightening');
		expect(directionTone('something-else')).toBe('neutral');
	});

	it('judges PMI against the 50 threshold', () => {
		expect(pmiTone(52.3)).toBe('above');
		expect(pmiTone(50)).toBe('above');
		expect(pmiTone(49.4)).toBe('below');
		expect(pmiTone(undefined)).toBe('unknown');
		expect(pmiTone(Number.NaN)).toBe('unknown');
	});
});
