/**
 * Runs the startup step on `process.env`: applies the connections saved in the
 * app as environment defaults. Import this module directly after
 * `dotenv/config` in the server's entry point, before anything loads the
 * configuration; importing it is its whole effect.
 */
import {
  applySavedConnections,
  resolveConnectionsFilePath,
} from "./applySavedConnections";

applySavedConnections(process.env, resolveConnectionsFilePath(process.env));
