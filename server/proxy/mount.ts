/**
 * Attach the `/workflow` WebSocket path to an existing HTTP server.
 *
 * Separate from `proxy/n8n.ts` for one reason: that module must stay importable by
 * a test without dragging in `server.ts` (which binds a port on import). This is the
 * only piece that needs the server handle.
 */

import type { IncomingMessage, Server } from 'http';
import type { Socket } from 'net';

import { handleWorkflowUpgrade } from './n8n';

/**
 * Listen for `upgrade`. Returns a detach function.
 *
 * Only one `upgrade` listener handles a socket — if another one exists (a WebSocket
 * server for the API, say), it will see the socket first and this one never runs.
 * The mount order is therefore part of the contract, and this is called at boot
 * before anything else registers one.
 */
export function attachWorkflowProxy(server: Server): () => void {
  const listener = (req: IncomingMessage, socket: Socket, head: Buffer): void => {
    if (handleWorkflowUpgrade(req, socket, head)) return;
    // Not ours. If nothing else is listening for upgrades, this socket would hang
    // open until the client gives up, so close it here instead.
    if (server.listenerCount('upgrade') === 1) socket.destroy();
  };

  server.on('upgrade', listener);
  return () => server.off('upgrade', listener);
}
