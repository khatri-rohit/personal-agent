/**
 * Minimal MCP stdio server for tests. Speaks newline JSON-RPC.
 * Ignores CLI flags (including --extension). Never launches a browser.
 */
import { createInterface } from 'node:readline';

const tools = [
  {
    name: 'browser_snapshot',
    description: 'fake snapshot',
    inputSchema: { type: 'object', properties: {} },
  },
];

function write(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

const rl = createInterface({ input: process.stdin });
rl.on('line', (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let msg;
  try {
    msg = JSON.parse(trimmed);
  } catch {
    return;
  }
  const { id, method, params } = msg;
  if (typeof method === 'string' && method.startsWith('notifications/')) return;
  if (id === undefined || id === null) return;
  if (method === 'initialize') {
    write({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: params?.protocolVersion ?? '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'fake-mcp', version: '0.0.0' },
      },
    });
    return;
  }
  if (method === 'tools/list') {
    write({ jsonrpc: '2.0', id, result: { tools } });
    return;
  }
  if (method === 'ping') {
    write({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/call') {
    const name = params?.name ?? '';
    write({
      jsonrpc: '2.0',
      id,
      result: {
        content: [{ type: 'text', text: `called:${name}` }],
      },
    });
    return;
  }
  write({
    jsonrpc: '2.0',
    id,
    error: { code: -32601, message: `Unknown method: ${method}` },
  });
});
