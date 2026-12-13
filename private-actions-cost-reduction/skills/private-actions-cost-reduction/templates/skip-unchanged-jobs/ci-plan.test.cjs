// ci-plan.cjs のテスト。依存は無く、Node.js 18 以上の標準のテストランナーで動く: node --test ci-plan.test.cjs
"use strict";

const assert = require("node:assert/strict");
const { describe, it } = require("node:test");
const {
  changedSince,
  decide,
  isRelevant,
  lastResults,
  patternToRegExp,
  plan,
  pullRequestPathsFromWorkflow,
  shouldWait,
} = require("./ci-plan.cjs");

const JOBS = { check: "build / test", integration: "integration", images: "images" };
const PATHS = ["src/**", "package.json", "**.md", "!docs/**"];
const CONFIG = { jobs: JOBS, paths: PATHS, draftJobs: ["check"] };

describe("isRelevant（GitHub の paths と同じ意味）", () => {
  it("`dir/**` はその下のすべてのファイルに当たる", () => {
    assert.equal(isRelevant("src/a/b.ts", ["src/**"]), true);
    assert.equal(isRelevant("src", ["src/**"]), false);
    assert.equal(isRelevant("srcx/a.ts", ["src/**"]), false);
  });

  it("`*` は `/` をまたがず、`**` はまたぐ", () => {
    assert.equal(isRelevant("a.json", ["*.json"]), true);
    assert.equal(isRelevant("dir/a.json", ["*.json"]), false);
    assert.equal(isRelevant("dir/a.md", ["**.md"]), true);
    assert.equal(isRelevant("a.md", ["**/*.md"]), true);
    assert.equal(isRelevant("x/y/a.md", ["**/*.md"]), true);
  });

  it("`?` は `/` 以外の1文字に当たる", () => {
    assert.equal(isRelevant("v1.txt", ["v?.txt"]), true);
    assert.equal(isRelevant("v10.txt", ["v?.txt"]), false);
  });

  it("`.` などは文字どおりに扱う", () => {
    assert.equal(isRelevant("packageXjson", ["package.json"]), false);
  });

  it("後ろのパターンが優先され、`!` で除外できる", () => {
    assert.equal(isRelevant("docs/a.md", PATHS), false);
    assert.equal(isRelevant("README.md", PATHS), true);
    assert.equal(isRelevant("docs/a.md", ["!docs/**", "**.md"]), true);
  });

  it("扱えない書き方は例外にする", () => {
    assert.throws(() => patternToRegExp("src/{a,b}/**"));
    assert.throws(() => patternToRegExp("[ab].txt"));
  });
});

describe("changedSince", () => {
  it("先に進んでいて、CI が検査するファイルが変わっていなければ false", () => {
    assert.equal(changedSince({ status: "ahead", files: [{ filename: "docs/a.md" }] }, PATHS), false);
  });

  it("先に進んでいて、CI が検査するファイルが変わっていれば true", () => {
    assert.equal(changedSince({ status: "ahead", files: [{ filename: "src/a.ts" }] }, PATHS), true);
  });

  it("改名は元のパスも見る", () => {
    const files = [{ filename: "docs/a.ts", previous_filename: "src/a.ts" }];
    assert.equal(changedSince({ status: "ahead", files }, PATHS), true);
  });

  it("force push で戻した（behind）・分岐させた（diverged）ときは、差分が空でも true", () => {
    assert.equal(changedSince({ status: "behind", files: [] }, PATHS), true);
    assert.equal(changedSince({ status: "diverged", files: [{ filename: "docs/a.md" }] }, PATHS), true);
  });

  it("ファイルの一覧が無い・上限に達しているときは true", () => {
    assert.equal(changedSince({ status: "ahead" }, PATHS), true);
    const files = Array.from({ length: 300 }, (_, i) => ({ filename: `docs/${i}.md` }));
    assert.equal(changedSince({ status: "ahead", files }, PATHS), true);
  });
});

describe("shouldWait", () => {
  const now = Date.parse("2026-01-01T01:00:00Z");

  it("自分以外の実行が動いているか、60 秒以内に終わっていれば待つ", () => {
    assert.equal(shouldWait([{ id: 1, status: "queued", updated_at: "2026-01-01T00:00:00Z" }], 2, now, 60_000), true);
    assert.equal(shouldWait([{ id: 1, status: "completed", updated_at: "2026-01-01T00:59:30Z" }], 2, now, 60_000), true);
  });

  it("それより前に終わっていれば待たない。自分自身は数えない", () => {
    assert.equal(shouldWait([{ id: 1, status: "completed", updated_at: "2026-01-01T00:58:00Z" }], 2, now, 60_000), false);
    assert.equal(shouldWait([{ id: 2, status: "in_progress", updated_at: "2026-01-01T01:00:00Z" }], 2, now, 60_000), false);
  });
});

describe("lastResults と decide", () => {
  const run = (sha, jobs) => ({ head_sha: sha, html_url: `https://example.test/${sha}`, jobs });

  it("ジョブごとに、最後に実際に動いて成功か失敗したものを選ぶ（skipped と cancelled は数えない）", () => {
    const results = lastResults(
      [
        run("c", [
          { name: JOBS.check, conclusion: "skipped" },
          { name: JOBS.integration, conclusion: "cancelled" },
        ]),
        run("b", [
          { name: JOBS.check, conclusion: "failure" },
          { name: JOBS.integration, conclusion: "success" },
        ]),
        run("a", [{ name: JOBS.check, conclusion: "success" }]),
      ],
      JOBS,
    );
    assert.deepEqual(results, {
      check: { sha: "b", conclusion: "failure", url: "https://example.test/b" },
      integration: { sha: "b", conclusion: "success", url: "https://example.test/b" },
    });
  });

  it("結果が無い・変更がある → run、変更が無く成功 → skip、変更が無く失敗 → carry", () => {
    assert.equal(decide(undefined, undefined), "run");
    assert.equal(decide({ conclusion: "success" }, true), "run");
    assert.equal(decide({ conclusion: "success" }, false), "skip");
    assert.equal(decide({ conclusion: "failure" }, false), "carry");
  });
});

describe("pullRequestPathsFromWorkflow", () => {
  it("on.pull_request.paths のブロック形式の一覧を読む", () => {
    const yaml = [
      "on:",
      "  push:",
      "    paths:",
      "      - push-only/**",
      "  pull_request:",
      "    branches: [main]",
      "    paths:",
      "      - src/**",
      '      - "package.json" # コメント',
      "      - '!docs/**'",
      "  workflow_dispatch:",
      "jobs: {}",
    ].join("\n");
    assert.deepEqual(pullRequestPathsFromWorkflow(yaml), ["src/**", "package.json", "!docs/**"]);
  });

  it("`-` を paths: と同じ深さに書いた一覧も読む", () => {
    const yaml = ["on:", "  pull_request:", "    paths:", "    - src/**", "    - a.json", "jobs: {}"].join("\n");
    assert.deepEqual(pullRequestPathsFromWorkflow(yaml), ["src/**", "a.json"]);
  });

  it("pull_request に paths が無ければ null", () => {
    assert.equal(pullRequestPathsFromWorkflow("on:\n  pull_request:\n  push:\n    paths:\n      - a\n"), null);
  });
});

describe("plan", () => {
  const NOW = Date.parse("2026-01-01T01:00:00Z");
  const HEAD = "head";
  const allJobs = (conclusion) => Object.values(JOBS).map((name) => ({ name, conclusion }));

  /**
   * 過去の実行と compare の結果を持つ偽の GitHub クライアントで plan を動かし、outputs と待った時間を返す
   */
  async function runPlan({
    runs = [],
    compare = {},
    action = "synchronize",
    draft = false,
    runAttempt = 1,
    fail = false,
    eventName = "pull_request",
    config = CONFIG,
  } = {}) {
    const outputs = {};
    const waits = [];
    const github = {
      rest: {
        actions: {
          getWorkflowRun: async () => {
            if (fail) throw new Error("boom");
            return { data: { workflow_id: 1 } };
          },
          listWorkflowRuns: async () => ({
            data: {
              workflow_runs: [
                { id: 999, head_sha: HEAD, status: "in_progress", updated_at: "2026-01-01T01:00:00Z" },
                ...runs.map((r) => ({
                  status: "completed",
                  updated_at: "2026-01-01T00:00:00Z",
                  html_url: `https://example.test/${r.id}`,
                  head_repository: { full_name: "o/r" },
                  ...r,
                })),
              ],
            },
          }),
          listJobsForWorkflowRun: async ({ run_id }) => ({
            data: { jobs: runs.find((r) => r.id === run_id)?.jobs ?? [] },
          }),
        },
        repos: {
          compareCommitsWithBasehead: async ({ basehead }) => ({ data: compare[basehead] }),
        },
      },
    };
    const core = {
      info: () => {},
      warning: () => {},
      setOutput: (key, value) => {
        outputs[key] = value;
      },
    };
    const context = {
      eventName,
      repo: { owner: "o", repo: "r" },
      runId: 999,
      payload: {
        action,
        pull_request: { head: { sha: HEAD, ref: "b", repo: { full_name: "o/r" } }, draft },
      },
    };
    await plan({
      github,
      context,
      core,
      config,
      runAttempt,
      now: () => NOW,
      wait: async (ms) => {
        waits.push(ms);
      },
    });
    return { outputs, waits };
  }

  const ALL_RUN = { check: "true", integration: "true", images: "true", carried: "" };

  it("前回の成功から CI が検査しないファイルだけが変わったなら、すべて飛ばす", async () => {
    const { outputs, waits } = await runPlan({
      runs: [{ id: 1, head_sha: "a", jobs: allJobs("success") }],
      compare: { [`a...${HEAD}`]: { status: "ahead", files: [{ filename: "docs/a.md" }] } },
    });
    assert.deepEqual(outputs, { check: "false", integration: "false", images: "false", carried: "" });
    assert.deepEqual(waits, []);
  });

  it("force push で前回の成功より古いコミットに戻したら、差分が空でもすべて動かす", async () => {
    const { outputs } = await runPlan({
      runs: [{ id: 1, head_sha: "a", jobs: allJobs("success") }],
      compare: { [`a...${HEAD}`]: { status: "behind", files: [] } },
    });
    assert.deepEqual(outputs, ALL_RUN);
  });

  it("前回の失敗から変わっていなければ、動かさずに失敗を引き継ぐ", async () => {
    const { outputs } = await runPlan({ runs: [{ id: 1, head_sha: HEAD, jobs: allJobs("failure") }] });
    assert.equal(outputs.check, "false");
    assert.match(outputs.carried, /build \/ test/);
    assert.match(outputs.carried, /https:\/\/example\.test\/1/);
  });

  it("draft の PR では、draftJobs に無いジョブの失敗を引き継がない", async () => {
    const { outputs } = await runPlan({
      draft: true,
      runs: [
        {
          id: 1,
          head_sha: HEAD,
          jobs: [
            { name: JOBS.check, conclusion: "success" },
            { name: JOBS.integration, conclusion: "failure" },
            { name: JOBS.images, conclusion: "failure" },
          ],
        },
      ],
    });
    assert.deepEqual(outputs, { check: "false", integration: "true", images: "true", carried: "" });
  });

  it("別のリポジトリ（fork）の同じ名前のブランチの結果は使わない", async () => {
    const { outputs } = await runPlan({
      runs: [{ id: 1, head_sha: HEAD, head_repository: { full_name: "fork/r" }, jobs: allJobs("success") }],
    });
    assert.deepEqual(outputs, ALL_RUN);
  });

  it("直前の実行が終わったばかりなら、待ってから決める", async () => {
    const { waits } = await runPlan({
      runs: [{ id: 1, head_sha: "a", updated_at: "2026-01-01T00:59:50Z", jobs: allJobs("cancelled") }],
    });
    assert.deepEqual(waits, [40_000]);
  });

  for (const [label, options] of [
    ["pull_request 以外のイベント", { eventName: "push" }],
    ["再実行", { runAttempt: 2 }],
    ["PR を作ったとき", { action: "opened" }],
    ["PR を開き直したとき", { action: "reopened" }],
    ["API が失敗したとき", { fail: true }],
  ]) {
    it(`${label}は、前回の結果に関わらずすべて動かす`, async () => {
      const { outputs } = await runPlan({
        runs: [{ id: 1, head_sha: HEAD, jobs: allJobs("success") }],
        ...options,
      });
      assert.deepEqual(outputs, ALL_RUN);
    });
  }

  it("設定の誤りは例外にする（すべて動かして隠さない）", async () => {
    await assert.rejects(runPlan({ config: { jobs: JOBS, paths: ["src/{a,b}/**"] } }));
    await assert.rejects(runPlan({ config: { jobs: JOBS, paths: PATHS, draftJobs: ["nope"] } }));
  });
});
