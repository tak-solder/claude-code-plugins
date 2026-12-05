#!/usr/bin/env bash
# PR の情報を JSON で出力する（REST のみ）。
#
# 使い方: pr-info.sh [--no-body] [PR_NUMBER]
#   PR_NUMBER: 省略時は現在のブランチに紐づく PR（open 優先、無ければ merged/closed 含む）。
#   --no-body: body を出力から除く。
#
# 出力: number, url, title, body, state(OPEN|MERGED|CLOSED), isDraft, headRefName, headSha,
#       baseRefName, mergeable, mergeStateStatus, latestReviews, reviewDecision
#   reviewDecision は各レビュアーの最新レビューからの近似（必須レビュー数などの保護ルールは反映しない）。
#   mergeable が null のときは GitHub が計算中。少し待って再実行する。
# PR が無いときは exit 3。

set -euo pipefail
. "$(dirname "$0")/lib.sh"

NO_BODY=false
PR_ARG=""
for a in "$@"; do
  if [ "$a" = "--no-body" ]; then NO_BODY=true; else PR_ARG="$a"; fi
done

SLUG=$(gh_slug)
N=$(gh_resolve_pr "$PR_ARG") || exit $?

PR=$(gh api "repos/$SLUG/pulls/$N")
REVIEWS=$(gh api --paginate "repos/$SLUG/pulls/$N/reviews?per_page=100" --jq '.[]' | jq -s '.')

jq -n --argjson pr "$PR" --argjson reviews "$REVIEWS" --argjson nobody "$NO_BODY" '
  ($reviews
    | map(select(.state | IN("APPROVED", "CHANGES_REQUESTED", "DISMISSED")))
    | sort_by(.submitted_at)
    | group_by(.user.login)
    | map(last)
    | map(select(.state != "DISMISSED") | {author: .user.login, state})) as $latest
  | {
      number: $pr.number,
      url: $pr.html_url,
      title: $pr.title,
      body: $pr.body,
      state: (if $pr.merged then "MERGED" elif $pr.state == "open" then "OPEN" else "CLOSED" end),
      isDraft: $pr.draft,
      headRefName: $pr.head.ref,
      headSha: $pr.head.sha,
      baseRefName: $pr.base.ref,
      mergeable: $pr.mergeable,
      mergeStateStatus: $pr.mergeable_state,
      latestReviews: $latest,
      reviewDecision: (
        if any($latest[]; .state == "CHANGES_REQUESTED") then "CHANGES_REQUESTED"
        elif any($latest[]; .state == "APPROVED") then "APPROVED"
        else null end)
    }
  | if $nobody then del(.body) else . end
'
