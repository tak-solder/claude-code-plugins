---
name: pr-create
description: ユーザーが「PR を作成」「プルリクを作る」「create a PR」「open a pull request」と依頼したとき、または "/github-tools:pr-create" を実行したときに使う。未コミットの変更をコミットしてブランチをプッシュし、gh CLI で新しいプルリクエストを作成する（既存の PR があれば更新する）。PR テンプレートの検出と Issue の紐付けも行う。
argument-hint: "[PR タイトルやスコープのヒント (任意)]"
allowed-tools: Bash(git branch --show-current), Bash(bash */scripts/default-branch.sh*), Bash(git symbolic-ref --short refs/remotes/origin/HEAD), Bash(git status --short), Bash(git log --oneline -10), Bash(git diff --stat origin/HEAD...HEAD), Bash(git diff --stat HEAD), Bash(bash */scripts/pr-info.sh*), Bash(bash */scripts/pr-write.sh*), Bash(find . .github docs -maxdepth 1 -type f -iname pull_request_template.md), Bash(grep .), Bash(echo:*)
version: 0.2.0
---

## Context

- 現在のブランチ: !`git branch --show-current`
- デフォルトブランチ: !`bash ${CLAUDE_PLUGIN_ROOT}/scripts/default-branch.sh 2>/dev/null || echo "?"`
- origin/HEAD: !`git symbolic-ref --short refs/remotes/origin/HEAD 2>/dev/null || echo "?"`
- 作業ツリーの状態: !`git status --short`
- このブランチの直近コミット: !`git log --oneline -10`
- 差分の概要 (HEAD vs origin/HEAD): !`git diff --stat origin/HEAD...HEAD 2>/dev/null || git diff --stat HEAD`
- このブランチの既存 PR: !`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh 2>/dev/null || echo "no PR"`
- PR テンプレート (リポジトリ直下 / .github/ / docs/ の pull_request_template.md、大文字小文字を区別しない): !`find . .github docs -maxdepth 1 -type f -iname pull_request_template.md 2>/dev/null | grep . || echo "not found"`

## Task

`$ARGUMENTS` にはユーザーから渡された自由記述のヒント（PR タイトル案やスコープなど）が入る。ヒントとして扱い、強制要件にはしない。

以下のワークフローを順に実行する。依存関係のないステップは 1 メッセージ内で並列にツール呼び出ししてよい。

### 1. ブランチのセットアップ

まずデフォルトブランチを決める:

1. Context の「デフォルトブランチ」が `?` でなければ、それを使う
2. `?` の場合は、Context の「origin/HEAD」から先頭の `origin/` を除いた名前を使う
3. どちらも `?` の場合は、デフォルトブランチが分からないまま commit・push しない。ユーザーにデフォルトブランチ名を確認する

現在のブランチがデフォルトブランチと一致する場合（または HEAD が detached）:

1. `git status` / `git diff` から作業内容の主たる意図を推測する
2. プレフィックスを選ぶ: `feature/`（新機能）/ `fix/`（バグ修正）/ `chore/`（メンテ系）/ `docs/`（ドキュメントのみ）/ `refactor/`（挙動を変えないリファクタ）
3. 変更の中心からケバブケースのスラッグを生成（最長 40 文字程度）
4. `git checkout -b <prefix>/<slug>` でブランチを作り、命名を報告する

すでに作業ブランチ上にいる場合: そのまま続行する。

### 2. 未コミットの変更を処理する

`git status --short` を確認:

- **この Claude Code セッションで編集したファイル**: 確認なしで stage & commit する
- **このセッション外で変更されたファイル**（事前に dirty だったファイル、Claude が触っていない untracked ファイル）: 一覧をユーザーに提示し、含めるか確認する
- 変更内容が明らかに無関係な複数クラスタになっていない限り、1 コミットにまとめる

コミットメッセージは Context にある `git log --oneline -10` の言語・スタイルに合わせる。整形を保つため heredoc を使う:

```
git commit -m "$(cat <<'EOF'
<subject>

<body>
EOF
)"
```

未コミット変更も unpushed コミットも無い場合は、このステップをスキップする。

### 3. push

push の前に `git branch --show-current` を確認し、デフォルトブランチ（および `main` / `master`）上にいる場合は push せずに停止してユーザーに報告する。ステップ 1 でブランチを作り損ねた状態でデフォルトブランチに直接 push しないためのガードとする。

upstream が未設定なら `git push --set-upstream origin <branch>`、設定済みなら `git push`。

### 4. 既存 PR の有無

Context 内の `pr-info.sh` 結果でこのブランチに紐づく PR の有無が分かる。`pr-info.sh` はマージ済み・クローズ済みの PR も返すため（open があれば open を優先）、`state` を必ず確認する。

- **`state` が `OPEN` の PR が存在する** → 更新後の本文を作り、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-write.sh update-body <PR 番号>`（本文は heredoc で stdin に渡す）で本文だけ更新する。タイトルは明確に誤っている、またはユーザー指示がある場合のみ変更する
- **PR が無い、または `state` が `MERGED` / `CLOSED`** → タイトルと本文を作り、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-write.sh create <デフォルトブランチ> "<t>"`（本文は heredoc で stdin に渡す。draft にするときだけ末尾に `--draft`）で新しい PR を作成する。マージ済み・クローズ済みの PR は編集しない

### 5. PR のタイトルと本文

**タイトル**: 中心となる変更から導く。リポジトリの直近コミットや既存 PR タイトルのケース / 言語に揃える。

**本文**:

1. Context の「PR テンプレート」にファイルパスが表示されている場合は、Read tool で読み込んでスケルトンとして使う。複数表示されている場合は、どれを使うかユーザーに確認する。`.github/PULL_REQUEST_TEMPLATE/` ディレクトリ内の複数テンプレートは GitHub が自動では適用しないため、検出対象にしない
2. テンプレートの各セクションを埋める材料: ブランチの差分、このブランチのコミットメッセージ、コミットメッセージ・ブランチ名中の Issue 参照（`#123`, `Fixes #123`, `Closes #123` など）
3. テンプレートが `not found` の場合は `## Summary` / `## Changes` のセクションを差分から生成する

**Issue リンク**: Issue 番号を検出したら、適切なセクションに `Closes #N` / `Refs #N` を追加する。

**フラグ**:

- `$ARGUMENTS` で draft が明示されない限り `--draft` は付けない
- レビュアーは指定しない（CODEOWNERS が定義されていれば GitHub が自動で割り当てる）
- ラベルは付けない。ユーザーが指定した場合のみ、PR 作成後に `gh api -X POST repos/<owner>/<repo>/issues/<PR 番号>/labels -f 'labels[]=<label>'` で付ける

### 6. 結果報告

PR の URL を出力する（`pr-write.sh` の出力に含まれる `url`）。

報告後は追加のツール呼び出しを行わずに終了する。

## Notes

- 既存 PR の本文を更新するときは、テンプレートが再生成しないセクション（手動で追記された test notes など）は保持する。差分やコミットから機械的に作れる部分のみ再生成する
- `scripts/` は `gh api`（REST）だけを使う。`gh pr create` / `gh pr view` などの GraphQL を使うコマンドは Claude Code のクラウドセッションで 403 になるため使わない
- `pr-write.sh` は本文が空だとエラーにする。必ず本文を stdin で渡す
