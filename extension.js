"use strict";

const { randomUUID } = require("node:crypto");
const { basename } = require("node:path");
const vscode = require("vscode");
const { CallError, KEYS_URL, createClient, looksLikeKey } = require("./lib/client");
const { TaskList } = require("./lib/tasks");
const { GOAL_LIMIT, TOOL_TEXT_LIMIT, composeGoal, oneLine, pageText, searchText, webAddress } = require("./lib/text");

const KEY = "apiKey";
const RESULT_SCHEME = "automatio";
const PICTURES_KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/** How a state looks in the list. @type {Record<string, { icon: string, color?: string, words: string }>} */
const LOOKS = {
  running: { icon: "loading~spin", words: "running" },
  completed: { icon: "pass", color: "testing.iconPassed", words: "completed" },
  failed: { icon: "error", color: "testing.iconFailed", words: "failed" },
  cancelled: { icon: "circle-slash", words: "cancelled" },
  awaiting_input: { icon: "question", color: "list.warningForeground", words: "needs an answer" },
  unknown: { icon: "warning", color: "list.warningForeground", words: "not checked" },
};
const ENDED_VIEW = new Set(["completed", "failed", "cancelled"]);

/** @param {vscode.ExtensionContext} context */
async function activate(context) {
  const { window, commands } = vscode;
  const client = createClient({ getKey: () => context.secrets.get(KEY) });

  // ---- The API key ----

  const showKeyState = async () => commands.executeCommand("setContext", "automatio.hasKey", Boolean(await context.secrets.get(KEY)));

  async function setApiKey() {
    const typed = await window.showInputBox({
      title: "Automatio API Key",
      prompt: `Make a key at automatio.ai, under Integrations, API Keys. Tick "Agent runs" for tasks and "Data tools" for search, pages and screenshots.`,
      placeHolder: "aut_...",
      password: true,
      ignoreFocusOut: true,
      validateInput: (text) => (!text.trim() || looksLikeKey(text.trim()) ? undefined : "A key starts with aut_ and has no spaces."),
    });
    const key = typed?.trim();
    if (!key) return false;
    try {
      const { capabilities } = await inProgress("Checking the key", () => client.checkKey(key));
      await context.secrets.store(KEY, key);
      const missing = [
        ...(capabilities?.agent?.granted === false ? ["run tasks"] : []),
        ...(capabilities?.tools?.count === 0 ? ["search, read pages or take screenshots"] : []),
      ];
      window.showInformationMessage(`Automatio: the key is saved.${missing.length ? ` It may not ${missing.join(", ")}.` : ""}`);
      return true;
    } catch (error) {
      await showError(error);
      return false;
    }
  }

  async function removeApiKey() {
    await context.secrets.delete(KEY);
    window.showInformationMessage("Automatio: the key is removed from this computer. To make it useless, delete it at automatio.ai.");
  }

  async function haveKey() {
    if (await context.secrets.get(KEY)) return true;
    const pick = await window.showInformationMessage("Automatio needs your API key.", "Set API Key", "Make a Key");
    if (pick === "Make a Key") await vscode.env.openExternal(vscode.Uri.parse(KEYS_URL));
    return pick ? setApiKey() : false;
  }

  // ---- What every command shares ----

  /** @template T @param {string} title @param {(signal: AbortSignal) => Promise<T>} work @param {boolean} [cancellable] */
  function inProgress(title, work, cancellable = false) {
    return window.withProgress({ location: vscode.ProgressLocation.Notification, title: `Automatio: ${title}`, cancellable }, (_, token) => work(signalOf(token)));
  }

  /** The refusal in Automatio's own words, with a button that leads to its remedy.
   * @param {unknown} error @param {...string} buttons */
  async function showError(error, ...buttons) {
    const { message, status, url } = /** @type {InstanceType<typeof CallError>} */ (error);
    const fix = status === 401 ? "Set API Key" : url ? "Open Automatio" : undefined;
    const pick = await window.showErrorMessage(`Automatio: ${message}`, ...buttons, ...(fix ? [fix] : []));
    if (pick === "Set API Key") await setApiKey();
    if (pick === "Open Automatio" && url) await vscode.env.openExternal(vscode.Uri.parse(url));
    return pick;
  }

  /** A call that costs credits: cancellable, and its refusal is shown.
   * @template T @param {string} title @param {(signal: AbortSignal) => Promise<T>} work @returns {Promise<T | undefined>} */
  async function paidCall(title, work) {
    /** @type {AbortSignal | undefined} */
    let used;
    try {
      return await inProgress(title, (signal) => work((used = signal)), true);
    } catch (error) {
      if (!used?.aborted) await showError(error);
    }
  }

  /** @param {string} content */
  async function openMarkdown(content) {
    const document = await vscode.workspace.openTextDocument({ language: "markdown", content });
    await window.showTextDocument(document, { preview: false });
  }

  /** @param {string} title */
  async function askAddress(title) {
    if (!(await haveKey())) return;
    const typed = await window.showInputBox({
      title,
      prompt: "The address of a public web page",
      placeHolder: "https://example.com",
      value: webAddress(selectedLine()),
      validateInput: (text) => (!text.trim() || webAddress(text) ? undefined : "This is not the address of a web page."),
    });
    return typed && webAddress(typed);
  }

  // ---- Tasks ----

  const changed = new vscode.EventEmitter();
  const tasks = new TaskList({
    client,
    storage: context.globalState,
    onChange: () => changed.fire(undefined),
    onEnd: async (task) => {
      if (task.status === "completed") {
        const pick = await window.showInformationMessage(`Automatio finished: ${task.title}`, "Open Result");
        if (pick) await openResult(task);
      } else {
        const pick = await window.showWarningMessage(`Automatio: ${task.title} (${LOOKS[task.status]?.words ?? task.status})`, "Open Result");
        if (pick) await openResult(task);
      }
    },
  });

  /** @type {vscode.TreeDataProvider<import("./lib/tasks").Task>} */
  const tree = {
    onDidChangeTreeData: changed.event,
    getChildren: () => tasks.all(),
    getTreeItem: (task) => {
      const look = LOOKS[task.status] ?? LOOKS.unknown;
      const item = new vscode.TreeItem(task.title);
      item.id = task.id;
      item.description = [look.words, ...(task.credits ? [`${task.credits} credits`] : []), new Date(task.startedAt).toLocaleString()].join(", ");
      item.tooltip = [task.title, item.description, ...(task.note ? [task.note] : [])].join("\n");
      item.iconPath = new vscode.ThemeIcon(look.icon, look.color ? new vscode.ThemeColor(look.color) : undefined);
      item.contextValue = ENDED_VIEW.has(task.status) ? "ended" : "open";
      item.command = { command: "automatio.openResult", title: "Open Result", arguments: [task] };
      return item;
    },
  };

  /** @param {{ selection?: { text: string, language: string, file: string }, after?: import("./lib/tasks").Task }} [from] */
  async function runTask({ selection, after } = {}) {
    if (!(await haveKey())) return;
    const lines = selection?.text.trimEnd().split("\n").length;
    const typed = await window.showInputBox({
      title: after ? `Follow up: ${after.title}` : "Run Task",
      prompt: selection
        ? `What should the agent do with the selected ${lines === 1 ? "line" : `${lines} lines`} of ${selection.file}? The selected text is sent with the task.`
        : after
          ? "What should the agent do next? It knows the earlier task and its result."
          : "What should the agent do? It works on its own and cannot see your files.",
      placeHolder: selection ? "Find the documentation of this function and explain each argument" : "Compare the three newest Postgres versions and list the breaking changes",
      ignoreFocusOut: true,
    });
    const words = typed?.trim();
    if (!words) return;
    const goal = composeGoal(words, selection);
    if (goal.length > GOAL_LIMIT) {
      window.showErrorMessage(`Automatio: a task holds at most ${GOAL_LIMIT.toLocaleString("en-US")} characters, and this one has ${goal.length.toLocaleString("en-US")}. Select less text.`);
      return;
    }
    const request = {
      title: oneLine(words).slice(0, 200),
      goal,
      // One key for this wish: "Try Again" returns the first task and never starts a second one.
      idempotencyKey: `vscode-${randomUUID()}`,
      ...(after ? { conversationId: after.id } : {}),
    };
    for (;;) {
      try {
        await inProgress("starting the task", () => tasks.start(request));
        await commands.executeCommand("automatio.tasks.focus", { preserveFocus: true });
        return;
      } catch (error) {
        const again = error instanceof CallError && error.passing ? ["Try Again"] : [];
        if ((await showError(error, ...again)) !== "Try Again") return;
      }
    }
  }

  function runTaskWithSelection() {
    const editor = window.activeTextEditor;
    if (!editor || editor.selection.isEmpty) return runTask();
    const { document, selection } = editor;
    return runTask({ selection: { text: document.getText(selection), language: document.languageId, file: basename(document.uri.path) } });
  }

  /** Results that were read. A result opens as a read-only tab, which closes without a question. @type {Map<string, string>} */
  const results = new Map();
  /** @type {vscode.TextDocumentContentProvider} */
  const resultTabs = {
    provideTextDocumentContent: async ({ query }) => results.get(query) ?? (await client.getTask(query)).result ?? "",
  };

  /** @param {import("./lib/tasks").Task} task */
  async function openResult(task) {
    try {
      const job = await window.withProgress({ location: { viewId: "automatio.tasks" } }, () => client.getTask(task.id));
      tasks.resume();
      if (job.status === "running") return window.showInformationMessage("Automatio: this task still runs. The result opens here when it has ended.");
      if (job.result) {
        results.set(task.id, job.result);
        const name = task.title.replace(/[^\p{L}\p{N}]+/gu, " ").trim().slice(0, 60);
        const tab = vscode.Uri.from({ scheme: RESULT_SCHEME, path: `/${name || "Result"}.md`, query: task.id });
        return window.showTextDocument(await vscode.workspace.openTextDocument(tab), { preview: false });
      }
      window.showInformationMessage(
        job.status === "awaiting_input"
          ? "Automatio: the agent asked a question and waits for an answer. Start the task again with the answer in it."
          : `Automatio: this task ended as ${job.status} and left no text. You find it in your chats at automatio.ai.`,
      );
    } catch (error) {
      await showError(error);
    }
  }

  // ---- The web ----

  async function readPage() {
    const url = await askAddress("Read Web Page");
    const page = url && (await paidCall(`reading ${new URL(url).hostname}`, (signal) => client.readPage(url, signal)));
    if (page) await openMarkdown(pageText(page));
  }

  async function searchWeb() {
    if (!(await haveKey())) return;
    const query = (await window.showInputBox({ title: "Search the Web", placeHolder: "What to search for", value: selectedLine() }))?.trim();
    const results = query && (await paidCall("searching the web", (signal) => client.searchWeb(query, { signal })));
    if (query && results) await openMarkdown(searchText(query, results));
  }

  async function takeScreenshot() {
    const url = await askAddress("Take Screenshot");
    if (!url) return;
    const size = await window.showQuickPick(
      [
        { label: "First screen", detail: "1920 x 1080", options: {} },
        { label: "Whole page", detail: "From the top to the bottom", options: { fullPage: true } },
        { label: "Phone", detail: "390 x 844", options: { device: "mobile" } },
      ],
      { title: "Take Screenshot" },
    );
    if (!size) return;
    const picture = await paidCall(`taking a screenshot of ${new URL(url).hostname}`, async (signal) => {
      const { screenshotUrl } = await client.takeScreenshot({ url, ...size.options }, signal);
      // The picture lies at a public link: the key does not go there.
      const response = await fetch(screenshotUrl, { signal });
      if (!response.ok) throw new CallError(`The picture could not be loaded (status ${response.status}).`, { status: response.status });
      return { link: screenshotUrl, bytes: new Uint8Array(await response.arrayBuffer()) };
    });
    if (!picture) return;
    const file = vscode.Uri.joinPath(await pictureFolder(), `${new URL(url).hostname}-${new Date().toISOString().slice(0, 19).replace(/[T:]/g, "-")}.png`);
    await vscode.workspace.fs.writeFile(file, picture.bytes);
    await commands.executeCommand("vscode.open", file, { preview: false });
    const pick = await window.showInformationMessage("Automatio: this picture is deleted after a week. Save As keeps it.", "Save As...", "Copy Link");
    if (pick === "Copy Link") await vscode.env.clipboard.writeText(picture.link);
    if (pick === "Save As...") {
      const home = vscode.workspace.workspaceFolders?.[0]?.uri;
      const target = await window.showSaveDialog({ defaultUri: home && vscode.Uri.joinPath(home, basename(file.path)), filters: { Images: ["png"] } });
      if (target) await vscode.workspace.fs.writeFile(target, picture.bytes);
    }
  }

  /** The folder of the screenshots, without those older than a week. */
  async function pictureFolder() {
    const { fs } = vscode.workspace;
    const folder = vscode.Uri.joinPath(context.globalStorageUri, "screenshots");
    await fs.createDirectory(folder);
    for (const [name] of await fs.readDirectory(folder)) {
      const file = vscode.Uri.joinPath(folder, name);
      if ((await fs.stat(file)).mtime < Date.now() - PICTURES_KEPT_MS) await fs.delete(file);
    }
    return folder;
  }

  /** The selected words when they are one short line, to start an input box with. */
  function selectedLine() {
    const editor = window.activeTextEditor;
    const text = editor ? editor.document.getText(editor.selection).trim() : "";
    return text.length <= 200 && !text.includes("\n") ? text : "";
  }

  // ---- Tools for the editor's own chat ----

  /** @template T @param {{ asks: string, shows: (input: T) => string, run: (input: T, signal: AbortSignal) => Promise<string> }} tool
   * @returns {vscode.LanguageModelTool<T>} */
  const chatTool = ({ asks, shows, run }) => ({
    prepareInvocation: ({ input }) => ({
      invocationMessage: asks,
      confirmationMessages: { title: asks, message: new vscode.MarkdownString("Automatio gets this text. The call costs 1 credit.").appendCodeblock(shows(input), "text") },
    }),
    invoke: async ({ input }, token) => new vscode.LanguageModelToolResult([new vscode.LanguageModelTextPart(await run(input, signalOf(token)))]),
  });

  // Editors that build on an older VS Code have no such tools.
  if (vscode.lm?.registerTool) {
    context.subscriptions.push(
      vscode.lm.registerTool(
        "automatio_search_web",
        chatTool({
          asks: "Search the web",
          shows: (/** @type {{ query: string, country?: string }} */ { query, country }) => (country ? `${query} (${country})` : query),
          run: async ({ query, country }, signal) => searchText(query, await client.searchWeb(query, { country, signal })),
        }),
      ),
      vscode.lm.registerTool(
        "automatio_read_web_page",
        chatTool({
          asks: "Read a web page",
          shows: (/** @type {{ url: string }} */ { url }) => url,
          run: async ({ url }, signal) => {
            const address = webAddress(url);
            if (!address) throw new Error(`"${url}" is not the address of a public web page. It starts with https://`);
            return pageText(await client.readPage(address, signal), TOOL_TEXT_LIMIT);
          },
        }),
      ),
    );
  }

  /** @type {Record<string, (...args: any[]) => unknown>} */
  const handlers = {
    runTask: () => runTask(),
    runTaskWithSelection,
    readPage,
    searchWeb,
    takeScreenshot,
    setApiKey,
    removeApiKey,
    refreshTasks: () => tasks.resume(),
    openResult,
    continueTask: (task) => runTask({ after: task }),
    removeTask: (task) => tasks.remove(task.id),
  };
  context.subscriptions.push(
    changed,
    tasks,
    window.registerTreeDataProvider("automatio.tasks", tree),
    vscode.workspace.registerTextDocumentContentProvider(RESULT_SCHEME, resultTabs),
    context.secrets.onDidChange(async ({ key }) => {
      if (key !== KEY) return;
      await showKeyState();
      tasks.resume();
    }),
    ...Object.entries(handlers).map(([name, handler]) => commands.registerCommand(`automatio.${name}`, handler)),
  );
  await showKeyState();
  tasks.resume();
}

/** @param {vscode.CancellationToken} token */
function signalOf(token) {
  const controller = new AbortController();
  if (token.isCancellationRequested) controller.abort();
  token.onCancellationRequested(() => controller.abort());
  return controller.signal;
}

module.exports = { activate };
