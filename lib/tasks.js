"use strict";

const { CallError, sleepFor } = require("./client");

const KEPT = 50;
const LOOK_EVERY_MS = 5_000;
/** The states in which a task no longer changes by itself. */
const ENDED = new Set(["completed", "failed", "cancelled", "awaiting_input"]);

/**
 * `unknown`: Automatio refused to say how the task is doing; `note` holds why.
 * @typedef {{ id: string, title: string, status: string, credits: number, startedAt: number, note?: string }} Task
 */

/** The tasks started from this editor. The list holds no results: those stay at Automatio. */
class TaskList {
  /**
   * @param {{
   *   client: Pick<ReturnType<typeof import("./client").createClient>, "startTask" | "getTask">,
   *   storage: { get(key: string, fallback: Task[]): Task[], update(key: string, value: Task[]): PromiseLike<void> },
   *   onChange: () => void,
   *   onEnd: (task: Task) => void,
   *   sleep?: (ms: number) => Promise<unknown>,
   * }} options
   */
  constructor({ client, storage, onChange, onEnd, sleep = sleepFor }) {
    this.client = client;
    this.storage = storage;
    this.onChange = onChange;
    this.onEnd = onEnd;
    this.sleep = sleep;
    /** @type {Set<string>} */
    this.watched = new Set();
    this.stopped = false;
  }

  all() {
    return this.storage.get("tasks", []);
  }

  /** @param {Task[]} tasks */
  async save(tasks) {
    await this.storage.update("tasks", tasks.slice(0, KEPT));
    this.onChange();
  }

  /** @param {string} id */
  remove(id) {
    return this.save(this.all().filter((task) => task.id !== id));
  }

  /** @param {{ title: string, goal: string, idempotencyKey: string, conversationId?: string }} request */
  async start({ title, ...request }) {
    const { jobId, status } = await this.client.startTask(request);
    const task = { id: jobId, title, status, credits: 0, startedAt: Date.now() };
    await this.save([task, ...this.all().filter(({ id }) => id !== jobId)]);
    this.watch(jobId).then((ended) => ended && this.onEnd(ended));
  }

  /** Look again at every task whose end was not seen. */
  resume() {
    for (const task of this.all()) if (!ENDED.has(task.status)) this.watch(task.id);
  }

  /**
   * Follow a task to its end. Answers nothing when the task left the list, the editor closes, or
   * Automatio refuses to answer.
   * @param {string} id
   * @returns {Promise<Task | undefined>}
   */
  async watch(id) {
    if (this.watched.has(id)) return;
    this.watched.add(id);
    let wait = LOOK_EVERY_MS;
    try {
      while (!this.stopped) {
        /** @type {Partial<Task> | undefined} */
        let seen;
        try {
          const job = await this.client.getTask(id);
          seen = { status: job.status, credits: job.creditsSpent ?? 0, note: undefined };
          wait = LOOK_EVERY_MS;
        } catch (error) {
          if (error instanceof CallError && error.passing) wait = Math.min(wait * 2, 60_000);
          else seen = { status: "unknown", note: error instanceof Error ? error.message : String(error) };
        }
        const before = this.all().find((task) => task.id === id);
        if (!before) return;
        const task = { ...before, ...seen };
        if (task.status !== before.status || task.credits !== before.credits) {
          await this.save(this.all().map((other) => (other.id === id ? task : other)));
        }
        if (ENDED.has(task.status)) return task;
        if (seen?.status === "unknown") return;
        await this.sleep(wait);
      }
    } finally {
      this.watched.delete(id);
    }
  }

  dispose() {
    this.stopped = true;
  }
}

module.exports = { ENDED, TaskList };
