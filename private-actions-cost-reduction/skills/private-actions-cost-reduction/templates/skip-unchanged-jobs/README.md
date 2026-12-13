# 変わっていないジョブを前回の結果で飛ばす（テンプレート）

`measures.md` の Tier 3「3-5. 変わっていないジョブを前回の結果で飛ばす」を入れるときのテンプレート。

| ファイル | 中身 |
|---|---|
| `ci-plan.cjs` | 判定のスクリプト。依存は無く、`actions/github-script` から `require` で読む |
| `ci-plan.test.cjs` | `ci-plan.cjs` のテスト。`node --test ci-plan.test.cjs` で動く |

## 何をするか

ワークフローの先頭に `plan` ジョブを置き、後続の重いジョブを動かすかをジョブごとに決める。

- そのジョブが **最後に実際に動いて結果を出したコミット** から今のコミットまでに、CI が検査するファイル（`on.pull_request.paths` と同じ一覧）が変わっていなければ、前回の結果を使う。
  - 前回が成功なら飛ばす（飛ばしたジョブは成功扱いになる）。
  - 前回が失敗なら動かさず、`carried failure` のジョブを赤にして失敗を引き継ぐ。
- 直前の実行が動いているか 60 秒以内に終わっていれば、判定の前に 40 秒待つ。続けて push されたら、`concurrency` の `cancel-in-progress: true` でこの実行ごとキャンセルされ、重いジョブは最後の 1 回しか始まらない。
- 次のときは、すべて動かす：`pull_request` 以外のイベント、再実行（Re-run all jobs）、PR を作ったときと開き直したとき、今のコミットが前回の結果から先に進んでいないとき（force push で戻した・分岐させた）、API で判定できないとき。

## 入れ方

1. `ci-plan.cjs` をリポジトリにコピーする（例：`.github/scripts/ci-plan.cjs`）。テストを流せるなら `ci-plan.test.cjs` も同じ場所に置く。
2. ワークフローに `plan` ジョブと `carried-failure` ジョブを足し、重いジョブに `needs: plan` と `if:` を付ける（下の例）。
   - `actions/checkout` と `actions/github-script` は、その時点の最新版をコミット SHA で固定する（例の SHA は書いた時点のもの）。
   - `config.paths` は `on.pull_request.paths` と同じ一覧にする。`paths` が無いワークフローでは、CI が検査するファイルを洗い出して書く。
   - `config.jobs` の値は、ワークフローのジョブの `name`（無ければジョブの id）と完全に一致させる。matrix のジョブは名前に値が付くので対象にしない。
3. 一覧のずれを防ぐテストを足す（下の「一覧の突き合わせ」）。
4. 動作を確かめる（下の「動作の確認」）。

```yaml
on:
  pull_request:
    types: [opened, synchronize, reopened, ready_for_review]
    paths:
      - src/**
      - package.json
      - pnpm-lock.yaml
      - .github/workflows/ci.yml
      - .github/scripts/ci-plan.cjs

permissions:
  contents: read

concurrency:
  group: ${{ github.workflow }}-${{ github.event_name == 'pull_request' && github.ref || github.run_id }}
  # 待っている plan ごと古い実行をキャンセルするために必要
  cancel-in-progress: true

jobs:
  plan:
    name: plan
    runs-on: ubuntu-slim
    # 通常は 15 秒ほど。続けて push されたときは 40 秒待つので 1 分弱
    timeout-minutes: 5
    permissions:
      contents: read
      # 過去の実行とジョブの結果を読む
      actions: read
    outputs:
      test: ${{ steps.plan.outputs.test }}
      integration: ${{ steps.plan.outputs.integration }}
      carried: ${{ steps.plan.outputs.carried }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
          sparse-checkout: .github/scripts/ci-plan.cjs
          sparse-checkout-cone-mode: false
      - uses: actions/github-script@3a2844b7e9c422d3c10d287c895573f7108da1b3 # v9.0.0
        id: plan
        with:
          script: |
            const { plan } = require("./.github/scripts/ci-plan.cjs");
            await plan({
              github,
              context,
              core,
              config: {
                // outputs の名前 → ジョブの name
                jobs: { test: "test", integration: "integration" },
                // on.pull_request.paths と同じ一覧
                paths: [
                  "src/**",
                  "package.json",
                  "pnpm-lock.yaml",
                  ".github/workflows/ci.yml",
                  ".github/scripts/ci-plan.cjs",
                ],
                // draft の PR でも走らせるジョブ（integration は draft では走らせない）
                draftJobs: ["test"],
              },
            });

  # 前回失敗したジョブを、CI が検査するファイルを変えずに飛ばしたときに、失敗を引き継いで赤にする
  # （飛ばしたジョブは成功扱いになるため）
  carried-failure:
    name: carried failure
    needs: plan
    if: needs.plan.outputs.carried != ''
    runs-on: ubuntu-slim
    timeout-minutes: 5
    steps:
      - name: Report the carried failure
        env:
          CARRIED: ${{ needs.plan.outputs.carried }}
        run: |
          echo "::error::前回の失敗から CI が検査するファイルが変わっていないので、動かさずに失敗を引き継いだ: $CARRIED。直したら push する。一時的な失敗なら Re-run all jobs で全部動かす（Re-run failed jobs では動かない）"
          exit 1

  test:
    name: test
    needs: plan
    if: needs.plan.outputs.test == 'true'
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - run: echo "重いジョブ"

  integration:
    name: integration
    needs: plan
    if: needs.plan.outputs.integration == 'true' && github.event.pull_request.draft == false
    runs-on: ubuntu-latest
    timeout-minutes: 15
    steps:
      - run: echo "重いジョブ"
```

## 一覧の突き合わせ

`config.paths` と `on.pull_request.paths` がずれると、CI が検査するファイルの変更を見逃して飛ばす。プロジェクトのテストランナーで、次のような突き合わせのテストを入れる（Node.js の標準のテストランナーの例）。テストから読めるように、`config` はワークフローの中に書かず、別のファイル（例：`.github/scripts/ci-plan.config.cjs`）に出して、ワークフローとテストの両方から読むとよい。その場合は、`plan` ジョブの `sparse-checkout` にそのファイルも加え、`config: require("./.github/scripts/ci-plan.config.cjs")` のように渡す。

```js
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const { it } = require("node:test");
const { pullRequestPathsFromWorkflow } = require("./ci-plan.cjs");
const config = require("./ci-plan.config.cjs");

it("config.paths は on.pull_request.paths と同じ", () => {
  const workflow = readFileSync(".github/workflows/ci.yml", "utf8");
  assert.deepEqual(config.paths, pullRequestPathsFromWorkflow(workflow));
});
```

`pullRequestPathsFromWorkflow` は YAML のパーサーを使わない簡易版で、`pull_request:` の下にブロック形式（`- パターン` の行）で書いた `paths` だけを読む。

## 動作の確認

draft の PR で、少なくとも次の 3 回を確かめる（`plan` のログに判定が出る）。

1. CI が検査するファイルを変えたコミット：待たずに重いジョブが動く。
2. 1 が終わって 60 秒以上たってから、CI が検査しないファイル（ドキュメントなど）だけのコミット：重いジョブが飛ばされる。
3. CI が検査するファイルを変えたコミットを push し、重いジョブが始まった直後に、CI が検査しないファイルだけのコミットを push する：前の実行はキャンセルされ、後の実行は 40 秒待ってから重いジョブを 1 回だけ動かす。

## 落とし穴

この形にするまでに見つかった落とし穴。テンプレートはこれらを避けている。自前で書く場合も同じことに気をつける。

- **比べるのは「実際に動いたジョブ」の結果にする。** 実行単位の成功で比べると、draft の PR で `test` だけが動いた実行を「成功」とみなし、ready にしたときに一度も動いていない `integration` を飛ばしてしまう。飛ばした（skipped）・キャンセルされたジョブは結果に数えない。
- **直前の push（`github.event.before`）と比べない。** 直前のコードの実行がキャンセルされていると、どのコミットも検証されないまま緑になる。
- **compare の API は 3 点の比較で、共通の祖先からの差分しか返さない。** force push で古いコミットに戻すと `status: behind`・`files: []` が返り、差分が無いように見える。`status` が `ahead`・`identical` 以外なら変更ありとして動かす。2 点の比較（`A..B`）は API では使えない。
- **失敗を引き継ぐときは、飛ばさずに赤にする。** 飛ばしたジョブは成功扱いになり、失敗が隠れる。
- **Re-run failed jobs では plan が動き直さない。** 失敗したジョブ（`carried failure`）とそれに依存するジョブだけが動き、成功した `plan` の outputs をそのまま使うので、また赤になる。一時的な失敗は Re-run all jobs で再実行する（`run_attempt` が 2 以上ならすべて動かす）。
- **PR を作り直すと、同じブランチの前の PR の結果が残っている。** 前の PR は base が違うかもしれないので、`opened`・`reopened` ではすべて動かす。fork の PR は head のブランチ名（`main` など）がほかの fork と重なるので、head のリポジトリでも絞る。
- **`pull_request` の実行は base とのマージ結果を検査するが、判定は head のコミットどうしで比べる。** PR のあとに base が進み、CI が検査しないファイルだけを push した場合は、マージ後の組み合わせを確かめない（base を取り込めば、その差分で動く）。
- **必須チェック（required checks）に `plan` と `carried failure` も入れる。** 飛ばしたジョブは成功扱いになるので、`plan` がキャッチの外（checkout や require、タイムアウト）で落ちて後続がすべて skipped になったとき、`plan` が必須でないとマージできてしまう。
- **待つ時間は課金の 1 分に収める。** 課金はジョブごとに 1 分単位で切り上げるので、1 分に満たないジョブの中で待っても費用は増えない。ただし API が遅いと 1 分を超えて 2 分ぶんになる。`plan` は単価の安い `ubuntu-slim` で動かす。
- **`concurrency` の `cancel-in-progress: true` は消さない。** 待っている `plan` ごと古い実行をキャンセルするのがこの仕組みの肝。`false` にすると、実行中の古い実行が最後まで走る。
- **`paths` の一覧を 2 か所に持つことになる。** ワークフローの `paths` はファイルから読めないため。突き合わせのテストでずれを防ぐ。
