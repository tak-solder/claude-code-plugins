#!/usr/bin/env bash
# プルリクエストのレビュースレッドに返信コメントを追加する。
#
# 使い方: reply-to-thread.sh <THREAD_ID>
#   THREAD_ID: レビュースレッドの GraphQL ノード ID（例: "PRRT_kw..."）
#   返信本文: stdin から読み込む（UTF-8）。
#
# 必要なもの: gh（認証済み）。

set -euo pipefail

THREAD_ID="${1:-}"
if [ -z "$THREAD_ID" ]; then
  echo "Usage: $0 <THREAD_ID>  (reply body via stdin)" >&2
  exit 2
fi

BODY=$(cat)
if [ -z "${BODY//[[:space:]]/}" ]; then
  echo "Error: empty or whitespace-only reply body on stdin" >&2
  exit 1
fi

read -r -d '' MUTATION <<'GRAPHQL' || true
mutation($threadId: ID!, $body: String!) {
  addPullRequestReviewThreadReply(input: {pullRequestReviewThreadId: $threadId, body: $body}) {
    comment { id url body }
  }
}
GRAPHQL

# 文字列の値は -f（生の文字列）で渡す。-F だと "@alice ..." がファイル参照として読まれ、
# "123" や "true" が数値・真偽値に変換されてしまう。
gh api graphql \
  -f threadId="$THREAD_ID" \
  -f body="$BODY" \
  -f query="$MUTATION" \
  --jq '.data.addPullRequestReviewThreadReply.comment'
