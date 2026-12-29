"use strict";

/** The most characters a task may have. */
const GOAL_LIMIT = 25_000;
/** What one tool call hands to a chat model; a longer page is cut with a note. */
const TOOL_TEXT_LIMIT = 50_000;

/**
 * The words of a task, with the text the user selected below them.
 * @param {string} words
 * @param {{ text: string, language: string, file: string }} [selection]
 */
function composeGoal(words, selection) {
  if (!selection) return words;
  // The fence is longer than any row of backticks inside the text.
  const longest = Math.max(2, ...(selection.text.match(/`+/g) ?? []).map((row) => row.length));
  const fence = "`".repeat(longest + 1);
  return `${words}\n\nThis text is selected in the editor, from the file ${selection.file}:\n\n${fence}${selection.language}\n${selection.text}\n${fence}`;
}

/** An address as people type it, or undefined when it is not one of a web page.
 * @param {string} typed */
function webAddress(typed) {
  const text = typed.trim();
  try {
    const url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
    if (/\s/.test(text) || !["http:", "https:"].includes(url.protocol) || !url.hostname.includes(".")) return;
    return url.href;
  } catch {
    return;
  }
}

/** @param {unknown} value */
const oneLine = (value) => String(value ?? "").replace(/\s+/g, " ").trim();

/** @param {string} query @param {{ title?: string, url?: string, description?: string, date?: string }[]} results */
function searchText(query, results) {
  const rows = results.map(({ title, url, description, date }, index) => {
    const name = oneLine(title || url).replace(/[[\]\\]/g, "\\$&");
    const link = oneLine(url).replace(/[<>\s]/g, encodeURIComponent);
    const about = [oneLine(date), oneLine(description)].filter(Boolean).join(": ");
    return `${index + 1}. [${name}](<${link}>)${about ? `\n   ${about}` : ""}`;
  });
  return `# Search: ${oneLine(query)}\n\n${rows.join("\n") || "No results."}\n`;
}

/** @param {{ title?: string, url?: string, content?: string }} page @param {number} [limit] */
function pageText({ title, url, content = "" }, limit = Number.POSITIVE_INFINITY) {
  const cut = content.length > limit ? `\n\n[The first ${limit} of ${content.length} characters.]` : "";
  return `# ${oneLine(title || url)}\n\nSource: <${oneLine(url)}>\n\n${content.slice(0, limit).trim()}${cut}\n`;
}

module.exports = { GOAL_LIMIT, TOOL_TEXT_LIMIT, composeGoal, oneLine, pageText, searchText, webAddress };
