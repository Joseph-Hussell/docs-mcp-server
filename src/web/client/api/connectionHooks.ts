/**
 * Hooks for the model connection procedures, kept apart from `hooks.ts`: one
 * thin pass-through per procedure, the types the Models page works with, and a
 * reader for the structured data a failed save carries.
 */
import type { inferRouterOutputs } from "@trpc/server";
import type { AppRouter } from "../../../services/appRouter";
import { trpc } from "./trpc";

type RouterOutputs = inferRouterOutputs<AppRouter>;

/** Every connection, as `getModelConnections` returns it. */
export type ConnectionsViewData = RouterOutputs["getModelConnections"];
/** One connection of the view. */
export type ConnectionViewData = ConnectionsViewData["connections"][number];
/** One field of a connection. */
export type ConnectionFieldData = ConnectionViewData["fields"][number];
/** A connection test's result. */
export type ProbeResultData = RouterOutputs["testModelConnection"];
/** One finding of a test. */
export type ProbeFindingData = ProbeResultData["findings"][number];
/** The three connections. */
export type ConnectionKindData = ConnectionViewData["kind"];

/** Every connection: values (never keys), sources, editability and state. */
export function useModelConnections() {
  return trpc.getModelConnections.useQuery();
}

/** Tests a connection, with unsaved values on top of the saved ones when given. */
export function useTestModelConnection() {
  return trpc.testModelConnection.useMutation();
}

/** Saves values of a connection; an empty value removes the saved one. */
export function useSaveModelConnection() {
  return trpc.saveModelConnection.useMutation();
}

/** Removes the saved values of a connection. */
export function useClearModelConnection() {
  return trpc.clearModelConnection.useMutation();
}

/** What a failed connection call says, read from its tRPC error. */
export interface ConnectionErrorDetails {
  /** The tRPC code, such as `CONFLICT`. */
  code?: string;
  message: string;
  /** The failed embedding test, for `PRECONDITION_FAILED`. */
  probeResult?: ProbeResultData;
  /** The indexed and the new model, for `CONFLICT`. */
  reindex?: { storedModel: string; newModel: string };
}

/**
 * Reads the code, the message and the structured data of a failed call.
 * @param error What the mutation threw.
 * @returns The details.
 */
export function connectionErrorDetails(error: unknown): ConnectionErrorDetails {
  const message = error instanceof Error ? error.message : "The request failed.";
  const data =
    typeof error === "object" && error !== null && "data" in error
      ? (error as { data?: unknown }).data
      : undefined;
  if (typeof data !== "object" || data === null) {
    return { message };
  }
  const fields = data as {
    code?: unknown;
    probeResult?: ProbeResultData;
    reindex?: { storedModel: string; newModel: string };
  };
  return {
    message,
    ...(typeof fields.code === "string" ? { code: fields.code } : {}),
    ...(fields.probeResult ? { probeResult: fields.probeResult } : {}),
    ...(fields.reindex ? { reindex: fields.reindex } : {}),
  };
}
