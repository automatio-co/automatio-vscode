# Automatio AI Agent

Give an AI agent a task without leaving the editor. It works on its own at [automatio.ai](https://automatio.ai), and the result opens in a tab. You can also read a web page as Markdown, search the web and take a screenshot.

![The task list in the side bar and a result in a tab](media/tasks.png)

## What you can do

Open the Command Palette and type **Automatio**.

| Command | What it does |
| --- | --- |
| **Run Task** | Starts a task you describe in plain words. The agent does not see your files. |
| **Run Task with Selection** | The same, with the selected text as context. Also in the editor's context menu. |
| **Read Web Page** | Opens the main text of a public page in a new Markdown tab. |
| **Search the Web** | Opens the results in a new Markdown tab, with links. |
| **Take Screenshot of Web Page** | Opens a picture of the page: the first screen, the whole page, or as a phone shows it. |

**Tasks in the side bar.** The Automatio view lists the last 50 tasks you started here, with their state and cost. Click one to open its result. **Follow Up** gives the agent the next step, and it knows what it did before. A task goes on when you close the editor.

**Tools for the editor's chat.** In Visual Studio Code, the chat can use web search and page reading through your account: type `#automatioSearch` or `#automatioReadPage`, or let the agent choose them. The editor asks you before a call unless you allowed the tool.

## Set up

1. Sign up at [automatio.ai](https://automatio.ai). It is free to start: 1,000 credits, no card.
2. Open [Integrations > API Keys](https://automatio.ai/integrations?tab=api-keys) and generate a key. Tick **Agent runs** for tasks, and **Data tools** for search, pages and screenshots. **Max credits per job** limits what one task can spend.
3. Run **Automatio: Set API Key** and paste the key.

A search or a page costs 1 credit and a screenshot 2. A task costs what it uses. Paid plans start at $18 a month: [prices](https://automatio.ai/pricing).

## Limits

- The result is written by an AI and can be wrong or incomplete. Check it before you rely on it.
- A running task cannot be stopped from the editor. Stop it in your chats at [automatio.ai](https://automatio.ai).
- A task holds up to 25,000 characters, the selection included.
- Pages that need a sign-in, and addresses on your own network, cannot be read.

## Your data

The extension sends nothing on its own and has no telemetry. It sends data only when you run a command, when the editor's chat calls one of the two tools, and to ask how a task you started is doing.

| What is sent | When |
| --- | --- |
| Your API key | With every call to automatio.ai, to identify your account |
| The words of your task. With **Run Task with Selection** also the selected text and the name of its file | When you start a task |
| The address or the search words | When you read a page, search or take a screenshot, or the chat does |

- **Where it goes.** To `automatio.ai`. Our servers and database are in the United States. A screenshot is then loaded from our file storage, without your key.
- **What it is used for.** Only to do what you asked. A task is a chat in your account: the agent sends it to the company that hosts the AI model and to the services its tools use. We do not train AI models on it.
- **How long it is kept.** A task and its result stay in your account until you delete the chat or the account. Server logs, which can hold a search query or a page address, are kept for 15 days. A screenshot lies at a link that is not listed but opens for anyone who has it. We may delete it after 30 days, so save a picture you want to keep.
- **It is not made anonymous**, because it belongs to your account.
- **On your computer.** The key is in the editor's secret storage. The list of tasks holds the words you typed, never the selection or the result. Pictures are deleted after a week, when you take the next one.

The details are in our [privacy policy](https://automatio.ai/privacy). Your use of Automatio follows our [terms](https://automatio.ai/terms-of-service). The code of this extension is under the [MIT license](LICENSE), has no dependencies, and is published as it was written.

## Help

Write to support@automatio.ai or [open an issue](https://github.com/automatio-co/automatio-vscode/issues). Automatio is made in Tallinn, Estonia.
