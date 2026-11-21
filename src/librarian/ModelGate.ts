/**
 * The line for requests to the answer model: at most a given number of places
 * are in use at once, and waiting requests are served in arrival order, written
 * answers before background work such as context lines. One gate serves the
 * whole process ({@link answerModelGate}); the capacity is passed with each
 * request, so a changed setting applies to the next request.
 */

/** Whose request waits: a written answer, or background work such as a context line. */
export type GatePriority = "answer" | "background";

/** A place in the line; `release` gives it back and may be called more than once. */
export interface GateTicket {
  /** Gives the place back; calls after the first do nothing. */
  release(): void;
}

/** Options of {@link ModelGate.acquire}. */
export interface GateAcquireOptions {
  /** `answer` waiters are served before `background` waiters. */
  priority: GatePriority;
  /** A place is given while fewer than this many are in use. */
  capacity: number;
  /** Longest wait (ms); without it the request waits as long as it takes. */
  maxWaitMs?: number;
  /** Aborts the wait. */
  signal?: AbortSignal;
}

/** A request waited longer than its `maxWaitMs`, or found no free place with `maxWaitMs` 0. */
export class GateBusyError extends Error {
  /** Answers in flight plus answers that were waiting ahead of the request. */
  readonly ahead: number;

  /**
   * @param ahead Answers in flight plus answers waiting ahead of the request.
   */
  constructor(ahead: number) {
    super(`the answer model is busy with ${ahead} other lookups`);
    this.name = "GateBusyError";
    this.ahead = ahead;
  }
}

/** Answer durations the estimate averages. */
const DURATIONS_KEPT = 5;

/** A request waiting for a place. */
interface Waiter {
  priority: GatePriority;
  capacity: number;
  grant: (ticket: GateTicket) => void;
  /** Stops the wait timer and removes the abort listener. */
  cleanup: () => void;
}

/** Counts the places in use and serves the waiting requests. */
export class ModelGate {
  private inUse = 0;
  private answersInFlight = 0;
  private readonly waiting: Record<GatePriority, Waiter[]> = {
    answer: [],
    background: [],
  };
  private readonly durations: number[] = [];

  /**
   * Waits for a place. A place is given at once while fewer than `capacity`
   * are in use; otherwise the request waits in its priority's list.
   * @param options The priority, the capacity, the longest wait and the abort signal.
   * @returns The ticket of the place.
   * @throws {GateBusyError} When `maxWaitMs` passes, or at once with `maxWaitMs` 0 and no free place.
   * @throws The signal's reason when the signal aborts; the waiter leaves the line.
   */
  acquire(options: GateAcquireOptions): Promise<GateTicket> {
    const { priority, capacity, maxWaitMs, signal } = options;
    if (signal?.aborted) {
      return Promise.reject(signal.reason);
    }
    if (this.inUse < capacity) {
      return Promise.resolve(this.take(priority));
    }
    if (maxWaitMs !== undefined && maxWaitMs <= 0) {
      return Promise.reject(new GateBusyError(this.answersAhead()));
    }
    return new Promise<GateTicket>((resolve, reject) => {
      let timer: NodeJS.Timeout | undefined;
      const onAbort = (): void => {
        this.remove(waiter);
        waiter.cleanup();
        reject(signal?.reason);
      };
      const waiter: Waiter = {
        priority,
        capacity,
        grant: (ticket) => {
          waiter.cleanup();
          resolve(ticket);
        },
        cleanup: () => {
          clearTimeout(timer);
          signal?.removeEventListener("abort", onAbort);
        },
      };
      if (maxWaitMs !== undefined) {
        timer = setTimeout(() => {
          const ahead = this.answersInFlight + this.answersWaitingBefore(waiter);
          this.remove(waiter);
          waiter.cleanup();
          reject(new GateBusyError(ahead));
        }, maxWaitMs);
      }
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting[priority].push(waiter);
    });
  }

  /**
   * Whether a request with this capacity gets a place without waiting.
   * @param capacity The request's capacity.
   * @returns `true` while fewer than `capacity` places are in use.
   */
  hasFreePlace(capacity: number): boolean {
    return this.inUse < capacity;
  }

  /**
   * Answers in flight plus answers waiting: the lookups ahead of an answer
   * that arrives now.
   * @returns The count.
   */
  answersAhead(): number {
    return this.answersInFlight + this.waiting.answer.length;
  }

  /**
   * Estimates how long an answer that arrives now waits:
   * `ceil((answers waiting + 1) / capacity) × mean duration` of the last answers.
   * Background requests in flight are not counted.
   * @param capacity The request's capacity.
   * @returns 0 with a free place, `undefined` when no answer duration is
   *   recorded, otherwise the estimate (ms).
   */
  estimateWaitMs(capacity: number): number | undefined {
    if (this.hasFreePlace(capacity)) {
      return 0;
    }
    if (this.durations.length === 0) {
      return undefined;
    }
    const mean =
      this.durations.reduce((sum, duration) => sum + duration, 0) / this.durations.length;
    return Math.ceil((this.waiting.answer.length + 1) / Math.max(1, capacity)) * mean;
  }

  /**
   * Records how long a successful answer held its place; only the last five count.
   * @param ms The duration (ms).
   */
  recordAnswerDuration(ms: number): void {
    this.durations.push(ms);
    if (this.durations.length > DURATIONS_KEPT) {
      this.durations.shift();
    }
  }

  /** Takes a place and returns its ticket. */
  private take(priority: GatePriority): GateTicket {
    this.inUse++;
    if (priority === "answer") this.answersInFlight++;
    let released = false;
    return {
      release: () => {
        if (released) return;
        released = true;
        this.inUse--;
        if (priority === "answer") this.answersInFlight--;
        this.dispatch();
      },
    };
  }

  /** Gives free places to waiters: the first answer waiter is tried before the first background waiter. */
  private dispatch(): void {
    for (;;) {
      const next = [this.waiting.answer[0], this.waiting.background[0]].find(
        (waiter) => waiter !== undefined && this.inUse < waiter.capacity,
      );
      if (next === undefined) return;
      this.remove(next);
      next.grant(this.take(next.priority));
    }
  }

  /** Answer waiters ahead of `waiter` in the answer list. */
  private answersWaitingBefore(waiter: Waiter): number {
    if (waiter.priority !== "answer") return this.waiting.answer.length;
    const index = this.waiting.answer.indexOf(waiter);
    return index === -1 ? this.waiting.answer.length : index;
  }

  /** Removes a waiter from its list. */
  private remove(waiter: Waiter): void {
    const list = this.waiting[waiter.priority];
    const index = list.indexOf(waiter);
    if (index !== -1) list.splice(index, 1);
  }
}

/** The process's gate for the answer model, shared by written answers and context lines. */
export const answerModelGate = new ModelGate();
