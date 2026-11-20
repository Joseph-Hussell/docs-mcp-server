/**
 * Tests for library-catalog.json: reading, setting and removing values, changes
 * on disk, an unreadable file, and where the file lives.
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { AppConfig } from "../utils/config";
import { LibraryCatalog, resolveCatalogPath } from "./LibraryCatalog";

let tmpDir: string;
let filePath: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-catalog-test-"));
  filePath = path.join(tmpDir, "nested", "library-catalog.json");
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** A configuration whose `libraries.catalogFile` is `catalogFile`. */
function configWith(catalogFile: string): Pick<AppConfig, "libraries"> {
  return {
    libraries: {
      confidenceThreshold: 0.8,
      optionsPerQuestion: 100,
      familyLimit: 3,
      candidateLimit: 8,
      timeoutMs: 5000,
      catalogFile,
    },
  };
}

describe("LibraryCatalog", () => {
  it("reads a missing file as empty", () => {
    expect(new LibraryCatalog(filePath).get("neon")).toEqual({});
  });

  it("keeps a set value for a new instance", () => {
    new LibraryCatalog(filePath).set("neon", {
      description: "Serverless Postgres",
      family: "neon",
    });

    expect(new LibraryCatalog(filePath).get("neon")).toEqual({
      description: "Serverless Postgres",
      family: "neon",
    });
  });

  it("removes a field set to an empty string and keeps the other", () => {
    const catalog = new LibraryCatalog(filePath);
    catalog.set("neon", { description: "Serverless Postgres", family: "neon" });

    const entry = catalog.set("neon", { family: "" });

    expect(entry).toEqual({ description: "Serverless Postgres" });
    expect(new LibraryCatalog(filePath).get("neon")).toEqual({
      description: "Serverless Postgres",
    });
  });

  it("drops an entry left without fields", () => {
    const catalog = new LibraryCatalog(filePath);
    catalog.set("neon", { description: "Serverless Postgres" });

    catalog.set("neon", { description: "" });

    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(saved).toEqual({ version: 1, libraries: {} });
  });

  it("picks up a change made to the file on disk", () => {
    const catalog = new LibraryCatalog(filePath);
    catalog.set("neon", { description: "old" });

    fs.writeFileSync(
      filePath,
      JSON.stringify({
        version: 1,
        libraries: { neon: { description: "changed on disk, longer" } },
      }),
    );

    expect(catalog.get("neon")).toEqual({ description: "changed on disk, longer" });
  });

  it("moves an unreadable file aside and reads it as empty", () => {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, "{ not json");

    const entry = new LibraryCatalog(filePath).get("neon");

    expect(entry).toEqual({});
    const names = fs.readdirSync(path.dirname(filePath));
    expect(names).toHaveLength(1);
    expect(names[0]).toMatch(/^library-catalog\.json\.invalid-\d+$/);
  });

  it("matches names as library names match elsewhere", () => {
    const catalog = new LibraryCatalog(filePath);
    catalog.set("Supabase-JS", { family: "supabase" });

    catalog.set(" supabase-js ", { description: "Supabase client" });

    expect(catalog.get("SUPABASE-js")).toEqual({
      description: "Supabase client",
      family: "supabase",
    });
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    expect(Object.keys(saved.libraries)).toEqual(["Supabase-JS"]);
  });
});

describe("resolveCatalogPath", () => {
  it("puts the file beside the saved connections file by default", () => {
    const connections = path.join(tmpDir, "conf", "connections.json");

    expect(
      resolveCatalogPath(configWith(""), { DOCS_MCP_CONNECTIONS_FILE: connections }),
    ).toBe(path.join(tmpDir, "conf", "library-catalog.json"));
  });

  it("uses libraries.catalogFile when it is set", () => {
    const configured = path.join(tmpDir, "elsewhere.json");

    expect(
      resolveCatalogPath(configWith(configured), {
        DOCS_MCP_CONNECTIONS_FILE: path.join(tmpDir, "connections.json"),
      }),
    ).toBe(configured);
  });
});
