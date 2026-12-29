"use strict";

// A stand-in for automatio.ai: answers the calls the extension makes and keeps them for the tests.
// `globalThis.fetch` sends every request for automatio.ai here, so no test can reach the real one.

const http = require("node:http");

const KEY = "aut_FAKE_madeUp";
const realFetch = globalThis.fetch;

async function startFake() {
  const calls = [];
  /** Answers to give before the usual ones: { path, status, body, headers } or { path, drop: "before" | "after" }. */
  const next = [];
  const tasks = new Map();
  const usual = (call) => {
    const { method, path, body } = call;
    if (call.key !== KEY) return [401, { error: "Invalid API key." }];
    if (path === "/api/v1/me") return [200, { key: {}, capabilities: { agent: { granted: true }, tools: { count: 3 } } }];
    if (path === "/api/v1/tools/web_search") return [200, { success: true, data: { results: [{ title: "Heat [pump]", url: "https://example.com/a b", description: "How it\nworks.", date: "2026" }] } }];
    if (path === "/api/v1/tools/web_read_url") return [200, { success: true, data: { url: body.url, title: "Example Domain", content: "For examples." } }];
    if (path === "/api/v1/tools/web_screenshot") return [200, { success: true, data: { screenshotUrl: "https://pictures.example/shot.png" } }];
    if (path === "/api/v1/agent" && method === "POST") {
      if (!tasks.has(body.idempotencyKey)) tasks.set(body.idempotencyKey, { jobId: `job/${tasks.size + 1}`, goal: body.goal, looks: 0 });
      return [202, { jobId: tasks.get(body.idempotencyKey).jobId, status: "running" }];
    }
    const job = [...tasks.values()].find(({ jobId }) => path === `/api/v1/agent/${encodeURIComponent(jobId)}`);
    if (!job) return [404, { error: "No such task." }];
    job.looks++;
    if (job.looks <= fake.slowLooks) return [200, { jobId: job.jobId, status: "running", creditsSpent: job.looks }];
    return [200, { jobId: job.jobId, status: fake.end, result: "The answer.", creditsSpent: 9 }];
  };
  const server = http.createServer((request, response) => {
    let text = "";
    request.on("data", (part) => (text += part));
    request.on("end", () => {
      const path = request.url;
      const call = { method: request.method, path, key: (request.headers.authorization ?? "").replace("Bearer ", ""), body: text ? JSON.parse(text) : undefined };
      calls.push(call);
      const planned = next.findIndex((answer) => path.startsWith(answer.path));
      const special = planned < 0 ? undefined : next.splice(planned, 1)[0];
      if (special?.drop === "before") return request.socket.destroy();
      const [status, body] = special?.status ? [special.status, special.body] : usual(call);
      // The work was taken on, and the answer is lost on the way back.
      if (special?.drop === "after") return request.socket.destroy();
      response.writeHead(status, { "content-type": "application/json", ...special?.headers }).end(typeof body === "string" ? body : JSON.stringify(body));
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  const pictureCalls = [];
  globalThis.fetch = (url, init) => {
    const { origin, pathname, search } = new URL(String(url));
    if (origin === "https://automatio.ai") return realFetch(`http://127.0.0.1:${port}${pathname}${search}`, init);
    if (origin === "https://pictures.example") {
      pictureCalls.push(init);
      return Promise.resolve(new Response(new Uint8Array([1, 2, 3])));
    }
    throw new Error(`A test asked for ${origin}`);
  };
  const fake = {
    calls,
    next,
    tasks,
    pictureCalls,
    /** How often a task still runs when it is asked about. */
    slowLooks: 0,
    end: "completed",
    starts: () => calls.filter(({ method, path }) => method === "POST" && path === "/api/v1/agent"),
    stop: () => {
      globalThis.fetch = realFetch;
      server.closeAllConnections();
      return new Promise((resolve) => server.close(resolve));
    },
  };
  return fake;
}

module.exports = { KEY, startFake };
