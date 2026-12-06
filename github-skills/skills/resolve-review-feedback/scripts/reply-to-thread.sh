#!/usr/bin/env bash
# プルリクエストのレビュースレッドに返信コメントを追加する（REST。ローカル / クラウド共通）。
#
# 使い方: reply-to-thread.sh <PR_NUMBER> <COMMENT_ID>
#   PR_NUMBER:  対象 PR の番号
#   COMMENT_ID: スレッド先頭コメントの数値 ID（get-unresolved-comments.sh の comment_id）
#   返信本文:   stdin から読み込む（UTF-8）。
#
# 必要なもの: gh（認証済み）。

set -euo pipefail
. "$(dirname "$0")/../../../scripts/lib.sh"

PR_NUMBER="${1:-}"
COMMENT_ID="${2:-}"
if [ -z "$PR_NUMBER" ] || ! [[ "$COMMENT_ID" =~ ^[0-9]+$ ]]; then
  echo "Usage: $0 <PR_NUMBER> <COMMENT_ID>  (reply body via stdin)" >&2
  exit 2
fi
PR_NUMBER=$(gh_resolve_pr "$PR_NUMBER")

BODY=$(cat)
if [ -z "${BODY//[[:space:]]/}" ]; then
  echo "Error: empty or whitespace-only reply body on stdin" >&2
  exit 1
fi

SLUG=$(gh_slug)
# 文字列は -f（生の文字列）で渡す。-F だと "@alice ..." がファイル参照として読まれる。
gh api -X POST "repos/$SLUG/pulls/$PR_NUMBER/comments/$COMMENT_ID/replies" \
  -f body="$BODY" --jq '{id, url: .html_url, body}'
