/**
 * Tests for the progress notifications of a tool call.
 */
import type { ProgressNotification } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PROGRESS_HEARTBEAT_MS, type ProgressContext, startProgress } from "./progress";

/** A handler argument with `progressToken` (none when undefined) and a recording `notify`. */
function context(progressToken?: string | number) {
  const notify = vi.fn(async (_notification: ProgressNotification) => {});
  const extra = {
    mcpReq: {
      ...(progressToken === undefined ? {} : { _meta: { progressToken } }),
      notify,
    },
  } as unknown as ProgressContext;
  return { extra, notify };
}

/** The `progress` and `message` of each notification sent. */
function sent(notify: ReturnType<typeof context>["notify"]) {
  return notify.mock.calls.map(([notification]) => ({
    progress: notification.params.progress,
    message: notification.params.message,
  }));
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("startProgress", () => {
  it("sends nothing for a request without a progress token", async () => {
    const { extra, notify } = context();

    const progress = startProgress(extra);
    progress.status("writing the answer");
    await vi.advanceTimersByTimeAsync(PROGRESS_HEARTBEAT_MS * 3);
    progress.stop();

    expect(notify).not.toHaveBeenCalled();
  });

  it("sends one notification with the token and the text for a status", () => {
    const { extra, notify } = context("token-1");

    startProgress(extra).status("waiting for the answer model, 1 lookup ahead");

    expect(notify).toHaveBeenCalledExactlyOnceWith({
      method: "notifications/progress",
      params: {
        progressToken: "token-1",
        progress: 1,
        message: "waiting for the answer model, 1 lookup ahead",
      },
    });
  });

  it("repeats the last text every 10 s with a growing number", async () => {
    const { extra, notify } = context(7);
    const progress = startProgress(extra);

    progress.status("waiting for the answer model, 2 lookups ahead");
    await vi.advanceTimersByTimeAsync(PROGRESS_HEARTBEAT_MS);
    progress.status("writing the answer");
    await vi.advanceTimersByTimeAsync(PROGRESS_HEARTBEAT_MS * 2);
    progress.stop();

    expect(sent(notify)).toEqual([
      { progress: 1, message: "waiting for the answer model, 2 lookups ahead" },
      { progress: 2, message: "waiting for the answer model, 2 lookups ahead" },
      { progress: 3, message: "writing the answer" },
      { progress: 4, message: "writing the answer" },
      { progress: 5, message: "writing the answer" },
    ]);
  });

  it("sends nothing after stop", async () => {
    const { extra, notify } = context("token-1");
    const progress = startProgress(extra);
    progress.status("writing the answer");

    progress.stop();
    progress.status("writing the answer");
    await vi.advanceTimersByTimeAsync(PROGRESS_HEARTBEAT_MS * 3);

    expect(notify).toHaveBeenCalledOnce();
  });

  it("swallows a rejected send", async () => {
    const { extra, notify } = context("token-1");
    notify.mockRejectedValue(new Error("connection closed"));
    const progress = startProgress(extra);

    expect(() => progress.status("writing the answer")).not.toThrow();
    await vi.advanceTimersByTimeAsync(PROGRESS_HEARTBEAT_MS);
    progress.stop();

    expect(notify).toHaveBeenCalledTimes(2);
  });
});
