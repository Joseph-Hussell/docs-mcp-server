/**
 * Tests for the `/v1/systemone` client against a local HTTP stub server.
 */

import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { SystemOneClient } from "./SystemOneClient";
import {
  type DecisionQuestion,
  DecisionResponseError,
  DecisionUnavailableError,
} from "./types";

/** What the stub received in one request. */
interface Received {
  method?: string;
  url?: string;
  headers: http.IncomingHttpHeaders;
  body: unknown;
}

/** How the stub answers one request. */
type Responder = (received: Received, res: http.ServerResponse) => void;

let server: http.Server;
let baseUrl: string;
let responder: Responder;
const received: Received[] = [];

/** Answers with a status and a JSON body. */
function json(status: number, body: unknown): Responder {
  return (_received, res) => {
    res.writeHead(status, { "Content-Type": "application/json" });
    res.end(JSON.stringify(body));
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const entry: Received = {
        method: req.method,
        url: req.url,
        headers: req.headers,
        body: text ? JSON.parse(text) : undefined,
      };
      received.push(entry);
      responder(entry, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(() => {
  received.length = 0;
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => server.close(resolve));
});

const questions = {
  best: {
    type: "choice",
    instructions: "Which source best answers the question?",
    options: { s1: "Source s1 (https://a)", none: "None of the sources" },
  },
  enough: {
    type: "yesno",
    instructions: "The answer is in the sources.",
    yes: "It is",
    no: "It is not",
  },
  fit: {
    type: "score",
    instructions: "How well does it answer?",
    levels: ["Unrelated", "Related", "Answers"],
  },
} satisfies Record<string, DecisionQuestion>;

const goodAnswers = {
  answers: {
    best: { choice: "s1", probabilities: { s1: 0.8, none: 0.2 } },
    enough: { noul: 0.93 },
    fit: { score: 1.6, probabilities: { "0": 0.1, "1": 0.2, "2": 0.7 } },
  },
};

const client = (apiKey = "") => new SystemOneClient({ baseUrl: `${baseUrl}/`, apiKey });

describe("SystemOneClient", () => {
  it("posts the state and every question type in the route's format", async () => {
    responder = json(200, goodAnswers);

    await client().decide({ question: "q", excerpt: "e" }, questions);

    expect(received).toHaveLength(1);
    expect(received[0].method).toBe("POST");
    expect(received[0].url).toBe("/v1/systemone");
    expect(received[0].headers["content-type"]).toBe("application/json");
    expect(received[0].body).toEqual({
      state: { question: "q", excerpt: "e" },
      questions: {
        best: {
          type: "choice",
          instructions: "Which source best answers the question?",
          criteria: { s1: "Source s1 (https://a)", none: "None of the sources" },
        },
        enough: {
          type: "noul",
          instructions: "The answer is in the sources.",
          criteria: { true: "It is", false: "It is not" },
        },
        fit: {
          type: "score",
          instructions: "How well does it answer?",
          criteria: ["Unrelated", "Related", "Answers"],
        },
      },
    });
  });

  it("sends the API key as a bearer token only when one is set", async () => {
    responder = json(200, goodAnswers);

    await client("secret-key").decide({}, questions);
    await client("").decide({}, questions);

    expect(received[0].headers.authorization).toBe("Bearer secret-key");
    expect(received[1].headers.authorization).toBeUndefined();
  });

  it("parses each answer type", async () => {
    responder = json(200, goodAnswers);

    const answers = await client().decide({}, questions);

    expect(answers).toEqual({
      best: { type: "choice", choice: "s1", probabilities: { s1: 0.8, none: 0.2 } },
      enough: { type: "yesno", probability: 0.93 },
      fit: { type: "score", score: 1.6, probabilities: [0.1, 0.2, 0.7] },
    });
  });

  it("raises DecisionUnavailableError with the status for a non-2xx status", async () => {
    responder = json(503, { error: "loading" });

    const error = await client()
      .decide({}, questions)
      .catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(DecisionUnavailableError);
    expect(error).toMatchObject({ reason: "http", status: 503 });
  });

  it("sends requests through the fetch given in the settings", async () => {
    responder = json(200, goodAnswers);
    const urls: string[] = [];
    const recording: typeof fetch = (input, init) => {
      urls.push(String(input));
      return fetch(input, init);
    };

    await new SystemOneClient({ baseUrl, apiKey: "", fetch: recording }).decide(
      {},
      questions,
    );

    expect(urls).toEqual([`${baseUrl}/v1/systemone`]);
  });

  it("raises DecisionUnavailableError for an aborted request", async () => {
    // Never answers; the abort ends the request.
    responder = () => undefined;
    const controller = new AbortController();

    const pending = client()
      .decide({}, questions, controller.signal)
      .catch((caught: unknown) => caught);
    setTimeout(() => controller.abort(), 20);

    const error = await pending;
    expect(error).toBeInstanceOf(DecisionUnavailableError);
    expect(error).toMatchObject({ reason: "aborted", status: undefined });
  });

  it("raises DecisionUnavailableError when the server refuses the connection", async () => {
    const closed = http.createServer();
    await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve));
    const port = (closed.address() as AddressInfo).port;
    await new Promise((resolve) => closed.close(resolve));

    const refused = new SystemOneClient({
      baseUrl: `http://127.0.0.1:${port}`,
      apiKey: "",
    });

    const error = await refused.decide({}, questions).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(DecisionUnavailableError);
    expect(error).toMatchObject({ reason: "unreachable", status: undefined });
  });

  it("raises DecisionResponseError for a missing or malformed answer", async () => {
    const cases: Array<[label: string, body: unknown, raw?: boolean]> = [
      ["no answers", {}],
      ["missing answer", { answers: { ...goodAnswers.answers, enough: undefined } }],
      [
        "choice outside the options",
        {
          answers: {
            ...goodAnswers.answers,
            best: { choice: "s9", probabilities: { s1: 0.8, none: 0.2 } },
          },
        },
      ],
      [
        "choice without probabilities",
        { answers: { ...goodAnswers.answers, best: { choice: "s1" } } },
      ],
      [
        "yes/no of the wrong type",
        { answers: { ...goodAnswers.answers, enough: { choice: "yes" } } },
      ],
      [
        "score without a level's probability",
        {
          answers: {
            ...goodAnswers.answers,
            fit: { score: 1, probabilities: { "0": 0.5, "1": 0.5 } },
          },
        },
      ],
      ["not JSON", "<html>oops</html>", true],
    ];

    for (const [label, body, raw] of cases) {
      responder = raw
        ? (_received, res) => {
            res.writeHead(200, { "Content-Type": "text/html" });
            res.end(body as string);
          }
        : json(200, body);
      await expect
        .soft(client().decide({}, questions), label)
        .rejects.toThrow(DecisionResponseError);
    }
  });
});
