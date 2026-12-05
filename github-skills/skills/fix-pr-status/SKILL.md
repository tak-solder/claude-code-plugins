---
name: fix-pr-status
description: ユーザーが「PR の状況を確認」「CI 直して」「check PR status」「check CI」「fix failing CI」と依頼したとき、または "/github-tools:fix-pr-status" を実行したときに使う。プルリクエストの CI チェックとレビュー状態を確認し、失敗しているジョブをログから調査して修正案を提示する。ユーザーの承認後に修正を適用し、プロジェクトの品質チェックを実行してコミット・プッシュする。
argument-hint: "[PR 番号 (任意)]"
allowed-tools: Bash(git branch --show-current), Bash(gh pr view --json number,title,url,state,isDraft,headRefName,mergeable,mergeStateStatus,reviewDecision,latestReviews), Bash(gh pr checks), Bash(head -50), Bash(echo:*)
version: 0.1.0
---

## Context

- 現在のブランチ: !`git branch --show-current`
- このブランチの PR: !`gh pr view --json number,title,url,state,isDraft,headRefName,mergeable,mergeStateStatus,reviewDecision,latestReviews 2>/dev/null || echo "no PR for current branch"`
- チェック状況 (現在のブランチ): !`gh pr checks 2>&1 | head -50`

## Task

`$ARGUMENTS` には対象 PR 番号が入る場合がある。空のときは Context にある「現在のブランチの PR」を対象とする。番号が指定されている場合は、まずその PR の状態を取得する:

```
gh pr view "$ARGUMENTS" --json number,title,url,state,isDraft,headRefName,mergeable,mergeStateStatus,reviewDecision,latestReviews
gh pr checks "$ARGUMENTS"
```

番号を指定された PR の `headRefName` が Context の「現在のブランチ」と異なる場合は、そのまま修正を進めない（修正が別のブランチにコミット・push され、PR に入らないため）。ステップ 1 のサマリと調査（ステップ 2〜3）は行ってよいが、ステップ 4 でコードを変更する前に、`gh pr checkout <PR 番号>` で PR のブランチに切り替えてよいかユーザーに確認する。作業ツリーに未コミットの変更がある場合は、その扱いも併せて確認する。切り替えない場合は修正を行わずに終了する。

### 1. ステータスのサマリ

以下を含む簡潔なサマリを作る:

- PR の状態（open / draft / closed）と mergeable 状況
- 失敗チェック: 名前 + ジョブ URL
- pending チェック: 名前
- レビュー承認状況（`reviewDecision` と、`latestReviews` から数えた approval 数 / changes-requested 数）

失敗チェックがなく PR が mergeable なら、報告して終了する。

失敗チェックが無く pending のみの場合は、修正は行わず「現在 N 件の check が進行中」と報告して終了する。ユーザーが完了を待ちたい場合は `gh pr checks --watch` を案内する。

### 2. 失敗チェックの調査

各失敗チェックについて:

1. `gh pr checks <pr> --json name,state,link` から workflow run ID を特定する（`link` の URL から run ID を抽出するか、`gh run list --branch <branch>` で取得）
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

push 後にチェック状況を簡単に再確認する。`$ARGUMENTS` で PR 番号が指定されている場合は `gh pr checks "$ARGUMENTS"`、空の場合は `gh pr checks` を実行する。

`gh pr checks` は pending や失敗のチェックがあると 0 以外で終了する（pending は exit 8）。終了コードはエラーではなく状態を表すだけなので、`||` で別のコマンドにフォールバックせず、出力をそのまま読む。

push したばかりだと CI が再起動するため、直後の状態は pending になりやすい点をユーザーに伝える。

## Notes

- `gh run view --log-failed` は比較的新しい gh で利用可能。古い場合は `--log` で全体を取得して grep する
- matrix ビルドで複数ジョブが失敗している場合は、`gh run view <run-id> --job <job-id> --log` で各ジョブのログを個別に取得する
- 失敗が非決定的（flaky テスト）と判断したら、コードを修正するのではなく `gh run rerun <run-id> --failed` での再実行をユーザーに提案する
