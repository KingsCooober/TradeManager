package themelibrary

import (
	"bytes"
	"compress/gzip"
	_ "embed"
	"encoding/json"
	"fmt"
	"io"
)

// seed.json.gz：开盘啦题材库快照（约 20MB 原始 JSON）。
// ★ 以 gzip 形式嵌入，二进制体积从 ~20MB 降到 ~3MB（实测 raw 20.2MB → gz 3.06MB），
//   发布分块（8MB/块）也随之减少。运行时解压后再解析，结果与直接嵌入 JSON 完全一致。
//   重新生成：cd overview/backend && go run ./cmd/theme-library-import（默认写 seed.json.gz）
//
//go:embed seed.json.gz
var embeddedSeedGz []byte

func EmbeddedSeed() (Seed, error) {
	zr, err := gzip.NewReader(bytes.NewReader(embeddedSeedGz))
	if err != nil {
		return Seed{}, fmt.Errorf("open embedded theme library seed: %w", err)
	}
	defer zr.Close()

	raw, err := io.ReadAll(zr)
	if err != nil {
		return Seed{}, fmt.Errorf("read embedded theme library seed: %w", err)
	}

	var seed Seed
	if err := json.Unmarshal(raw, &seed); err != nil {
		return Seed{}, fmt.Errorf("decode embedded theme library seed: %w", err)
	}
	return seed, nil
}
