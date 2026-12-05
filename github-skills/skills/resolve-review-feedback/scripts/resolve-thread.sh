#!/usr/bin/env bash
# プルリクエストのレビュースレッドを resolve する。
#
# 使い方: resolve-thread.sh <THREAD_ID>
#   THREAD_ID: レビュースレッドの GraphQL ノード ID（例: "PRRT_kw..."）
#
# 必要なもの: gh（認証済み）。

set -euo pipefail

THREAD_ID="${1:-}"
if [ -z "$THREAD_ID" ]; then
  echo "Usage: $0 <THREAD_ID>" >&2
  exit 2
fi

read -r -d '' MUTATION <<'GRAPHQL' || true
mutation($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) {
    thread { id isResolved }
  }
}
GRAPHQL

gh api graphql \
  -f threadId="$THREAD_ID" \
  -f query="$MUTATION" \
  --jq '.data.resolveReviewThread.thread'
