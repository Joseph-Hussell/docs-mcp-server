/**
 * `connections.json`: the connection settings saved from the app. Version 1.
 *
 * Writes are atomic (a temporary file in the same directory, then a rename) and
 * owner-only where the platform supports file modes. Reading never fails: a
 * missing file is empty, and an unreadable or malformed one is moved aside as
 * `connections.json.invalid-<time>` and read as empty.
 *
 * Runs before the configuration is loaded, so it imports nothing that loads it.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { logger } from "../utils/logger";
import type {
  SavedConnections,
  SavedEmbedding,
  SavedEmbeddingStart,
  SavedFields,
} from "./types";

const startSchema = z.object({
  confirmed: z.boolean(),
  attempts: z.number().int().min(0),
  acceptedModel: z.string().optional(),
  rejected: z.object({ at: z.string(), reason: z.string() }).optional(),
});

const fileSchema = z.object({
  version: z.literal(1),
  embedding: z
    .object({
      start: startSchema.optional(),
      previous: z.record(z.string(), z.string()).optional(),
    })
    .catchall(z.string())
    .optional(),
  decision: z.record(z.string(), z.string()).optional(),
  answer: z.record(z.string(), z.string()).optional(),
});

/** Owner read and write only. */
const FILE_MODE = 0o600;

/**
 * Returns a new, empty saved-connections record.
 * @returns A version 1 record without connections.
 */
export function emptyConnections(): SavedConnections {
  return { version: 1 };
}

/** Reads and writes one `connections.json`. */
export class SavedConnectionsFile {
  /** The file's path. */
  readonly path: string;

  /**
   * @param filePath The file's path; its directory is created on the first write.
   */
  constructor(filePath: string) {
    this.path = filePath;
  }

  /**
   * Reads the file. Never throws: a missing file is empty; an unreadable or
   * malformed one is logged as a warning, moved aside and read as empty.
   * @returns The saved connections.
   */
  load(): SavedConnections {
    let text: string;
    try {
      text = fs.readFileSync(this.path, "utf8");
    } catch (error) {
      if (isNotFound(error)) {
        return emptyConnections();
      }
      this.moveAside(`it cannot be read (${errorCode(error)})`);
      return emptyConnections();
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      // The parser's message quotes the file, which may hold keys.
      this.moveAside("it is not valid JSON");
      return emptyConnections();
    }

    const parsed = fileSchema.safeParse(json);
    if (!parsed.success) {
      this.moveAside("its structure is not a version 1 connections file");
      return emptyConnections();
    }
    return toSavedConnections(parsed.data);
  }

  /**
   * Replaces the file atomically with owner-only permissions where supported.
   * When the write fails, the previous file is left as it was.
   * @param data The saved connections.
   * @throws The file system's error when the file cannot be written.
   */
  write(data: SavedConnections): void {
    const directory = path.dirname(this.path);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(
      directory,
      `.${path.basename(this.path)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      const fd = fs.openSync(temporary, "wx", FILE_MODE);
      try {
        fs.writeFileSync(fd, `${JSON.stringify(data, null, 2)}\n`, "utf8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporary, this.path);
    } catch (error) {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Leaving a stray temporary file is better than hiding the write error.
      }
      throw error;
    }
  }

  /** Moves the file aside so that the next start reads it as empty. */
  private moveAside(reason: string): void {
    const quarantine = `${this.path}.invalid-${Date.now()}`;
    try {
      fs.renameSync(this.path, quarantine);
      logger.warn(
        `⚠️ Ignored the saved model connections in ${this.path} because ${reason}; moved the file to ${quarantine}.`,
      );
    } catch (error) {
      logger.warn(
        `⚠️ Ignored the saved model connections in ${this.path} because ${reason}; moving it aside failed (${errorCode(error)}).`,
      );
    }
  }
}

/** Copies the parsed file into the saved-connections types. */
function toSavedConnections(data: z.infer<typeof fileSchema>): SavedConnections {
  const result: SavedConnections = { version: 1 };
  if (data.embedding) {
    const { start, ...fields } = data.embedding;
    const embedding: SavedEmbedding = {};
    for (const [name, value] of Object.entries(fields)) {
      if (typeof value === "string") {
        embedding[name] = value;
      }
    }
    if (data.embedding.previous) {
      embedding.previous = { ...data.embedding.previous };
    }
    if (start) {
      const copy: SavedEmbeddingStart = {
        confirmed: start.confirmed,
        attempts: start.attempts,
      };
      if (start.acceptedModel !== undefined) copy.acceptedModel = start.acceptedModel;
      if (start.rejected !== undefined) copy.rejected = { ...start.rejected };
      embedding.start = copy;
    }
    result.embedding = embedding;
  }
  if (data.decision) result.decision = { ...data.decision } satisfies SavedFields;
  if (data.answer) result.answer = { ...data.answer } satisfies SavedFields;
  return result;
}

function isNotFound(error: unknown): boolean {
  return errorCode(error) === "ENOENT";
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "unknown error";
}
