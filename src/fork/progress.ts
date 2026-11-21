/**
 * MCP progress notifications for a tool call that may wait: the status texts
 * of a `search_docs` call (waiting in the answer model's line, writing the
 * answer) and a heartbeat, sent only when the request carries a progress token.
 * Kept apart from upstream's `mcpServer.ts`, which starts and stops it.
 */
import type { ProgressNotification, ServerContext } from "@modelcontextprotocol/server";

/** Time between two heartbeats (ms). */
export const PROGRESS_HEARTBEAT_MS = 10_000;

/**
 * The part of a tool handler's second argument that progress needs: the
 * request's `_meta` (with its `progressToken`) and `notify`.
 */
export interface ProgressContext {
  /** The request being handled. */
  mcpReq: Pick<ServerContext["mcpReq"], "_meta" | "notify">;
}

/** The progress of one tool call. */
export interface ToolProgress {
  /**
   * Sends a progress notification with this text and keeps it for the heartbeat.
   * @param text What the call is doing or waiting for.
   */
  status(text: string): void;
  /** Ends the heartbeat; later `status` calls send nothing. */
  stop(): void;
}

/** Progress for a request without a progress token: sends nothing. */
const SILENT: ToolProgress = { status: () => {}, stop: () => {} };

/**
 * Starts the progress of a tool call. When the request has a progress token,
 * every `status` call and a heartbeat every {@link PROGRESS_HEARTBEAT_MS} send
 * a `notifications/progress` message with a growing `progress` number and the
 * last status text (none before the first status). A failure to send is
 * ignored. Without a progress token nothing is sent.
 * @param extra The tool handler's second argument.
 * @returns `status` to pass as a status callback and `stop` to call when the call returns.
 */
export function startProgress(extra: ProgressContext): ToolProgress {
  const progressToken = extra.mcpReq._meta?.progressToken;
  if (progressToken === undefined) {
    return SILENT;
  }
  let progress = 0;
  let last: string | undefined;
  let stopped = false;
  const send = (): void => {
    progress++;
    const notification: ProgressNotification = {
      method: "notifications/progress",
      params: {
        progressToken,
        progress,
        ...(last === undefined ? {} : { message: last }),
      },
    };
    try {
      extra.mcpReq.notify(notification).catch(() => {});
    } catch {
      // A client that is gone must not break the call.
    }
  };
  const heartbeat = setInterval(send, PROGRESS_HEARTBEAT_MS);
  heartbeat.unref?.();
  return {
    status: (text) => {
      if (stopped) return;
      last = text;
      send();
    },
    stop: () => {
      stopped = true;
      clearInterval(heartbeat);
    },
  };
}
