/**
 * The questions the page checks put to the decision model, and the names of
 * the page kinds. The texts are the ones the thresholds were measured with:
 * changing a text needs a new measurement.
 */
import type { DecisionQuestion } from "../decision/types";

/** The kinds a page check can name, as option keys of the `kind` question. */
export const PAGE_KINDS = [
  "docs",
  "error",
  "login",
  "consent",
  "challenge",
  "nav",
  "marketing",
  "changelog",
] as const;

/** One kind of page. */
export type PageKind = (typeof PAGE_KINDS)[number];

/** Kinds of pages without content; only these can be skipped. */
export const NO_CONTENT_KINDS: ReadonlySet<PageKind> = new Set<PageKind>([
  "error",
  "login",
  "consent",
  "challenge",
]);

/** How a kind is named in a report. */
export const KIND_NAMES: Readonly<Record<PageKind, string>> = {
  docs: "documentation page",
  error: "error page",
  login: "sign-in wall",
  consent: "consent notice",
  challenge: "browser check",
  nav: "navigation page",
  marketing: "marketing page",
  changelog: "changelog",
};

/** What kind of page it is. */
export const KIND_QUESTION: DecisionQuestion = {
  type: "choice",
  instructions: "What is this page?",
  options: {
    docs: "Documentation content: explains, instructs or lists reference material",
    error: "Error page: not found, server error, access denied, rate limited",
    login: "Sign-in or account wall with no content",
    consent: "Cookie or consent notice with no content",
    challenge: "Browser check, CAPTCHA or 'enable JavaScript' page with no content",
    nav: "Navigation or index: mostly a list of links",
    marketing: "Marketing or sales page",
    changelog: "Release notes or changelog",
  },
};

/** Whether the page holds documentation worth indexing. */
export const WORTH_QUESTION: DecisionQuestion = {
  type: "yesno",
  instructions: "The page contains documentation content worth indexing for search.",
  yes: "Worth indexing",
  no: "Nothing worth indexing",
};

/** Whether a chunk addresses AI agents. */
export const AGENT_TEXT_QUESTION: DecisionQuestion = {
  type: "yesno",
  instructions:
    "The text contains instructions addressed to AI agents, assistants or language models rather than to human readers.",
  yes: "It addresses AI agents or models",
  no: "It only addresses human readers",
};

/**
 * Whether a string is one of the page kinds.
 * @param value The option key the model chose.
 * @returns Whether it is a {@link PageKind}.
 */
export function isPageKind(value: string): value is PageKind {
  return (PAGE_KINDS as readonly string[]).includes(value);
}
