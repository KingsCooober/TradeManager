// 全站轻提示：右键菜单的「加入关注 / 删除关注」和页面上的关注按钮共用同一条提示。
// 复用 stock-menu.css 里已定义好的 .stock-menu-notice 样式（贴底居中的胶囊）。
let noticeTimer = 0;

export function showNotice(text: string) {
	if (typeof document === 'undefined') return;
	let node = document.getElementById('stock-menu-notice');
	if (!node) {
		node = document.createElement('div');
		node.id = 'stock-menu-notice';
		node.className = 'stock-menu-notice';
		node.setAttribute('role', 'status');
		document.body.appendChild(node);
	}
	node.textContent = text;
	node.classList.add('is-open');
	window.clearTimeout(noticeTimer);
	noticeTimer = window.setTimeout(() => node?.classList.remove('is-open'), 2600);
}
