#!/usr/bin/env bash
# リポジトリのデフォルトブランチ名を出力する（REST）。
set -euo pipefail
. "$(dirname "$0")/lib.sh"
SLUG=$(gh_slug)
gh api "repos/$SLUG" --jq .default_branch
