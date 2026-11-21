/**
 * The text format of a written answer: seven sections in a fixed order, read
 * from the model's reply and written back for the caller.
 *
 * ```
 * STATUS: answered
 * KIND: howto
 *
 * ANSWER:
 * prose with [n] citations
 *
 * CODE:
 * [n]
 * a fenced code block
 *
 * CAVEATS:
 * - one caveat per line
 *
 * SOURCES:
 * [n] url
 *
 * READ_MORE:
 * url
 * ```
 *
 * A section with nothing to say reads `none`.
 */
import {
  ANSWER_STATUSES,
  type LibrarianAnswer,
  LibrarianFormatError,
  QUESTION_KINDS,
} from "./types";

/** The section names, in the order they are written. */
const SECTION_NAMES = [
  "STATUS",
  "KIND",
  "ANSWER",
  "CODE",
  "CAVEATS",
  "SOURCES",
  "READ_MORE",
] as const;

type SectionName = (typeof SECTION_NAMES)[number];

/** A section header at the start of a line; the text after the colon is content. */
const HEADER = /^\s*(STATUS|KIND|ANSWER|CODE|CAVEATS|SOURCES|READ_MORE):(.*)$/;
/** A line that opens or closes a fenced code block. */
const FENCE = /^\s*```/;
/** A line that only closes a fenced code block. */
const CLOSING_FENCE = /^\s*```\s*$/;
/**
 * A line holding only a source number, `[n]`, optionally wrapped in double quotes,
 * single quotes or backticks, as in `"[n]"`: a model may copy quotes from a format line.
 */
const SOURCE_NUMBER_LINE = /^\s*["'`]?\[(\d+)\]["'`]?\s*$/;
/** A bullet at the start of a line. */
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+/;
/** The value `none`, as a whole section. */
const NONE = /^none\.?$/i;

/**
 * Reads the model's reply into an answer.
 *
 * Text before the first section header is ignored, as is a code fence wrapped
 * around the whole reply. Section headers inside a fenced code block are not
 * headers. Sections may come in any order; each must appear exactly once.
 * @param reply The model's reply.
 * @returns The answer, unchecked: citations, code and URLs are as the model wrote them.
 * @throws {LibrarianFormatError} When a section is missing or repeated, the status
 *   or kind is not one of the allowed values, or a code block has no source number
 *   or no closing fence.
 */
export function parseAnswer(reply: string): LibrarianAnswer {
  const sections = splitSections(reply);
  return {
    status: parseEnum(sections.STATUS, "STATUS", ANSWER_STATUSES),
    kind: parseEnum(sections.KIND, "KIND", QUESTION_KINDS),
    answer: parseAnswerText(sections.ANSWER),
    code: parseCode(sections.CODE),
    caveats: parseCaveats(sections.CAVEATS),
    sources: parseSources(sections.SOURCES),
    readMore: parseReadMore(sections.READ_MORE),
  };
}

/**
 * Writes an answer as the caller sees it: every section in the fixed order, `none`
 * for an empty one.
 * @param answer The answer to write.
 * @returns The answer's text.
 */
export function serializeAnswer(answer: LibrarianAnswer): string {
  const orNone = (text: string): string => (text.trim() === "" ? "none" : text);
  return [
    `STATUS: ${answer.status}`,
    `KIND: ${answer.kind}`,
    "",
    "ANSWER:",
    orNone(answer.answer.trim()),
    "",
    "CODE:",
    orNone(answer.code.map((code) => `[${code.source}]\n${code.block}`).join("\n\n")),
    "",
    "CAVEATS:",
    orNone(answer.caveats.map((caveat) => `- ${caveat}`).join("\n")),
    "",
    "SOURCES:",
    orNone(answer.sources.map((source) => `[${source.n}] ${source.url}`).join("\n")),
    "",
    "READ_MORE:",
    orNone(answer.readMore.join("\n")),
  ].join("\n");
}

/** Splits the reply into the lines of each section; checks each appears once. */
function splitSections(reply: string): Record<SectionName, string[]> {
  const lines = unwrapReply(reply);
  const found: Partial<Record<SectionName, string[]>> = {};
  let current: string[] | undefined;
  let inFence = false;
  for (const line of lines) {
    if (inFence) {
      current?.push(line);
      if (CLOSING_FENCE.test(line)) {
        inFence = false;
      }
      continue;
    }
    const header = HEADER.exec(line);
    if (header) {
      const name = header[1] as SectionName;
      if (found[name]) {
        throw new LibrarianFormatError(`the reply has more than one ${name} section`);
      }
      current = [header[2]];
      found[name] = current;
      continue;
    }
    if (FENCE.test(line)) {
      inFence = true;
    }
    current?.push(line);
  }
  const sections = {} as Record<SectionName, string[]>;
  for (const name of SECTION_NAMES) {
    const sectionLines = found[name];
    if (!sectionLines) {
      throw new LibrarianFormatError(`the reply has no ${name} section`);
    }
    sections[name] = sectionLines;
  }
  return sections;
}

/** The reply's lines without surrounding blank lines and a fence around the whole. */
function unwrapReply(reply: string): string[] {
  const lines = reply.split(/\r?\n/);
  while (lines.length > 0 && lines[0].trim() === "") lines.shift();
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  if (
    lines.length >= 2 &&
    FENCE.test(lines[0]) &&
    CLOSING_FENCE.test(lines[lines.length - 1])
  ) {
    return lines.slice(1, -1);
  }
  return lines;
}

/** A section's text, trimmed. */
function sectionText(lines: string[]): string {
  return lines.join("\n").trim();
}

/** Reads a one-word section that must hold one of `allowed`. */
function parseEnum<T extends string>(
  lines: string[],
  name: SectionName,
  allowed: readonly T[],
): T {
  const value = sectionText(lines).replace(/[`*]/g, "").trim().toLowerCase();
  const match = allowed.find((option) => option === value);
  if (match === undefined) {
    throw new LibrarianFormatError(
      `the ${name} section is not one of ${allowed.join(", ")}`,
    );
  }
  return match;
}

/** The ANSWER prose; empty for `none`. */
function parseAnswerText(lines: string[]): string {
  const text = sectionText(lines);
  return NONE.test(text) ? "" : text;
}

/**
 * The CODE blocks, each after a `[n]` line, which may be wrapped in quotes or backticks.
 * A block is either fenced, or the unfenced lines from the `[n]` line up to the next
 * `[n]` line or the end of the section, stored inside plain fences. Lines between a
 * `[n]` line and a fence, and lines with no `[n]` line before them, are ignored.
 */
function parseCode(lines: string[]): LibrarianAnswer["code"] {
  if (NONE.test(sectionText(lines))) {
    return [];
  }
  const code: LibrarianAnswer["code"] = [];
  let source: number | undefined;
  let block: string[] | undefined;
  let unfenced: string[] = [];
  const addUnfenced = (): void => {
    const fenced = fenceLines(unfenced);
    if (source !== undefined && fenced !== undefined) {
      code.push({ source, block: fenced });
    }
    unfenced = [];
  };
  for (const line of lines) {
    if (block) {
      block.push(line);
      if (CLOSING_FENCE.test(line)) {
        if (source === undefined) {
          throw new LibrarianFormatError("a CODE block has no source number");
        }
        code.push({ source, block: block.join("\n") });
        source = undefined;
        block = undefined;
      }
      continue;
    }
    const number = SOURCE_NUMBER_LINE.exec(line);
    if (number) {
      addUnfenced();
      source = Number(number[1]);
    } else if (FENCE.test(line)) {
      if (source === undefined) {
        throw new LibrarianFormatError("a CODE block has no source number");
      }
      unfenced = [];
      block = [line];
    } else if (source !== undefined) {
      unfenced.push(line);
    }
  }
  if (block) {
    throw new LibrarianFormatError("a CODE block has no closing fence");
  }
  addUnfenced();
  return code;
}

/** Lines of code inside plain fences, without outer blank lines; undefined when all are blank. */
function fenceLines(lines: string[]): string | undefined {
  const isBlank = (line: string): boolean => line.trim() === "";
  const start = lines.findIndex((line) => !isBlank(line));
  if (start === -1) {
    return undefined;
  }
  let end = lines.length;
  while (isBlank(lines[end - 1])) end--;
  return ["```", ...lines.slice(start, end), "```"].join("\n");
}

/** The section's non-blank lines without bullets; empty for `none`. */
function listLines(lines: string[]): string[] {
  if (NONE.test(sectionText(lines))) {
    return [];
  }
  return lines
    .map((line) => line.replace(BULLET, "").trim())
    .filter((line) => line !== "");
}

/** The CAVEATS, one per line. */
function parseCaveats(lines: string[]): string[] {
  return listLines(lines);
}

/** The SOURCES lines of the form `[n] url`; other lines are ignored. */
function parseSources(lines: string[]): LibrarianAnswer["sources"] {
  const sources: LibrarianAnswer["sources"] = [];
  for (const line of listLines(lines)) {
    const match = /^\[(\d+)\]\s*<?([^\s<>]+)>?/.exec(line);
    if (match) {
      sources.push({ n: Number(match[1]), url: match[2] });
    }
  }
  return sources;
}

/** The first URL of each READ_MORE line, without repeats. */
function parseReadMore(lines: string[]): string[] {
  const urls: string[] = [];
  for (const line of listLines(lines)) {
    const match = /https?:\/\/[^\s<>]+/.exec(line);
    if (match && !urls.includes(match[0])) {
      urls.push(match[0]);
    }
  }
  return urls;
}
