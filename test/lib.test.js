"use strict";

const assert = require("node:assert/strict");
const { afterEach, beforeEach, test } = require("node:test");
const { createClient, looksLikeKey } = require("../lib/client");
const { TaskList } = require("../lib/tasks");
const { composeGoal, pageText, searchText, webAddress } = require("../lib/text");
const { KEY, startFake } = require("./fake");

let fake;
let waits;
let client;
const sleep = async (ms) => void waits.push(ms);

beforeEach(async () => {
  fake = await startFake();
  waits = [];
  client = createClient({ getKey: async () => KEY, sleep });
});
afterEach(() => fake.stop());

const request = { title: "Say hi", goal: "Say hi", idempotencyKey: "vscode-1" };

function list(kept = []) {
  const ended = [];
  let stored = kept;
  let done;
  const end = new Promise((resolve) => (done = resolve));
  const tasks = new TaskList({
    client,
    storage: { get: () => stored, update: async (_, value) => void (stored = value) },
    onChange: () => {},
    onEnd: (task) => done(ended.push(task)),
    sleep,
  });
  return { tasks, ended, end };
}

test("a task is started once, followed to its end and kept in the list", async () => {
  const { tasks, ended, end } = list();
  await tasks.start(request);
  await end;
  assert.equal(fake.starts().length, 1);
  assert.deepEqual(fake.starts()[0].body, { goal: "Say hi", idempotencyKey: "vscode-1" });
  assert.equal(fake.calls[1].path, "/api/v1/agent/job%2F1");
  assert.equal(ended[0].status, "completed");
  assert.deepEqual(tasks.all().map(({ id, status, credits }) => ({ id, status, credits })), [{ id: "job/1", status: "completed", credits: 9 }]);
  assert.ok(!JSON.stringify(tasks.all()).includes("The answer."), "the list keeps no results");
});

test("a slow task is asked about every 5 seconds, and a passing failure only slows that down", async () => {
  fake.slowLooks = 3;
  fake.next.push({ path: "/api/v1/agent/", status: 429, body: { error: "Too many calls." } }, { path: "/api/v1/agent/", drop: "before" });
  const { tasks, end } = list();
  await tasks.start(request);
  await end;
  assert.deepEqual(waits, [10_000, 20_000, 5000, 5000, 5000]);
  assert.equal(fake.starts().length, 1);
});

test("an answer lost after the start does not pay for a second task", async () => {
  fake.next.push({ path: "/api/v1/agent", drop: "after" }, { path: "/api/v1/agent", status: 503, body: "not json" });
  const { tasks, end } = list();
  await tasks.start(request);
  await end;
  assert.equal(fake.starts().length, 3);
  assert.equal(new Set(fake.starts().map(({ body }) => body.idempotencyKey)).size, 1);
  assert.equal(fake.tasks.size, 1);
  assert.equal(tasks.all().length, 1);
});

test("a refused start is not repeated and says what to do", async () => {
  fake.next.push({ path: "/api/v1/agent", status: 402, body: { error: "Out of credits", remedy: { action: "Add credits.", url: "https://automatio.ai/credits" } } });
  await assert.rejects(client.startTask(request), { message: "Out of credits. Add credits.", status: 402, url: "https://automatio.ai/credits", passing: false });
  assert.equal(fake.starts().length, 1);
});

test("a 429 on the start waits as long as Automatio says", async () => {
  fake.next.push({ path: "/api/v1/agent", status: 429, body: { error: "Slow down." }, headers: { "retry-after": "7" } });
  await client.startTask(request);
  assert.deepEqual(waits, [7000]);
});

test("a remedy that points to another website gets no button", async () => {
  fake.next.push({ path: "/api/v1/me", status: 403, body: { error: "No.", remedy: { url: "https://automatio.ai.example" } } });
  await assert.rejects(client.checkKey(KEY), { url: undefined });
});

test("a wrong key stops the watch and is noted at the task", async () => {
  client = createClient({ getKey: async () => "aut_other", sleep });
  const { tasks, ended } = list([{ id: "job/1", title: "Old", status: "running", credits: 0, startedAt: 0 }]);
  assert.equal(await tasks.watch("job/1"), undefined);
  assert.deepEqual(ended, []);
  assert.equal(tasks.all()[0].status, "unknown");
  assert.equal(tasks.all()[0].note, "Invalid API key.");
});

test("a search that failed is not repeated, because each one costs credits", async () => {
  fake.next.push({ path: "/api/v1/tools", drop: "after" });
  await assert.rejects(client.searchWeb("x"), /could not be reached/);
  assert.equal(fake.calls.length, 1);
});

test("a key with a line break or a space is not taken", () => {
  assert.ok(looksLikeKey(KEY));
  for (const wrong of ["", "sk-1", "aut_a b", "aut_a\nb", "aut_é"]) assert.ok(!looksLikeKey(wrong), wrong);
});

test("the selection cannot close its own fence", () => {
  const goal = composeGoal("Explain", { text: "a\n````\nb", language: "markdown", file: "x.md" });
  assert.match(goal, /^Explain\n\nThis text is selected in the editor, from the file x\.md:\n\n`{5}markdown\na\n````\nb\n`{5}$/);
  assert.equal(composeGoal("Explain"), "Explain");
});

test("addresses", () => {
  assert.equal(webAddress(" example.com/a?b=1 "), "https://example.com/a?b=1");
  assert.equal(webAddress("http://example.com"), "http://example.com/");
  for (const wrong of ["", "two words.com", "file:///etc/passwd", "javascript://a.b", "localhost:3000", "hello"]) assert.equal(webAddress(wrong), undefined, wrong);
});

test("results and pages as Markdown", () => {
  assert.equal(
    searchText("heat", [{ title: "Heat [pump]", url: "https://example.com/a b", description: "How it\nworks." }]),
    "# Search: heat\n\n1. [Heat \\[pump\\]](<https://example.com/a%20b>)\n   How it works.\n",
  );
  assert.equal(searchText("x", []), "# Search: x\n\nNo results.\n");
  assert.equal(pageText({ title: "T", url: "https://e.com/", content: "abcdef" }, 3), "# T\n\nSource: <https://e.com/>\n\nabc\n\n[The first 3 of 6 characters.]\n");
});
