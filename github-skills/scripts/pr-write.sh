#!/usr/bin/env bash
# PR の作成・本文更新を行う（REST のみ）。本文は stdin から読む（UTF-8）。
#
# 使い方:
#   pr-write.sh create <BASE_BRANCH> <TITLE> [--draft]   現在のブランチを head として PR を作成
#   pr-write.sh update-body <PR_NUMBER>                  PR の本文だけを更新
# 出力: {"number": ..., "url": ...}

set -euo pipefail
. "$(dirname "$0")/lib.sh"

CMD="${1:-}"
SLUG=$(gh_slug)

BODY=$(cat)
if [ -z "${BODY//[[:space:]]/}" ]; then
  echo "Error: empty or whitespace-only body on stdin" >&2
  exit 1
fi

# 文字列は -f（生の文字列）で渡す。-F だと先頭の @ がファイル参照になり、true/数字が型変換される。
case "$CMD" in
  create)
    BASE="${2:-}"; TITLE="${3:-}"
    if [ -z "$BASE" ] || [ -z "$TITLE" ]; then
      echo "Usage: $0 create <BASE_BRANCH> <TITLE> [--draft]  (body via stdin)" >&2
      exit 2
    fi
    HEAD=$(git branch --show-current)
    if [ -z "$HEAD" ]; then
      echo "Error: detached HEAD" >&2
      exit 1
    fi
    DRAFT=false
    if [ "${4:-}" = "--draft" ]; then DRAFT=true; fi
    gh api -X POST "repos/$SLUG/pulls" -f title="$TITLE" -f head="$HEAD" -f base="$BASE" \
      -f body="$BODY" -F draft="$DRAFT" --jq '{number, url: .html_url}'
    ;;
  update-body)
    N=$(gh_resolve_pr "${2:-}") || exit $?
    gh api -X PATCH "repos/$SLUG/pulls/$N" -f body="$BODY" --jq '{number, url: .html_url}'
    ;;
  *)
    echo "Usage: $0 create <BASE_BRANCH> <TITLE> [--draft] | update-body <PR_NUMBER>" >&2
    exit 2
    ;;
esac
