/**
 * Tests for the queue of library versions with a fake pass, a fake document
 * service and the real event bus, and for `startChunkContextWriter`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventBusService } from "../events/EventBusService";
import { EventType } from "../events/types";
import { type PipelineJob, PipelineJobStatus } from "../pipeline/types";
import type { IDocumentManagement } from "../store/trpc/interfaces";
import { type LibrarySummary, VersionStatus } from "../store/types";
import { loadConfig } from "../utils/config";
import { ChunkContextWriter, type ChunkContextWriterDeps } from "./ChunkContextWriter";
import { CHUNK_CONTEXT_DEFAULT_CONFIG } from "./config";
import { startChunkContextWriter } from "./index";

/** A promise with its resolve function. */
function deferred() {
  let resolve: () => void = () => {};
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/** Lets pending promise callbacks run. */
async function flush(): Promise<void> {
  for (let i = 0; i < 20; i++) await Promise.resolve();
}

/** A job status change of a library version. */
function job(library: string, version: string | null, status: PipelineJobStatus) {
  return { library, version, status } as PipelineJob;
}

/** A library summary with one version per entry. */
function library(
  name: string,
  versions: Array<{ version: string; status: VersionStatus }>,
): LibrarySummary {
  return {
    library: name,
    versions: versions.map(({ version, status }, id) => ({
      id,
      ref: { library: name, version },
      status,
      counts: { documents: 1, uniqueUrls: 1 },
      indexedAt: null,
    })),
  } as LibrarySummary;
}

interface Setup {
  hasModel?: boolean;
  libraries?: LibrarySummary[];
  untried?: (library: string, version: string) => number;
}

const running: ChunkContextWriter[] = [];

/** A started writer with a pass whose runs finish when the test says so. */
function writerWith(setup: Setup = {}) {
  const eventBus = new EventBusService();
  const runs: Array<{
    library: string;
    version: string;
    signal: AbortSignal;
    done: () => void;
  }> = [];
  const pass = {
    run: vi.fn((library: string, version: string, signal: AbortSignal) => {
      const { promise, resolve } = deferred();
      runs.push({ library, version, signal, done: resolve });
      return promise.then(() => ({ windows: 0, written: 0, tried: 0, failed: 0 }));
    }),
  };
  const docService = {
    listLibraries: vi.fn(async () => setup.libraries ?? []),
    countChunkContexts: vi.fn(async (name: string, version: string) => ({
      chunks: 10,
      withContext: 0,
      untried: setup.untried?.(name, version) ?? 0,
    })),
  };
  const deps: ChunkContextWriterDeps = {
    pass,
    docService,
    eventBus,
    settings: { ...CHUNK_CONTEXT_DEFAULT_CONFIG, startupDelayMinutes: 5 },
    hasModel: () => setup.hasModel ?? true,
  };
  const writer = new ChunkContextWriter(deps);
  writer.start();
  running.push(writer);
  const completed = (name: string, version: string | null) =>
    eventBus.emit(
      EventType.JOB_STATUS_CHANGE,
      job(name, version, PipelineJobStatus.COMPLETED),
    );
  return { writer, eventBus, pass, runs, docService, completed };
}

/** The library and version of each run, in order. */
const labels = (runs: Array<{ library: string; version: string }>) =>
  runs.map((run) => `${run.library}@${run.version}`);

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  for (const writer of running.splice(0)) writer.stop();
  vi.useRealTimers();
});

describe("ChunkContextWriter", () => {
  it("queues the version of a completed job and not of a failed or cancelled one", async () => {
    const { eventBus, runs, completed } = writerWith();

    eventBus.emit(EventType.JOB_STATUS_CHANGE, job("vue", "3", PipelineJobStatus.FAILED));
    eventBus.emit(
      EventType.JOB_STATUS_CHANGE,
      job("vue", "3", PipelineJobStatus.CANCELLED),
    );
    eventBus.emit(
      EventType.JOB_STATUS_CHANGE,
      job("vue", "3", PipelineJobStatus.RUNNING),
    );
    completed("react", null);
    await flush();

    expect(labels(runs)).toEqual(["react@"]);
  });

  it("does not queue a version twice while it waits", async () => {
    const { writer, runs } = writerWith();

    writer.enqueue("a", "1");
    writer.enqueue("b", "1");
    writer.enqueue("B", "1");
    await flush();
    runs[0].done();
    await flush();
    runs[1].done();
    await flush();

    expect(labels(runs)).toEqual(["a@1", "b@1"]);
  });

  it("runs one pass at a time, in queue order", async () => {
    const { writer, runs } = writerWith();

    writer.enqueue("a", "1");
    writer.enqueue("b", "");
    writer.enqueue("c", "2");
    await flush();
    expect(labels(runs)).toEqual(["a@1"]);

    runs[0].done();
    await flush();
    expect(labels(runs)).toEqual(["a@1", "b@"]);

    runs[1].done();
    await flush();
    expect(labels(runs)).toEqual(["a@1", "b@", "c@2"]);
  });

  it("queues at startup only completed versions with chunks neither written nor tried", async () => {
    const { runs, docService } = writerWith({
      libraries: [
        library("neon", [
          { version: "", status: VersionStatus.COMPLETED },
          { version: "2", status: VersionStatus.COMPLETED },
          { version: "3", status: VersionStatus.FAILED },
        ]),
        library("vue", [{ version: "3", status: VersionStatus.COMPLETED }]),
      ],
      untried: (name, version) => (name === "neon" && version === "2" ? 0 : 5),
    });

    await vi.advanceTimersByTimeAsync(4 * 60 * 1000);
    expect(docService.listLibraries).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(60 * 1000);
    await flush();
    runs[0]?.done();
    await flush();

    expect(labels(runs)).toEqual(["neon@", "vue@3"]);
    expect(docService.countChunkContexts).not.toHaveBeenCalledWith("neon", "3");
  });

  it("queues nothing without an answer model", async () => {
    const { runs, docService, completed } = writerWith({
      hasModel: false,
      libraries: [library("neon", [{ version: "", status: VersionStatus.COMPLETED }])],
      untried: () => 5,
    });

    completed("neon", null);
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);

    expect(runs).toEqual([]);
    expect(docService.listLibraries).not.toHaveBeenCalled();
  });

  it("aborts the running pass and clears the startup timer on stop", async () => {
    const { writer, runs, docService, completed } = writerWith();
    completed("neon", null);
    await flush();

    writer.stop();
    await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
    completed("vue", "3");
    await flush();

    expect(runs[0].signal.aborted).toBe(true);
    expect(labels(runs)).toEqual(["neon@"]);
    expect(docService.listLibraries).not.toHaveBeenCalled();
  });
});

describe("startChunkContextWriter", () => {
  /** A local document service; vector search is on unless `vectors` is false. */
  function docService(vectors = true): IDocumentManagement {
    return {
      getActiveEmbeddingConfig: () =>
        vectors
          ? { provider: "openai", model: "m", dimensions: 768, modelSpec: "openai:m" }
          : null,
      listLibraries: async () => [],
      findChunksWithoutContext: async () => [],
      writeChunkContexts: async () => 0,
      countChunkContexts: async () => ({ chunks: 0, withContext: 0, untried: 0 }),
    } as unknown as IDocumentManagement;
  }

  function configWith(maxConcurrency: number) {
    const config = loadConfig();
    config.chunkContext.maxConcurrency = maxConcurrency;
    return config;
  }

  it("starts a writer on a server that may write, with vector search", () => {
    const writer = startChunkContextWriter(configWith(2), {
      docService: docService(),
      eventBus: new EventBusService(),
      enabled: true,
    });

    expect(writer).toBeInstanceOf(ChunkContextWriter);
    writer?.stop();
  });

  it("returns null when disabled, at concurrency 0 or without vector search", () => {
    const cases: Array<[string, number, boolean, boolean]> = [
      ["disabled", 2, false, true],
      ["concurrency 0", 0, true, true],
      ["no vector search", 2, true, false],
    ];
    for (const [label, concurrency, enabled, vectors] of cases) {
      expect
        .soft(
          startChunkContextWriter(configWith(concurrency), {
            docService: docService(vectors),
            eventBus: new EventBusService(),
            enabled,
          }),
          label,
        )
        .toBeNull();
    }
  });

  it("returns null for a document service without the store methods", () => {
    const remote = {
      getActiveEmbeddingConfig: () => ({ provider: "openai", model: "m" }),
      listLibraries: async () => [],
    } as unknown as IDocumentManagement;

    expect(
      startChunkContextWriter(configWith(2), {
        docService: remote,
        eventBus: new EventBusService(),
        enabled: true,
      }),
    ).toBeNull();
  });
});
