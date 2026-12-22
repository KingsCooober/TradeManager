import { Info } from 'lucide-react';
import './metric-hint.css';

/**
 * 指标解释提示：指标名旁的小 ⓘ，悬停或键盘聚焦时浮出「这个指标是什么、怎么读」。
 *
 * 只用 CSS 显示/隐藏（.metric-hint:hover / :focus-visible），没有额外状态；
 * 服务端静态渲染时说明文字也在 DOM 里，单测可以直接断言。
 */
export function MetricHint({ text, align = 'center' }: { text: string; align?: 'center' | 'start' | 'end' }) {
	return <span className={`metric-hint align-${align}`} tabIndex={0} aria-label={`指标说明：${text}`}>
		<Info size={12} aria-hidden="true" />
		<span className="metric-hint-bubble">{text}</span>
	</span>;
}
