import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { MetricHint } from './MetricHint';

describe('MetricHint', () => {
	it('renders the hint text and keeps it reachable from the keyboard', () => {
		const markup = renderToStaticMarkup(<MetricHint text="市盈率（PE）＝ 总市值 ÷ 净利润" />);
		expect(markup).toContain('metric-hint');
		expect(markup).toContain('tabindex="0"');
		expect(markup).toContain('aria-label="指标说明：市盈率（PE）＝ 总市值 ÷ 净利润"');
		expect(markup).toContain('<span class="metric-hint-bubble">市盈率（PE）＝ 总市值 ÷ 净利润</span>');
	});

	it('can align the bubble to the start for leading table columns', () => {
		const markup = renderToStaticMarkup(<MetricHint text="说明" align="start" />);
		expect(markup).toContain('align-start');
	});
});
