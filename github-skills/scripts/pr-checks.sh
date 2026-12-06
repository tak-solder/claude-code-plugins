#!/usr/bin/env bash
# PR の head コミットの CI チェック状況を JSON 配列で出力する（REST のみ）。
#
# 使い方: pr-checks.sh [PR_NUMBER]
#   PR_NUMBER: 省略時は現在のブランチに紐づく PR。
#
# 各要素: name, kind(check-run|status), state(pass|fail|pending|skipped), conclusion, link, run_id, job_id
#   run_id は GitHub Actions のチェックのみ（`gh run view <run_id> --log-failed` に渡せる）。
#   fail には failure / timed_out / cancelled / action_required なども含む。conclusion で区別する。

set -euo pipefail
. "$(dirname "$0")/lib.sh"

SLUG=$(gh_slug)
N=$(gh_resolve_pr "${1:-}") || exit $?

SHA=$(gh api "repos/$SLUG/pulls/$N" --jq .head.sha)
RUNS=$(gh api --paginate "repos/$SLUG/commits/$SHA/check-runs?per_page=100" --jq '.check_runs[]' | jq -s '.')
STATUSES=$(gh api "repos/$SLUG/commits/$SHA/status?per_page=100" --jq '.statuses')

jq -n --argjson runs "$RUNS" --argjson statuses "$STATUSES" '
  ($runs | map({
    name,
    kind: "check-run",
    state: (if .status != "completed" then "pending"
            elif .conclusion == "success" then "pass"
            elif (.conclusion | IN("neutral", "skipped")) then "skipped"
            else "fail" end),
    conclusion: (.conclusion // .status),
    link: .html_url,
    run_id: (try ((.html_url // "") | capture("/runs/(?<id>[0-9]+)").id) catch null),
    job_id: .id
  }))
  + ($statuses | map({
    name: .context,
    kind: "status",
    state: (if .state == "success" then "pass" elif .state == "pending" then "pending" else "fail" end),
    conclusion: .state,
    link: .target_url,
    run_id: null,
    job_id: null
  }))
'
