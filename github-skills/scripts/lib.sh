#!/usr/bin/env bash
# gh REST 共通ヘルパ。各スクリプトから `. "$(dirname "$0")/lib.sh"` で読み込む。
#
# GraphQL を使う `gh pr ...` / `gh repo view` は Claude Code のクラウドセッションで 403 になるため、
# このプラグインのスクリプトは `gh api repos/...`（REST）だけで PR 情報を扱う。

# 対象リポジトリを OWNER/REPO 形式で出力する。
# GH_REPO（OWNER/REPO またはリポジトリ URL）があればそれを、無ければ origin リモートから導出する。
gh_slug() {
  local src="${GH_REPO:-}"
  if [ -z "$src" ]; then
    src=$(git remote get-url origin 2>/dev/null) || {
      echo "Error: origin remote not found (set GH_REPO=OWNER/REPO to override)" >&2
      return 1
    }
  fi
  printf '%s' "$src" | sed -E 's#(\.git)?/?$##; s#^.*[:/]([^/:]+)/([^/]+)$#\1/\2#'
}

# PR 番号を出力する。引数があれば検証してそのまま返し、空なら現在ブランチの PR
# （open を優先し、無ければ merged / closed も含めて最新のもの）を探す。
gh_resolve_pr() {
  local n="${1:-}" slug owner branch state
  if [ -n "$n" ]; then
    if ! [[ "$n" =~ ^[0-9]+$ ]]; then
      echo "Error: PR number must be a positive integer (got: '$n')" >&2
      return 2
    fi
    printf '%s' "$n"
    return 0
  fi
  slug=$(gh_slug) || return 1
  owner=${slug%%/*}
  branch=$(git branch --show-current)
  if [ -z "$branch" ]; then
    echo "Error: detached HEAD. Pass PR number explicitly." >&2
    return 1
  fi
  for state in open all; do
    n=$(gh api -X GET "repos/$slug/pulls" -f head="$owner:$branch" -f state="$state" -f per_page=1 \
      --jq '.[0].number // empty')
    if [ -n "$n" ]; then
      printf '%s' "$n"
      return 0
    fi
  done
  echo "Error: no PR for current branch '$branch'" >&2
  return 3
}
