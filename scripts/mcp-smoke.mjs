#!/usr/bin/env node
/**
 * Smoke test of `mujarrad mcp` against a running backend, through a real MCP client over stdio.
 * Registers a fresh account, then builds through the tools: a BACKEND space, a schema, PRODUCTION
 * mode, typed nodes (one refused by the schema), a link, and an App Package shipped and called.
 *
 *   npm run build && MUJARRAD_API_BASE_URL=http://localhost:8080 node scripts/mcp-smoke.mjs
 */
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const base = process.env.MUJARRAD_API_BASE_URL || 'http://localhost:8080';
const stamp = `${Date.now()}${Math.floor(Math.random() * 1000)}`;
const email = `mcp-smoke-${stamp}@example.com`;
const password = `Mcp-smoke-${stamp}!`;
const reg = await fetch(`${base}/api/auth/register`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, username: `mcpsmoke${stamp}`, password }) });
if (!reg.ok) throw new Error(`register failed: ${reg.status} ${await reg.text()}`);

const space = `mcp-lib-${stamp}`;
const transport = new StdioClientTransport({
  command: process.execPath,
  args: ['dist/index.js', 'mcp', '--space', space],
  env: { ...process.env, MUJARRAD_API_BASE_URL: base, MUJARRAD_EMAIL: email, MUJARRAD_PASSWORD: password, HOME: process.env.MCP_SMOKE_HOME || `/tmp/mcp-smoke-home-${stamp}` },
  stderr: 'inherit',
});
const client = new Client({ name: 'mcp-smoke', version: '1.0.0' });
await client.connect(transport);

let failures = 0;
const check = (ok, what, extra = '') => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${extra ? `  ${extra}` : ''}`); if (!ok) failures++; };
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  const text = r.content?.[0]?.text || '';
  let parsed = {};
  try { parsed = JSON.parse(text); } catch { parsed = { status: 0, body: text }; }
  return { ...parsed, isError: !!r.isError, text };
};

const { tools } = await client.listTools();
check(tools.length >= 30, 'lists the catalog tools', `${tools.length} tools`);
check(tools.find(t => t.name === 'list_spaces')?.annotations?.readOnlyHint === true, 'read tools are marked read-only');
check(Boolean(client.getInstructions()?.includes('App Package')), 'serves agent instructions');

let r = await call('create_space', { name: 'MCP library', slug: space });
check(r.status === 201 || r.status === 200, 'create_space', r.status);
r = await call('create_context_type', { name: 'Book', slug: 'book', attributeSchema: { title: { type: 'STRING', required: true }, author: { type: 'STRING', required: true } } });
check(r.status === 201, 'create_context_type', r.status);
const typeId = r.body?.id;
r = await call('set_space_mode', { mode: 'PRODUCTION' });
check(r.status === 200, 'set_space_mode PRODUCTION', r.status);
r = await call('create_nodes_bulk', { items: [
  { title: 'Dune', nodeType: 'REGULAR', contextTypeId: typeId, nodeDetails: { title: 'Dune', author: 'Herbert' } },
  { title: 'Emma', nodeType: 'REGULAR', contextTypeId: typeId, nodeDetails: { title: 'Emma', author: 'Austen' } },
] });
const ids = (r.body?.results || []).map(x => x?.data?.id).filter(Boolean);
check(ids.length === 2, 'create_nodes_bulk', r.status);
r = await call('create_node', { title: 'Bad', contextTypeId: typeId, nodeDetails: { title: 'Bad' } });
check(r.isError && r.status >= 400 && r.status < 500, 'schema refuses a node without author', r.status);
r = await call('link_nodes', { sourceNodeId: ids[0], targetNodeId: ids[1], attributeName: 'relatedTo' });
check(r.status === 201 || r.status === 200, 'link_nodes', r.status);
r = await call('search', { q: 'Dune' });
check(r.status === 200, 'search', r.status);

const doc = {
  package: { key: 'mcp-hello', name: 'MCP hello' }, scopes: { spaces: [space] }, model: { enforcement: 'NONE', types: [] },
  flows: [{ key: 'hi', trigger: { kind: 'endpoint' }, steps: [{ id: 'ok', kind: 'respond', config: { status: 200, body: { message: 'Hello ${input.name}' } } }], wires: [] }],
  endpoints: [{ method: 'GET', path: '/hi', flow: 'hi', auth: 'authenticated' }],
};
r = await call('validate_app_package', { document: doc });
check(r.body?.valid === true, 'validate_app_package', JSON.stringify(r.body?.issues || []));
r = await call('save_app_package', { key: 'mcp-hello', document: doc });
check(r.status === 200 || r.status === 201, 'save_app_package', r.status);
r = await call('release_app_package', { key: 'mcp-hello' });
check(Boolean(r.body?.release), 'release_app_package', r.status);
r = await call('deploy_app_package', { key: 'mcp-hello', release: r.body?.release });
check(r.status === 200, 'deploy_app_package', r.status);
r = await call('call_app_endpoint', { key: 'mcp-hello', method: 'GET', path: '/hi?name=Ada' });
check(r.status === 200 && r.body?.message === 'Hello Ada', 'call_app_endpoint', JSON.stringify(r.body));
r = await call('api_request', { method: 'GET', path: '/api/auth/me' });
check(r.isError, 'api_request refuses /api/auth/');

await client.close();
console.log(failures ? `${failures} check(s) failed` : 'all checks passed');
process.exit(failures ? 1 : 0);
