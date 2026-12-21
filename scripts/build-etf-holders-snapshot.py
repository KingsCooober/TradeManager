#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""抓取 22 只宽基 ETF 的最新年报，解析「期末上市基金前十名持有人」并生成内嵌快照。

数据来源（全部公开、无需登录）：
  1) 天天基金公告列表 api.fund.eastmoney.com/f10/JJGG（type=3 定期报告）
  2) 年报 PDF  pdf.dfcfw.com/pdf/H2_{art_code}_1.pdf
  3) 年报 §9.2「期末上市基金前十名持有人」表：序号、持有人名称、持有份额（份）、占上市总份额比例
     以及 §3.1 / §7.1 的期末基金份额净值、期末基金份额总额

输出 overview/backend/internal/nationalteam/holders_seed.json（go:embed 进后端）。
只记录 PDF 原文里出现过的事实；汇金系归类与金额换算在 Go 侧做，避免快照里带着推断值。

用法（需要 `pip install pypdf`，年报是 PDF，Go 侧不做 PDF 解析）：
  python scripts/build-etf-holders-snapshot.py            # 用本地 PDF 缓存，缺的才下载
  python scripts/build-etf-holders-snapshot.py --refresh  # 强制重下全部 PDF

PDF 缓存放在 .ocrtmp/etf-annual/<code>.pdf（已 gitignore）；年报每年 3–4 月披露一次，跑一次即可。
"""
import argparse
import datetime
import json
import os
import re
import sys
import time
import urllib.request

from pypdf import PdfReader

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CACHE_DIR = os.path.join(ROOT, ".ocrtmp", "etf-annual")
OUT_PATH = os.path.join(ROOT, "overview", "backend", "internal", "nationalteam", "holders_seed.json")

# 与 overview/backend/internal/nationalteam/subscription.go 的 SubscriptionCatalog 保持一致。
POOL = [
    ("510300", "华泰柏瑞沪深300ETF", "沪深300", "SSE"),
    ("510310", "易方达沪深300ETF", "沪深300", "SSE"),
    ("510330", "华夏沪深300ETF", "沪深300", "SSE"),
    ("159919", "嘉实沪深300ETF", "沪深300", "SZSE"),
    ("510050", "华夏上证50ETF", "上证50", "SSE"),
    ("510500", "南方中证500ETF", "中证500", "SSE"),
    ("512100", "南方中证1000ETF", "中证1000", "SSE"),
    ("159915", "易方达创业板ETF", "创业板", "SZSE"),
    ("159845", "华夏中证1000ETF", "中证1000", "SZSE"),
    ("560010", "广发中证1000ETF", "中证1000", "SSE"),
    ("588080", "易方达科创50ETF", "科创50", "SSE"),
    ("510180", "华安上证180ETF", "上证180", "SSE"),
    ("512500", "华夏中证500ETF", "中证500", "SSE"),
    ("159629", "富国中证1000ETF", "中证1000", "SZSE"),
    ("159922", "嘉实中证500ETF", "中证500", "SZSE"),
    ("159901", "易方达深证100ETF", "深证100", "SZSE"),
    ("159952", "广发创业板ETF", "创业板", "SZSE"),
    ("515800", "汇添富中证800ETF", "中证800", "SSE"),
    ("588050", "工银瑞信科创50ETF", "科创50", "SSE"),
    ("159977", "天弘创业板ETF", "创业板", "SZSE"),
    ("560050", "汇添富MSCI中国A50ETF", "MSCI中国A50", "SSE"),
    ("510100", "易方达上证50ETF", "上证50", "SSE"),
]

UA = "Mozilla/5.0 easy-stock/0.1"


def http_get(url, timeout=120):
    request = urllib.request.Request(url, headers={"User-Agent": UA, "Referer": "https://fundf10.eastmoney.com/"})
    return urllib.request.urlopen(request, timeout=timeout).read()


def latest_annual_report(code):
    """取该基金最近一份年度报告的公告元信息。"""
    url = f"https://api.fund.eastmoney.com/f10/JJGG?fundcode={code}&pageIndex=1&pageSize=60&type=3"
    payload = json.loads(http_get(url, timeout=40).decode("utf-8", "ignore"))
    rows = payload.get("Data") or []
    annuals = [r for r in rows if "年度报告" in (r.get("TITLE") or "") and "半年" not in (r.get("TITLE") or "")]
    if not annuals:
        raise RuntimeError(f"{code} 未找到年度报告公告")
    rows_sorted = sorted(annuals, key=lambda r: (r.get("PUBLISHDATE") or ""), reverse=True)
    latest = rows_sorted[0]
    return {
        "art_code": latest.get("ID") or "",
        "title": (latest.get("TITLE") or "").strip(),
        "announcement_date": (latest.get("PUBLISHDATE") or "")[:10],
    }


def report_year(title):
    match = re.search(r"(\d{4})\s*年\s*年度报告", title)
    if match:
        return int(match.group(1))
    # 部分基金标题用中文数字写年份（如「二0二五年年度报告」「二〇二五年」，数字里也可能混 ASCII 0/O）。
    chinese = re.search(r"([0-9〇零一二三四五六七八九Oo]{4})\s*年\s*年度报告", title)
    if chinese:
        digits = {"〇": "0", "零": "0", "O": "0", "o": "0", "一": "1", "二": "2", "三": "3",
                  "四": "4", "五": "5", "六": "6", "七": "7", "八": "8", "九": "9"}
        digits.update({str(n): str(n) for n in range(10)})
        text = "".join(digits.get(char, "") for char in chinese.group(1))
        if len(text) == 4:
            return int(text)
    raise RuntimeError(f"无法从标题解析报告年度：{title}")


def fetch_pdf(code, art_code, refresh):
    os.makedirs(CACHE_DIR, exist_ok=True)
    path = os.path.join(CACHE_DIR, f"{code}.pdf")
    if refresh or not os.path.exists(path) or os.path.getsize(path) < 100_000:
        url = f"https://pdf.dfcfw.com/pdf/H2_{art_code}_1.pdf"
        data = http_get(url, timeout=240)
        if not data.startswith(b"%PDF"):
            raise RuntimeError(f"{code} 下载内容不是 PDF（{len(data)} 字节）")
        with open(path, "wb") as handle:
            handle.write(data)
    return path


SHARE_RE = re.compile(r"\d{1,3}(?:,\d{3})+\.\d{2}")
PCT_RE = re.compile(r"\d{1,3}\.\d{2}%?")
NOISE_LINE_RE = [
    re.compile(r"^第\s*\d+\s*页.*$"),
    re.compile(r"^\d{1,3}$"),
]
REPORT_HEADER_RE = re.compile(r"\d{4}\s*年\s*年度报告")


def holder_section(text):
    """截出年报正文 §9.2 的持有人表文本。"""
    idx = text.rfind("持有人名称")
    if idx < 0:
        return ""
    start = text.rfind("前十名持有人", 0, idx)
    if start < 0:
        start = idx
    end = text.find("期末基金管理人的从业人员", idx)
    if end < 0:
        end = idx + 4000
    return text[start:end]


def squeeze(section):
    lines = []
    for line in section.split("\n"):
        stripped = line.strip()
        if not stripped:
            continue
        if any(pattern.search(stripped) for pattern in NOISE_LINE_RE):
            continue
        if REPORT_HEADER_RE.search(stripped):
            continue
        lines.append(stripped)
    return re.sub(r"\s+", "", "".join(lines))


def parse_top10(text):
    """解析前十名持有人表：每条记录一个 (序号, 名称, 份额, 比例)。"""
    section = squeeze(holder_section(text))
    if not section:
        return []
    marker = section.find("持有人名称")
    if marker >= 0:
        section = section[marker + len("持有人名称"):]
    rows = []
    pos = 0
    for match in SHARE_RE.finditer(section):
        chunk = section[pos:match.start()]
        # 表头残片（只出现在第一行之前）
        chunk = re.sub(
            r"持有份额（份）|持有份额\(份\)|占上市总份额比例（%）|占上市总份额比例|（%）|\(%\)|序号",
            "",
            chunk,
        )
        serial = None
        head = re.match(r"(\d{1,2})(?=\D)", chunk)
        if head:
            serial = int(head.group(1))
            name = chunk[head.end():]
        else:
            name = chunk
        shares = float(match.group(0).replace(",", ""))
        pct_match = PCT_RE.match(section, match.end())
        percent = float(pct_match.group(0).rstrip("%")) if pct_match else None
        pos = pct_match.end() if pct_match else match.end()
        rows.append({
            "serial": serial,
            "name": name.strip(),
            "shares": shares,
            "percent": percent,
        })
    # 序号列在 PDF 文本里有时会和上一行的百分比粘在一起而没被识别；
    # 表格是按序号顺序排的，按出现次序补回序号（只补空值，不改已识别的）。
    for index, row in enumerate(rows, start=1):
        if row["serial"] is None:
            row["serial"] = index
    return rows


def parse_nav(text):
    patterns = (
        r"基金份额净值\s*([0-9]+\.[0-9]+)\s*元",
        r"期末基金份额净值[^0-9]{0,16}([0-9]+\.[0-9]+)",
        r"基金份额净值[^\d]{0,8}人民币\s*([0-9]+\.[0-9]+)\s*元",
    )
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            return float(match.group(1))
    return None


def parse_total_shares(text):
    patterns = (
        r"本报告期期末基金份额总额\s+([\d,]+)",
        r"报告期末基金份额总额\s*([\d,]+)",
        r"期末基金份额总额\s+([\d,]+)",
    )
    for pattern in patterns:
        match = re.search(pattern, text)
        if match:
            return float(match.group(1).replace(",", ""))
    return None


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--refresh", action="store_true", help="强制重新下载年报 PDF")
    parser.add_argument("--limit", type=int, default=0, help="只处理前 N 只（调试用）")
    args = parser.parse_args()

    pool = POOL[: args.limit] if args.limit > 0 else POOL
    items = []
    failures = []
    for index, (code, name, index_name, exchange) in enumerate(pool, start=1):
        try:
            meta = latest_annual_report(code)
            pdf_path = fetch_pdf(code, meta["art_code"], args.refresh)
            reader = PdfReader(pdf_path)
            text = "\n".join((page.extract_text() or "") for page in reader.pages)
            rows = parse_top10(text)
            if len(rows) < 5:
                raise RuntimeError(f"持有人表只解析出 {len(rows)} 行")
            if any(row["shares"] <= 0 for row in rows):
                raise RuntimeError("存在非正份额行")
            report_date = f"{report_year(meta['title'])}-12-31"
            items.append({
                "code": code,
                "name": name,
                "index": index_name,
                "exchange": exchange,
                "report_date": report_date,
                "report_title": meta["title"],
                "announcement_date": meta["announcement_date"],
                "art_code": meta["art_code"],
                "nav": parse_nav(text),
                "total_shares": parse_total_shares(text),
                "top10": rows,
            })
            print(f"[{index:2}/{len(pool)}] {code} {name} 行={len(rows)} 报告期={report_date} 净值={items[-1]['nav']}", flush=True)
        except Exception as error:  # noqa: BLE001 - 输出汇总后非零退出
            failures.append(f"{code} {name}: {error}")
            print(f"[{index:2}/{len(pool)}] {code} 失败: {error}", file=sys.stderr, flush=True)
        time.sleep(0.3)

    if failures:
        print("以下基金解析失败，不写入快照：" + "；".join(failures), file=sys.stderr)
        sys.exit(1)

    missing_nav = [item["code"] for item in items if item["nav"] is None]
    missing_total = [item["code"] for item in items if item["total_shares"] is None]
    if missing_nav:
        print("缺少期末份额净值：" + ",".join(missing_nav), file=sys.stderr)
        sys.exit(1)
    if missing_total:
        print("缺少期末基金份额总额：" + ",".join(missing_total), file=sys.stderr)
        sys.exit(1)

    generated = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).replace(microsecond=0)
    snapshot = {
        "schema_version": 1,
        "generated_at": generated.isoformat(),
        "source": "fund-annual-report:top10-holder",
        "source_name": "基金年度报告「期末上市基金前十名持有人」",
        "report_period": items[0]["report_date"],
        "pool_size": len(items),
        "note": (
            "持有人份额与占比逐字取自基金年度报告 §9.2 期末上市基金前十名持有人；"
            "份额净值为报告期末份额净值（不是成本价）。"
            "只有进前十大持有人的投资者才会出现在表里，因此汇金系持仓是「至少这么多」口径。"
            "汇金系归类与金额换算在 Go 侧完成。"
        ),
        "items": items,
    }
    os.makedirs(os.path.dirname(OUT_PATH), exist_ok=True)
    with open(OUT_PATH, "w", encoding="utf-8") as handle:
        json.dump(snapshot, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(f"已写入 {OUT_PATH}：{len(items)} 只，报告期 {snapshot['report_period']}")


if __name__ == "__main__":
    main()
