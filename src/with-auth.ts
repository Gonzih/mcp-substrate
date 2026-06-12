import { AsyncLocalStorage } from "node:async_hooks";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerRequest, ServerNotification } from "@modelcontextprotocol/sdk/types.js";

/** Credentials map injected into the current tool-call context. */
export type Credentials = Record<string, string>;

/** Shape of the extra argument passed to tool handlers. */
export type ToolExtra = RequestHandlerExtra<ServerRequest, ServerNotification>;

/**
 * Function that resolves credentials from the per-request context.
 * Return an empty object `{}` to allow the call without credentials.
 * Throw to reject the call entirely.
 */
export type GetCredentialsFn = (extra: ToolExtra) => Credentials | Promise<Credentials>;

// Module-level storage so getActiveCredentials() is usable from any module
const credentialsStorage = new AsyncLocalStorage<Credentials>();

/**
 * withAuth — inject per-session credentials into every tool call on an McpServer.
 *
 * The problem: MCP tools often need to forward caller-specific tokens (API keys, OAuth
 * access tokens, tenant IDs) when calling downstream services. The SDK's `authInfo` field
 * carries OAuth info, but many real deployments use custom header-based or session-based
 * credentials that aren't part of the OAuth flow.
 *
 * `withAuth` patches `server.registerTool` so every handler is wrapped in a credentials
 * context. Call `getActiveCredentials()` inside any tool handler to retrieve them without
 * threading the credentials through every function signature.
 *
 * @param server           The McpServer instance to patch. Call this before registering tools.
 * @param getCredentials   Function called once per tool invocation; receives the request extra
 *                         (which includes `authInfo`, `sessionId`, etc.). Return a plain object
 *                         of string key/value pairs to inject.
 *
 * @example
 * ```ts
 * withAuth(server, async (extra) => ({
 *   tenantId: extra.authInfo?.extra?.tenantId as string ?? '',
 *   apiKey: await lookupApiKey(extra.sessionId),
 * }));
 *
 * server.registerTool('fetch-data', { description: 'Fetches tenant data' }, async (_args, _extra) => {
 *   const { tenantId, apiKey } = getActiveCredentials() ?? {};
 *   const data = await fetchTenantData(tenantId, apiKey);
 *   return { content: [{ type: 'text', text: JSON.stringify(data) }] };
 * });
 * ```
 */
export function withAuth(server: McpServer, getCredentials: GetCredentialsFn): void {
  const originalRegisterTool = server.registerTool.bind(server);

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (server as any).registerTool = function (name: string, config: unknown, cb: unknown) {
    const handler = cb as (args: unknown, extra: ToolExtra) => unknown;

    const wrapped = async (args: unknown, extra: ToolExtra) => {
      const creds = await getCredentials(extra);
      return credentialsStorage.run(creds, () => handler(args, extra));
    };

    return originalRegisterTool(name as never, config as never, wrapped as never);
  };
}

/**
 * getActiveCredentials — retrieve the credentials injected by `withAuth` for the current tool call.
 *
 * Returns `undefined` if called outside of a `withAuth`-wrapped tool handler.
 *
 * @example
 * ```ts
 * const creds = getActiveCredentials();
 * if (!creds?.apiKey) throw new Error('Missing API key');
 * await callApi(creds.apiKey);
 * ```
 */
export function getActiveCredentials(): Credentials | undefined {
  return credentialsStorage.getStore();
}
