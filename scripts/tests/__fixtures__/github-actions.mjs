// The release scripts' stand-in for GitHub: the part of its REST API they use, over HTTP on
// loopback, holding workflow runs with their attempts, refs, commits and issues. A dispatch
// makes a run and a re-run a new attempt, as there. `scripts/tests/live/github-actions.live.mjs`
// asserts the same shapes against api.github.com.

import { createServer } from "node:http";

const REPO = "/repos/acme/telo";

export async function startGitHub() {
  const state = { runs: [], refs: [], commits: new Map(), issues: [], unreadable: new Set(), lost: new Set(), nextId: 100 };
  const page = (items, query) => {
    const size = Number(query.get("per_page") ?? 30);
    return items.slice((Number(query.get("page") ?? 1) - 1) * size).slice(0, size);
  };
  const last = (run) => run.attempts.at(-1);
  const shown = ({ attempts, file, ...run }) => ({ ...run, run_attempt: attempts.length, status: attempts.at(-1).status, conclusion: attempts.at(-1).conclusion, updated_at: attempts.at(-1).ended ?? run.created_at });

  const routes = [
    ["GET", /^\/actions\/workflows\/([^/]+)\/runs$/, ([file], query) => {
      const since = query.get("created")?.replace(/^>=/, "") ?? "";
      const runs = state.runs.filter((run) => run.file === file && (!query.get("branch") || run.head_branch === query.get("branch")) && (!query.get("event") || run.event === query.get("event")) && run.created_at >= since);
      return { workflow_runs: page(runs.map(shown), query) };
    }],
    ["POST", /^\/actions\/workflows\/([^/]+)\/dispatches$/, ([file], _query, { ref, inputs }) => {
      const titles = { "cli-standalone-release.yml": "Standalone CLI", "publish-docker.yml": `Docker images (${inputs.images})`, "vscode-release.yml": "VS Code extension" };
      if (!state.lost.has(file)) state.runs.push({ id: state.nextId++, file, event: "workflow_dispatch", head_branch: ref, head_sha: "tip", display_title: `${titles[file]} ${inputs.tag}`, created_at: "2026-01-01T00:00:00Z", html_url: "https://github.test/run", attempts: [{ status: "queued", conclusion: null, jobs: [] }] });
    }],
    ["GET", /^\/actions\/runs\/(\d+)\/attempts\/(\d+)\/jobs$/, ([id, n], query) => {
      if (state.unreadable.has(Number(id))) return 502;
      return { jobs: page(state.runs.find((run) => run.id === Number(id)).attempts[n - 1].jobs, query) };
    }],
    ["POST", /^\/actions\/runs\/(\d+)\/rerun-failed-jobs$/, ([id]) => {
      const run = state.runs.find((held) => held.id === Number(id));
      if (last(run).status !== "completed") return 403;
      run.attempts.push({ status: "queued", conclusion: null, jobs: [] });
    }],
    ["GET", /^\/check-runs\/(\d+)\/annotations$/, ([id]) => state.runs.flatMap((run) => run.attempts.flatMap((a) => a.jobs)).find((job) => job.id === Number(id)).annotations ?? []],
    ["GET", /^\/git\/matching-refs\/(.+)$/, ([prefix]) => state.refs.filter((ref) => ref.startsWith(`refs/${prefix}`)).map((ref) => ({ ref }))],
    ["GET", /^\/commits\/(.+)$/, ([ref]) => state.commits.get(decodeURIComponent(ref)) ?? 422],
    ["GET", /^\/issues$/, (_match, query) => (state.unreadable.has("issues") ? 502 : page(state.issues, query))],
    ["POST", /^\/issues$/, (_match, _query, body) => void state.issues.push({ number: state.nextId++, state: "open", user: { login: "github-actions[bot]" }, comments: [], ...body })],
    ["PATCH", /^\/issues\/(\d+)$/, ([number], _query, body) => void Object.assign(state.issues.find((issue) => issue.number === Number(number)), body)],
    ["POST", /^\/issues\/(\d+)\/comments$/, ([number], _query, { body }) => void state.issues.find((issue) => issue.number === Number(number)).comments.push(body)],
  ];

  const server = createServer(async (request, response) => {
    const { pathname, searchParams } = new URL(request.url, "http://loopback");
    let text = "";
    for await (const chunk of request) text += chunk;
    for (const [method, pattern, answer] of routes) {
      const match = method === request.method && pattern.exec(pathname.slice(REPO.length));
      if (!match) continue;
      const result = answer(match.slice(1), searchParams, text ? JSON.parse(text) : undefined);
      response.writeHead(typeof result === "number" ? result : result === undefined ? 204 : 200, { "content-type": "application/json" });
      return response.end(typeof result === "object" ? JSON.stringify(result) : "");
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    state,
    options: { url: `http://127.0.0.1:${server.address().port}`, repository: "acme/telo", token: "t" },
    close: () => new Promise((resolve) => server.close(resolve)),
    /** A tag on the publication commit of `commit`, or on `commit` itself. */
    tag(name, commit, { publication = true } = {}) {
      state.refs.push(`refs/tags/${name}`);
      state.commits.set(`refs/tags/${name}`, publication ? { sha: `pub-${commit}`, commit: { message: `chore(release): publish ${name}` }, parents: [{ sha: commit }] } : { sha: commit, commit: { message: "chore(release): version" }, parents: [{ sha: "before" }] });
    },
    branch: (name) => void state.refs.push(`refs/heads/${name}`),
    /** A run with one attempt per entry: `ok`, `fail`, `lost`, `timeout`, `cancelled`, `pending` (cancelled with no job) or `running`, ended at the given time. */
    run(file, { title = "", branch = "release/1.2", sha = "tip", created, attempts }) {
      const job = (over) => ({ id: state.nextId++, conclusion: "success", steps: [{ name: "Build" }], ...over });
      const kinds = {
        ok: ["success", () => [job()]],
        fail: ["failure", () => [job(), job({ conclusion: "failure" })]],
        lost: ["failure", () => [job(), job({ conclusion: "cancelled", steps: [] }), job({ conclusion: "skipped", steps: [] })]],
        timeout: ["cancelled", () => [job({ conclusion: "cancelled", annotations: [{ message: "The job has exceeded the maximum execution time of 1h0m0s" }] })]],
        cancelled: ["cancelled", () => [job({ conclusion: "cancelled", annotations: [{ message: "The operation was canceled." }] })]],
        pending: ["cancelled", () => []],
        running: [null, () => [job({ conclusion: null })]],
      };
      const run = {
        id: state.nextId++, file, event: "workflow_dispatch", head_branch: branch, head_sha: sha, display_title: title, created_at: created, html_url: "https://github.test/run",
        attempts: attempts.map(([kind, ended]) => ({ status: kind === "running" ? "in_progress" : "completed", conclusion: kinds[kind][0], ended, jobs: kinds[kind][1]().map((j) => ({ ...j, completed_at: ended })) })),
      };
      state.runs.push(run);
      return run;
    },
  };
}
