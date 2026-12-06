# github-tools

`gh` CLI を使った GitHub の Pull Request ワークフローを Claude Code から効率化するプラグインです。

## 提供する Skill

| Skill | スラッシュコマンド | 用途 |
| ----- | ----------------- | ---- |
| `pr-create` | `/github-tools:pr-create` | 現在の変更を元にブランチ作成・コミット・push・PR 作成（または既存 PR の本文更新）を一気通貫で実行 |
| `fix-pr-status` | `/github-tools:fix-pr-status` | PR の CI / レビュー状況を確認し、失敗ジョブの原因を調査・修正 |
| `resolve-review-feedback` | `/github-tools:resolve-review-feedback` | 未対応のレビューコメントを取得し、対応方針を提示・修正・返信・resolve まで実施 |

## 前提条件

- [`gh`](https://cli.github.com/) がインストール済みで認証済み（`gh auth status` で確認）。`gh api`（REST）だけを使うため、GraphQL が使えない Claude Code のクラウドセッションでも動く
- 対象リポジトリが GitHub 上にホストされている
- `git` が PATH に存在する
- `jq` が PATH に存在する（PR 情報・レビュースレッドの JSON 整形に使う）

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

- `gh api` を直接呼ぶ処理はシェルスクリプトに隔離し、`Bash(gh api:*)` の広い許可を不要にしている（共通: `scripts/`、`resolve-review-feedback` 専用: `skills/resolve-review-feedback/scripts/`）
- GraphQL を使う `gh pr ...` / `gh repo view` は使わず、REST（`gh api repos/...`）に統一している。Claude Code のクラウドセッションは GraphQL を 403 で拒否するため。`gh run ...` は REST なのでそのまま使う
- レビュースレッドの取得・resolve は、クラウドセッション専用の REST ルート（`pulls/{n}/ccr/review_threads` など）を先に試し、使えない環境（ローカル）では GraphQL にフォールバックする。GitHub に resolve の REST API が無いため。返信は両環境とも REST
- スレッドは GraphQL のノード ID ではなく、先頭コメントの数値 ID（`comment_id`）で指定する
- `reviewDecision` は各レビュアーの最新レビューからの近似値で、必須レビュー数などの保護ルールは反映しない
- 品質チェックコマンド（lint/test/typecheck）は対象リポジトリの `CLAUDE.md` / `package.json` / `Makefile` などから推測する
- PR タイトル・本文・コミットメッセージの言語やスタイルは、リポジトリの既存のコミット履歴・PR に追従する
