/**
 * The reference names: well-known libraries offered to the decision model
 * beside the indexed libraries when it chooses the library of a query. They
 * are never searched. They give a question about a library that is not indexed
 * somewhere to go, so the model is not pushed onto an indexed library.
 */

/** The measured list of reference names. */
export const REFERENCE_NAMES: readonly string[] = [
  "neon",
  "supabase",
  "supabase-js",
  "react",
  "next.js",
  "prisma",
  "drizzle-orm",
  "stripe",
  "tailwindcss",
  "postgres",
  "mongodb",
  "redis",
  "firebase",
  "planetscale",
  "vercel",
  "cloudflare-workers",
  "express",
  "django",
  "flask",
  "fastapi",
  "langchain",
  "openai",
  "docker",
  "kubernetes",
  "terraform",
  "aws-sdk",
  "clerk",
  "auth0",
  "zod",
  "trpc",
  "vite",
  "vitest",
  "playwright",
  "eslint",
  "typescript",
  "node",
  "bun",
  "deno",
  "sqlite",
  "mysql",
  "graphql",
  "apollo",
  "svelte",
];

/**
 * The reference names to offer beside the indexed libraries. A reference name
 * is left out when, lower-cased and without every character that is not a
 * letter or digit, it equals an indexed name or one of the two starts with the
 * other (`next.js` and `nextjs`, `postgres` and `postgresql`).
 * @param indexedNames The names of the indexed libraries.
 * @returns The remaining reference names, in the order of {@link REFERENCE_NAMES}.
 */
export function referenceNamesFor(indexedNames: string[]): string[] {
  const indexed = indexedNames.map(bare).filter((name) => name !== "");
  return REFERENCE_NAMES.filter((reference) => {
    const name = bare(reference);
    return !indexed.some((other) => other.startsWith(name) || name.startsWith(other));
  });
}

/** The name lower-cased, with letters and digits only. */
function bare(name: string): string {
  return name.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}
