---
name: fix-pr-status
description: ユーザーが「PR の状況を確認」「CI 直して」「check PR status」「check CI」「fix failing CI」と依頼したとき、または "/github-tools:fix-pr-status" を実行したときに使う。プルリクエストの CI チェックとレビュー状態を確認し、失敗しているジョブをログから調査して修正案を提示する。ユーザーの承認後に修正を適用し、プロジェクトの品質チェックを実行してコミット・プッシュする。
argument-hint: "[PR 番号 (任意)]"
allowed-tools: Bash(git branch --show-current), Bash(bash */scripts/pr-info.sh*), Bash(bash */scripts/pr-checks.sh*), Bash(echo:*)
version: 0.2.1
---

## Context

- 現在のブランチ: !`git branch --show-current`
- このブランチの PR: !`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh --no-body 2>/dev/null || echo "no PR for current branch"`
- チェック状況 (現在のブランチ): !`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-checks.sh 2>&1 || echo "no checks"`

## Task

`$ARGUMENTS` には対象 PR 番号が入る場合がある。空のときは Context にある「現在のブランチの PR」を対象とする。番号が指定されている場合は、まずその PR の状態を取得する:

```
bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh --no-body "$ARGUMENTS"
bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-checks.sh "$ARGUMENTS"
```

番号を指定された PR の `headRefName` が Context の「現在のブランチ」と異なる場合は、そのまま修正を進めない（修正が別のブランチにコミット・push され、PR に入らないため）。ステップ 1 のサマリと調査（ステップ 2〜3）は行ってよいが、ステップ 4 でコードを変更する前に、`git fetch origin <headRefName> && git switch <headRefName>` で PR のブランチに切り替えてよいかユーザーに確認する。作業ツリーに未コミットの変更がある場合は、その扱いも併せて確認する。切り替えない場合は修正を行わずに終了する。

### 1. ステータスのサマリ

以下を含む簡潔なサマリを作る:

- PR の状態（open / draft / closed）と mergeable 状況
- 失敗チェック: 名前 + ジョブ URL（`state` が `fail` のもの。`conclusion` で failure / cancelled / timed_out などを区別する）
- pending チェック: 名前
- レビュー承認状況（`reviewDecision` と、`latestReviews` から数えた approval 数 / changes-requested 数。`reviewDecision` は各レビュアーの最新レビューからの近似で、必須レビュー数などの保護ルールは反映しない）
- `mergeable` が `null` のときは GitHub が計算中なので、そう報告する

失敗チェックがなく PR が mergeable なら、報告して終了する。

失敗チェックが無く pending のみの場合は、修正は行わず「現在 N 件の check が進行中」と報告して終了する。ユーザーが完了を待ちたい場合は、少し時間を置いて再実行するよう案内する。

### 2. 失敗チェックの調査

各失敗チェックについて:

1. `pr-checks.sh` の出力から、失敗チェック（`state` が `fail`）の `run_id` を特定する（`kind` が `status` のチェックは `run_id` が null。`link` の外部 URL を報告する）
2. 失敗ログを取得: `gh run view <run-id> --log-failed`
3. `--log-failed` が空または有用でないときは `gh run view <run-id> --log` にフォールバックし、`error` / `FAIL` / `Traceback` などで grep する

ログは膨大になることが多いので、`head` / `tail` / `grep -n` を組み合わせて出力を絞る。

### 3. ユーザーへの報告

以下の形で結果をまとめる:

```
### CI 失敗サマリ

**Job: <name>** — <run URL>
- エラー: <実際の失敗内容を 1 行で>
- 推定原因: <解釈>
- 修正方針: <具体的な変更内容>

**Job: <name>** — ...
```

「上記の方針で修正を進めて良いですか？」と確認し、承認を待つ。

### 4. 修正の適用

承認された項目について、最小限の変更を行う。失敗箇所のスコープに留め、周辺コードの整理や無関係な修正は行わない。複数の失敗が同じ原因なら一度の修正でまとめる。

### 5. ローカル品質チェック

コンテキスト（ユーザー指示、$ARGUMENTS、リポジトリの CLAUDE.md など）として実行すべき品質チェックコマンドが与えられている場合のみ実行する。指示が無ければこのステップはスキップする。

実行し、失敗したらステップ 4 に戻って修正を繰り返す。

### 6. コミットと push

- 修正内容を表す簡潔なコミットメッセージ（リポジトリの言語に合わせる）
- `git push` の前に、`git branch --show-current` が対象 PR の `headRefName` と一致することを確認する。一致しなければ push せずにユーザーに報告する
- PR のブランチに `git push`

push 後にチェック状況を簡単に再確認する。`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-checks.sh "$ARGUMENTS"` を実行する（`$ARGUMENTS` が空なら現在ブランチの PR が対象）。`pr-checks.sh` は状態にかかわらず exit 0 で、状態は出力の `state` で判断する。

push したばかりだと CI が再起動するため、直後の状態は pending になりやすい点をユーザーに伝える。

## Notes

- `scripts/` は `gh api`（REST）だけを使う。`gh pr view` / `gh pr checks` / `gh pr checkout` などの GraphQL を使うコマンドは Claude Code のクラウドセッションで 403 になるため使わない（`gh run ...` は REST なので使える）
- `gh run view --log-failed` は比較的新しい gh で利用可能。古い場合は `--log` で全体を取得して grep する
- matrix ビルドで複数ジョブが失敗している場合は、`gh run view <run-id> --job <job-id> --log` で各ジョブのログを個別に取得する
- 失敗が非決定的（flaky テスト）と判断したら、コードを修正するのではなく `gh run rerun <run-id> --failed` での再実行をユーザーに提案する
- Claude Code のクラウドセッションでは `gh run rerun` が `Resource not accessible by integration` で拒否されるため、Claude 自身は再実行できない。その場合は、GitHub の画面（Actions の "Re-run failed jobs"）からユーザーに再実行してもらうよう案内する
