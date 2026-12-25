/**
 * Typed Forge Runtime bindings for VaultS3 Forge functions.
 *
 * When deploying with `@forge/cli` (`forge deploy`), install `@forge/api` and
 * `@forge/resolver` in the Forge deployment bundle and replace the runtime
 * resolver hook below with:
 *
 *   import { invokeRemote } from '@forge/api';
 *   import Resolver from '@forge/resolver';
 *
 * Keeping these lightweight typed interfaces allows `@vaults3/forge-app` to
 * typecheck and compile cleanly inside the monorepo without pulling heavy
 * Forge CLI transitive peer dependencies.
 */

export interface ForgeContext {
  cloudId: string;
  accountId?: string;
  siteUrl?: string;
  localId?: string;
  environmentType?: string;
  moduleKey?: string;
}

export interface ForgeRequest<TPayload = Record<string, unknown>> {
  payload?: TPayload;
  context: ForgeContext;
}

export interface RemoteRequestInit {
  path: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  headers?: Record<string, string>;
  body?: string;
}

export interface RemoteResponse {
  ok: boolean;
  status: number;
  statusText?: string;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json<T = unknown>(): Promise<T>;
  arrayBuffer(): Promise<ArrayBuffer>;
}

export type InvokeRemoteFn = (remoteKey: string, init: RemoteRequestInit) => Promise<RemoteResponse>;

export type ResolverHandlerFn<TPayload = Record<string, unknown>, TResult = unknown> = (
  request: ForgeRequest<TPayload>
) => Promise<TResult>;

interface ForgeGlobal {
  __forgeInvokeRemote?: InvokeRemoteFn;
  __forgeResolverFactory?: () => {
    define: <TPayload = Record<string, unknown>, TResult = unknown>(
      key: string,
      handler: ResolverHandlerFn<TPayload, TResult>
    ) => void;
    getDefinitions: () => (request: unknown) => Promise<unknown>;
  };
}

/**
 * Calls the configured Forge Remote (`vaults3-worker-backend`) with
 * `appSystemToken` automatically injected by the Atlassian Forge platform.
 *
 * Production binding:
 *   import { invokeRemote } from '@forge/api';
 *   return invokeRemote(remoteKey, init);
 */
export async function invokeRemote(remoteKey: string, init: RemoteRequestInit): Promise<RemoteResponse> {
  const host = globalThis as unknown as ForgeGlobal;
  if (typeof host.__forgeInvokeRemote === 'function') {
    return host.__forgeInvokeRemote(remoteKey, init);
  }

  // Fallback for local/Node verification harnesses using a configured remote URL.
  const baseUrl = process.env.VAULTS3_REMOTE_URL;
  if (!baseUrl) {
    throw new Error(
      `Forge runtime invokeRemote('${remoteKey}') unavailable. Deploy via 'forge deploy' with @forge/api or set VAULTS3_REMOTE_URL.`
    );
  }

  const normalizedBase = baseUrl.replace(/\/+$/, '');
  const response = await fetch(`${normalizedBase}${init.path}`, {
    method: init.method,
    headers: init.headers,
    body: init.body,
  });

  return {
    ok: response.ok,
    status: response.status,
    statusText: response.statusText,
    headers: { get: (name: string) => response.headers.get(name) },
    text: () => response.text(),
    json: <T = unknown>() => response.json() as Promise<T>,
    arrayBuffer: () => response.arrayBuffer(),
  };
}

/**
 * Minimal typed mirror of `@forge/resolver`'s `Resolver` class.
 *
 * Production binding:
 *   import Resolver from '@forge/resolver';
 */
export class ForgeResolver {
  private readonly handlers = new Map<string, ResolverHandlerFn<unknown, unknown>>();

  define<TPayload = Record<string, unknown>, TResult = unknown>(
    functionKey: string,
    handler: ResolverHandlerFn<TPayload, TResult>
  ): this {
    this.handlers.set(functionKey, handler as ResolverHandlerFn<unknown, unknown>);
    return this;
  }

  getDefinitions(): (request: {
    call?: { functionKey?: string; payload?: unknown };
    context: ForgeContext;
  }) => Promise<unknown> {
    return async (request) => {
      const fnKey = request.call?.functionKey;
      if (!fnKey || !this.handlers.has(fnKey)) {
        throw new Error(`Unknown VaultS3 resolver function: ${fnKey ?? '(missing)'}`);
      }
      const fn = this.handlers.get(fnKey)!;
      return fn({
        payload: request.call?.payload,
        context: request.context,
      });
    };
  }
}
