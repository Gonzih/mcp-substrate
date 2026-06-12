import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";

/**
 * Options for `defineStdioServer`.
 */
export interface DefineStdioServerOptions {
  /**
   * Server name reported during MCP initialization.
   */
  name: string;
  /**
   * Server version string reported during MCP initialization.
   */
  version: string;
}

/**
 * A callback that receives a freshly created McpServer and registers tools/resources/prompts on it.
 */
export type StdioServerSetup = (server: McpServer) => void | Promise<void>;

/**
 * defineStdioServer — create and start a stdio MCP server with proper process signal handling.
 *
 * The problem: naive stdio MCP servers accumulate as orphan processes when the parent (e.g. an
 * IDE plugin or Claude Desktop) exits abruptly. Because `StdioServerTransport` writes to stdout,
 * a broken pipe (EPIPE) causes an unhandled exception by default. SIGTERM is never caught, so
 * the process lingers until the OS reaps it (or never, if the stdin fd stays open).
 *
 * `defineStdioServer` installs SIGTERM and EPIPE handlers that close the transport cleanly so
 * the process exits immediately when its parent dies.
 *
 * @param setup   Callback to register tools/resources/prompts on the server before it starts.
 * @param options Server name and version metadata.
 *
 * @example
 * ```ts
 * await defineStdioServer(
 *   (server) => {
 *     server.registerTool('ping', { description: 'Returns pong' }, async () => ({
 *       content: [{ type: 'text', text: 'pong' }],
 *     }));
 *   },
 *   { name: 'my-mcp-server', version: '1.0.0' }
 * );
 * ```
 */
export async function defineStdioServer(
  setup: StdioServerSetup,
  options: DefineStdioServerOptions,
): Promise<void> {
  const server = new McpServer({ name: options.name, version: options.version });
  await setup(server);

  const transport = new StdioServerTransport();

  // Graceful SIGTERM: close transport, let McpServer finish in-flight requests
  process.once("SIGTERM", () => {
    transport
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });

  // SIGINT (Ctrl-C in development)
  process.once("SIGINT", () => {
    transport
      .close()
      .then(() => process.exit(0))
      .catch(() => process.exit(1));
  });

  // EPIPE fires when stdout's read end closes (parent process died).
  // Without this handler the default uncaughtException would print a stack trace and exit 1.
  process.on("uncaughtException", (err: NodeJS.ErrnoException) => {
    if (err.code === "EPIPE") {
      transport.close().finally(() => process.exit(0));
    } else {
      // Re-throw non-EPIPE errors so they remain visible
      process.stderr.write(`[mcp-substrate] Uncaught exception: ${String(err.stack ?? err)}\n`);
      process.exit(1);
    }
  });

  await server.connect(transport);
}
