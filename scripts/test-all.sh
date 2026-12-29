#!/bin/bash
# 全量测试：e2e fixture + host 服务测试 + 各独立自检 + bundle 冒烟。
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

bash scripts/test-e2e.sh

OUT=/tmp/gitpanel-test/dist
mkdir -p "$OUT"
ESBUILD="$ROOT/node_modules/.bin/esbuild"
for name in test-ops test-absolute-path test-batch-stage test-generate test-status-summary test-untracked-status test-diff test-graph test-status-cache test-i18n test-ai-tools test-workspace-gate; do
  "$ESBUILD" "scripts/$name.ts" --bundle --format=cjs --platform=node --target=node20 \
    --external:@deepseek-ai/* --outfile="$OUT/$name.cjs" > /dev/null
  node "$OUT/$name.cjs"
done

node scripts/test-bundle-smoke.mjs
