"use strict";

const assert = require("node:assert/strict");
const Module = require("node:module");
const { afterEach, beforeEach, test } = require("node:test");
const manifest = require("../package.json");
const { KEY, startFake } = require("./fake");

// The part of the editor the extension uses, played by this object. `answers` holds what the
// person types or presses, by the kind of question.
let editor;
const vscode = {};
const load = Module._load;
Module._load = (name, ...rest) => (name === "vscode" ? vscode : load(name, ...rest));
const { activate } = require("../extension");

class EventEmitter {
  listeners = [];
  event = (listener) => this.listeners.push(listener);
  fire = (value) => this.listeners.forEach((listener) => listener(value));
  dispose() {}
}
class MarkdownString {
  value = "";
  constructor(text) {
    this.value = text;
  }
  appendCodeblock(code) {
    this.value += `\n${code}`;
    return this;
  }
}
const uri = (path) => ({ path, toString: () => path });
const token = { isCancellationRequested: false, onCancellationRequested: () => {} };

function newEditor(secret) {
  const secrets = new Map(secret ? [["apiKey", secret]] : []);
  const kept = new Map();
  const secretChanged = new EventEmitter();
  editor = {
    answers: { input: [], pick: [], info: [], warning: [], error: [] },
    asked: [],
    messages: [],
    documents: [],
    commands: {},
    executed: [],
    tools: {},
    opened: [],
    files: new Map(),
    clipboard: "",
    secrets,
    kept,
    context: {
      subscriptions: [],
      globalStorageUri: uri("/storage"),
      globalState: { get: (key, fallback) => kept.get(key) ?? fallback, update: async (key, value) => void kept.set(key, value) },
      secrets: {
        get: async (key) => secrets.get(key),
        store: async (key, value) => (secrets.set(key, value), secretChanged.fire({ key })),
        delete: async (key) => (secrets.delete(key), secretChanged.fire({ key })),
        onDidChange: secretChanged.event,
      },
    },
  };
  const say = (kind) => async (text, ...buttons) => {
    editor.messages.push(text);
    const answer = editor.answers[kind].shift();
    if (answer) assert.ok(buttons.includes(answer), `no button "${answer}" on "${text}"`);
    return answer;
  };
  Object.assign(vscode, {
    EventEmitter,
    MarkdownString,
    TreeItem: class {
      constructor(label) {
        this.label = label;
      }
    },
    ThemeIcon: class {
      constructor(id) {
        this.id = id;
      }
    },
    ThemeColor: class {},
    LanguageModelToolResult: class {
      constructor(content) {
        this.content = content;
      }
    },
    LanguageModelTextPart: class {
      constructor(value) {
        this.value = value;
      }
    },
    ProgressLocation: { Notification: 15 },
    Uri: { parse: uri, from: ({ path, query }) => ({ ...uri(path), query }), joinPath: (base, ...parts) => uri([base.path, ...parts].join("/")) },
    window: {
      activeTextEditor: undefined,
      showInputBox: async (options) => (editor.asked.push(options), editor.answers.input.shift()),
      showQuickPick: async (items) => items[editor.answers.pick.shift() ?? 0],
      showInformationMessage: say("info"),
      showWarningMessage: say("warning"),
      showErrorMessage: say("error"),
      showSaveDialog: async () => uri("/work/kept.png"),
      withProgress: async (_, work) => work({ report() {} }, token),
      showTextDocument: async (document) => void editor.opened.push(document),
      registerTreeDataProvider: (_, tree) => ((editor.tree = tree), { dispose() {} }),
    },
    commands: {
      registerCommand: (name, handler) => ((editor.commands[name] = handler), { dispose() {} }),
      executeCommand: async (...call) => void editor.executed.push(call),
    },
    workspace: {
      openTextDocument: async (document) => {
        const opened = document.query ? { uri: document, content: await editor.resultTabs.provideTextDocumentContent(document) } : document;
        editor.documents.push(opened);
        return opened;
      },
      registerTextDocumentContentProvider: (_, provider) => ((editor.resultTabs = provider), { dispose() {} }),
      fs: {
        createDirectory: async () => {},
        readDirectory: async () => [...editor.files.keys()].map((path) => [path.split("/").pop(), 1]),
        stat: async (file) => ({ mtime: editor.files.get(file.path).mtime }),
        delete: async (file) => editor.files.delete(file.path),
        writeFile: async (file, bytes) => editor.files.set(file.path, { bytes, mtime: Date.now() }),
      },
    },
    env: { openExternal: async (address) => void editor.executed.push(["open", String(address)]), clipboard: { writeText: async (text) => (editor.clipboard = text) } },
    lm: { registerTool: (name, tool) => ((editor.tools[name] = tool), { dispose() {} }) },
  });
  return activate(editor.context);
}
const run = (name, ...args) => editor.commands[`automatio.${name}`](...args);
const until = async (happened) => {
  for (let tries = 0; !happened(); tries++) {
    assert.ok(tries < 200, "it did not happen in time");
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
};

let fake;
beforeEach(async () => {
  fake = await startFake();
  await newEditor(KEY);
});
afterEach(async () => {
  for (const { dispose } of editor.context.subscriptions.filter(Boolean)) dispose?.call(editor.context.subscriptions);
  await fake.stop();
});

test("the manifest and the code name the same commands and tools", () => {
  assert.deepEqual(Object.keys(editor.commands).sort(), manifest.contributes.commands.map(({ command }) => command).sort());
  assert.deepEqual(Object.keys(editor.tools).sort(), manifest.contributes.languageModelTools.map(({ name }) => name).sort());
});

test("a task with the selection: started, listed, and its result opens in a tab", async () => {
  vscode.window.activeTextEditor = { selection: { isEmpty: false }, document: { getText: () => "const a = 1;", languageId: "javascript", uri: uri("/work/secret-folder/app.js") } };
  editor.answers.input.push("Explain this");
  editor.answers.info.push("Open Result");
  await run("runTaskWithSelection");
  await until(() => editor.opened.length);
  const { goal } = fake.starts()[0].body;
  assert.equal(goal, "Explain this\n\nThis text is selected in the editor, from the file app.js:\n\n```javascript\nconst a = 1;\n```");
  assert.ok(!goal.includes("secret-folder"), "only the name of the file is sent");
  assert.equal(editor.documents[0].content, "The answer.");
  assert.equal(editor.documents[0].uri.path, "/Explain this.md");
  const [task] = editor.tree.getChildren();
  assert.equal(task.title, "Explain this");
  assert.ok(!JSON.stringify([...editor.kept]).includes("const a"), "the selection is not kept on disk");
  const item = editor.tree.getTreeItem(task);
  assert.equal(item.iconPath.id, "pass");
  assert.match(item.description, /^completed, 9 credits, /);
  await newEditor(KEY);
  assert.equal(await editor.resultTabs.provideTextDocumentContent({ query: task.id }), "The answer.", "a tab that is open when the editor starts reads its result again");
});

test("Run Task alone never sends what is selected", async () => {
  vscode.window.activeTextEditor = { selection: { isEmpty: false }, document: { getText: () => "private", languageId: "x", uri: uri("/a") } };
  editor.answers.input.push("Say hi");
  await run("runTask");
  assert.equal(fake.starts()[0].body.goal, "Say hi");
});

test("Follow Up continues the earlier task", async () => {
  editor.answers.input.push("And now in German");
  await run("continueTask", { id: "job/7", title: "First" });
  assert.equal(fake.starts()[0].body.conversationId, "job/7");
});

test("a task above the limit is refused before anything is sent", async () => {
  editor.answers.input.push("x".repeat(25_001));
  await run("runTask");
  assert.match(editor.messages[0], /at most 25,000 characters, and this one has 25,001/);
  assert.equal(fake.calls.length, 0);
});

test("Try Again repeats the same wish, so no second task is paid for", async () => {
  const busy = { path: "/api/v1/agent", status: 429, body: { error: "Slow down." }, headers: { "retry-after": "0.001" } };
  fake.next.push(busy, busy, busy, busy);
  editor.answers.input.push("Say hi");
  editor.answers.error.push("Try Again");
  await run("runTask");
  assert.equal(editor.messages[0], "Automatio: Slow down.");
  assert.equal(fake.starts().length, 5);
  assert.equal(new Set(fake.starts().map(({ body }) => body.idempotencyKey)).size, 1);
  assert.equal(editor.tree.getChildren().length, 1);
});

test("a refused key leads to the key dialog", async () => {
  editor.answers.input.push("Say hi");
  editor.answers.error.push("Set API Key");
  fake.next.push({ path: "/api/v1/agent", status: 401, body: { error: "Invalid API key." } });
  await run("runTask");
  assert.equal(fake.starts().length, 1);
  assert.equal(editor.asked.at(-1).password, true);
});

test("without a key the first command asks for one, checks it and goes on", async () => {
  await newEditor();
  assert.deepEqual(editor.executed, [["setContext", "automatio.hasKey", false]]);
  editor.answers.info.push("Make a Key");
  editor.answers.input.push(` ${KEY} `, "heat pumps");
  await run("searchWeb");
  assert.deepEqual(editor.executed[1], ["open", "https://automatio.ai/integrations?tab=api-keys"]);
  assert.equal(editor.secrets.get("apiKey"), KEY);
  assert.deepEqual(fake.calls.map(({ path }) => path), ["/api/v1/me", "/api/v1/tools/web_search"]);
  assert.match(editor.documents[0].content, /^# Search: heat pumps/);
  assert.ok(![...editor.messages, JSON.stringify([...editor.kept])].join().includes(KEY), "the key is shown and kept nowhere else");
});

test("a wrong key is not saved", async () => {
  await newEditor();
  editor.answers.input.push("aut_wrong");
  await run("setApiKey");
  assert.equal(editor.secrets.size, 0);
  assert.equal(editor.messages[0], "Automatio: Invalid API key.");
});

test("out of credits: the words of Automatio and a button to the place that fixes it", async () => {
  editor.answers.input.push("x");
  editor.answers.error.push("Open Automatio");
  fake.next.push({ path: "/api/v1/tools", status: 402, body: { error: "Out of credits", remedy: { action: "Add credits.", url: "https://automatio.ai/credits" } } });
  await run("searchWeb");
  assert.equal(editor.messages[0], "Automatio: Out of credits. Add credits.");
  assert.deepEqual(editor.executed.at(-1), ["open", "https://automatio.ai/credits"]);
  assert.equal(editor.documents.length, 0);
});

test("a page opens as Markdown", async () => {
  editor.answers.input.push("example.com");
  await run("readPage");
  assert.deepEqual(fake.calls[0].body, { url: "https://example.com/" });
  assert.equal(editor.documents[0].content, "# Example Domain\n\nSource: <https://example.com/>\n\nFor examples.\n");
});

test("a screenshot opens as a picture, old ones go, and the key stays at automatio.ai", async () => {
  editor.files.set("/storage/screenshots/old.png", { mtime: 0 });
  editor.answers.input.push("example.com");
  editor.answers.pick.push(1);
  editor.answers.info.push("Copy Link");
  await run("takeScreenshot");
  assert.deepEqual(fake.calls[0].body, { url: "https://example.com/", fullPage: true });
  assert.equal(fake.pictureCalls[0].headers, undefined);
  assert.equal(editor.files.size, 1);
  const [[command, file]] = editor.executed.slice(-1);
  assert.equal(command, "vscode.open");
  assert.match(file.path, /^\/storage\/screenshots\/example\.com-[\d-]+\.png$/);
  assert.equal(editor.clipboard, "https://pictures.example/shot.png");
});

test("the chat tools ask first, answer with text and refuse a local address", async () => {
  const { automatio_search_web: search, automatio_read_web_page: read } = editor.tools;
  assert.match((await search.prepareInvocation({ input: { query: "heat", country: "de" } })).confirmationMessages.message.value, /1 credit\.\nheat \(de\)$/);
  const found = await search.invoke({ input: { query: "heat", country: "de" } }, token);
  assert.deepEqual(fake.calls[0].body, { query: "heat", country: "de" });
  assert.match(found.content[0].value, /Heat \\\[pump\\\]/);
  await assert.rejects(read.invoke({ input: { url: "http://localhost:3000" } }, token), /not the address of a public web page/);
  editor.secrets.clear();
  await assert.rejects(read.invoke({ input: { url: "https://example.com" } }, token), /The command "Automatio: Set API Key" sets one/);
  assert.equal(fake.calls.length, 1);
});

test("the extension starts in an editor without chat tools", async () => {
  await newEditor(KEY);
  vscode.lm = undefined;
  await activate(editor.context);
});
