/**
 * The report files: one JSON file per library version,
 * `<reportDir>/<library>/<version>.json`, holding the report of the last index
 * run and of the last refresh run. Names are lower-cased and percent-encoded,
 * the unversioned version is `_unversioned`.
 *
 * Writes are atomic (a temporary file in the same directory, then a rename).
 * A file that is missing, cannot be read or does not hold a report reads as no
 * report.
 */
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveConnectionsFilePath } from "../connections/applySavedConnections";
import { normalizeLibraryName, normalizeVersionLabel } from "../store/types";
import { logger } from "../utils/logger";
import {
  type IndexReportFile,
  indexReportFileSchema,
  type RunReport,
} from "./IndexReport";

/** The directory's name beside the saved connections file. */
const REPORT_DIR_NAME = "index-reports";

/** The file name of the unversioned version. */
const UNVERSIONED = "_unversioned";

/** Names Windows reserves for devices, with or without an extension. */
const RESERVED_NAME = /^(?:con|prn|aux|nul|com\d|lpt\d)$/;

/** A version's report file and the version it is for. */
export interface VersionReport {
  /** The version as the reports name it; `""` for the unversioned one. */
  version: string;
  file: IndexReportFile;
}

/** Reads and writes the report files under one directory. */
export class IndexReportFiles {
  /** The directory holding one subdirectory per library. */
  readonly dir: string;

  /**
   * @param dir The directory; it is created on the first write.
   */
  constructor(dir: string) {
    this.dir = dir;
  }

  /**
   * Reads the report file of a library version.
   * @param library The library, matched ignoring case and surrounding spaces.
   * @param version The version; `""` for the unversioned one.
   * @returns The file's reports, or `null` when there is no readable report.
   */
  read(library: string, version: string): IndexReportFile | null {
    return readReportFile(this.pathOf(library, version));
  }

  /**
   * Finds the library's report whose index run, or without one whose refresh
   * run, finished last.
   * @param library The library.
   * @returns That report and its version, or `null` when the library has none.
   */
  latest(library: string): VersionReport | null {
    const directory = path.join(this.dir, fileNameOf(normalizeLibraryName(library)));
    let names: string[];
    try {
      names = fs.readdirSync(directory).filter((name) => name.endsWith(".json"));
    } catch {
      return null;
    }
    let best: { at: string; report: VersionReport } | null = null;
    for (const name of names) {
      const file = readReportFile(path.join(directory, name));
      const run = file?.index ?? file?.refresh;
      if (file === null || run === undefined) continue;
      if (best === null || run.finishedAt > best.at) {
        best = { at: run.finishedAt, report: { version: run.version, file } };
      }
    }
    return best?.report ?? null;
  }

  /**
   * The title of the page at the version's source URL, as the last index run
   * (or, without one, the last refresh run) recorded it.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @returns The title, or `null` when no report records one.
   */
  sourceTitle(library: string, version: string): string | null {
    const file = this.read(library, version);
    const title = file?.index?.sourceTitle || file?.refresh?.sourceTitle;
    return title ? title : null;
  }

  /**
   * Writes the report of an index run, replacing the version's earlier reports.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param report The run's report.
   * @throws The file system's error when the file cannot be written.
   */
  writeIndex(library: string, version: string, report: RunReport): void {
    this.write(library, version, { index: report });
  }

  /**
   * Writes the report of a refresh run, keeping the report of the last index run.
   * @param library The library.
   * @param version The version; `""` for the unversioned one.
   * @param report The run's report.
   * @throws The file system's error when the file cannot be written.
   */
  writeRefresh(library: string, version: string, report: RunReport): void {
    const index = this.read(library, version)?.index;
    this.write(
      library,
      version,
      index === undefined ? { refresh: report } : { index, refresh: report },
    );
  }

  /** The file's path for a library version. */
  private pathOf(library: string, version: string): string {
    const normalizedVersion = normalizeVersionLabel(version);
    return path.join(
      this.dir,
      fileNameOf(normalizeLibraryName(library)),
      `${normalizedVersion === "" ? UNVERSIONED : fileNameOf(normalizedVersion)}.json`,
    );
  }

  /** Replaces the file atomically; the previous file stays when the write fails. */
  private write(library: string, version: string, content: IndexReportFile): void {
    const target = this.pathOf(library, version);
    const directory = path.dirname(target);
    fs.mkdirSync(directory, { recursive: true });
    const temporary = path.join(
      directory,
      `.${path.basename(target)}.${process.pid}.${randomUUID()}.tmp`,
    );
    try {
      const fd = fs.openSync(temporary, "wx");
      try {
        fs.writeFileSync(fd, `${JSON.stringify(content, null, 2)}\n`, "utf8");
        fs.fsyncSync(fd);
      } finally {
        fs.closeSync(fd);
      }
      fs.renameSync(temporary, target);
    } catch (error) {
      try {
        fs.rmSync(temporary, { force: true });
      } catch {
        // Leaving a stray temporary file is better than hiding the write error.
      }
      throw error;
    }
  }
}

/**
 * Finds the report directory: `pageChecks.reportDir` when set, otherwise
 * `index-reports` in the directory of the saved connections file.
 * @param config A configuration holding the `pageChecks` section's `reportDir`.
 * @param env The environment, for the location of the saved connections file.
 * @returns The directory's path.
 */
export function resolveReportDir(
  config: { pageChecks: { reportDir: string } },
  env: NodeJS.ProcessEnv,
): string {
  const configured = config.pageChecks.reportDir.trim();
  if (configured !== "") {
    return configured;
  }
  return path.join(path.dirname(resolveConnectionsFilePath(env)), REPORT_DIR_NAME);
}

/**
 * A name as a file name: percent-encoded, with the characters that
 * `encodeURIComponent` keeps but file systems refuse (`*`, a trailing dot, a
 * device name) encoded too.
 */
function fileNameOf(name: string): string {
  const encoded = encodeURIComponent(name).replace(/\*/g, "%2A").replace(/\.$/, "%2E");
  return RESERVED_NAME.test(encoded)
    ? `%${encoded.charCodeAt(0).toString(16).toUpperCase()}${encoded.slice(1)}`
    : encoded;
}

/** Reads one report file; `null` when it is missing, unreadable or not a report. */
function readReportFile(filePath: string): IndexReportFile | null {
  let text: string;
  try {
    text = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  try {
    const parsed = indexReportFileSchema.safeParse(JSON.parse(text));
    if (parsed.success) {
      return parsed.data;
    }
  } catch {
    // Not JSON: read as no report, like a file of the wrong shape.
  }
  logger.debug(`Ignored the index report ${filePath}: it does not hold a report`);
  return null;
}
