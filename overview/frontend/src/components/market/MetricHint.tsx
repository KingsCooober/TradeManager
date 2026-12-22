import { Info } from 'lucide-react';
import './metric-hint.css';

/**
 * 指标解释提示：指标名旁的小 ⓘ，悬停或键盘聚焦时浮出「这个指标是什么、数值升/降各代表什么」。
 *
 * 浮层统一贴底居中显示（见 metric-hint.css 的说明）：文案较长，且提示分布在
 * overflow:hidden 的面板和横向滚动的表格里，绝对定位会被容器裁掉。
 * 只用 CSS 显示/隐藏，没有额外状态；服务端静态渲染时说明文字也在 DOM 里，单测可直接断言。
 */
export function MetricHint({ text }: { text: string }) {
	return <span className="metric-hint" tabIndex={0} aria-label={`指标说明：${text}`}>
		<Info size={12} aria-hidden="true" />
		<span className="metric-hint-bubble">{text}</span>
	</span>;
}
