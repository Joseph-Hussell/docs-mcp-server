/**
 * Input templates for embedding model families that are trained with a task
 * prefix, suggested when a connection has none set and checked when it has
 * some. Each family's templates
 * follow its model card; only EmbeddingGemma's are measured in this project.
 */

/** A query and a document template. */
export interface EmbeddingTemplates {
  queryTemplate: string;
  documentTemplate: string;
}

/** A model family: names that contain `contains` and none of `excludes`. */
interface TemplateFamily extends EmbeddingTemplates {
  contains: string;
  excludes: readonly string[];
}

const FAMILIES: readonly TemplateFamily[] = [
  {
    contains: "embeddinggemma",
    excludes: [],
    queryTemplate: "task: search result | query: {text}",
    documentTemplate: "title: none | text: {text}",
  },
  {
    // nomic-embed-code takes a different query prefix and no document prefix.
    contains: "nomic-embed",
    excludes: ["nomic-embed-code"],
    queryTemplate: "search_query: {text}",
    documentTemplate: "search_document: {text}",
  },
  {
    // The instruct variants take an instruction instead of these prefixes.
    contains: "e5",
    excludes: ["instruct"],
    queryTemplate: "query: {text}",
    documentTemplate: "passage: {text}",
  },
];

/**
 * Suggests the templates for a model, matched on its name without regard to case.
 * @param model The model, with or without a `provider:` prefix.
 * @returns The family's templates, or undefined when the family is unknown.
 */
export function suggestTemplates(model: string): EmbeddingTemplates | undefined {
  const name = model.toLowerCase();
  const family = FAMILIES.find(
    (candidate) =>
      name.includes(candidate.contains) &&
      !candidate.excludes.some((excluded) => name.includes(excluded)),
  );
  return family
    ? { queryTemplate: family.queryTemplate, documentTemplate: family.documentTemplate }
    : undefined;
}

/**
 * Finds templates that are set but are not the ones the model's family is
 * trained with. Both templates empty is no mismatch; that case gets a suggestion.
 * @param model The model, with or without a `provider:` prefix.
 * @param templates The templates set for the model.
 * @returns The family's templates when at least one template is set and either
 *   differs from the family's after trimming; null when they match, none is set,
 *   or the family is unknown.
 */
export function mismatchedTemplates(
  model: string,
  templates: EmbeddingTemplates,
): EmbeddingTemplates | null {
  const expected = suggestTemplates(model);
  if (!expected) {
    return null;
  }
  const query = templates.queryTemplate.trim();
  const document = templates.documentTemplate.trim();
  if (query === "" && document === "") {
    return null;
  }
  return query !== expected.queryTemplate || document !== expected.documentTemplate
    ? expected
    : null;
}
