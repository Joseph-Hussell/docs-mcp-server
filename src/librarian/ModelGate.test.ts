/**
 * Tests for the line of requests to the answer model.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GateBusyError, type GateTicket, ModelGate } from "./ModelGate";

/** Records the order in which acquisitions settle. */
function track(order: string[], label: string, acquiring: Promise<GateTicket>) {
  return acquiring.then((ticket) => {
    order.push(label);
    return ticket;
  });
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("ModelGate", () => {
  it("gives a place at once below capacity", async () => {
    const gate = new ModelGate();

    await gate.acquire({ priority: "answer", capacity: 2 });
    const second = await gate.acquire({ priority: "answer", capacity: 2 });

    expect(second).toBeDefined();
    expect(gate.hasFreePlace(2)).toBe(false);
  });

  it("serves waiters in arrival order", async () => {
    const gate = new ModelGate();
    const first = await gate.acquire({ priority: "answer", capacity: 1 });
    const order: string[] = [];
    const a = track(order, "a", gate.acquire({ priority: "answer", capacity: 1 }));
    const b = track(order, "b", gate.acquire({ priority: "answer", capacity: 1 }));

    first.release();
    (await a).release();
    (await b).release();

    expect(order).toEqual(["a", "b"]);
  });

  it("serves an answer waiter before an earlier background waiter", async () => {
    const gate = new ModelGate();
    const first = await gate.acquire({ priority: "answer", capacity: 1 });
    const order: string[] = [];
    const background = track(
      order,
      "background",
      gate.acquire({ priority: "background", capacity: 1 }),
    );
    const answer = track(
      order,
      "answer",
      gate.acquire({ priority: "answer", capacity: 1 }),
    );

    first.release();
    (await answer).release();
    await background;

    expect(order).toEqual(["answer", "background"]);
  });

  it("rejects with GateBusyError after maxWaitMs and removes the waiter", async () => {
    const gate = new ModelGate();
    const first = await gate.acquire({ priority: "answer", capacity: 1 });
    const waiting = gate.acquire({ priority: "answer", capacity: 1, maxWaitMs: 1000 });
    const rejected = expect(waiting).rejects.toBeInstanceOf(GateBusyError);

    await vi.advanceTimersByTimeAsync(1000);
    await rejected;

    expect(gate.answersAhead()).toBe(1);
    first.release();
    expect(gate.hasFreePlace(1)).toBe(true);
  });

  it("rejects at once with maxWaitMs 0 when no place is free", async () => {
    const gate = new ModelGate();
    await gate.acquire({ priority: "answer", capacity: 1 });

    await expect(
      gate.acquire({ priority: "answer", capacity: 1, maxWaitMs: 0 }),
    ).rejects.toBeInstanceOf(GateBusyError);
    expect(gate.answersAhead()).toBe(1);
  });

  it("names the answers in flight and waiting ahead in GateBusyError", async () => {
    const gate = new ModelGate();
    await gate.acquire({ priority: "answer", capacity: 1 });
    void gate.acquire({ priority: "answer", capacity: 1 });
    const waiting = gate.acquire({ priority: "answer", capacity: 1, maxWaitMs: 500 });
    const rejected = expect(waiting).rejects.toMatchObject({ ahead: 2 });

    await vi.advanceTimersByTimeAsync(500);

    await rejected;
  });

  it("rejects with the signal's reason when the signal aborts and removes the waiter", async () => {
    const gate = new ModelGate();
    const first = await gate.acquire({ priority: "answer", capacity: 1 });
    const controller = new AbortController();
    const waiting = gate.acquire({
      priority: "background",
      capacity: 1,
      signal: controller.signal,
    });
    const reason = new Error("stopped");

    controller.abort(reason);

    await expect(waiting).rejects.toBe(reason);
    first.release();
    expect(gate.hasFreePlace(1)).toBe(true);
  });

  it("frees one place when a ticket is released twice", async () => {
    const gate = new ModelGate();
    const first = await gate.acquire({ priority: "answer", capacity: 2 });
    await gate.acquire({ priority: "answer", capacity: 2 });

    first.release();
    first.release();

    expect(gate.hasFreePlace(2)).toBe(true);
    await gate.acquire({ priority: "answer", capacity: 2 });
    expect(gate.hasFreePlace(2)).toBe(false);
  });

  it("gives a place to a waiter with a larger capacity while one with a smaller capacity waits", async () => {
    const gate = new ModelGate();
    await gate.acquire({ priority: "answer", capacity: 1 });
    const order: string[] = [];
    void track(order, "small", gate.acquire({ priority: "answer", capacity: 1 }));
    void track(order, "large", gate.acquire({ priority: "answer", capacity: 2 }));

    await vi.advanceTimersByTimeAsync(0);

    expect(order).toEqual(["large"]);
  });

  describe("estimateWaitMs", () => {
    it("is undefined without a recorded duration", async () => {
      const gate = new ModelGate();
      await gate.acquire({ priority: "answer", capacity: 1 });

      expect(gate.estimateWaitMs(1)).toBeUndefined();
    });

    it("is 0 with a free place", () => {
      const gate = new ModelGate();
      gate.recordAnswerDuration(13_000);

      expect(gate.estimateWaitMs(1)).toBe(0);
    });

    it("is ceil((answers waiting + 1) / capacity) times the mean duration", async () => {
      const gate = new ModelGate();
      gate.recordAnswerDuration(10_000);
      gate.recordAnswerDuration(16_000);
      await gate.acquire({ priority: "answer", capacity: 2 });
      await gate.acquire({ priority: "answer", capacity: 2 });
      void gate.acquire({ priority: "answer", capacity: 2 });
      void gate.acquire({ priority: "answer", capacity: 2 });
      void gate.acquire({ priority: "background", capacity: 2 });

      // Two answers waiting: ceil(3 / 2) = 2 rounds of 13 s.
      expect(gate.estimateWaitMs(2)).toBe(26_000);
    });

    it("counts only the last five durations", async () => {
      const gate = new ModelGate();
      gate.recordAnswerDuration(100_000);
      for (let i = 0; i < 5; i++) gate.recordAnswerDuration(10_000);
      await gate.acquire({ priority: "answer", capacity: 1 });

      expect(gate.estimateWaitMs(1)).toBe(10_000);
    });
  });
});
