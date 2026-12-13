// 変わっていないジョブを前回の結果で飛ばす判定（Tier 3「変わっていないジョブを飛ばす」のテンプレート）。
//
// ワークフローの先頭の plan ジョブから actions/github-script で読み込み、後続の重いジョブを動かすかを
// ジョブごとに決める。使い方と落とし穴は、同じディレクトリの README.md を読む。
//
// 決め方（ジョブごと）:
// - そのジョブが最後に実際に動いて結果（成功・失敗）を出したコミットから、今のコミットまでの差分に、
//   CI が検査するファイル（config.paths）の変更があれば動かす。結果が1つも無ければ動かす
// - 変更が無く、前回が成功なら飛ばす（飛ばしたジョブは成功扱いになる）
// - 変更が無く、前回が失敗なら、そのジョブは動かさずに失敗を引き継ぐ（outputs.carried に入れる）
// - 今のコミットが前回の結果のコミットから先に進んでいない（force push で戻した・分岐させた）ときは動かす
// - draft の PR で走らせないジョブ（config.draftJobs に無いもの）は、draft の PR では失敗を引き継がない
// - pull_request 以外のイベント、再実行（run_attempt が 2 以上）、PR を作ったときと開き直したとき、
//   API の失敗のときは、すべて動かす
//
// 続けて push されたときに重いジョブが何度も始まってはキャンセルされないように、直前の実行が動いているか
// 終わったばかりなら、判定の前に待つ。待っている間に次の push が来れば、この実行は concurrency
// （cancel-in-progress: true）でキャンセルされ、重いジョブは始まらない。
//
// actions/github-script の require で読めるように、依存の無い CommonJS にしている。
"use strict";

/**
 * @typedef {object} Config
 * @property {Record<string, string>} jobs
 *   判定するジョブ。キーは outputs の名前（ジョブの id にそろえると読みやすい）、値はワークフローでの
 *   ジョブの name（Actions の API はジョブを name で返す。matrix のジョブは name に値が付くので対象外）
 * @property {string[]} paths
 *   CI が検査するファイル。ワークフローの on.pull_request.paths と同じ一覧にする。
 *   使える書き方は `*`・`**`・`?` と、先頭の `!`（除外）。後ろのパターンが優先される
 * @property {string[]} [draftJobs] draft の PR でも走らせるジョブのキー。既定はすべて
 * @property {number} [waitMs] 待つ時間。既定 40 秒（plan ジョブ全体が課金の 1 分に収まるように）
 * @property {number} [recentMs] 直前の実行がこの時間内に終わっていたら待つ。既定 60 秒
 * @property {number} [maxRuns] 過去の結果を探しにいく実行の数の上限。既定 20
 */

const DEFAULTS = { waitMs: 40_000, recentMs: 60_000, maxRuns: 20 };
/** compare の API が1回で返すファイルの上限。これに達したら、差分を全部は見られないので動かす */
const COMPARE_FILES_LIMIT = 300;

/**
 * GitHub の paths のパターン（`*`・`**`・`?`）を正規表現にする。ほかの書き方は判定を誤るので例外にする
 * @param {string} pattern
 */
function patternToRegExp(pattern) {
  if (/[[\]{}+]/.test(pattern)) {
    throw new Error(`扱えない paths のパターン: ${pattern}（使えるのは * ** ? と先頭の !）`);
  }
  let source = "";
  for (let i = 0; i < pattern.length; i++) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      // `**/` は 0 個以上のディレクトリ、それ以外の `**` は `/` を含む任意の文字列
      if (pattern[i + 2] === "/") {
        source += "(?:.*/)?";
        i += 2;
      } else {
        source += ".*";
        i += 1;
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.^$|()\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

/**
 * パスが CI が検査するファイルに当たるか。GitHub の paths と同じく、後ろのパターンが優先される
 * @param {string} file
 * @param {string[]} patterns
 */
function isRelevant(file, patterns) {
  let relevant = false;
  for (const pattern of patterns) {
    const negated = pattern.startsWith("!");
    if (patternToRegExp(negated ? pattern.slice(1) : pattern).test(file)) relevant = !negated;
  }
  return relevant;
}

/**
 * compare の API（`前回...今`）の結果から、CI が検査するファイルの変更があるかを返す。
 * 3点の比較は共通の祖先からの差分しか返さないので、今のコミットが前回から先に進んでいない
 * （force push で古いコミットに戻した・分岐させた）ときは、差分が空でも変更ありとみなす。
 * ファイルの一覧が無い・上限に達しているときも、判定できないので変更ありとみなす
 * @param {{ status?: string, files?: { filename: string, previous_filename?: string }[] }} comparison
 * @param {string[]} patterns
 */
function changedSince(comparison, patterns) {
  if (comparison.status !== "ahead" && comparison.status !== "identical") return true;
  const files = comparison.files;
  if (files == null || files.length >= COMPARE_FILES_LIMIT) return true;
  return files.some(
    (f) =>
      isRelevant(f.filename, patterns) ||
      (f.previous_filename != null && isRelevant(f.previous_filename, patterns)),
  );
}

/**
 * 直前の実行（自分以外）が動いているか、終わったばかりなら true
 * @param {{ id: number, status: string | null, updated_at: string }[]} runs
 * @param {number} currentRunId
 * @param {number} now
 * @param {number} recentMs
 */
function shouldWait(runs, currentRunId, now, recentMs) {
  return runs.some(
    (run) =>
      run.id !== currentRunId &&
      (run.status !== "completed" || now - Date.parse(run.updated_at) < recentMs),
  );
}

/**
 * 新しい順に並んだ実行とそのジョブから、ジョブごとに最後に実際に動いて結果を出したものを返す。
 * 飛ばしたジョブ（skipped）とキャンセルされたジョブは結果に数えない
 * @param {{ head_sha: string, html_url: string, jobs: { name: string, conclusion: string | null }[] }[]} runs
 * @param {Record<string, string>} jobs
 * @returns {Record<string, { sha: string, conclusion: "success" | "failure", url: string } | undefined>}
 */
function lastResults(runs, jobs) {
  /** @type {Record<string, { sha: string, conclusion: "success" | "failure", url: string } | undefined>} */
  const results = {};
  for (const [key, name] of Object.entries(jobs)) {
    for (const run of runs) {
      const job = run.jobs.find((j) => j.name === name);
      if (job?.conclusion === "success" || job?.conclusion === "failure") {
        results[key] = { sha: run.head_sha, conclusion: job.conclusion, url: run.html_url };
        break;
      }
    }
  }
  return results;
}

/**
 * @param {{ conclusion: "success" | "failure" } | undefined} last
 * @param {boolean | undefined} changed 前回の結果のコミットから、CI が検査するファイルの変更があるか
 * @returns {"run" | "skip" | "carry"}
 */
function decide(last, changed) {
  if (last == null || changed !== false) return "run";
  return last.conclusion === "success" ? "skip" : "carry";
}

/** @param {Config} config */
function validateConfig(config) {
  if (config == null || typeof config.jobs !== "object" || !Array.isArray(config.paths)) {
    throw new Error("config には jobs（キー → ジョブの name）と paths（パターンの配列）が要る");
  }
  for (const pattern of config.paths) patternToRegExp(pattern.replace(/^!/, ""));
  for (const key of config.draftJobs ?? []) {
    if (!(key in config.jobs)) throw new Error(`draftJobs の ${key} が jobs に無い`);
  }
}

/**
 * @param {Record<string, string>} jobs
 * @param {Record<string, "run" | "skip" | "carry">} decisions
 * @param {string} carried
 * @param {{ setOutput: (name: string, value: string) => void }} core
 */
function setOutputs(jobs, decisions, carried, core) {
  for (const key of Object.keys(jobs)) core.setOutput(key, String(decisions[key] === "run"));
  core.setOutput("carried", carried);
}

/**
 * actions/github-script から呼ぶ入口。runAttempt・wait・now はテストで差し替える
 * @param {{
 *   github: any,
 *   context: any,
 *   core: { info: (m: string) => void, warning: (m: string) => void, setOutput: (n: string, v: string) => void },
 *   config: Config,
 *   runAttempt?: number,
 *   wait?: (ms: number) => Promise<void>,
 *   now?: () => number,
 * }} args
 */
async function plan({
  github,
  context,
  core,
  config,
  runAttempt = Number(process.env.GITHUB_RUN_ATTEMPT ?? "1"),
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = Date.now,
}) {
  // 設定の誤りは、すべて動かして隠すのではなく、plan を落として気づけるようにする
  validateConfig(config);
  const { jobs, paths } = config;
  const { waitMs, recentMs, maxRuns } = { ...DEFAULTS, ...config };
  const draftJobs = new Set(config.draftJobs ?? Object.keys(jobs));

  /** @param {string} reason */
  const runAll = (reason) => {
    core.info(`すべてのジョブを動かす: ${reason}`);
    setOutputs(jobs, Object.fromEntries(Object.keys(jobs).map((key) => [key, "run"])), "", core);
  };

  if (context.eventName !== "pull_request") return runAll(`${context.eventName} のイベント`);
  if (runAttempt > 1) return runAll("再実行");
  const action = context.payload.action;
  // 同じブランチで前に開いていた別の PR（base が違うかもしれない）の結果を使わないように
  if (action === "opened" || action === "reopened") return runAll(`PR の ${action}`);

  const { owner, repo } = context.repo;
  const pullRequest = context.payload.pull_request;
  const headSha = pullRequest.head.sha;
  const headRepo = pullRequest.head.repo?.full_name;
  const draft = pullRequest.draft === true;
  try {
    const { data: current } = await github.rest.actions.getWorkflowRun({
      owner,
      repo,
      run_id: context.runId,
    });
    const listRuns = async () =>
      (
        await github.rest.actions.listWorkflowRuns({
          owner,
          repo,
          workflow_id: current.workflow_id,
          branch: pullRequest.head.ref,
          event: "pull_request",
          per_page: maxRuns + 1,
        })
      ).data.workflow_runs.filter(
        (/** @type {{ id: number, head_repository?: { full_name?: string } }} */ run) =>
          run.id !== context.runId &&
          // fork の PR は head のブランチ名（main など）がほかの fork と重なるので、head のリポジトリでも絞る
          (headRepo == null || run.head_repository?.full_name === headRepo),
      );

    if (shouldWait(await listRuns(), context.runId, now(), recentMs)) {
      core.info(
        `直前の実行が動いているか終わったばかりなので ${waitMs / 1000} 秒待つ（続けて push されたら、この実行はキャンセルされる）`,
      );
      await wait(waitMs);
    }

    const completed = (await listRuns())
      .slice(0, maxRuns)
      .filter((/** @type {{ status: string | null }} */ run) => run.status === "completed");
    const runs = await Promise.all(
      completed.map(
        async (/** @type {{ id: number, head_sha: string, html_url: string }} */ run) => {
          const { data } = await github.rest.actions.listJobsForWorkflowRun({
            owner,
            repo,
            run_id: run.id,
            per_page: 100,
          });
          return { head_sha: run.head_sha, html_url: run.html_url, jobs: data.jobs };
        },
      ),
    );
    const results = lastResults(runs, jobs);

    // 前回の結果のコミットごとに、今のコミットまでに CI が検査するファイルの変更があるか
    const bases = [
      ...new Set(Object.values(results).flatMap((last) => (last == null ? [] : [last.sha]))),
    ];
    const changedBases = new Map(
      await Promise.all(
        bases.map(async (base) => {
          if (base === headSha) return /** @type {const} */ ([base, false]);
          const { data } = await github.rest.repos.compareCommitsWithBasehead({
            owner,
            repo,
            basehead: `${base}...${headSha}`,
            per_page: 100,
          });
          return /** @type {const} */ ([base, changedSince(data, paths)]);
        }),
      ),
    );

    /** @type {Record<string, "run" | "skip" | "carry">} */
    const decisions = {};
    for (const [key, name] of Object.entries(jobs)) {
      const last = results[key];
      decisions[key] =
        draft && !draftJobs.has(key)
          ? "run" // draft ではワークフローの if が止めるので、ここでは決めない（失敗も引き継がない）
          : decide(last, last == null ? undefined : changedBases.get(last.sha));
      core.info(
        `${name}: ${decisions[key]}（前回の結果: ${last == null ? "なし" : `${last.conclusion} @ ${last.sha.slice(0, 7)}`}）`,
      );
    }

    const carried = Object.entries(jobs)
      .filter(([key]) => decisions[key] === "carry")
      .map(
        ([key, name]) => `${name}（${results[key]?.sha.slice(0, 7)} で失敗: ${results[key]?.url}）`,
      );
    setOutputs(jobs, decisions, carried.join(" / "), core);
  } catch (error) {
    // 判定できないときは、飛ばして見逃すより動かすほうに倒す
    core.warning(
      `過去の実行を読めなかった: ${error instanceof Error ? error.message : String(error)}`,
    );
    runAll("判定できない");
  }
}

/**
 * ワークフローの YAML から on.pull_request.paths の一覧を取り出す（config.paths との突き合わせのテスト用）。
 * YAML のパーサーを使わない簡易版で、`pull_request:` の下にブロック形式（`- パターン` の行）で書いた
 * paths だけを読む。読めなければ null を返す
 * @param {string} workflowText
 */
function pullRequestPathsFromWorkflow(workflowText) {
  const lines = workflowText.split("\n");
  const prIndex = lines.findIndex((line) => /^\s*pull_request:\s*(#.*)?$/.test(line));
  if (prIndex < 0) return null;
  const prIndent = lines[prIndex].search(/\S/);
  for (let i = prIndex + 1; i < lines.length; i++) {
    const line = lines[i];
    if (line.trim() === "" || line.trim().startsWith("#")) continue;
    const indent = line.search(/\S/);
    if (indent <= prIndent) return null;
    const match = /^(\s*)paths:\s*(&\S+)?\s*(#.*)?$/.exec(line);
    if (match == null) continue;
    /** @type {string[]} */
    const paths = [];
    for (const item of lines.slice(i + 1)) {
      if (item.trim() === "" || item.trim().startsWith("#")) continue;
      const entry = /^\s*-\s+(["']?)(.+?)\1\s*(#.*)?$/.exec(item);
      // YAML ではリストの `-` を paths: と同じ深さに書いてもよい。それより浅ければ paths の外
      if (entry == null || item.search(/\S/) < match[1].length) break;
      paths.push(entry[2]);
    }
    return paths;
  }
  return null;
}

module.exports = {
  changedSince,
  decide,
  isRelevant,
  lastResults,
  patternToRegExp,
  plan,
  pullRequestPathsFromWorkflow,
  shouldWait,
};
