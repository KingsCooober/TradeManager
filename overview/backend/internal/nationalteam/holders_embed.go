package nationalteam

import _ "embed"

// embeddedHolderSeed 是 scripts/build-etf-holders-snapshot.py 生成的年报持有人快照。
// 快照内容为年报原文（持有人名称、份额、占比、份额净值、期末总份额），
// 汇金归类与金额换算在 holders.go 里做，不写进 JSON。
//
//go:embed holders_seed.json
var embeddedHolderSeed []byte
