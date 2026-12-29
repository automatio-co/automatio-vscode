"use strict";

const BASE_URL = "https://automatio.ai";
const KEYS_URL = `${BASE_URL}/integrations?tab=api-keys`;

/** A call that was refused or that failed. Without a `status` no answer arrived. */
class CallError extends Error {
  /** @param {string} message @param {{ status?: number, url?: string, retryAfter?: number }} [more] */
  constructor(message, { status, url, retryAfter } = {}) {
    super(message);
    this.status = status;
    this.url = url;
    this.retryAfter = retryAfter;
  }

  /** The same call may work a little later. */
  get passing() {
    return this.status === undefined || this.status === 429 || this.status >= 500;
  }
}

/** @param {number} ms */
const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** @param {string} key */
const looksLikeKey = (key) => /^aut_[\x21-\x7e]+$/.test(key);

/**
 * @param {{ getKey: () => PromiseLike<string | undefined>, sleep?: (ms: number) => Promise<unknown> }} options
 */
function createClient({ getKey, sleep = sleepFor }) {
  /**
   * One request. Automatio says what it refused (`error`) and how to fix it (`remedy`).
   * @param {string} path
   * @param {{ body?: object, signal?: AbortSignal, key?: string }} [options]
   * @returns {Promise<any>}
   */
  async function call(path, { body, signal, key } = {}) {
    const apiKey = key ?? (await getKey());
    if (!apiKey) throw new CallError('No Automatio API key is set. The command "Automatio: Set API Key" sets one.', { status: 401 });
    const timeout = AbortSignal.timeout(120_000);
    let response;
    let answer;
    try {
      response = await fetch(BASE_URL + path, {
        method: body ? "POST" : "GET",
        headers: { authorization: `Bearer ${apiKey}`, "content-type": "application/json" },
        body: body && JSON.stringify(body),
        // The key goes to automatio.ai and to no address it could redirect to.
        redirect: "error",
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      });
      answer = await response.json();
    } catch (error) {
      if (signal?.aborted) throw error;
      if (!response) throw new CallError("Automatio could not be reached. Check your connection.");
      // An answer that broke off, or that is no JSON.
      if (response.ok) throw new CallError("The answer from Automatio did not arrive complete.");
    }
    if (response.ok) return answer;
    const said = typeof answer?.error === "string" ? answer.error : `Automatio answered with status ${response.status}.`;
    const fix = answer?.remedy?.action;
    const url = answer?.remedy?.url;
    throw new CallError(typeof fix === "string" ? `${said.replace(/[.!]?$/, ".")} ${fix}` : said, {
      status: response.status,
      url: typeof url === "string" && url.startsWith(`${BASE_URL}/`) ? url : undefined,
      retryAfter: Number(response.headers.get("retry-after")) || undefined,
    });
  }

  /** A tool costs credits on every call, so a call that failed is not repeated here.
   * @param {string} tool @param {object} body @param {AbortSignal} [signal] */
  async function tool(tool, body, signal) {
    const answer = await call(`/api/v1/tools/${tool}`, { body, signal });
    if (answer.success === false || !answer.data) {
      throw new CallError(typeof answer.error === "string" ? answer.error : "Automatio returned no data.", { status: 200 });
    }
    return answer.data;
  }

  return {
    /** Free. @param {string} key */
    checkKey: (key) => call("/api/v1/me", { key }),
    /** @param {string} query @param {{ country?: string, signal?: AbortSignal }} [options] */
    searchWeb: async (query, { country, signal } = {}) =>
      (await tool("web_search", { query, ...(country ? { country } : {}) }, signal)).results ?? [],
    /** @param {string} url @param {AbortSignal} [signal] */
    readPage: (url, signal) => tool("web_read_url", { url }, signal),
    /** @param {object} options @param {AbortSignal} [signal] */
    takeScreenshot: (options, signal) => tool("web_screenshot", options, signal),
    /** @param {string} id */
    getTask: (id) => call(`/api/v1/agent/${encodeURIComponent(id)}`),
    /**
     * Repeating a start is safe: the same `idempotencyKey` returns the same task.
     * @param {{ goal: string, idempotencyKey: string, conversationId?: string }} request
     */
    async startTask(request) {
      for (let tries = 1; ; tries++) {
        try {
          return await call("/api/v1/agent", { body: request });
        } catch (error) {
          if (!(error instanceof CallError) || !error.passing || tries === 4) throw error;
          await sleep(Math.min(error.retryAfter ?? tries * 3, 30) * 1000);
        }
      }
    },
  };
}

module.exports = { BASE_URL, KEYS_URL, CallError, createClient, looksLikeKey, sleepFor };
