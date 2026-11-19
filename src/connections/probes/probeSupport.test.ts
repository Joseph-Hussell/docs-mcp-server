import { describe, expect, it } from "vitest";
import { PROVIDER_MESSAGE_LIMIT, providerErrorMessage, sampleText } from "./probeSupport";

describe("providerErrorMessage", () => {
  it("reads the message of vLLM's flat error shape", () => {
    expect(
      providerErrorMessage({ object: "error", message: "context too long", code: 400 }),
    ).toBe("context too long");
  });

  it("reads nothing from a body with neither accepted shape", () => {
    expect(
      providerErrorMessage({ object: "list", message: "page text" }),
    ).toBeUndefined();
    expect(providerErrorMessage({ detail: "page text" })).toBeUndefined();
    expect(providerErrorMessage(["page text"])).toBeUndefined();
  });

  it("reads only a message in the provider's error shape, cut to the limit", () => {
    const long = "x".repeat(PROVIDER_MESSAGE_LIMIT + 50);

    expect(providerErrorMessage({ error: { message: "model not loaded" } })).toBe(
      "model not loaded",
    );
    expect(providerErrorMessage({ error: { message: long } })).toHaveLength(
      PROVIDER_MESSAGE_LIMIT,
    );
    expect(providerErrorMessage({ message: "page text" })).toBeUndefined();
    expect(providerErrorMessage({ error: "page text" })).toBeUndefined();
    expect(providerErrorMessage("page text")).toBeUndefined();
  });
});

describe("sampleText", () => {
  it("builds a text of exactly the requested length", () => {
    expect(sampleText(0)).toBe("");
    expect(sampleText(5000)).toHaveLength(5000);
  });
});
