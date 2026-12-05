#!/usr/bin/env bash
# プルリクエストの未解決レビュースレッドを取得し、JSON 配列として出力する。
#
# 使い方: get-unresolved-comments.sh [PR_NUMBER]
#   PR_NUMBER: 任意。省略時は現在のブランチに紐づく PR を対象とする。
#
# 必要なもの: gh（認証済み）、jq。
#
# レビュースレッドは 100 件ずつページングしてすべて取得する。
# 1 スレッド内のコメントが 100 件を超える場合は先頭 100 件のみ出力し、stderr に警告を出す。

set -euo pipefail

PR_NUMBER="${1:-}"

if [ -z "$PR_NUMBER" ]; then
  if ! PR_NUMBER=$(gh pr view --json number --jq .number 2>/dev/null); then
    echo "Error: No PR found for current branch. Pass PR_NUMBER explicitly." >&2
    exit 1
  fi
fi

if ! [[ "$PR_NUMBER" =~ ^[0-9]+$ ]]; then
  echo "Error: PR_NUMBER must be a positive integer (got: '$PR_NUMBER')" >&2
  exit 2
fi

REPO_JSON=$(gh repo view --json owner,name)
OWNER=$(printf '%s' "$REPO_JSON" | jq -r .owner.login)
REPO=$(printf '%s' "$REPO_JSON" | jq -r .name)

read -r -d '' QUERY <<'GRAPHQL' || true
query($owner: String!, $repo: String!, $pr: Int!, $after: String) {
  repository(owner: $owner, name: $repo) {
    pullRequest(number: $pr) {
      reviewThreads(first: 100, after: $after) {
        pageInfo {
          hasNextPage
          endCursor
        }
        nodes {
          id
          isResolved
          isOutdated
          path
          line
          startLine
          diffSide
          comments(first: 100) {
            pageInfo {
              hasNextPage
            }
            nodes {
              id
              databaseId
              author { login }
              body
              createdAt
              url
            }
          }
        }
      }
    }
  }
}
GRAPHQL

# 全ページの未解決スレッドを溜める
ALL_THREADS='[]'
AFTER=''

while :; do
  # 文字列の値は -f（生の文字列）で渡す。-F は先頭の @ をファイル参照と解釈し、
  # 数値や true/false を JSON の型に変換してしまうため、整数の pr だけに使う。
  ARGS=(-f owner="$OWNER" -f repo="$REPO" -F pr="$PR_NUMBER" -f query="$QUERY")
  if [ -n "$AFTER" ]; then
    ARGS+=(-f after="$AFTER")
  fi

  PAGE=$(gh api graphql "${ARGS[@]}" --jq '.data.repository.pullRequest.reviewThreads')

  # コメントが上限を超えて切り捨てられたスレッドがあれば警告する
  printf '%s' "$PAGE" | jq -r '
    .nodes[]
    | select(.isResolved == false and .comments.pageInfo.hasNextPage)
    | "Warning: thread \(.id) (\(.path)) has more than 100 comments; only the first 100 are included."
  ' >&2

  ALL_THREADS=$(jq -n --argjson acc "$ALL_THREADS" --argjson page "$PAGE" '
    $acc + ($page.nodes | map(select(.isResolved == false)))
  ')

  if [ "$(printf '%s' "$PAGE" | jq -r .pageInfo.hasNextPage)" != "true" ]; then
    break
  fi
  AFTER=$(printf '%s' "$PAGE" | jq -r .pageInfo.endCursor)
done

printf '%s' "$ALL_THREADS" | jq '
  map({
    thread_id: .id,
    is_outdated: .isOutdated,
    path: .path,
    line: .line,
    start_line: .startLine,
    side: .diffSide,
    comments: [.comments.nodes[] | {
      comment_id: .id,
      database_id: .databaseId,
      author: .author.login,
      body: .body,
      created_at: .createdAt,
      url: .url
    }]
  })
'
