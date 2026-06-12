import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ServerOptions } from "@modelcontextprotocol/sdk/server/index.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";

/**
 * Callback to register tools, resources, and prompts on a freshly created server instance.
 * Called once per client session — never share mutable state via outer-scope closure here.
 */
export type McpServerSetup = (server: McpServer) => void | Promise<void>;

/**
 * Options for `createMcpApp`.
 */
export interface CreateMcpAppOptions {
  /**
   * Server name reported during MCP initialization.
   * @default 'mcp-server'
   */
  name?: string;
  /**
   * Server version reported during MCP initialization.
   * @default '1.0.0'
   */
  version?: string;
  /**
   * Additional options forwarded to `McpServer`.
   */
  serverOptions?: ServerOptions;
  /**
   * Called when a session is created. Useful for logging or metrics.
   */
  onSessionCreated?: (sessionId: string) => void;
  /**
   * Called when a session is closed. Useful for releasing per-session resources.
   */
  onSessionClosed?: (sessionId: string) => void;
}

/**
 * A minimal Node.js HTTP request handler that handles MCP requests.
 * Compatible with `http.createServer(handler)` and Express `app.use(path, handler)`.
 */
export type McpRequestHandler = (
  req: IncomingMessage,
  res: ServerResponse,
) => Promise<void>;

/**
 * createMcpApp — multi-client-safe MCP HTTP handler factory.
 *
 * The problem (SDK issue #961): the obvious approach of creating one `McpServer` +
 * one `StreamableHTTPServerTransport` and routing all requests through them means every
 * client shares the same server instance. This breaks tool state isolation, causes
 * session ID collisions, and creates subtle race conditions under concurrent connections.
 *
 * `createMcpApp` solves this by creating a **fresh `McpServer` per client session**.
 * Sessions are identified by the `mcp-session-id` header. On first contact (no header)
 * a new server + transport is instantiated and `setup` is called to register tools.
 * Subsequent requests from the same session are routed to the existing instance.
 *
 * @param setup   Function called once per new session to register tools/resources/prompts.
 * @param options Metadata and lifecycle hooks.
 *
 * @example
 * ```ts
 * import express from 'express';
 * const handler = createMcpApp(
 *   (server) => {
 *     server.registerTool('ping', { description: 'Returns pong' }, async () => ({
 *       content: [{ type: 'text', text: 'pong' }],
 *     }));
 *   },
 *   { name: 'my-server', version: '1.0.0' }
 * );
 *
 * const app = express();
 * app.use(express.json());
 * app.all('/mcp', handler);
 * app.listen(3000);
 * ```
 */
export function createMcpApp(setup: McpServerSetup, options?: CreateMcpAppOptions): McpRequestHandler {
  const name = options?.name ?? "mcp-server";
  const version = options?.version ?? "1.0.0";
  const sessions = new Map<string, StreamableHTTPServerTransport>();

  return async (req: IncomingMessage, res: ServerResponse) => {
    const sessionId = req.headers["mcp-session-id"] as string | undefined;

    if (sessionId) {
      const existing = sessions.get(sessionId);
      if (!existing) {
        res.writeHead(404, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: "Session not found" }));
        return;
      }
      await existing.handleRequest(req, res);
      return;
    }

    // New session — create a dedicated McpServer + transport pair
    const server = new McpServer({ name, version }, options?.serverOptions);
    await setup(server);

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => randomUUID(),
      onsessioninitialized: (newSessionId) => {
        sessions.set(newSessionId, transport);
        options?.onSessionCreated?.(newSessionId);
      },
      onsessionclosed: (closedSessionId) => {
        sessions.delete(closedSessionId);
        options?.onSessionClosed?.(closedSessionId);
      },
    });

    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await server.connect(transport as any);
    await transport.handleRequest(req, res);
  };
}
