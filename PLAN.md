# PLAN — @gonzih/mcp-substrate

## Task restatement
Build a production-grade npm package that fills infrastructure gaps in `@modelcontextprotocol/sdk` for teams running stateful MCP servers on multi-instance environments (Kubernetes, Railway, Fly.io). The SDK maintainers closed related issues as "won't fix", so this package wraps/supplements it.

## Approach comparison

### Option A — Monolith single file
Single `index.ts` with all 5 modules.  
Pros: simple. Cons: poor tree-shaking, hard to test in isolation, hard to maintain.

### Option B — Modular package with barrel exports (chosen)
Each module in `src/<module>.ts`, re-exported from `src/index.ts`.  
Pros: clean separation, each piece testable independently, users can import only what they need.  
Cons: slightly more files.

### Option C — Separate npm packages (monorepo)
Pros: maximum isolation. Cons: massive overkill for v0.1.0, complicates publishing.

**Chosen: Option B** — clean modular layout under a single package.

## Modules to build

1. `src/create-mcp-app.ts` — `createMcpApp(toolDefs)`: per-request server instance factory fixing issue #961 shared-transport footgun
2. `src/session-store.ts` — `SessionStore` interface + `RedisSessionStore` class
3. `src/with-singleton.ts` — `withSingleton(redis, key, fn, options?)`: Redis SET NX EX leader election
4. `src/define-stdio-server.ts` — `defineStdioServer(handler)`: SIGTERM/EPIPE handling for stdio servers
5. `src/with-auth.ts` — `withAuth(server, getCredentials)`: per-session credential injection

## Files to touch
- `package.json`
- `tsconfig.json`
- `src/index.ts` (barrel)
- `src/create-mcp-app.ts`
- `src/session-store.ts`
- `src/with-singleton.ts`
- `src/define-stdio-server.ts`
- `src/with-auth.ts`
- `src/types.ts` (shared types)
- `tests/session-store.test.ts`
- `tests/with-singleton.test.ts`
- `README.md`
- `.npmignore`

## Risks and unknowns
- `@modelcontextprotocol/sdk` API surface: need to check actual exported types before writing wrappers
- Redis mock for tests: use `ioredis-mock` or `@jest-environment-ioredis-mock`; with Vitest we can mock manually
- npm publish requires npm credentials in env (`NPM_TOKEN`) — will attempt, may need user to configure
