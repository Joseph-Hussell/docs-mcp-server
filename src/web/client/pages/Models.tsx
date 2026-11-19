/**
 * Models page: connects the embedding, decision and answer models, tests them,
 * and shows whether each works. The values come from `getModelConnections`;
 * keys are never sent to the browser. `ModelsView` renders a loaded view so
 * that it can be tested without the API.
 */

import {
  type ConnectionsViewData,
  useClearModelConnection,
  useModelConnections,
  useSaveModelConnection,
  useTestModelConnection,
} from "../api/connectionHooks";
import { trpc } from "../api/trpc";
import { Card } from "../components/Card";
import { Icon } from "../components/Icon";
import { Loading } from "../components/Spinner";
import { type ConnectionActions, ConnectionCard } from "./models/ConnectionCard";

const LOCK_TEXT: Record<NonNullable<ConnectionsViewData["lockedBecause"]>, string> = {
  read_only:
    "The server runs in read-only mode, so model connections cannot be changed here. They are shown as the server uses them.",
  disabled:
    "Whoever runs this server has turned off editing of model connections on this page. They are shown as the server uses them.",
  remote_worker:
    "This server hands its indexing to a separate worker, so model connections cannot be changed here. They are shown as this server uses them.",
};

const ORDER = ["embedding", "decision", "answer"] as const;

export interface ModelsViewProps {
  view: ConnectionsViewData;
  actions: ConnectionActions;
}

/**
 * The page for a loaded view.
 * @example <ModelsView view={data} actions={actions} />
 */
export function ModelsView({ view, actions }: ModelsViewProps) {
  return (
    <div>
      <div className="section-head" style={{ marginTop: 4 }}>
        <div>
          <span className="eyebrow">System</span>
          <h2>Models</h2>
          <p>
            Three models make search better. Each one is optional, and the server works
            without them.
          </p>
        </div>
      </div>
      <ul className="models-intro">
        <li>
          <b>Embedding model:</b> finds pages by what they mean, not only by the words
          they contain.
        </li>
        <li>
          <b>Decision model:</b> puts the most useful results first and says whether they
          answer the question.
        </li>
        <li>
          <b>Answer model:</b> writes a short answer, with references, from the best
          results.
        </li>
      </ul>

      {view.lockedBecause ? (
        <div
          className="note note--warn models-lock"
          role="status"
          data-testid="locked-banner"
        >
          <Icon name="i-settings" size="sm" />
          <span>{LOCK_TEXT[view.lockedBecause]}</span>
        </div>
      ) : null}

      <div className="models-cards">
        {ORDER.map((kind) => {
          const connection = view.connections.find(
            (candidate) => candidate.kind === kind,
          );
          return connection ? (
            <ConnectionCard
              key={kind}
              connection={connection}
              editable={view.editable}
              actions={actions}
            />
          ) : null;
        })}
      </div>
    </div>
  );
}

export default function Models() {
  const { data, isLoading, isError, error } = useModelConnections();
  const testConnection = useTestModelConnection();
  const saveConnection = useSaveModelConnection();
  const clearConnection = useClearModelConnection();
  const utils = trpc.useUtils();

  if (isLoading) {
    return <Loading label="Loading model connections…" />;
  }
  if (isError || !data) {
    return (
      <Card className="panel" style={{ color: "var(--err)" }}>
        Could not load the model connections: {error?.message ?? "Unknown error"}
      </Card>
    );
  }

  const actions: ConnectionActions = {
    test: async (kind, draft) => {
      const result = await testConnection.mutateAsync({ kind, draft });
      // A test of the saved settings updates the connection's state.
      if (draft === undefined) {
        await utils.getModelConnections.invalidate();
      }
      return result;
    },
    save: async (kind, values, confirmReindex) => {
      const view = await saveConnection.mutateAsync({ kind, values, confirmReindex });
      utils.getModelConnections.setData(undefined, view);
    },
    clear: async (kind) => {
      const view = await clearConnection.mutateAsync({ kind });
      utils.getModelConnections.setData(undefined, view);
    },
  };

  return <ModelsView view={data} actions={actions} />;
}
