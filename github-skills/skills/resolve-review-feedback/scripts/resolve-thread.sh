#!/usr/bin/env bash
# プルリクエストのレビュースレッドを resolve する。
#
# 使い方: resolve-thread.sh <PR_NUMBER> <COMMENT_ID>
#   PR_NUMBER:  対象 PR の番号
#   COMMENT_ID: スレッド内のコメントの数値 ID（get-unresolved-comments.sh の comment_id）
#
# 方法（自動で切り替える）:
#   1. REST: POST pulls/{n}/ccr/comments/{comment_id}/resolve（クラウドセッション）
#   2. GraphQL resolveReviewThread（ローカルなど。GitHub に resolve の REST API は無い）
#
# 必要なもの: gh（認証済み）、jq。

set -euo pipefail
. "$(dirname "$0")/../../../scripts/lib.sh"

PR_NUMBER="${1:-}"
COMMENT_ID="${2:-}"
if [ -z "$PR_NUMBER" ] || ! [[ "$COMMENT_ID" =~ ^[0-9]+$ ]]; then
  echo "Usage: $0 <PR_NUMBER> <COMMENT_ID>" >&2
  exit 2
fi
PR_NUMBER=$(gh_resolve_pr "$PR_NUMBER")
SLUG=$(gh_slug)

if CCR_OUT=$(gh api -X POST "repos/$SLUG/pulls/$PR_NUMBER/ccr/comments/$COMMENT_ID/resolve" 2>&1); then
  printf '%s\n' "${CCR_OUT:-resolved}"
  exit 0
fi

# GraphQL フォールバック: コメント ID からスレッドのノード ID を引く
THREAD_ID=$(GH_FORCE_GRAPHQL=1 bash "$(dirname "$0")/get-unresolved-comments.sh" "$PR_NUMBER" 2>/dev/null \
  | jq -r --argjson id "$COMMENT_ID" '[.[] | select(any(.comments[]; .comment_id == $id)) | .thread_id][0] // empty') || true

if [ -z "$THREAD_ID" ]; then
  echo "Error: could not resolve thread for comment $COMMENT_ID on PR #$PR_NUMBER." >&2
  echo "- REST (ccr resolve): $CCR_OUT" >&2
  echo "- GraphQL: unresolved thread containing the comment was not found (already resolved?)" >&2
  exit 1
fi

read -r -d '' MUTATION <<'GRAPHQL' || true
mutation($threadId: ID!) {
  resolveReviewThread(input: {threadId: $threadId}) {
    thread { id isResolved }
  }
}
GRAPHQL

gh api graphql -f threadId="$THREAD_ID" -f query="$MUTATION" --jq '.data.resolveReviewThread.thread'
