# github-tools

`gh` CLI を使った GitHub の Pull Request ワークフローを Claude Code から効率化するプラグインです。

## 提供する Skill

| Skill | スラッシュコマンド | 用途 |
| ----- | ----------------- | ---- |
| `pr-create` | `/github-tools:pr-create` | 現在の変更を元にブランチ作成・コミット・push・PR 作成（または既存 PR の本文更新）を一気通貫で実行 |
| `fix-pr-status` | `/github-tools:fix-pr-status` | PR の CI / レビュー状況を確認し、失敗ジョブの原因を調査・修正 |
| `resolve-review-feedback` | `/github-tools:resolve-review-feedback` | 未対応のレビューコメントを取得し、対応方針を提示・修正・返信・resolve まで実施 |

## 前提条件

- [`gh`](https://cli.github.com/) がインストール済みで認証済み（`gh auth status` で確認）
- 対象リポジトリが GitHub 上にホストされている
- `git` が PATH に存在する
- `resolve-review-feedback` を使う場合: GraphQL 出力の整形に `jq` が必要

## インストール

このリポジトリのマーケットプレイス（`tak-solder-plugins`）からインストールしてください。プラグインのディレクトリは `github-skills/` です。

```
/plugin install github-tools@tak-solder-plugins
```

## 使い方

GitHub リポジトリ配下で、Claude Code 内から上記のスラッシュコマンドを実行します。

- `pr-create`: 任意のブランチから実行可能。デフォルトブランチ上で呼び出した場合は変更内容から推測したブランチを自動で切る
- `fix-pr-status` / `resolve-review-feedback`: 引数で PR 番号を指定可能。省略時は現在のブランチに紐づく PR を対象とする

## 設計メモ

- `gh api` を直接呼ぶ処理は各 skill の `scripts/` 配下のシェルスクリプトに隔離し、`Bash(gh api:*)` の広い許可を不要にしている
- 品質チェックコマンド（lint/test/typecheck）は対象リポジトリの `CLAUDE.md` / `package.json` / `Makefile` などから推測する
- PR タイトル・本文・コミットメッセージの言語やスタイルは、リポジトリの既存のコミット履歴・PR に追従する
