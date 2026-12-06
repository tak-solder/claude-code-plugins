---
name: resolve-review-feedback
description: ユーザーが「PR レビューに対応」「レビューコメントを潰す」「respond to PR reviews」「address review comments」「resolve review threads」と依頼したとき、または "/github-tools:resolve-review-feedback" を実行したときに使う。プルリクエストの未解決のレビュースレッドを取得してスレッドごとに対応案を提示し、ユーザーの承認後にコードを修正してコミット・プッシュする。その後、各スレッドに返信し、議論の余地が残っていないスレッドだけを resolve する（レビュアーがまだ意見を述べる可能性のあるスレッドは開いたままにする）。
argument-hint: "[PR 番号 (任意)]"
allowed-tools: Bash(git branch --show-current), Bash(bash */scripts/pr-info.sh*), Bash(bash */scripts/pr-write.sh*), Bash(echo:*), Bash(bash */resolve-review-feedback/scripts/get-unresolved-comments.sh*), Bash(bash */resolve-review-feedback/scripts/reply-to-thread.sh*), Bash(bash */resolve-review-feedback/scripts/resolve-thread.sh*)
version: 0.2.0
---

## Context

- 現在のブランチ: !`git branch --show-current`
- このブランチの PR: !`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh --no-body 2>/dev/null || echo "no PR for current branch"`

## Task

`$ARGUMENTS` には対象 PR 番号が入る場合がある。空のときは Context にある現在ブランチの PR を対象とする（fetch スクリプトが内部で処理する）。

番号が指定されている場合は、`bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh --no-body "$ARGUMENTS"` でその PR のブランチ（`headRefName`）を確認する。`headRefName` が Context の「現在のブランチ」と異なる場合、そのまま進めると修正が別のブランチにコミット・push され、PR に入っていないコミットを挙げて「対応しました」と返信してしまう。スレッドの取得と対応方針の提示（ステップ 1〜2）は行ってよいが、ステップ 3 でコードを変更する前に、`git fetch origin <headRefName> && git switch <headRefName>` で PR のブランチに切り替えてよいかユーザーに確認する。作業ツリーに未コミットの変更がある場合は、その扱いも併せて確認する。切り替えない場合は、コード修正を伴う (a) のスレッドには返信も resolve もしない。

### 1. 未対応レビューコメントの取得

以下を実行する:

```
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/get-unresolved-comments.sh "$ARGUMENTS"
```

出力は未対応スレッドの JSON 配列。各要素は次のフィールドを持つ:

- `pr_number` — 対象 PR の番号（返信・resolve に渡す）
- `comment_id` — スレッド先頭コメントの数値 ID（返信・resolve に使う）
- `thread_id` — GraphQL ノード ID。GraphQL 経路（ローカル）でのみ入り、REST 経路（クラウド）では `null`。返信・resolve には使わない
- `path`, `line`, `start_line`, `side` — コードの位置情報
- `is_outdated` — true のとき、コメント後に該当箇所の diff が変わっている。指摘が解消されたとは限らない
- `comments` — 古い順の配列。各コメントは `comment_id` / `body` / `author` / `created_at` / `url` を持つ

配列が空のときは「未対応のレビューコメントは無い」と報告して終了する。

### 2. 対応方針の提示

各スレッドについて、以下の形でまとめる:

```
### Thread #<n> — `<path>:<line>` (<最初のコメント投稿者>)
**コメント**: <最初のコメント本文。長い場合は要約し、引用は > で示す>
**妥当性**: <同意 / 反対 / 要追加情報>
**対応区分**: <(a) 修正する / (b) 対応不要・議論の余地なし / (c) 議論の余地あり>
**対応方針**:
  - コード修正: <1 行で内容を記述、または "不要">
  - 返信案: <実際に投稿する返信の下書き>
  - resolve: <する（(a) / (b)）/ しない（(c)）>
```

スレッドには連番（`#1`, `#2`, ...）を付け、後段でユーザーが参照しやすくする。

`is_outdated: true` のスレッドは、outdated であることを理由に対応済みと見なさない。次の手順で区分を決める:

1. 現在のコードを読み、指摘内容が実際に解消されているか確認する（コードが移動している場合は `path` 以外も検索する）
2. 解消されている場合は、解消したコミットを `git log --oneline -- <path>` や `git log -L <start>,<end>:<path>` で特定する。区分は (b)「すでに対応済み」とし、返信案に特定したコミットの短縮ハッシュを書く
3. 解消されていない場合は、outdated でない場合と同じように (a) / (b) / (c) を判断する
4. 解消されているがコミットを特定できない場合、または解消されたか判断できない場合は、その旨を対応方針に書き、ユーザーに判断を求める。ハッシュを推測で書かない

最新のコメントが現在のユーザー自身によるものはスキップ候補（自身の発言が多い）。判断に迷う場合はユーザーに確認する。

すべてのスレッドを並べた後、「上記の対応方針で進めて良いですか？個別に修正点があれば指示してください。」と確認し、承認（または個別の調整指示）を待つ。

### 3. コード修正の適用

ユーザーがコード修正を承認したスレッドについて:

- 指示された `path`（と概ね `line`）に最小限の修正を加える
- 複数スレッドが同一ファイルを対象とする場合は、Read / Edit をまとめて実行し冗長な読み込みを避ける
- 無関係なコードを暗黙のうちに変更しない

ステップ 2 で「すでに対応済み」と確認した outdated スレッドは、コード修正をスキップする。

### 4. ローカル品質チェック (コード修正したときのみ)

コンテキスト（ユーザー指示、$ARGUMENTS、リポジトリの CLAUDE.md など）として実行すべき品質チェックコマンドが与えられている場合のみ実行する。指示が無ければこのステップはスキップする。

実行し、失敗したらステップ 3 に戻って繰り返す。

### 5. コミットと push (コード修正したときのみ)

- 関連するスレッドが密接なら 1 コミット。意図が異なるならクラスタごとに分ける
- コミットメッセージはリポジトリの言語・スタイルに合わせる
- 各コミットの直後に `git rev-parse --short HEAD` で短縮ハッシュを取得し、「スレッド番号 → そのスレッドの修正を含むコミットのハッシュ」の対応を記録する。ステップ 7 の返信ではスレッドごとにこの対応表のハッシュを使う（シェル変数は Bash 呼び出しをまたいで残らないため、値は自分で控えておく）
- `git push` の前に、`git branch --show-current` が対象 PR の `headRefName` と一致することを確認する。一致しなければ push せずにユーザーに報告する
- PR のブランチに `git push`

### 6. PR 本文の更新 (実装と乖離した場合のみ)

ステップ 3 のコード修正によって、PR 本文（Summary / Changes など）の説明と実装が食い違うようになった場合は、本文を更新する。次のような場合に該当する:

- レビュー対応で仕様や設計方針が変わった
- 当初の Summary に書いた内容と異なる実装になった
- Changes に新しい変更項目を追記すべき

逆に、コード修正なし・あるいは PR 本文の記述と無関係な微修正のみの場合はこのステップをスキップする。

更新が必要なら現状の本文を取得して差分を判断（`$ARGUMENTS` が空なら PR 番号を省略すると現在ブランチの PR が対象になる）:

```
bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh <PR_NUMBER> | jq -r .body
```

実装に合わせて更新後の本文を作り、heredoc で渡す:

```
bash ${CLAUDE_PLUGIN_ROOT}/scripts/pr-write.sh update-body <PR_NUMBER> <<'EOF'
<更新後の本文>
EOF
```

スコープは「実装と説明のずれを直す」に絞り、レビュー対応で発生していない要素は触らない。

なお `pr-write.sh update-body` は PR の本文以外（タイトル / ラベル / assignee）を一切変更しない。

### 7. 返信と resolve

各スレッドについて順番に処理する。`<PR_NUMBER>` と `<COMMENT_ID>` は、ステップ 1 の出力のそのスレッドの `pr_number` と `comment_id` を使う。resolve するかは「**他レビュアーから新たな議論が出る余地があるか**」で判断する（余地なし → resolve、余地あり → open のまま）。対応区分は次の 3 つ。

**(a) 指摘を修正した場合** — 修正内容を返信してから resolve:

```
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/reply-to-thread.sh <PR_NUMBER> <COMMENT_ID> <<'EOF'
<HASH> で対応しました。<必要なら一言補足>
EOF
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/resolve-thread.sh <PR_NUMBER> <COMMENT_ID>
```

`<HASH>` はステップ 5 で記録した、そのスレッドの修正を含むコミットの短縮ハッシュに置き換えて書く（heredoc は `<<'EOF'` で展開されないため、変数ではなく値そのものを書く）。返信文言はリポジトリの言語に合わせる（日本語の PR なら「<HASH> で対応」、英語の PR なら「Addressed in <HASH>」）。

**(b) 対応不要・議論の余地なし**（明らかな間違い / 誤解 / すでに対応済み / スコープ外など、**事実の提示で議論が終わる**ケース）— 事実を短く返信してから resolve:

```
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/reply-to-thread.sh <PR_NUMBER> <COMMENT_ID> <<'EOF'
<対応不要と判断した事実関係を 1〜2 文で>
EOF
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/resolve-thread.sh <PR_NUMBER> <COMMENT_ID>
```

**(c) 議論の余地あり** — 返信のみにとどめ、resolve は行わない。次のようなケースが該当:

- 設計判断・トレードオフが絡み、他レビュアーが原指摘に賛成しうる（判断による不採用）
- 妥当だが今回は見送り（別 PR で対応 / 優先度を下げる / 追加検討が必要 など）

```
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/reply-to-thread.sh <PR_NUMBER> <COMMENT_ID> <<'EOF'
<判断理由や見送り理由を 1〜2 文で。見送りの場合は今後の対応見込み（別 issue / 別 PR 等）も添える>
EOF
```

(c) のスレッドはレビュアーが同意や反論を表明できるよう open のまま残す。`resolve-thread.sh` は呼び出さない。

**(b) と (c) の見分け方**: 自分の返信が「**事実の提示**」で終わるなら (b)、「**判断の表明**」になるなら (c)。後者は第三者が「いや原指摘の方が良い」と参戦する余地があるため、author 側で打ち切らずレビュアーの判断を待つ。

### 8. 最終確認

fetch スクリプトを再実行する:

```
bash ${CLAUDE_PLUGIN_ROOT}/skills/resolve-review-feedback/scripts/get-unresolved-comments.sh "$ARGUMENTS"
```

空になったら完了として PR URL を報告する。スレッドが残っている場合は、残った理由（ステップ 7 (c) で意図的に open のままにした案件、ユーザーが対応を保留した、追加確認待ち、など）と併せて列挙する。

## Scripts

`scripts/` 配下のスクリプトは `gh api` を使う。SKILL 本体から隔離することで、`gh api:*` の広い許可をプラグインに与えずに済むようにしている。

取得・resolve は環境に応じて経路を自動で切り替える。Claude Code のクラウドセッションでは GraphQL が 403 になるため、まず REST の `ccr/review_threads` / `ccr/comments/{id}/resolve` を試し、使えない環境（ローカルなど。この 2 つは GitHub 本体に無い）では GraphQL にフォールバックする。返信は両環境とも REST。

- **`scripts/get-unresolved-comments.sh [PR_NUMBER]`** — 未対応レビュースレッドの JSON 配列を返す
- **`scripts/reply-to-thread.sh <PR_NUMBER> <COMMENT_ID>`** — 指定スレッドへ返信する（本文は stdin から渡す）
- **`scripts/resolve-thread.sh <PR_NUMBER> <COMMENT_ID>`** — 指定スレッドを resolve する

PR 情報の取得・本文更新は、プラグイン共通の `${CLAUDE_PLUGIN_ROOT}/scripts/pr-info.sh` / `pr-write.sh` を使う。

## Notes

- `comment_id` は数値。fetch の出力のスレッドの `pr_number` と `comment_id` をそのまま reply / resolve に渡す
- outdated は「コメント後に該当箇所が変わった」という意味でしかない。無関係なリファクタで outdated になり、指摘が残っていることもあるため、必ずステップ 2 の手順で確認する
- 返信 → resolve の順で実行すること。逆順でも動くが、GitHub UI 上で「先に resolve」のイベントが残り読みづらい
- 返信（REST の `comments/{id}/replies`）は対象コメントが最新コミット上に無くても動く。outdated でも返信は可能
- `get-unresolved-comments.sh` は引数が空 (`$ARGUMENTS` が空) のときに現在ブランチの PR にフォールバックする。`bash .../get-unresolved-comments.sh ""` のように空文字列を渡しても同じ挙動になる
- fetch スクリプトはレビュースレッドをすべて取得する。GraphQL 経路（ローカル）では 1 スレッド内のコメントは先頭 100 件までで、超えた場合は stderr に警告が出る。警告が出たらユーザーに「一部コメントが省略されている」ことを伝える
- `allowed-tools` のスクリプト許可は `${CLAUDE_PLUGIN_ROOT}` を使わないパターン（`bash */resolve-review-feedback/scripts/...`）で書いている。frontmatter の許可パターンでは変数が展開されない場合でも、展開後の絶対パスで実行したコマンドに一致させるため
