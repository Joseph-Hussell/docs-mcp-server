/**
 * tRPC procedures of the model connections page: view, test, save and clear.
 * Registry errors become tRPC errors with their message intact: a locked page
 * `FORBIDDEN`, an invalid value `BAD_REQUEST`, a failed embedding test
 * `PRECONDITION_FAILED` (its `ProbeResult` in the error's `data.probeResult`),
 * and an unconfirmed model change `CONFLICT` (both models in `data.reindex`); see
 * {@link connectionsErrorFormatter}. No response carries a key.
 */
import { initTRPC, type TRPCDefaultErrorShape, TRPCError } from "@trpc/server";
import superjson from "superjson";
import { z } from "zod";
import type { ConnectionRegistry } from "../ConnectionRegistry";
import { getConnectionRegistry } from "../index";
import {
  ConnectionsLockedError,
  ConnectionTestFailedError,
  ConnectionValidationError,
  type ProbeResult,
  ReindexConfirmationRequiredError,
} from "../types";

const t = initTRPC.create({ transformer: superjson });

const kindInput = z.enum(["embedding", "decision", "answer"]);
const valuesInput = z.record(z.string(), z.string());

/**
 * Adds structured data to the error shape: the failed test's `ProbeResult` as
 * `data.probeResult` when a save was refused because the embedding test failed,
 * and the stored and new model as `data.reindex` when a model change needs
 * confirmation.
 * @param options The default shape and the error.
 * @returns The shape, with `data.probeResult` when there is one.
 */
export function connectionsErrorFormatter({
  shape,
  error,
}: {
  shape: TRPCDefaultErrorShape;
  error: TRPCError;
}): TRPCDefaultErrorShape & {
  data: TRPCDefaultErrorShape["data"] & {
    probeResult?: ProbeResult;
    reindex?: { storedModel: string; newModel: string };
  };
} {
  const { cause } = error;
  const probeResult =
    cause instanceof ConnectionTestFailedError ? cause.result : undefined;
  const reindex =
    cause instanceof ReindexConfirmationRequiredError
      ? { storedModel: cause.storedModel, newModel: cause.newModel }
      : undefined;
  return {
    ...shape,
    data: {
      ...shape.data,
      ...(probeResult ? { probeResult } : {}),
      ...(reindex ? { reindex } : {}),
    },
  };
}

/**
 * Builds the procedures from any `t` instance; the registry is the process's.
 * @param trpc The `t` instance of the router they are merged into.
 * @param getRegistry Returns the registry; defaults to the process's.
 * @returns The router.
 */
export function createConnectionsRouter(
  trpc: unknown,
  getRegistry: () => ConnectionRegistry | undefined = () => getConnectionRegistry(),
) {
  const tt = trpc as typeof t;
  const registry = (): ConnectionRegistry => {
    const current = getRegistry();
    if (current === undefined) {
      throw new TRPCError({
        code: "PRECONDITION_FAILED",
        message: "Model connections are not available in this process.",
      });
    }
    return current;
  };

  return tt.router({
    /** Every connection: values (never keys), sources, editability and state. */
    getModelConnections: tt.procedure.query(async () => {
      const current = registry();
      await current.refresh();
      return current.view();
    }),

    /** Tests a connection with its effective values or with a draft on top of them. */
    testModelConnection: tt.procedure
      .input(z.object({ kind: kindInput, draft: valuesInput.optional() }))
      .mutation(({ input }) => mapErrors(() => registry().test(input.kind, input.draft))),

    /** Saves values of a connection; an empty value removes the saved one. */
    saveModelConnection: tt.procedure
      .input(
        z.object({
          kind: kindInput,
          values: valuesInput,
          confirmReindex: z.boolean().optional(),
        }),
      )
      .mutation(({ input }) =>
        mapErrors(() =>
          registry().save(input.kind, input.values, {
            confirmReindex: input.confirmReindex,
          }),
        ),
      ),

    /** Removes the saved values of a connection. */
    clearModelConnection: tt.procedure
      .input(z.object({ kind: kindInput }))
      .mutation(({ input }) => mapErrors(() => registry().clear(input.kind))),
  });
}

/** Runs a registry call, turning its errors into tRPC errors with the message intact. */
async function mapErrors<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw toTrpcError(error);
  }
}

function toTrpcError(error: unknown): unknown {
  if (error instanceof ConnectionsLockedError) {
    return new TRPCError({ code: "FORBIDDEN", message: error.message, cause: error });
  }
  if (error instanceof ConnectionValidationError) {
    return new TRPCError({ code: "BAD_REQUEST", message: error.message, cause: error });
  }
  if (error instanceof ConnectionTestFailedError) {
    return new TRPCError({
      code: "PRECONDITION_FAILED",
      message: error.message,
      cause: error,
    });
  }
  if (error instanceof ReindexConfirmationRequiredError) {
    return new TRPCError({ code: "CONFLICT", message: error.message, cause: error });
  }
  return error;
}
