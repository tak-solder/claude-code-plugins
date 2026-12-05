#!/usr/bin/env bash
# プルリクエストの未解決レビュースレッドを取得し、JSON 配列として出力する。
#
# 使い方: get-unresolved-comments.sh [PR_NUMBER]
#   PR_NUMBER: 任意。省略時は現在のブランチに紐づく PR を対象とする。
#
# 必要なもの: gh（認証済み）、jq。
#
# 取得方法（自動で切り替える）:
#   1. REST: GET pulls/{n}/ccr/review_threads + GET pulls/{n}/comments
#      Claude Code のクラウドセッションでは GraphQL が使えないため、こちらを先に試す。
#   2. GraphQL: 1 が使えない環境（ローカルなど。ccr ルートは GitHub 本体に無い）のフォールバック。
#      GH_FORCE_GRAPHQL=1 で 1 を飛ばす。
#
# 出力の各要素: pr_number, thread_id(GraphQL ノード ID。REST 経路では null), comment_id(スレッド先頭コメントの
#   数値 ID。返信・resolve の指定に使う), is_outdated, path, line, start_line, side,
#   comments[{comment_id, author, body, created_at, url}]（古い順）
# スレッド内のコメントが 100 件を超える場合は GraphQL 経路のみ先頭 100 件に切り詰め、stderr に警告を出す。

set -euo pipefail
. "$(dirname "$0")/../../../scripts/lib.sh"

SLUG=$(gh_slug)
OWNER=${SLUG%%/*}
REPO=${SLUG#*/}
PR_NUMBER=$(gh_resolve_pr "${1:-}") || exit $?

CCR_ERR=''
if [ "${GH_FORCE_GRAPHQL:-}" != "1" ]; then
  if THREADS=$(gh api "repos/$SLUG/pulls/$PR_NUMBER/ccr/review_threads" 2>&1); then
    COMMENTS=$(gh api --paginate "repos/$SLUG/pulls/$PR_NUMBER/comments?per_page=100" --jq '.[]' | jq -s '.')
    jq -n --argjson pr "$PR_NUMBER" --argjson threads "$THREADS" --argjson comments "$COMMENTS" '
      ($comments | map({key: (.id | tostring), value: .}) | from_entries) as $by_id
      | $threads
      | map(select(.resolved | not))
      | map(
          . as $t
          | ([$t.comment_ids[] | tostring | $by_id[.] | select(. != null)] | sort_by(.created_at)) as $cs
          | {
              pr_number: $pr,
              thread_id: null,
              comment_id: ($cs[0].id // null),
              is_outdated: $t.outdated,
              path: $t.path,
              line: $t.line,
              start_line: ($cs[0].start_line // null),
              side: ($cs[0].side // null),
              comments: ($cs | map({
                comment_id: .id,
                author: .user.login,
                body: .body,
                created_at: .created_at,
                url: .html_url
              }))
            })'
    exit 0
  fi
  CCR_ERR=$THREADS
fi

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

ALL_THREADS='[]'
AFTER=''

while :; do
  # 文字列の値は -f（生の文字列）で渡す。-F は先頭の @ をファイル参照と解釈し、
  # 数値や true/false を JSON の型に変換してしまうため、整数の pr だけに使う。
  ARGS=(-f owner="$OWNER" -f repo="$REPO" -F pr="$PR_NUMBER" -f query="$QUERY")
  if [ -n "$AFTER" ]; then
    ARGS+=(-f after="$AFTER")
  fi

  if ! PAGE=$(gh api graphql "${ARGS[@]}" --jq '.data.repository.pullRequest.reviewThreads' 2>&1); then
    echo "Error: failed to fetch review threads." >&2
    [ -n "$CCR_ERR" ] && echo "- REST (ccr/review_threads): $CCR_ERR" >&2
    echo "- GraphQL: $PAGE" >&2
    exit 1
  fi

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

printf '%s' "$ALL_THREADS" | jq --argjson pr "$PR_NUMBER" '
  map({
    pr_number: $pr,
    thread_id: .id,
    comment_id: .comments.nodes[0].databaseId,
    is_outdated: .isOutdated,
    path: .path,
    line: .line,
    start_line: .startLine,
    side: .diffSide,
    comments: [.comments.nodes[] | {
      comment_id: .databaseId,
      author: .author.login,
      body: .body,
      created_at: .createdAt,
      url: .url
    }]
  })
'
