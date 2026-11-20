/**
 * `library-catalog.json`: the descriptions and family labels set for libraries
 * through `describe_library`. Version 1. It holds only what was set, keyed by
 * library name; defaults are computed elsewhere and never written here.
 *
 * Writes are atomic (a temporary file in the same directory, then a rename).
 * Reading never fails: a missing file is empty, and an unreadable or malformed
 * one is moved aside as `library-catalog.json.invalid-<time>` and read as
 * empty. A change made to the file on disk is read again on the next lookup.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { z } from "zod";
import { resolveConnectionsFilePath } from "../connections/applySavedConnections";
import { libraryNamesMatch } from "../store/types";
import type { AppConfig } from "../utils/config";
import { logger } from "../utils/logger";

/** What was set for one library. A field that was not set is absent. */
export interface CatalogEntry {
  /** The one-line description. */
  description?: string;
  /** The family label. */
  family?: string;
}

/** The file's name in the directory of the saved connections file. */
const CATALOG_FILE_NAME = "library-catalog.json";

const entrySchema = z.object({
  description: z.string().optional(),
  family: z.string().optional(),
});

const fileSchema = z.object({
  version: z.literal(1),
  libraries: z.record(z.string(), entrySchema),
});

/** The file's contents in memory: entries keyed by library name as set. */
type CatalogData = Record<string, CatalogEntry>;

/** What identifies the file version last read, so a change on disk is noticed. */
interface FileStamp {
  mtimeMs: number;
  size: number;
}

/** Reads and writes one `library-catalog.json`. */
export class LibraryCatalog {
  /** The file's path. */
  readonly path: string;
  private data: CatalogData = {};
  /** The stamp of the file last read or written; `null` when it did not exist. */
  private stamp: FileStamp | null | undefined;

  /**
   * @param filePath The file's path; its directory is created on the first write.
   */
  constructor(filePath: string) {
    this.path = filePath;
  }

  /**
   * Returns what was set for a library, matched as library names match
   * elsewhere (ignoring case and surrounding spaces).
   * @param library The library name.
   * @returns A copy of the entry; `{}` when nothing was set.
   */
  get(library: string): CatalogEntry {
    this.refresh();
    const key = findKey(this.data, library);
    return key === undefined ? {} : { ...this.data[key] };
  }

  /**
   * Sets each given field, or removes it when given an empty string, and writes
   * the file atomically. An entry left without fields is dropped. Fields that
   * are not given stay as they were.
   * @param library The library name; an existing entry keeps its key.
   * @param changes The fields to set or remove.
   * @returns The library's entry after the change.
   * @throws The file system's error when the file cannot be written; the file
   *   and the entries in memory then stay as they were.
   */
  set(library: string, changes: CatalogEntry): CatalogEntry {
    this.refresh();
    const next: CatalogData = { ...this.data };
    const key = findKey(next, library) ?? library.trim();
    const entry: CatalogEntry = { ...next[key] };
    for (const field of ["description", "family"] as const) {
      const value = changes[field];
      if (value === undefined) continue;
      const trimmed = value.trim();
      if (trimmed === "") {
        delete entry[field];
      } else {
        entry[field] = trimmed;
      }
    }
    if (entry.description === undefined && entry.family === undefined) {
      delete next[key];
    } else {
      next[key] = entry;
    }
    this.write(next);
    this.data = next;
    this.stamp = readStamp(this.path);
    return { ...entry };
  }

  /** Reads the file again when it changed on disk since the last read or write. */
  private refresh(): void {
    const current = readStamp(this.path);
    if (this.stamp !== undefined && sameStamp(this.stamp, current)) {
      return;
    }
    this.data = this.load();
    // Moving an invalid file aside changes the stamp; take it after loading.
    this.stamp = readStamp(this.path);
  }

  /** Reads the file; never throws. */
  private load(): CatalogData {
    let text: string;
    try {
      text = fs.readFileSync(this.path, "utf8");
    } catch (error) {
      if (errorCode(error) === "ENOENT") {
        return {};
      }
      this.moveAside(`it cannot be read (${errorCode(error)})`);
      return {};
    }

    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      this.moveAside("it is not valid JSON");
      return {};
    }

    const parsed = fileSchema.safeParse(json);
    if (!parsed.success) {
      this.moveAside("its structure is not a version 1 library catalog");
      return {};
    }
    const data: CatalogData = {};
    for (const [name, entry] of Object.entries(parsed.data.libraries)) {
      const copy: CatalogEntry = {};
      if (entry.description) copy.description = entry.description;
      if (entry.family) copy.family = entry.family;
      if (copy.description !== undefined || copy.family !== undefined) {
        data[name] = copy;
      }
    }
    return data;
  }

  /** Replaces the file atomically; the previous file stays when the write fails. */
  private write(data: CatalogData): void {
    const directory = path.dirname(this.path);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(
      directory,
      `.${path.basename(this.path)}.${process.pid}.${randomUUID()}.tmp`,
    );
    const content = { version: 1, libraries: data };
    try {
      const fd = fs.openSync(temporary, "wx");
      try {
        fs.writeFileSync(fd, `${JSON.stringify(content, null, 2)}\n`, "utf8");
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

  /** Moves the file aside so that it is read as empty from now on. */
  private moveAside(reason: string): void {
    const quarantine = `${this.path}.invalid-${Date.now()}`;
    try {
      fs.renameSync(this.path, quarantine);
      logger.warn(
        `⚠️ Ignored the library catalog in ${this.path} because ${reason}; moved the file to ${quarantine}.`,
      );
    } catch (error) {
      logger.warn(
        `⚠️ Ignored the library catalog in ${this.path} because ${reason}; moving it aside failed (${errorCode(error)}).`,
      );
    }
  }
}

/**
 * Finds the catalog file: `libraries.catalogFile` when set, otherwise
 * `library-catalog.json` in the directory of the saved connections file.
 * @param config The configuration holding the `libraries` section.
 * @param env The environment, for the location of the saved connections file.
 * @returns The file's path.
 */
export function resolveCatalogPath(
  config: Pick<AppConfig, "libraries">,
  env: NodeJS.ProcessEnv,
): string {
  const configured = config.libraries.catalogFile.trim();
  if (configured !== "") {
    return configured;
  }
  return path.join(path.dirname(resolveConnectionsFilePath(env)), CATALOG_FILE_NAME);
}

/** The key of the entry for `library`, if there is one. */
function findKey(data: CatalogData, library: string): string | undefined {
  return Object.keys(data).find((name) => libraryNamesMatch(name, library));
}

/** The file's stamp, or `null` when it cannot be read (usually: it does not exist). */
function readStamp(filePath: string): FileStamp | null {
  try {
    const stats = fs.statSync(filePath, { throwIfNoEntry: false });
    return stats === undefined ? null : { mtimeMs: stats.mtimeMs, size: stats.size };
  } catch {
    return null;
  }
}

function sameStamp(a: FileStamp | null, b: FileStamp | null): boolean {
  if (a === null || b === null) {
    return a === b;
  }
  return a.mtimeMs === b.mtimeMs && a.size === b.size;
}

function errorCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = (error as { code: unknown }).code;
    if (typeof code === "string") return code;
  }
  return "unknown error";
}
