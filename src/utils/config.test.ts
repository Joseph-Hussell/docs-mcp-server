import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import yaml from "yaml";
import {
  type AppConfig,
  defaults,
  getConfigMappedCliKeys,
  getConfigValue,
  isValidConfigPath,
  isVectorDimensionExplicit,
  loadConfig,
  parseConfigValue,
} from "./config";

// env-paths names the directory of the managed default config. Each test points
// it at a throwaway directory of its own, so no test reads or writes the
// developer's config. loadConfig() reads `config` on every call, so the getter
// sees the current test's directory.
const managed = vi.hoisted(() => ({ dir: "" }));
vi.mock("env-paths", () => ({
  default: () => ({
    get config() {
      return managed.dir;
    },
  }),
}));

/** Environment variables without the DOCS_MCP_ prefix that loadConfig() reads. */
const UNPREFIXED_ENV = ["PORT", "HOST", "DOCS_MCP_CONFIG", "OPENAI_API_KEY"];

let tmpDir: string;

beforeEach(() => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "docs-mcp-config-test-"));
  managed.dir = path.join(tmpDir, "managed");
  // Start every test from the built-in defaults. This also drops the
  // DOCS_MCP_CONFIG that vite.config.ts sets, so the managed default path is
  // reachable.
  for (const name of Object.keys(process.env)) {
    if (name.startsWith("DOCS_MCP_") || UNPREFIXED_ENV.includes(name)) {
      vi.stubEnv(name, undefined);
    }
  }
});

afterEach(() => {
  vi.unstubAllEnvs();
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

/** The managed default config file, which loadConfig() writes back. */
const managedConfigPath = () => path.join(managed.dir, "config.yaml");

/** Writes a config file into the test's directory and returns its path. */
function writeConfigFile(name: string, content: string): string {
  const filePath = path.join(tmpDir, name);
  fs.writeFileSync(filePath, content);
  return filePath;
}

/** Loads with an explicit config path that does not exist, so no file applies. */
const loadWithoutFile = (cliArgs: Record<string, unknown> = {}) =>
  loadConfig(cliArgs, { configPath: path.join(tmpDir, "absent.yaml") });

/** Returns a deep copy of `config` with one dot-separated setting replaced. */
function withSetting(config: AppConfig, setting: string, value: unknown): AppConfig {
  const copy = structuredClone(config);
  const keys = setting.split(".");
  let node = copy as unknown as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    node = node[key] as Record<string, unknown>;
  }
  node[keys[keys.length - 1]] = value;
  return copy;
}

/** The YAML of a config file that sets only `setting`. */
function yamlWithSetting(setting: string, value: unknown): string {
  const root: Record<string, unknown> = {};
  const keys = setting.split(".");
  let node = root;
  for (const key of keys.slice(0, -1)) {
    const child: Record<string, unknown> = {};
    node[key] = child;
    node = child;
  }
  node[keys[keys.length - 1]] = value;
  return yaml.stringify(root);
}

describe("loadConfig", () => {
  it("writes the managed default config on first load, without instructions", () => {
    const config = loadConfig({}, {});

    expect(config.server.host).toBe("127.0.0.1");
    expect(config.server.publicOrigin).toBeUndefined();
    const saved = fs.readFileSync(managedConfigPath(), "utf8");
    expect(yaml.parse(saved).server.host).toBe("127.0.0.1");
    expect(saved).not.toMatch(/^\s*instructions:/m);
  });

  it("reads an explicit config file without writing to it", () => {
    const content = "app:\n  telemetryEnabled: false\n";
    const ways: Array<[label: string, load: (configPath: string) => AppConfig]> = [
      ["--config", (configPath) => loadConfig({ config: configPath })],
      ["configPath option", (configPath) => loadConfig({}, { configPath })],
      [
        "DOCS_MCP_CONFIG",
        (configPath) => {
          vi.stubEnv("DOCS_MCP_CONFIG", configPath);
          return loadConfig({});
        },
      ],
    ];

    for (const [index, [label, load]] of ways.entries()) {
      const configPath = writeConfigFile(`explicit-${index}.yaml`, content);
      expect.soft(load(configPath).app.telemetryEnabled, label).toBe(false);
      expect.soft(fs.readFileSync(configPath, "utf8"), label).toBe(content);
    }
    // Nor does it write the managed default config.
    expect(fs.existsSync(managed.dir)).toBe(false);
  });

  it("takes a setting from the CLI over the environment over the config file over the defaults", () => {
    const cases: Array<{
      setting: string;
      file: unknown;
      env: [name: string, value: string, parsed?: unknown];
      cli?: [key: string, value: unknown];
    }> = [
      {
        setting: "server.host",
        file: "file-host",
        env: ["DOCS_MCP_HOST", "env-host"],
        cli: ["host", "cli-host"],
      },
      {
        setting: "server.publicOrigin",
        file: "https://file.example.com",
        env: ["DOCS_MCP_SERVER_PUBLIC_ORIGIN", "https://env.example.com"],
        cli: ["publicOrigin", "https://cli.example.com"],
      },
      {
        setting: "server.publicUrl",
        file: "https://file.example.com/docs",
        env: ["DOCS_MCP_SERVER_PUBLIC_URL", "https://env.example.com/docs"],
        cli: ["publicUrl", "https://cli.example.com/tools"],
      },
      {
        setting: "server.name",
        file: "file-name",
        env: ["DOCS_MCP_SERVER_NAME", "env-name"],
        cli: ["serverName", "cli-name"],
      },
      {
        setting: "server.title",
        file: "File Title",
        env: ["DOCS_MCP_SERVER_TITLE", "Env Title"],
        cli: ["serverTitle", "CLI Title"],
      },
      {
        setting: "server.instructions",
        file: "from file",
        env: ["DOCS_MCP_SERVER_INSTRUCTIONS", "from env"],
        cli: ["serverInstructions", "from cli"],
      },
      {
        setting: "server.instructionsFile",
        file: "/from/file.md",
        env: ["DOCS_MCP_SERVER_INSTRUCTIONS_FILE", "/from/env.md"],
        cli: ["serverInstructionsFile", "/from/cli.md"],
      },
      {
        setting: "server.heartbeatMs",
        file: 15000,
        env: ["DOCS_MCP_SERVER_HEARTBEAT_MS", "20000", 20000],
      },
      {
        setting: "scraper.skipKnownTrackers",
        file: false,
        env: ["DOCS_MCP_SCRAPER_SKIP_KNOWN_TRACKERS", "true", true],
      },
      // A file written by an older release lacks newer keys; they keep their
      // defaults while the file's own values apply.
      {
        setting: "scraper.maxPages",
        file: 42,
        env: ["DOCS_MCP_SCRAPER_MAX_PAGES", "500", 500],
      },
    ];

    for (const [index, { setting, file, env, cli }] of cases.entries()) {
      const configPath = writeConfigFile(
        `precedence-${index}.yaml`,
        yamlWithSetting(setting, file),
      );
      // The file's value merges over the defaults, which fill in everything else.
      expect
        .soft(loadConfig({}, { configPath }), `${setting}: file over defaults`)
        .toEqual(withSetting(defaults, setting, file));

      const [envName, envValue, envParsed = envValue] = env;
      vi.stubEnv(envName, envValue);
      expect
        .soft(
          getConfigValue(loadConfig({}, { configPath }), setting),
          `${setting}: env over file`,
        )
        .toEqual(envParsed);

      if (cli) {
        const [cliKey, cliValue] = cli;
        expect
          .soft(
            getConfigValue(loadConfig({ [cliKey]: cliValue }, { configPath }), setting),
            `${setting}: CLI over env`,
          )
          .toEqual(cliValue);
      }
      vi.stubEnv(envName, undefined);
    }
  });

  it("treats a blank environment variable as unset", () => {
    const cases: Array<[name: string, setting: string, expected: unknown]> = [
      ["DOCS_MCP_SERVER_PUBLIC_ORIGIN", "server.publicOrigin", undefined],
      ["DOCS_MCP_SERVER_NAME", "server.name", "docs-mcp-server"],
      ["DOCS_MCP_SERVER_TITLE", "server.title", undefined],
      ["DOCS_MCP_SERVER_INSTRUCTIONS", "server.instructions", undefined],
      ["DOCS_MCP_SERVER_INSTRUCTIONS_FILE", "server.instructionsFile", undefined],
    ];

    for (const [name, setting, expected] of cases) {
      for (const blank of ["", "  "]) {
        vi.stubEnv(name, blank);
        expect
          .soft(getConfigValue(loadWithoutFile(), setting), `${name}="${blank}"`)
          .toEqual(expected);
      }
      vi.stubEnv(name, undefined);
    }
  });

  it("applies the built-in defaults", () => {
    // An empty file holds no settings at all.
    const config = loadConfig({}, { configPath: writeConfigFile("empty.yaml", "") });
    const cases: Array<[setting: string, expected: unknown]> = [
      ["server.host", "127.0.0.1"],
      ["server.name", "docs-mcp-server"],
      ["server.title", undefined],
      ["server.instructions", undefined],
      ["server.instructionsFile", undefined],
      ["server.publicOrigin", undefined],
      ["server.allowedOrigins", []],
      ["assembly.maxParentChainDepth", 10],
      ["scraper.fetcher.maxRetries", 3],
      ["scraper.abortOnFailureRate", 0.5],
      ["scraper.skipKnownTrackers", true],
      // The scraper's security settings start closed.
      ["scraper.security.network.allowPrivateNetworks", false],
      ["scraper.security.network.allowedHosts", []],
      ["scraper.security.network.allowedCidrs", []],
      ["scraper.security.network.allowInvalidTls", false],
      ["scraper.security.fileAccess.mode", "allowedRoots"],
      ["scraper.security.fileAccess.allowedRoots", ["$DOCUMENTS"]],
      ["scraper.security.fileAccess.followSymlinks", false],
      ["scraper.security.fileAccess.includeHidden", false],
    ];

    for (const [setting, expected] of cases) {
      expect.soft(getConfigValue(config, setting), setting).toEqual(expected);
    }
  });

  it("normalizes server.publicOrigin and server.publicUrl from the config file", () => {
    const configPath = writeConfigFile(
      "public.yaml",
      "server:\n  publicOrigin: https://docs.example.com/\n  publicUrl: https://example.com/docs/\n",
    );

    const config = loadConfig({}, { configPath });

    expect(config.server.publicOrigin).toBe("https://docs.example.com");
    expect(config.server.publicUrl).toBe("https://example.com/docs");
  });

  it("rejects an invalid public location setting instead of resetting to defaults", () => {
    // serverOrigin.test.ts covers the URL rules; these rows show that a broken
    // value stops loading wherever it comes from.
    const cases: Array<[source: "cli" | "file", setting: string, value: unknown]> = [
      ["cli", "publicOrigin", "ftp://docs.example.com"],
      ["cli", "publicOrigin", "https://docs.example.com/path"],
      ["cli", "publicOrigin", "https://docs.example.com?x=1"],
      ["cli", "publicOrigin", "https://docs.example.com#fragment"],
      ["cli", "publicUrl", "https://example.com/docs?x=1"],
      ["cli", "publicUrl", "ftp://example.com/docs"],
      ["cli", "publicUrl", "https://example.com/mcp"],
      ["file", "allowedOrigins", ["https://inspector.example.com/app"]],
    ];

    for (const [index, [source, setting, value]] of cases.entries()) {
      const load =
        source === "cli"
          ? () => loadWithoutFile({ [setting]: value })
          : () =>
              loadConfig(
                {},
                {
                  configPath: writeConfigFile(
                    `invalid-location-${index}.yaml`,
                    yamlWithSetting(`server.${setting}`, value),
                  ),
                },
              );
      expect.soft(load, `${source} ${setting} ${value}`).toThrow(`server.${setting}`);
    }
  });

  it("keeps both publicUrl and publicOrigin when both are set", () => {
    const configPath = writeConfigFile(
      "both.yaml",
      "server:\n  publicOrigin: https://old.example.com\n",
    );

    const config = loadConfig({ publicUrl: "https://example.com/docs" }, { configPath });

    expect(config.server.publicUrl).toBe("https://example.com/docs");
    expect(config.server.publicOrigin).toBe("https://old.example.com");
  });

  it("parses list settings from JSON array environment variables", () => {
    vi.stubEnv(
      "DOCS_MCP_SERVER_ALLOWED_ORIGINS",
      '["https://inspector.example.com/", "http://localhost:3000"]',
    );
    vi.stubEnv(
      "DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOWED_HOSTS",
      '["docs.internal.example","wiki.corp.local"]',
    );
    vi.stubEnv(
      "DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_ALLOWED_ROOTS",
      '["$DOCUMENTS", "/srv/docs"]',
    );

    const config = loadWithoutFile();

    // Allowed origins are normalized as origins.
    expect(config.server.allowedOrigins).toEqual([
      "https://inspector.example.com",
      "http://localhost:3000",
    ]);
    expect(config.scraper.security.network.allowedHosts).toEqual([
      "docs.internal.example",
      "wiki.corp.local",
    ]);
    expect(config.scraper.security.fileAccess.allowedRoots).toEqual([
      "$DOCUMENTS",
      "/srv/docs",
    ]);
  });

  it("reads every setting from a DOCS_MCP_ environment variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      ["DOCS_MCP_SCRAPER_MAX_PAGES", "500", "scraper.maxPages", 500],
      ["DOCS_MCP_SCRAPER_JOB_HEARTBEAT_MS", "250", "scraper.jobHeartbeatMs", 250],
      [
        "DOCS_MCP_SCRAPER_DOCUMENT_MAX_SIZE",
        "52428800",
        "scraper.document.maxSize",
        52428800,
      ],
      [
        "DOCS_MCP_SPLITTER_JSON_MAX_NESTING_DEPTH",
        "7",
        "splitter.json.maxNestingDepth",
        7,
      ],
      // A float
      [
        "DOCS_MCP_SCRAPER_ABORT_ON_FAILURE_RATE",
        "0.25",
        "scraper.abortOnFailureRate",
        0.25,
      ],
      // An enum, with each supported value
      [
        "DOCS_MCP_SCRAPER_HTML_EXTRACTOR",
        "defuddle",
        "scraper.htmlExtractor",
        "defuddle",
      ],
      ["DOCS_MCP_SCRAPER_HTML_EXTRACTOR", "cheerio", "scraper.htmlExtractor", "cheerio"],
      // A boolean turned off
      [
        "DOCS_MCP_SCRAPER_SKIP_KNOWN_TRACKERS",
        "false",
        "scraper.skipKnownTrackers",
        false,
      ],
      // Four levels deep, with camelCase segments
      [
        "DOCS_MCP_SCRAPER_SECURITY_NETWORK_ALLOW_INVALID_TLS",
        "true",
        "scraper.security.network.allowInvalidTls",
        true,
      ],
      [
        "DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_FOLLOW_SYMLINKS",
        "true",
        "scraper.security.fileAccess.followSymlinks",
        true,
      ],
      [
        "DOCS_MCP_SCRAPER_SECURITY_FILE_ACCESS_INCLUDE_HIDDEN",
        "true",
        "scraper.security.fileAccess.includeHidden",
        true,
      ],
      // A string that keeps the space inside it
      [
        "DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE",
        "task: search result | query: {text}",
        "embeddings.queryTemplate",
        "task: search result | query: {text}",
      ],
      [
        "DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE",
        "search_document: {text}",
        "embeddings.documentTemplate",
        "search_document: {text}",
      ],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("prefers the generated variable over an alias for the same setting", () => {
    vi.stubEnv("PORT", "3000");
    vi.stubEnv("DOCS_MCP_SERVER_PORTS_DEFAULT", "4000");

    const config = loadWithoutFile();

    expect(config.server.ports.default).toBe(4000);
    expect(config.server.ports.worker).toBe(3000);
  });

  it("strips the quotes around environment variable values (GH-353)", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      [
        "DOCS_MCP_EMBEDDING_MODEL",
        '"openai:nomic-embed-text"',
        "app.embeddingModel",
        "openai:nomic-embed-text",
      ],
      [
        "DOCS_MCP_EMBEDDING_MODEL",
        "'openai:nomic-embed-text'",
        "app.embeddingModel",
        "openai:nomic-embed-text",
      ],
      // A generated variable
      ["DOCS_MCP_SCRAPER_MAX_PAGES", '"500"', "scraper.maxPages", 500],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on an invalid environment value", () => {
    // Environment overrides are reapplied when the loader falls back, so an
    // invalid one fails loading outright rather than resetting to the default.
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_SCRAPER_HTML_EXTRACTOR", "nonsense"],
      // The embedding dimension must be at least 1.
      ["DOCS_MCP_EMBEDDINGS_VECTOR_DIMENSION", "0"],
      ["DOCS_MCP_EMBEDDINGS_VECTOR_DIMENSION", "-1"],
      // An embedding template needs the {text} placeholder.
      ["DOCS_MCP_EMBEDDINGS_QUERY_TEMPLATE", "search_query:"],
      ["DOCS_MCP_EMBEDDINGS_DOCUMENT_TEMPLATE", "search_document:"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });

  it("falls back to the defaults for an invalid explicit config file and leaves the file alone", () => {
    // A file-borne value that fails validation is not fatal: the loader warns
    // and rebuilds from the defaults, so a typo cannot select an unrecognised
    // extractor. A file passed explicitly is read-only, so the loader neither
    // rewrites nor moves it.
    const cases: Array<{ label: string; content: string; setting: string }> = [
      {
        label: "jobHeartbeatMs that is not positive",
        content: "scraper:\n  jobHeartbeatMs: 0\n",
        setting: "scraper.jobHeartbeatMs",
      },
      { label: "malformed YAML", content: ":", setting: "server.host" },
      {
        label: "unrecognised htmlExtractor",
        content: "scraper:\n  htmlExtractor: nonsense\n",
        setting: "scraper.htmlExtractor",
      },
      {
        label: "lists saved as objects",
        content: [
          "scraper:",
          "  security:",
          "    network:",
          "      allowedHosts: {}",
          "      allowedCidrs: {}",
          "    fileAccess:",
          '      allowedRoots: { "0": "$DOCUMENTS" }',
          "",
        ].join("\n"),
        setting: "scraper.security",
      },
    ];

    for (const [index, { label, content, setting }] of cases.entries()) {
      const configPath = writeConfigFile(`invalid-${index}.yaml`, content);
      const config = loadConfig({}, { configPath });

      expect
        .soft(getConfigValue(config, setting), label)
        .toEqual(getConfigValue(defaults, setting));
      expect.soft(fs.readFileSync(configPath, "utf8"), `${label}: file`).toBe(content);
    }
    expect(fs.readdirSync(tmpDir).filter((name) => name.includes(".invalid-"))).toEqual(
      [],
    );
  });

  it("moves an invalid managed config aside and starts a fresh one from the defaults", () => {
    // Array settings saved as objects by an older release would otherwise stop
    // every start. The loader keeps the settings in `config.yaml.invalid-<ts>`
    // so hand-edits are not lost.
    fs.mkdirSync(managed.dir, { recursive: true });
    fs.writeFileSync(
      managedConfigPath(),
      "scraper:\n  maxPages: 42\n  security:\n    network:\n      allowedHosts: {}\n",
    );

    const config = loadConfig({}, {});

    expect(config.scraper.maxPages).toBe(defaults.scraper.maxPages);
    expect(config.scraper.security.network.allowedHosts).toEqual([]);
    const quarantined = fs
      .readdirSync(managed.dir)
      .filter((name) => /^config\.yaml\.invalid-\d+$/.test(name));
    expect(quarantined).toHaveLength(1);
    const kept = yaml.parse(
      fs.readFileSync(path.join(managed.dir, quarantined[0]), "utf8"),
    );
    expect(kept.scraper.maxPages).toBe(42);
    expect(kept.scraper.security.network.allowedHosts).toEqual({});
    const fresh = yaml.parse(fs.readFileSync(managedConfigPath(), "utf8"));
    expect(fresh.scraper.maxPages).toBe(defaults.scraper.maxPages);
    expect(fresh.scraper.security.network.allowedHosts).toEqual([]);
  });

  it("reads back the list defaults it saved to the managed config", () => {
    // Regression: deepMerge used to recurse into arrays as if they were
    // objects, producing `{}` when an array default merged with the same
    // array read back from the saved YAML file. The loader then rejected and
    // quarantined the file it had written itself.
    loadConfig({}, {});
    const second = loadConfig({}, {});

    expect(fs.readdirSync(managed.dir)).toEqual(["config.yaml"]);
    expect(second.server.allowedOrigins).toEqual([]);
    expect(second.scraper.security.network.allowedHosts).toEqual([]);
    expect(second.scraper.security.network.allowedCidrs).toEqual([]);
    expect(second.scraper.security.fileAccess.allowedRoots).toEqual(["$DOCUMENTS"]);
  });

  describe("embeddings.vectorDimension explicitness", () => {
    it("omits generated default vectorDimension from the managed default config", () => {
      const config = loadConfig({}, {});
      const content = fs.readFileSync(managedConfigPath(), "utf8");
      const parsed = yaml.parse(content) as {
        embeddings?: { vectorDimension?: unknown };
      };

      expect(isVectorDimensionExplicit(config)).toBe(false);
      expect(parsed.embeddings?.vectorDimension).toBeUndefined();
      expect(content).toContain("docs-mcp-server-managed-vector-dimension-omitted");
    });

    it("treats a default vectorDimension in a managed config as explicit", () => {
      loadConfig({}, {});
      const generated = fs.readFileSync(managedConfigPath(), "utf8");
      const marker = generated
        .split("\n")
        .filter((line) => line.startsWith("#"))
        .join("\n");
      fs.writeFileSync(
        managedConfigPath(),
        `${marker}\nembeddings:\n  vectorDimension: ${defaults.embeddings.vectorDimension}\n`,
      );

      const config = loadConfig({}, {});

      expect(config.embeddings.vectorDimension).toBe(defaults.embeddings.vectorDimension);
      expect(isVectorDimensionExplicit(config)).toBe(true);
      expect(fs.readFileSync(managedConfigPath(), "utf8")).toContain("vectorDimension");
    });

    it("migrates legacy generated default vectorDimension to implicit omission", () => {
      fs.mkdirSync(managed.dir, { recursive: true });
      fs.writeFileSync(managedConfigPath(), yaml.stringify(defaults));

      const config = loadConfig({}, {});
      const content = fs.readFileSync(managedConfigPath(), "utf8");
      const parsed = yaml.parse(content) as {
        embeddings?: { vectorDimension?: unknown };
      };

      expect(isVectorDimensionExplicit(config)).toBe(false);
      expect(parsed.embeddings?.vectorDimension).toBeUndefined();
      expect(content).toContain("docs-mcp-server-managed-vector-dimension-omitted");
    });

    it("migrates a config generated before settings were added to embeddings", () => {
      // A file an older release generated holds only the settings that existed then.
      const {
        queryTemplate: _queryTemplate,
        documentTemplate: _documentTemplate,
        ...legacyEmbeddings
      } = defaults.embeddings;
      fs.mkdirSync(managed.dir, { recursive: true });
      fs.writeFileSync(
        managedConfigPath(),
        yaml.stringify({ ...defaults, embeddings: legacyEmbeddings }),
      );

      const config = loadConfig({}, {});

      expect(isVectorDimensionExplicit(config)).toBe(false);
      expect(config.embeddings.queryTemplate).toBe("");
      expect(config.embeddings.documentTemplate).toBe("");
    });

    it("treats a user-authored default vectorDimension as explicit", () => {
      fs.mkdirSync(managed.dir, { recursive: true });
      fs.writeFileSync(
        managedConfigPath(),
        `embeddings:\n  vectorDimension: ${defaults.embeddings.vectorDimension}\n`,
      );

      const config = loadConfig({}, {});

      expect(config.embeddings.vectorDimension).toBe(defaults.embeddings.vectorDimension);
      expect(isVectorDimensionExplicit(config)).toBe(true);
    });
  });
});

describe("config CLI helpers", () => {
  it("lists the CLI options that map onto settings", () => {
    const keys = getConfigMappedCliKeys();

    expect(keys).toContain("authEnabled");
    expect(keys).toContain("readOnly");
    expect(keys).toContain("protocol");
  });

  it("accepts only paths of existing settings", () => {
    const cases: Array<[path: string, expected: boolean]> = [
      ["scraper.maxPages", true],
      ["scraper.document.maxSize", true],
      ["app.telemetryEnabled", true],
      ["server.publicOrigin", true],
      ["invalid.path", false],
      ["scraper.nonexistent", false],
      // Inherited object properties are not settings.
      ["toString", false],
      ["server.toString", false],
    ];

    for (const [settingPath, expected] of cases) {
      expect.soft(isValidConfigPath(settingPath), settingPath).toBe(expected);
    }
  });

  it("reads a setting or a group of settings by its dot path", () => {
    const cases: Array<[path: string, expected: unknown]> = [
      ["scraper.maxPages", 1000],
      ["scraper.document", { maxSize: 10485760 }],
      ["invalid.path", undefined],
    ];

    for (const [settingPath, expected] of cases) {
      expect.soft(getConfigValue(defaults, settingPath), settingPath).toEqual(expected);
    }
  });

  it("parses a value as a number, then a boolean, then a string", () => {
    const cases: Array<[value: string, expected: unknown]> = [
      ["1000", 1000],
      ["0", 0],
      ["3.14", 3.14],
      ["true", true],
      ["false", false],
      ["TRUE", true],
      ["FALSE", false],
      ["hello", "hello"],
      ["text-embedding-3-small", "text-embedding-3-small"],
      ["", ""],
    ];

    for (const [value, expected] of cases) {
      expect.soft(parseConfigValue(value), `"${value}"`).toEqual(expected);
    }
  });
});

describe("decision settings", () => {
  it("defaults to no decision model, with the documented settings", () => {
    const config = loadWithoutFile();

    expect(config.decision).toEqual({
      baseUrl: "",
      apiKey: "",
      poolSize: 50,
      keep: 8,
      firstCutChars: 1200,
      excerptChars: 8000,
      answerThreshold: 0.5,
      maxConcurrency: 16,
      timeoutMs: 20000,
      retryAfterMs: 30000,
      traceFile: "",
      excerptAnchor: "start",
      includeHeadings: false,
      keepRule: "first-cut",
      firstCutAttention: "",
      pickAttention: "",
      verdictAttention: "",
    });
  });

  it("reads each decision setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      [
        "DOCS_MCP_DECISION_BASE_URL",
        "http://127.0.0.1:8741",
        "decision.baseUrl",
        "http://127.0.0.1:8741",
      ],
      ["DOCS_MCP_DECISION_BASE_URL", "", "decision.baseUrl", ""],
      ["DOCS_MCP_DECISION_API_KEY", "decision-key", "decision.apiKey", "decision-key"],
      ["DOCS_MCP_DECISION_POOL_SIZE", "20", "decision.poolSize", 20],
      ["DOCS_MCP_DECISION_KEEP", "5", "decision.keep", 5],
      ["DOCS_MCP_DECISION_FIRST_CUT_CHARS", "0", "decision.firstCutChars", 0],
      ["DOCS_MCP_DECISION_EXCERPT_CHARS", "4000", "decision.excerptChars", 4000],
      ["DOCS_MCP_DECISION_ANSWER_THRESHOLD", "0.7", "decision.answerThreshold", 0.7],
      ["DOCS_MCP_DECISION_MAX_CONCURRENCY", "1", "decision.maxConcurrency", 1],
      ["DOCS_MCP_DECISION_TIMEOUT_MS", "60000", "decision.timeoutMs", 60000],
      ["DOCS_MCP_DECISION_RETRY_AFTER_MS", "5000", "decision.retryAfterMs", 5000],
      [
        "DOCS_MCP_DECISION_TRACE_FILE",
        "/tmp/decision-trace.jsonl",
        "decision.traceFile",
        "/tmp/decision-trace.jsonl",
      ],
      ["DOCS_MCP_DECISION_EXCERPT_ANCHOR", "match", "decision.excerptAnchor", "match"],
      ["DOCS_MCP_DECISION_INCLUDE_HEADINGS", "true", "decision.includeHeadings", true],
      ["DOCS_MCP_DECISION_INCLUDE_HEADINGS", "false", "decision.includeHeadings", false],
      ["DOCS_MCP_DECISION_KEEP_RULE", "fused", "decision.keepRule", "fused"],
      [
        "DOCS_MCP_DECISION_FIRST_CUT_ATTENTION",
        "causal",
        "decision.firstCutAttention",
        "causal",
      ],
      [
        "DOCS_MCP_DECISION_PICK_ATTENTION",
        "bidirectional",
        "decision.pickAttention",
        "bidirectional",
      ],
      [
        "DOCS_MCP_DECISION_VERDICT_ATTENTION",
        "causal",
        "decision.verdictAttention",
        "causal",
      ],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a decision setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_DECISION_POOL_SIZE", "0"],
      ["DOCS_MCP_DECISION_POOL_SIZE", "101"],
      ["DOCS_MCP_DECISION_ANSWER_THRESHOLD", "1.5"],
      ["DOCS_MCP_DECISION_ANSWER_THRESHOLD", "-0.1"],
      // keep plus the "none" option must fit in 16 choice options.
      ["DOCS_MCP_DECISION_KEEP", "16"],
      ["DOCS_MCP_DECISION_TIMEOUT_MS", "0"],
      ["DOCS_MCP_DECISION_EXCERPT_ANCHOR", "middle"],
      ["DOCS_MCP_DECISION_KEEP_RULE", "random"],
      ["DOCS_MCP_DECISION_VERDICT_ATTENTION", "both"],
      ["DOCS_MCP_DECISION_PICK_ATTENTION", "sideways"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });

  it("loads a config file generated before the decision section and adds the section", () => {
    const { decision: _decision, ...beforeDecision } = defaults;
    fs.mkdirSync(managed.dir, { recursive: true });
    fs.writeFileSync(
      managedConfigPath(),
      yaml.stringify({
        ...beforeDecision,
        scraper: { ...defaults.scraper, maxPages: 42 },
      }),
    );

    const config = loadConfig({}, {});

    expect(config.scraper.maxPages).toBe(42);
    expect(config.decision).toEqual(defaults.decision);
    expect(fs.readdirSync(managed.dir)).toEqual(["config.yaml"]);
    const saved = yaml.parse(fs.readFileSync(managedConfigPath(), "utf8"));
    expect(saved.decision).toEqual(defaults.decision);
    expect(saved.scraper.maxPages).toBe(42);
  });

  it("does not write a decision API key from the environment to the generated config file", () => {
    vi.stubEnv("DOCS_MCP_DECISION_API_KEY", "env-only-key");

    const config = loadConfig({}, {});

    expect(config.decision.apiKey).toBe("env-only-key");
    expect(fs.readFileSync(managedConfigPath(), "utf8")).not.toContain("env-only-key");
  });
});

describe("queryEmbedding settings", () => {
  it("defaults to a 10 s deadline and a 30 s pause", () => {
    expect(loadWithoutFile().queryEmbedding).toEqual({
      timeoutMs: 10000,
      retryAfterMs: 30000,
    });
  });

  it("reads each queryEmbedding setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      ["DOCS_MCP_QUERY_EMBEDDING_TIMEOUT_MS", "2500", "queryEmbedding.timeoutMs", 2500],
      ["DOCS_MCP_QUERY_EMBEDDING_RETRY_AFTER_MS", "0", "queryEmbedding.retryAfterMs", 0],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a queryEmbedding setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_QUERY_EMBEDDING_TIMEOUT_MS", "0"],
      ["DOCS_MCP_QUERY_EMBEDDING_RETRY_AFTER_MS", "-1"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });
});

describe("libraries settings", () => {
  it("defaults to the documented settings", () => {
    expect(loadWithoutFile().libraries).toEqual({
      confidenceThreshold: 0.8,
      optionsPerQuestion: 100,
      familyLimit: 3,
      candidateLimit: 8,
      timeoutMs: 5000,
      catalogFile: "",
    });
  });

  it("reads each libraries setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      [
        "DOCS_MCP_LIBRARIES_CONFIDENCE_THRESHOLD",
        "0.9",
        "libraries.confidenceThreshold",
        0.9,
      ],
      [
        "DOCS_MCP_LIBRARIES_OPTIONS_PER_QUESTION",
        "200",
        "libraries.optionsPerQuestion",
        200,
      ],
      ["DOCS_MCP_LIBRARIES_FAMILY_LIMIT", "1", "libraries.familyLimit", 1],
      ["DOCS_MCP_LIBRARIES_CANDIDATE_LIMIT", "20", "libraries.candidateLimit", 20],
      ["DOCS_MCP_LIBRARIES_TIMEOUT_MS", "2500", "libraries.timeoutMs", 2500],
      [
        "DOCS_MCP_LIBRARIES_CATALOG_FILE",
        " /data/library-catalog.json ",
        "libraries.catalogFile",
        "/data/library-catalog.json",
      ],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a libraries setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_LIBRARIES_CONFIDENCE_THRESHOLD", "1.1"],
      ["DOCS_MCP_LIBRARIES_CONFIDENCE_THRESHOLD", "-0.1"],
      ["DOCS_MCP_LIBRARIES_OPTIONS_PER_QUESTION", "1"],
      ["DOCS_MCP_LIBRARIES_OPTIONS_PER_QUESTION", "201"],
      ["DOCS_MCP_LIBRARIES_FAMILY_LIMIT", "0"],
      ["DOCS_MCP_LIBRARIES_FAMILY_LIMIT", "11"],
      ["DOCS_MCP_LIBRARIES_CANDIDATE_LIMIT", "0"],
      ["DOCS_MCP_LIBRARIES_CANDIDATE_LIMIT", "51"],
      ["DOCS_MCP_LIBRARIES_TIMEOUT_MS", "0"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });
});

describe("pageChecks settings", () => {
  it("defaults to the documented settings", () => {
    expect(loadWithoutFile().pageChecks).toEqual({
      skipThreshold: 0.2,
      lowValueThreshold: 0.5,
      agentTextThreshold: 0.5,
      pageChars: 6000,
      maxConcurrency: 16,
      timeoutMs: 10000,
      retryAfterMs: 30000,
      listLimit: 200,
      reportDir: "",
    });
  });

  it("reads each pageChecks setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      ["DOCS_MCP_PAGE_CHECKS_SKIP_THRESHOLD", "0", "pageChecks.skipThreshold", 0],
      [
        "DOCS_MCP_PAGE_CHECKS_LOW_VALUE_THRESHOLD",
        "0.4",
        "pageChecks.lowValueThreshold",
        0.4,
      ],
      [
        "DOCS_MCP_PAGE_CHECKS_AGENT_TEXT_THRESHOLD",
        "0.7",
        "pageChecks.agentTextThreshold",
        0.7,
      ],
      ["DOCS_MCP_PAGE_CHECKS_PAGE_CHARS", "500", "pageChecks.pageChars", 500],
      ["DOCS_MCP_PAGE_CHECKS_MAX_CONCURRENCY", "64", "pageChecks.maxConcurrency", 64],
      ["DOCS_MCP_PAGE_CHECKS_TIMEOUT_MS", "120000", "pageChecks.timeoutMs", 120000],
      ["DOCS_MCP_PAGE_CHECKS_RETRY_AFTER_MS", "0", "pageChecks.retryAfterMs", 0],
      ["DOCS_MCP_PAGE_CHECKS_LIST_LIMIT", "10", "pageChecks.listLimit", 10],
      [
        "DOCS_MCP_PAGE_CHECKS_REPORT_DIR",
        " /data/index-reports ",
        "pageChecks.reportDir",
        "/data/index-reports",
      ],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a pageChecks setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_PAGE_CHECKS_SKIP_THRESHOLD", "1.1"],
      ["DOCS_MCP_PAGE_CHECKS_SKIP_THRESHOLD", "-0.1"],
      ["DOCS_MCP_PAGE_CHECKS_LOW_VALUE_THRESHOLD", "1.1"],
      ["DOCS_MCP_PAGE_CHECKS_AGENT_TEXT_THRESHOLD", "-0.1"],
      ["DOCS_MCP_PAGE_CHECKS_PAGE_CHARS", "499"],
      ["DOCS_MCP_PAGE_CHECKS_PAGE_CHARS", "40001"],
      ["DOCS_MCP_PAGE_CHECKS_MAX_CONCURRENCY", "0"],
      ["DOCS_MCP_PAGE_CHECKS_MAX_CONCURRENCY", "65"],
      ["DOCS_MCP_PAGE_CHECKS_TIMEOUT_MS", "499"],
      ["DOCS_MCP_PAGE_CHECKS_TIMEOUT_MS", "120001"],
      ["DOCS_MCP_PAGE_CHECKS_RETRY_AFTER_MS", "-1"],
      ["DOCS_MCP_PAGE_CHECKS_RETRY_AFTER_MS", "3600001"],
      ["DOCS_MCP_PAGE_CHECKS_LIST_LIMIT", "9"],
      ["DOCS_MCP_PAGE_CHECKS_LIST_LIMIT", "5001"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });
});

describe("connections settings", () => {
  it("lets the model connections page edit by default", () => {
    expect(loadWithoutFile().connections).toEqual({ editable: true });
  });

  it("reads connections.editable from DOCS_MCP_CONNECTIONS_EDITABLE", () => {
    const cases: Array<[value: string, expected: boolean]> = [
      ["false", false],
      ["0", false],
      ["off", false],
      ["true", true],
      ["1", true],
    ];

    for (const [value, expected] of cases) {
      vi.stubEnv("DOCS_MCP_CONNECTIONS_EDITABLE", value);
      expect
        .soft(getConfigValue(loadWithoutFile(), "connections.editable"), value)
        .toBe(expected);
      vi.stubEnv("DOCS_MCP_CONNECTIONS_EDITABLE", undefined);
    }
  });
});

describe("refresh settings", () => {
  it("defaults to the documented settings", () => {
    expect(loadWithoutFile().refresh).toEqual({
      intervalHours: 168,
      tickMinutes: 15,
      startupDelayMinutes: 5,
      retryHours: 24,
      useSitemapDates: true,
      sitemapDateMarginHours: 24,
      fullCheckDays: 30,
    });
  });

  it("reads each refresh setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      ["DOCS_MCP_REFRESH_INTERVAL_HOURS", "0", "refresh.intervalHours", 0],
      ["DOCS_MCP_REFRESH_INTERVAL_HOURS", "0.01", "refresh.intervalHours", 0.01],
      ["DOCS_MCP_REFRESH_TICK_MINUTES", "1", "refresh.tickMinutes", 1],
      ["DOCS_MCP_REFRESH_STARTUP_DELAY_MINUTES", "0", "refresh.startupDelayMinutes", 0],
      ["DOCS_MCP_REFRESH_RETRY_HOURS", "0.5", "refresh.retryHours", 0.5],
      [
        "DOCS_MCP_REFRESH_SITEMAP_DATE_MARGIN_HOURS",
        "720",
        "refresh.sitemapDateMarginHours",
        720,
      ],
      ["DOCS_MCP_REFRESH_FULL_CHECK_DAYS", "365", "refresh.fullCheckDays", 365],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("reads refresh.useSitemapDates from DOCS_MCP_REFRESH_USE_SITEMAP_DATES", () => {
    const cases: Array<[value: string, expected: boolean]> = [
      ["false", false],
      ["0", false],
      ["no", false],
      ["off", false],
      ["", false],
      ["true", true],
      ["1", true],
    ];

    for (const [value, expected] of cases) {
      vi.stubEnv("DOCS_MCP_REFRESH_USE_SITEMAP_DATES", value);
      expect
        .soft(getConfigValue(loadWithoutFile(), "refresh.useSitemapDates"), value)
        .toBe(expected);
      vi.stubEnv("DOCS_MCP_REFRESH_USE_SITEMAP_DATES", undefined);
    }
  });

  it("fails loading on a refresh setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_REFRESH_INTERVAL_HOURS", "-1"],
      ["DOCS_MCP_REFRESH_INTERVAL_HOURS", "8761"],
      ["DOCS_MCP_REFRESH_TICK_MINUTES", "0.5"],
      ["DOCS_MCP_REFRESH_TICK_MINUTES", "1441"],
      ["DOCS_MCP_REFRESH_STARTUP_DELAY_MINUTES", "-1"],
      ["DOCS_MCP_REFRESH_STARTUP_DELAY_MINUTES", "1441"],
      ["DOCS_MCP_REFRESH_RETRY_HOURS", "-1"],
      ["DOCS_MCP_REFRESH_RETRY_HOURS", "8761"],
      ["DOCS_MCP_REFRESH_SITEMAP_DATE_MARGIN_HOURS", "-1"],
      ["DOCS_MCP_REFRESH_SITEMAP_DATE_MARGIN_HOURS", "721"],
      ["DOCS_MCP_REFRESH_FULL_CHECK_DAYS", "0.5"],
      ["DOCS_MCP_REFRESH_FULL_CHECK_DAYS", "366"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });
});

describe("chunkContext settings", () => {
  it("defaults to the documented settings", () => {
    expect(loadWithoutFile().chunkContext).toEqual({
      maxConcurrency: 2,
      timeoutMs: 300000,
      retryAfterMs: 60000,
      maxOutputTokens: 4000,
      startupDelayMinutes: 5,
    });
  });

  it("reads each chunkContext setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY", "0", "chunkContext.maxConcurrency", 0],
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY", "16", "chunkContext.maxConcurrency", 16],
      ["DOCS_MCP_CHUNK_CONTEXT_TIMEOUT_MS", "5000", "chunkContext.timeoutMs", 5000],
      ["DOCS_MCP_CHUNK_CONTEXT_TIMEOUT_MS", "1800000", "chunkContext.timeoutMs", 1800000],
      ["DOCS_MCP_CHUNK_CONTEXT_RETRY_AFTER_MS", "0", "chunkContext.retryAfterMs", 0],
      [
        "DOCS_MCP_CHUNK_CONTEXT_RETRY_AFTER_MS",
        "3600000",
        "chunkContext.retryAfterMs",
        3600000,
      ],
      [
        "DOCS_MCP_CHUNK_CONTEXT_MAX_OUTPUT_TOKENS",
        "500",
        "chunkContext.maxOutputTokens",
        500,
      ],
      [
        "DOCS_MCP_CHUNK_CONTEXT_MAX_OUTPUT_TOKENS",
        "32000",
        "chunkContext.maxOutputTokens",
        32000,
      ],
      [
        "DOCS_MCP_CHUNK_CONTEXT_STARTUP_DELAY_MINUTES",
        "0.5",
        "chunkContext.startupDelayMinutes",
        0.5,
      ],
      [
        "DOCS_MCP_CHUNK_CONTEXT_STARTUP_DELAY_MINUTES",
        "1440",
        "chunkContext.startupDelayMinutes",
        1440,
      ],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a chunkContext setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY", "-1"],
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY", "17"],
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_CONCURRENCY", "1.5"],
      ["DOCS_MCP_CHUNK_CONTEXT_TIMEOUT_MS", "4999"],
      ["DOCS_MCP_CHUNK_CONTEXT_TIMEOUT_MS", "1800001"],
      ["DOCS_MCP_CHUNK_CONTEXT_RETRY_AFTER_MS", "-1"],
      ["DOCS_MCP_CHUNK_CONTEXT_RETRY_AFTER_MS", "3600001"],
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_OUTPUT_TOKENS", "499"],
      ["DOCS_MCP_CHUNK_CONTEXT_MAX_OUTPUT_TOKENS", "32001"],
      ["DOCS_MCP_CHUNK_CONTEXT_STARTUP_DELAY_MINUTES", "-1"],
      ["DOCS_MCP_CHUNK_CONTEXT_STARTUP_DELAY_MINUTES", "1441"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });
});

describe("librarian settings", () => {
  it("defaults to no answer model, with the documented settings", () => {
    const config = loadWithoutFile();

    expect(config.librarian).toEqual({
      model: "",
      baseUrl: "",
      apiKey: "",
      sourceLimit: 5,
      sourceChars: 8000,
      totalChars: 40000,
      temperature: 0.3,
      maxOutputTokens: 1500,
      requestOptions: "",
      promptFile: "",
      supportThreshold: 0.5,
      timeoutMs: 60000,
      retryAfterMs: 30000,
      maxConcurrency: 2,
      maxWaitMs: 30000,
      traceFile: "",
      sourceAnchor: "start",
    });
  });

  it("reads each librarian setting from a variable named after its path", () => {
    const cases: Array<
      [name: string, value: string, setting: string, expected: unknown]
    > = [
      [
        "DOCS_MCP_LIBRARIAN_MODEL",
        "openai:Qwen3.6-35B-A3B-UD-Q4_K_XL",
        "librarian.model",
        "openai:Qwen3.6-35B-A3B-UD-Q4_K_XL",
      ],
      [
        "DOCS_MCP_LIBRARIAN_BASE_URL",
        " http://127.0.0.1:9931/v1 ",
        "librarian.baseUrl",
        "http://127.0.0.1:9931/v1",
      ],
      [
        "DOCS_MCP_LIBRARIAN_API_KEY",
        "librarian-key",
        "librarian.apiKey",
        "librarian-key",
      ],
      ["DOCS_MCP_LIBRARIAN_SOURCE_LIMIT", "3", "librarian.sourceLimit", 3],
      ["DOCS_MCP_LIBRARIAN_SOURCE_CHARS", "4000", "librarian.sourceChars", 4000],
      ["DOCS_MCP_LIBRARIAN_TOTAL_CHARS", "20000", "librarian.totalChars", 20000],
      ["DOCS_MCP_LIBRARIAN_TEMPERATURE", "0", "librarian.temperature", 0],
      ["DOCS_MCP_LIBRARIAN_MAX_OUTPUT_TOKENS", "800", "librarian.maxOutputTokens", 800],
      [
        "DOCS_MCP_LIBRARIAN_REQUEST_OPTIONS",
        '{"chat_template_kwargs":{"enable_thinking":false}}',
        "librarian.requestOptions",
        '{"chat_template_kwargs":{"enable_thinking":false}}',
      ],
      [
        "DOCS_MCP_LIBRARIAN_PROMPT_FILE",
        "prompt.md",
        "librarian.promptFile",
        "prompt.md",
      ],
      ["DOCS_MCP_LIBRARIAN_SUPPORT_THRESHOLD", "0.7", "librarian.supportThreshold", 0.7],
      ["DOCS_MCP_LIBRARIAN_TIMEOUT_MS", "30000", "librarian.timeoutMs", 30000],
      ["DOCS_MCP_LIBRARIAN_RETRY_AFTER_MS", "0", "librarian.retryAfterMs", 0],
      ["DOCS_MCP_LIBRARIAN_MAX_CONCURRENCY", "1", "librarian.maxConcurrency", 1],
      ["DOCS_MCP_LIBRARIAN_MAX_WAIT_MS", "0", "librarian.maxWaitMs", 0],
      [
        "DOCS_MCP_LIBRARIAN_TRACE_FILE",
        " /tmp/librarian-trace.jsonl ",
        "librarian.traceFile",
        "/tmp/librarian-trace.jsonl",
      ],
      ["DOCS_MCP_LIBRARIAN_SOURCE_ANCHOR", "match", "librarian.sourceAnchor", "match"],
    ];

    for (const [name, value, setting, expected] of cases) {
      vi.stubEnv(name, value);
      expect
        .soft(getConfigValue(loadWithoutFile(), setting), `${name}=${value}`)
        .toEqual(expected);
      vi.stubEnv(name, undefined);
    }
  });

  it("fails loading on a librarian setting outside its range", () => {
    const cases: Array<[name: string, value: string]> = [
      ["DOCS_MCP_LIBRARIAN_SOURCE_LIMIT", "0"],
      ["DOCS_MCP_LIBRARIAN_SOURCE_LIMIT", "21"],
      ["DOCS_MCP_LIBRARIAN_SOURCE_CHARS", "199"],
      ["DOCS_MCP_LIBRARIAN_TOTAL_CHARS", "199"],
      ["DOCS_MCP_LIBRARIAN_TEMPERATURE", "2.1"],
      ["DOCS_MCP_LIBRARIAN_MAX_OUTPUT_TOKENS", "99"],
      ["DOCS_MCP_LIBRARIAN_SUPPORT_THRESHOLD", "1.5"],
      ["DOCS_MCP_LIBRARIAN_TIMEOUT_MS", "0"],
      ["DOCS_MCP_LIBRARIAN_RETRY_AFTER_MS", "-1"],
      ["DOCS_MCP_LIBRARIAN_MAX_CONCURRENCY", "0"],
      ["DOCS_MCP_LIBRARIAN_MAX_CONCURRENCY", "65"],
      ["DOCS_MCP_LIBRARIAN_MAX_WAIT_MS", "-1"],
      ["DOCS_MCP_LIBRARIAN_MAX_WAIT_MS", "600001"],
      ["DOCS_MCP_LIBRARIAN_SOURCE_ANCHOR", "middle"],
    ];

    for (const [name, value] of cases) {
      vi.stubEnv(name, value);
      expect.soft(() => loadWithoutFile(), `${name}=${value}`).toThrow();
      vi.stubEnv(name, undefined);
    }
  });

  it("reads requestOptions written as a YAML mapping as the same JSON", () => {
    fs.mkdirSync(managed.dir, { recursive: true });
    fs.writeFileSync(
      managedConfigPath(),
      yaml.stringify({
        ...defaults,
        librarian: {
          ...defaults.librarian,
          requestOptions: { chat_template_kwargs: { enable_thinking: false } },
        },
      }),
    );

    const config = loadConfig({}, {});

    expect(config.librarian.requestOptions).toBe(
      '{"chat_template_kwargs":{"enable_thinking":false}}',
    );
  });

  it("does not write a librarian API key from the environment to the generated config file", () => {
    vi.stubEnv("DOCS_MCP_LIBRARIAN_API_KEY", "env-only-librarian-key");

    const config = loadConfig({}, {});

    expect(config.librarian.apiKey).toBe("env-only-librarian-key");
    expect(fs.readFileSync(managedConfigPath(), "utf8")).not.toContain(
      "env-only-librarian-key",
    );
  });
});
