/**
 * The per-search record of a keyword fallback. A search runs inside a scope;
 * the query embedder records in the scope that is current when it falls back,
 * so the record reaches the caller without passing through the store's return
 * types. The scope does not cross a process boundary.
 */
import { AsyncLocalStorage } from "node:async_hooks";

/** What one scope recorded. */
interface RetrievalRecord {
  /** The reason of the first fallback, or `null` when there was none. */
  keywordFallback: string | null;
}

const storage = new AsyncLocalStorage<RetrievalRecord>();

/**
 * Runs `fn` in a new scope and returns its value with the fallback reason
 * recorded in it, if any.
 * @param fn The work to run in the scope.
 * @returns The value of `fn` and the reason of the first fallback, or `null`.
 * @throws Whatever `fn` throws.
 */
export async function withRetrievalScope<T>(
  fn: () => Promise<T>,
): Promise<{ value: T; keywordFallback: string | null }> {
  const record: RetrievalRecord = { keywordFallback: null };
  const value = await storage.run(record, fn);
  return { value, keywordFallback: record.keywordFallback };
}

/**
 * Records a fallback in the current scope; does nothing outside one. The first
 * reason is kept.
 * @param reason Why the search fell back to keyword results.
 */
export function recordKeywordFallback(reason: string): void {
  const record = storage.getStore();
  if (record !== undefined && record.keywordFallback === null) {
    record.keywordFallback = reason;
  }
}

/**
 * The note text for a fallback, without the `NOTE: ` prefix.
 * @param reason Why the search fell back to keyword results.
 * @returns The note.
 */
export function keywordFallbackNote(reason: string): string {
  return `Keyword search only: ${reason}. Results can miss pages that use other words than the query.`;
}
