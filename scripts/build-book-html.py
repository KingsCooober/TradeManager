#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把《李大霄投资战略（第三版）》的 OCR 结果生成 HTML 阅读内容。

输入：
  .ocrtmp/paddle/pNNN.json   PaddleOCR 逐页结果（259 页，texts[].text / box / mean）
  .ocrtmp/pages/pNNN.png     逐页页面图（1310px 宽）
  public/book/toc.json       PDF 书签目录（116 条，page 为 PDF 页序）
输出：
  public/book/content.html   正文片段：259 个 <section class="bp" data-page="N">
  public/book/pages/*.jpg    需要保留版式的页面（封面、目录、篇章页、图表、表格）

页码口径：data-page 与 PDF 页序完全一致（1..259），与 toc.json / book.js 相同，
因此 HTML 版与 PDF 版可以共用同一份阅读进度（DataStore 'book_progress'）。

用法：python scripts/build-book-html.py
"""
import json
import os
import re
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..'))
OCR_DIR = os.path.join(ROOT, '.ocrtmp', 'paddle')
IMG_DIR = os.path.join(ROOT, '.ocrtmp', 'pages')
BOOK_DIR = os.path.join(ROOT, 'public', 'book')
OUT_HTML = os.path.join(BOOK_DIR, 'content.html')
OUT_IMG_DIR = os.path.join(BOOK_DIR, 'pages')
TOC_PATH = os.path.join(BOOK_DIR, 'toc.json')

TOTAL_PAGES = 259

# 偶数页页眉（原书偶数页页眉是书名，奇数页页眉是「第 X 部分」标题）
BOOK_TITLE_MAIN = '李大霄投资战略'
BOOK_TITLE_ED = '（第三版）'

# 整页按图片保留的页：封面/扉页/版权、书内目录（18-22）、篇章隔页、图表页、封底
IMAGE_PAGES = {1, 2, 3, 18, 19, 20, 21, 22, 23, 55, 71, 93, 115, 128, 258, 259}
# 纯空白页（扫描为白页）
BLANK_PAGES = {24, 54, 56, 72, 92, 94, 114, 116}
# 图文混排页：只裁出图表/表格区域，正文仍用文字
CROP_PAGES = {
    33: {'y0': 1120, 'y1': 1450, 'cls': 'bp-table', 'alt': '投机与投资：财富转移路径表'},
    123: {'y0': 288, 'y1': 1096, 'cls': 'bp-chart', 'alt': '图5-1 受限制股份流通时间表'},
}

# OCR 常见「入」被识别成「人」的固定搭配（只做高置信替换，避免误改「引人/人选/人学」等正常词）
FIXES = [
    ('进人', '进入'), ('人市', '入市'), ('流人', '流入'), ('投人', '投入'),
    ('步人', '步入'), ('深人', '深入'), ('陷人', '陷入'), ('纳人', '纳入'),
    ('列人', '列入'), ('融人', '融入'), ('介人', '介入'), ('计人', '计入'),
    ('收人', '收入'), ('人主', '入主'), ('人场', '入场'), ('人门', '入门'),
    ('买人', '买入'), ('金人', '金入'), ('注人', '注入'), ('涌人', '涌入'),
    ('输人', '输入'), ('人股', '入股'), ('人印', '入印'), ('人泡', '入泡'),
    ('人资', '入资'), ('风毛麟角', '凤毛麟角'), ('趁势', '趋势'), ('作空', '做空'),
]

CJK = r'\u4e00-\u9fff'


def fix_text(s):
    s = (s or '').strip()
    for a, b in FIXES:
        if a in s:
            s = s.replace(a, b)
    # 中文与英文/数字之间补空格更易读（保留原有空格）
    s = re.sub(r'([%s])([A-Za-z0-9])' % CJK, r'\1 \2', s)
    s = re.sub(r'([A-Za-z0-9%%])([%s])' % CJK, r'\1 \2', s)
    s = re.sub(r'\s{2,}', ' ', s)
    return s.strip()


def esc(s):
    return (s.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
             .replace('"', '&quot;'))


def load_toc():
    with open(TOC_PATH, encoding='utf-8') as f:
        data = json.load(f)
    by_page = {}
    for item in data.get('toc', []):
        by_page.setdefault(int(item['page']), []).append(item)
    return data, by_page


def load_page(n):
    p = os.path.join(OCR_DIR, 'p%03d.json' % n)
    with open(p, encoding='utf-8') as f:
        return json.load(f)


def line_box(t):
    b = t['box']
    xs = [q[0] for q in b]
    ys = [q[1] for q in b]
    return min(xs), min(ys), max(xs), max(ys)


def prepare_page(n):
    """把 OCR 行整理成带几何信息的列表，并拆出页眉/页脚。"""
    data = load_page(n)
    rows = []
    for t in data.get('texts', []):
        x0, y0, x1, y1 = line_box(t)
        text = (t.get('text') or '').strip()
        if not text:
            continue
        rows.append({'text': text, 'x0': x0, 'y0': y0, 'x1': x1, 'y1': y1,
                     'h': y1 - y0, 'w': x1 - x0, 'conf': t.get('mean', 0)})
    rows.sort(key=lambda r: (r['y0'], r['x0']))
    header, footer, body = [], None, []
    for r in rows:
        s = r['text'].strip()
        if r['y0'] < 258 and r['y1'] < 290 and n >= 25:
            header.append(r)
        elif r['y0'] > 1806 and re.fullmatch(r'\d{2,4}', s):
            footer = s
        else:
            body.append(r)
    return header, footer, body


def norm_title(s):
    return re.sub(r'[\s“”"\'‘’（）()\-—－一/·:：、，。？?！!]', '', s or '')


def find_chapter(n, toc_by_page, body):
    """该页是否为某章（level 2）起始页；返回 TOC 标题或 None。"""
    entries = [e for e in toc_by_page.get(n, []) if e.get('level') == 2]
    if not entries:
        return None
    # 该页顶部必须有大字号行，才认为是章起始页
    if not any(r['y0'] < 430 and r['h'] >= 40 for r in body):
        return None
    for e in entries:
        t = norm_title(e['title'])
        for r in body:
            if r['y0'] < 430 and r['h'] >= 40:
                rt = norm_title(r['text'])
                if t and (t[:6] in rt or rt[:6] in t):
                    return e['title']
    # 匹配不上时退回第一条（标题被 OCR 截断的情况，如引号丢失）
    return entries[0]['title']


def part_title(n, toc_by_page):
    """当前页所属「第 X 部分」标题（用于页眉）。"""
    title = None
    for item in toc_by_page.get('_all', []):
        if item.get('level') == 1 and int(item['page']) <= n:
            title = item['title']
    return title


def split_chapter_title(title):
    """把目录里的长标题拆成「主标题 + 副标题」两行（原书就是两行）。

    「讲与听——3000点需要坚持」→ ('讲与听', '——3000点需要坚持', 'dash')
        原书这里是「大标题 + 小一号的副标题」（宋体，约正文 1.4 倍）。
    「新股破发预示市场转弱  宜从进攻变为防御」→ ('新股破发预示市场转弱', '宜从进攻变为防御', 'cont')
        原书这里只是标题折行，两行同字号同字体（黑体，约正文 1.8 倍）。
    单个破折号（如「2007—2023年股市观点摘录」）是年份区间，不拆。
    """
    t = (title or '').strip()
    for sep, kind in (('——', 'dash'), ('  ', 'cont')):
        if sep in t:
            a, b = t.split(sep, 1)
            a, b = a.strip(), b.strip()
            if a and b and len(a) <= 30 and len(b) <= 30:
                lead = (sep + b) if kind == 'dash' else b
                return a, lead, kind
    return t, '', ''


def emit_paragraphs(body, page, chapter_title=None, part=None):
    """把正文行合并成段落 / 小标题 / 章节标题，返回 HTML 片段列表。"""
    if not body:
        return []
    left = min(r['x0'] for r in body)
    right = max(r['x1'] for r in body)
    width = max(1, right - left)
    page_center = 660.0
    out = []
    buf = []
    heading_done = False
    lead_pending = ''   # 目录标题拆出的副标题（OCR 那一行要跳过，否则会重复/变正文）
    title_norm = ''     # 已输出章标题的归一化文本（原书标题换行时吃掉 OCR 的续行）

    def flush():
        if buf:
            text = ''.join(x['text'] for x in buf)
            out.append('<p>%s</p>' % esc(fix_text(text)))
            buf.clear()

    i = 0
    while i < len(body):
        r = body[i]
        s = r['text'].strip()
        cx = (r['x0'] + r['x1']) / 2.0
        centered = abs(cx - page_center) <= 90 and r['w'] <= 760

        # 章标题：用 TOC 标题（OCR 常丢引号/破折号）
        if chapter_title and not heading_done and r['y0'] < 430 and r['h'] >= 40:
            flush()
            main_title, lead_title, kind = split_chapter_title(chapter_title)
            h2_cls = 'bp-chapter'
            if kind == 'dash':
                h2_cls += ' has-sub'
            elif kind == 'cont':
                h2_cls += ' has-cont'
            out.append('<h2 class="%s">%s</h2>' % (h2_cls, esc(main_title)))
            if lead_title:
                lead_cls = 'bp-lead' if kind == 'dash' else 'bp-lead bp-lead-cont'
                out.append('<h3 class="%s">%s</h3>' % (lead_cls, esc(lead_title)))
                lead_pending = norm_title(lead_title)
            title_norm = norm_title(chapter_title)
            heading_done = True
            i += 1
            continue

        # 原书章标题常折成两行（如「2440点有望成中国股市 / 第五个历史大底」）：
        # 目录里的标题是完整一行，OCR 的第二行要吃掉，不能再当正文
        if (title_norm and r['y0'] < 600 and r['h'] >= 36 and r['w'] < 900
                and len(s) <= 30):
            rt = norm_title(s)
            if rt and (rt in title_norm or title_norm in rt):
                i += 1
                continue

        # 副标题已在 <h3 class="bp-lead"> 里输出：吃掉 OCR 对应的那一行
        if lead_pending and r['y0'] < 600 and r['h'] >= 28:
            rt = norm_title(s)
            if rt and (rt in lead_pending or lead_pending in rt
                       or rt[:4] == lead_pending[:4]):
                lead_pending = ''
                i += 1
                continue

        # 非 TOC 章起始页的大字号标题（自序/导读/序/推荐语/后记等）
        if (not chapter_title and not heading_done and r['h'] >= 55
                and r['y0'] < 760 and len(s) <= 24):
            flush()
            out.append('<h2 class="bp-chapter">%s</h2>' % esc(fix_text(s)))
            heading_done = True
            i += 1
            continue

        # 章标题后的副标题（如「讲与听 / ——3000点需要坚持」）：靠上、短行、大字号
        # 目录标题里已拆出副标题时不再重复输出（out[-1] 是 bp-lead）
        if (heading_done and not out[-1].startswith('<h3')
                and r['y0'] < 560 and r['h'] >= 32 and len(s) <= 24
                and r['x0'] < left + width * 0.55
                and norm_title(s) not in norm_title(chapter_title or '')):
            flush()
            out.append('<h3 class="bp-lead">%s</h3>' % esc(fix_text(s)))
            i += 1
            continue

        # 居中短行 → 小标题（h>=34）；或整行居中（两端离版心边距离基本相等）的短行。
        # 「左右余量对称」这一条必须有：编号列表项（如「1.标志着…」）也居中偏一点、
        # 也短，但左边只缩进两个字、右边空一大片，靠对称性就能把它们排除掉。
        left_gap = r['x0'] - left
        right_gap = right - r['x1']
        balanced = abs(left_gap - right_gap) <= 70
        numbered = bool(re.match(r'^\d+\s*[.、．)）]', s))
        if (not numbered) and (
                (centered and r['h'] >= 34 and r['w'] <= 720 and len(s) <= 26)
                or (abs(cx - page_center) <= 60 and r['h'] >= 28 and r['w'] <= 800
                    and balanced and left_gap > 40 and right_gap > 40 and len(s) <= 30)):
            flush()
            parts = [s]
            j = i + 1
            while j < len(body):
                nxt = body[j]
                ncx = (nxt['x0'] + nxt['x1']) / 2.0
                if (abs(ncx - page_center) <= 90 and nxt['h'] >= 28 and nxt['w'] <= 720
                        and len(nxt['text'].strip()) <= 26 and nxt['y0'] - r['y1'] < 70
                        and nxt['y0'] > r['y0']):
                    parts.append(nxt['text'].strip())
                    j += 1
                else:
                    break
            out.append('<h3 class="bp-sub">%s</h3>' % esc(fix_text(''.join(parts))))
            i = j
            continue

        # 右对齐短行（推荐语署名、日期括注、落款）
        if r['x1'] >= right - 30 and r['x0'] > left + width * 0.25 and r['w'] < width * 0.62 and len(s) <= 34:
            flush()
            out.append('<p class="bp-sign">%s</p>' % esc(fix_text(s)))
            i += 1
            continue

        # 新段落：行首缩进（>= 30px）
        if r['x0'] - left > 30:
            flush()
        buf.append({'text': fix_text(s)})
        i += 1
    flush()
    return out


IMG_SIZES = {}


def img_tag(src, alt, cls=''):
    w, h = IMG_SIZES.get(src, (0, 0))
    dim = ' width="%d" height="%d"' % (w, h) if w and h else ''
    c = (' class="%s"' % cls) if cls else ''
    return '<img src="%s" alt="%s"%s%s loading="lazy">' % (src, esc(alt), dim, c)


def html_page(n, toc_by_page, all_toc):
    parts = []
    page_cls = 'bp'
    if n in IMAGE_PAGES:
        alt = '第 %d 页' % n
        parts.append('<figure class="bp-figure">%s</figure>' % img_tag('book/pages/p%03d.jpg' % n, alt))
        page_cls = 'bp bp-image'
    elif n in BLANK_PAGES:
        parts.append('<div class="bp-blank">（本页为空白页）</div>')
        page_cls = 'bp bp-blankpage'
    else:
        header, footer, body = prepare_page(n)
        # 页眉（原书版式）：奇数页 = 所属「第 X 部分」标题（靠右），
        # 偶数页 = 书名（靠左）；前言/目录等无篇章归属的页没有页眉。
        part = None
        for item in all_toc:
            if item.get('level') == 1 and int(item['page']) <= n:
                part = item['title']
        has_part = bool(part and part.startswith('第') and '部分' in part)
        if has_part and n % 2 == 0:
            run = BOOK_TITLE_MAIN + BOOK_TITLE_ED
            run_html = '%s<span class="bp-run-ed">%s</span>' % (
                esc(BOOK_TITLE_MAIN), esc(BOOK_TITLE_ED))
            run_cls = 'bp-run bp-run-book'
        elif has_part:
            run = re.sub(r'\s+', ' ', part).strip()
            label, _, rest = run.partition(' ')
            run_html = '<strong>%s</strong>%s' % (
                esc(label), (' ' + esc(rest)) if rest else '')
            run_cls = 'bp-run bp-run-part'
        elif header:
            run = re.sub(r'\s+', ' ', ' '.join(x['text'] for x in header)).strip()
            run_html = esc(fix_text(run))
            run_cls = 'bp-run'
        else:
            run = ''
            run_cls = ''
            run_html = ''
        if run:
            parts.append('<div class="%s">%s</div>' % (run_cls, run_html))

        chapter = find_chapter(n, toc_by_page, body)
        if n in CROP_PAGES:
            cfg = CROP_PAGES[n]
            before = [r for r in body if r['y0'] < cfg['y0']]
            after = [r for r in body if r['y0'] > cfg['y1']]
            parts.extend(emit_paragraphs(before, n, chapter, part))
            parts.append('<figure class="bp-figure %s">%s</figure>'
                         % (cfg['cls'], img_tag('book/pages/p%03d-crop.jpg' % n, cfg['alt'])))
            parts.extend(emit_paragraphs(after, n, None, part))
        else:
            parts.extend(emit_paragraphs(body, n, chapter, part))
    printed = ''
    if n not in IMAGE_PAGES and n not in BLANK_PAGES:
        _, footer, _ = prepare_page(n)
        if footer:
            printed = footer
    # 页脚：原书奇数页页码靠右、偶数页靠左；这里把「原书页码」放到对应侧，
    # PDF 页序仍留在 data-page / 页码跳转里（阅读器按它定位）。
    side = ' is-odd' if n % 2 else ' is-even'
    foot = '<div class="bp-foot%s">' % side
    if printed:
        foot += '<span class="bp-printed">%s</span>' % esc(printed)
    foot += '<span class="bp-pdf">%d</span>' % n
    foot += '</div>'
    parts.append(foot)
    return '<section class="%s" id="bp-%d" data-page="%d" aria-label="第 %d 页">%s</section>' % (
        page_cls, n, n, n, ''.join(parts))


def render_images():
    from PIL import Image
    os.makedirs(OUT_IMG_DIR, exist_ok=True)
    made = []
    for n in sorted(IMAGE_PAGES):
        src = os.path.join(IMG_DIR, 'p%03d.png' % n)
        if not os.path.exists(src):
            print('  ! 缺少页面图', src, file=sys.stderr)
            continue
        im = Image.open(src).convert('RGB')
        if im.width > 1100:
            im = im.resize((1100, int(im.height * 1100 / im.width)), Image.LANCZOS)
        dst = os.path.join(OUT_IMG_DIR, 'p%03d.jpg' % n)
        im.save(dst, 'JPEG', quality=78, optimize=True, progressive=True)
        IMG_SIZES['book/pages/p%03d.jpg' % n] = im.size
        made.append(dst)
    for n, cfg in sorted(CROP_PAGES.items()):
        src = os.path.join(IMG_DIR, 'p%03d.png' % n)
        if not os.path.exists(src):
            print('  ! 缺少页面图', src, file=sys.stderr)
            continue
        im = Image.open(src).convert('RGB')
        box = (110, cfg['y0'], min(im.width, 1210), cfg['y1'])
        im = im.crop(box)
        dst = os.path.join(OUT_IMG_DIR, 'p%03d-crop.jpg' % n)
        im.save(dst, 'JPEG', quality=86, optimize=True, progressive=True)
        IMG_SIZES['book/pages/p%03d-crop.jpg' % n] = im.size
        made.append(dst)
    return made


def main():
    toc, toc_by_page = load_toc()
    all_toc = toc.get('toc', [])
    os.makedirs(OUT_IMG_DIR, exist_ok=True)
    imgs = render_images()
    print('生成图片 %d 张，共 %.2f MB' % (len(imgs), sum(os.path.getsize(p) for p in imgs) / 1048576))
    sections = []
    for n in range(1, TOTAL_PAGES + 1):
        sections.append(html_page(n, toc_by_page, all_toc))
    html = ('<!-- 由 scripts/build-book-html.py 生成，勿手改；正文来自 OCR，'
            '页码与 PDF 页序一致（1-%d） -->\n' % TOTAL_PAGES) + '\n'.join(sections) + '\n'
    with open(OUT_HTML, 'w', encoding='utf-8', newline='\n') as f:
        f.write(html)
    print('写出 %s：%d 页，%.1f KB' % (OUT_HTML, len(sections), len(html.encode('utf-8')) / 1024))


if __name__ == '__main__':
    main()
