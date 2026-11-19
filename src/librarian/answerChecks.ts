/**
 * Checks of a parsed answer against the sources the model was given. They run
 * outside the model, so a slip of the model cannot pass them by saying so: a
 * citation must name a supplied source, a code line must be in the source it
 * cites, and the source list and the further-reading URLs come from the supplied
 * sources, not from the reply.
 *
 * Source text is only ever compared against; nothing in it changes what a check does.
 */
import type { LibrarianAnswer, LibrarianSource } from "./types";

/** A citation group: `[2]` or `[2, 3]`; the numbers are the first group. */
const CITATION = /\[(\d+(?:\s*,\s*\d+)*)\]/g;
/** A citation group at the start of a string. */
const LEADING_CITATION = /^\[\d+(?:\s*,\s*\d+)*\]/;
/** A citation group with the spaces before it on the same line. */
const CITATION_WITH_SPACE = /([ \t]*)\[(\d+(?:\s*,\s*\d+)*)\]/g;
/** An inline code span. */
const INLINE_CODE = /(`[^`]*`)/;
/** A list-item marker at the start of a line. */
const LIST_MARKER = /^\s*(?:[-*•]|\d+[.)])\s+/;
/** A line holding nothing but a list-item marker. */
const EMPTY_LIST_ITEM = /^\s*(?:[-*•]|\d+[.)])\s*$/;
/** A line that opens or closes a fenced code block. */
const FENCE_LINE = /^\s*```/;
/** Characters that end a sentence when whitespace follows. */
const TERMINATORS = new Set([".", "?", "!"]);
/** Most URLs listed under READ_MORE. */
const MAX_READ_MORE = 3;

/** One statement of the ANSWER prose and where it is in that prose. */
export interface Statement {
  /** The statement with its citations, without a list-item marker. */
  text: string;
  /** Offset of its first character in the prose. */
  start: number;
  /** Offset just after its last character. */
  end: number;
}

/**
 * Lists the source numbers cited in a text, outside inline code.
 * @param text Prose with `[n]` citations.
 * @returns Each cited number once, in order of first appearance.
 */
export function citationsIn(text: string): number[] {
  const numbers: number[] = [];
  forEachProsePart(text, (prose) => {
    for (const match of prose.matchAll(CITATION)) {
      for (const n of parseNumbers(match[1])) {
        if (!numbers.includes(n)) numbers.push(n);
      }
    }
    return prose;
  });
  return numbers;
}

/**
 * Removes every citation from a text, outside inline code, with the whitespace
 * before it.
 * @param text Prose with `[n]` citations.
 * @returns The prose without citations.
 */
export function stripCitations(text: string): string {
  return forEachProsePart(text, (prose) => prose.replace(CITATION_WITH_SPACE, "")).trim();
}

/**
 * Removes citations of sources that were not supplied from the prose and the caveats.
 * In a group such as `[2, 9]` only the missing number is removed.
 * @param answer The parsed answer.
 * @param sources The sources the model was given.
 * @returns The answer with only citations of supplied sources.
 */
export function checkCitations(
  answer: LibrarianAnswer,
  sources: LibrarianSource[],
): LibrarianAnswer {
  const supplied = new Set(sources.map((source) => source.n));
  const clean = (text: string): string =>
    forEachProsePart(text, (prose) =>
      prose.replace(CITATION_WITH_SPACE, (_match, space: string, group: string) => {
        const kept = parseNumbers(group).filter((n) => supplied.has(n));
        return kept.length === 0 ? "" : `${space}[${kept.join(", ")}]`;
      }),
    );
  return {
    ...answer,
    answer: clean(answer.answer),
    caveats: answer.caveats.map(clean).filter((caveat) => caveat.trim() !== ""),
  };
}

/**
 * Keeps a code block only if it cites a supplied source and each of its non-blank
 * lines appears in that source, comparing with runs of whitespace collapsed. Adds
 * a caveat when a block is removed.
 * @param answer The parsed answer.
 * @param sources The sources the model was given.
 * @returns The answer without code blocks that are not in their sources.
 */
export function checkCode(
  answer: LibrarianAnswer,
  sources: LibrarianSource[],
): LibrarianAnswer {
  const kept = answer.code.filter((code) => {
    const source = sources.find((candidate) => candidate.n === code.source);
    if (!source) return false;
    const sourceText = normalizeWhitespace(source.text);
    return code.block
      .split("\n")
      .filter((line) => !FENCE_LINE.test(line))
      .map(normalizeWhitespace)
      .filter((line) => line !== "")
      .every((line) => sourceText.includes(line));
  });
  const removed = answer.code.length - kept.length;
  if (removed === 0) {
    return answer;
  }
  const caveat =
    removed === 1
      ? "A code block was removed because it does not appear in its source."
      : `${removed} code blocks were removed because they do not appear in their sources.`;
  return { ...answer, code: kept, caveats: [...answer.caveats, caveat] };
}

/**
 * Rebuilds SOURCES from the citations in the prose, the caveats and the code
 * blocks, with the supplied URLs, and keeps in READ_MORE only supplied URLs, at
 * most three.
 * @param answer The answer after the other checks.
 * @param sources The sources the model was given.
 * @returns The answer with SOURCES and READ_MORE taken from the supplied sources.
 */
export function rebuildSources(
  answer: LibrarianAnswer,
  sources: LibrarianSource[],
): LibrarianAnswer {
  const cited = new Set<number>([
    ...citationsIn(answer.answer),
    ...answer.caveats.flatMap(citationsIn),
    ...answer.code.map((code) => code.source),
  ]);
  const suppliedUrls = new Set(sources.map((source) => source.url));
  return {
    ...answer,
    sources: sources
      .filter((source) => cited.has(source.n))
      .sort((a, b) => a.n - b.n)
      .map(({ n, url }) => ({ n, url })),
    readMore: [...new Set(answer.readMore)]
      .filter((url) => suppliedUrls.has(url))
      .slice(0, MAX_READ_MORE),
  };
}

/**
 * Splits ANSWER prose into statements: one per sentence, and a list item always
 * starts a new one. A sentence ends at `.`, `?` or `!` followed by whitespace,
 * never inside inline code; citations right after the end belong to that sentence.
 * @param text The ANSWER prose.
 * @returns The statements in order.
 */
export function splitStatements(text: string): Statement[] {
  const statements: Statement[] = [];
  for (const unit of splitUnits(text)) {
    splitSentences(text, unit.start, unit.end, statements);
  }
  return statements;
}

/**
 * Removes statements from ANSWER prose, with their citations, and tidies what is
 * left: list items left empty and extra blank lines are removed.
 * @param text The ANSWER prose the statements were split from.
 * @param remove The statements to remove.
 * @returns The prose without them.
 */
export function removeStatements(text: string, remove: Statement[]): string {
  let result = text;
  for (const statement of [...remove].sort((a, b) => b.start - a.start)) {
    let end = statement.end;
    while (end < result.length && (result[end] === " " || result[end] === "\t")) end++;
    result = result.slice(0, statement.start) + result.slice(end);
  }
  return result
    .split("\n")
    .filter((line) => !EMPTY_LIST_ITEM.test(line))
    .map((line) => line.replace(/\s+$/, ""))
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Applies `fn` to the parts of `text` outside inline code and joins the result. */
function forEachProsePart(text: string, fn: (prose: string) => string): string {
  return text
    .split(INLINE_CODE)
    .map((part, index) => (index % 2 === 1 ? part : fn(part)))
    .join("");
}

/** The numbers of a citation group such as `2, 3`. */
function parseNumbers(group: string): number[] {
  return group.split(",").map((n) => Number(n.trim()));
}

/** Collapses runs of whitespace to one space and trims. */
function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/**
 * Splits prose into paragraphs and list items: a blank line ends one, a list-item
 * marker starts one. The marker is not part of the item.
 */
function splitUnits(text: string): Array<{ start: number; end: number }> {
  const units: Array<{ start: number; end: number }> = [];
  let current: { start: number; end: number } | undefined;
  let offset = 0;
  for (const line of text.split("\n")) {
    const lineStart = offset;
    const lineEnd = offset + line.length;
    offset = lineEnd + 1;
    if (line.trim() === "") {
      if (current) units.push(current);
      current = undefined;
      continue;
    }
    const marker = LIST_MARKER.exec(line);
    if (marker) {
      if (current) units.push(current);
      current = { start: lineStart + marker[0].length, end: lineEnd };
    } else if (current) {
      current.end = lineEnd;
    } else {
      current = { start: lineStart, end: lineEnd };
    }
  }
  if (current) units.push(current);
  return units;
}

/** Splits `text[start, end)` into sentences and appends them to `out`. */
function splitSentences(
  text: string,
  start: number,
  end: number,
  out: Statement[],
): void {
  let sentenceStart = start;
  let inCode = false;
  let i = start;
  while (i < end) {
    const ch = text[i];
    if (ch === "`") {
      inCode = !inCode;
    } else if (!inCode && TERMINATORS.has(ch)) {
      const after = endOfTrailingCitations(text, i + 1, end);
      if (after >= end || /\s/.test(text[after])) {
        pushStatement(text, sentenceStart, after, out);
        sentenceStart = after;
        i = after;
        continue;
      }
    }
    i++;
  }
  pushStatement(text, sentenceStart, end, out);
}

/**
 * The offset after the citations that follow `from`, whitespace allowed before
 * each; `from` itself when no citation follows.
 */
function endOfTrailingCitations(text: string, from: number, end: number): number {
  let after = from;
  for (;;) {
    let next = after;
    while (next < end && /\s/.test(text[next])) next++;
    const match = LEADING_CITATION.exec(text.slice(next, end));
    if (!match) return after;
    after = next + match[0].length;
  }
}

/** Appends `text[start, end)`, trimmed, unless it holds no words. */
function pushStatement(text: string, start: number, end: number, out: Statement[]): void {
  let from = start;
  let to = end;
  while (from < to && /\s/.test(text[from])) from++;
  while (to > from && /\s/.test(text[to - 1])) to--;
  const statement = text.slice(from, to);
  if (/[\p{L}\p{N}]/u.test(stripCitations(statement))) {
    out.push({ text: statement, start: from, end: to });
  }
}
