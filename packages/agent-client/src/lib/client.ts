/**
 * Typed HTTP client for the agent host: protocol route table, path params,
 * and optional bearer token for local processes.
 */
import { API_MOUNTS, API_ROUTES, type ApiMount, type ApiRouteName } from '@agent/agent-models';

export type AgentClientOptions = {
  baseUrl: string;
  token?: string;
  fetch?: typeof fetch;
  mounts?: Partial<Record<ApiMount, string>>;
};

export type RequestOptions = {
  params?: Readonly<Record<string, string>>;
  query?: string;
  init?: Omit<RequestInit, 'method'>;
};

export type AgentClient = {
  url(name: ApiRouteName, params?: RequestOptions['params'], query?: string): string;
  request(name: ApiRouteName, options?: RequestOptions): Promise<Response>;
  authHeaders(): Record<string, string>;
};

function fillPath(path: string, params: RequestOptions['params']): string {
  return path.replace(/:([A-Za-z]+)/g, (_match, name: string) => {
    const value = params?.[name];
    if (value === undefined) throw new Error(`agent-client: missing path parameter "${name}" for ${path}`);
    return encodeURIComponent(value);
  });
}

export function createAgentClient(options: AgentClientOptions): AgentClient {
  const base = options.baseUrl.replace(/\/+$/, '');
  const doFetch: typeof fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const authHeaders = (): Record<string, string> =>
    options.token ? { Authorization: `Bearer ${options.token}` } : {};

  const url: AgentClient['url'] = (name, params, query) => {
    const route = API_ROUTES[name];
    const mount = options.mounts?.[route.mount] ?? API_MOUNTS[route.mount];
    return `${base}${mount}${fillPath(route.path, params)}${query ? `?${query}` : ''}`;
  };

  return {
    url,
    authHeaders,
    request(name, request = {}) {
      const route = API_ROUTES[name];
      const init: RequestInit = { ...request.init, method: route.method };
      const auth = Object.entries(authHeaders());
      if (auth.length > 0) {
        const headers = new Headers(request.init?.headers);
        for (const [name, value] of auth) headers.set(name, value);
        init.headers = headers;
      }
      return doFetch(url(name, request.params, request.query), init);
    },
  };
}
