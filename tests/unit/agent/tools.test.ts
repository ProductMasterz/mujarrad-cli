import { buildRequest, CATALOG, getTool, runTool, Send, toolRisk } from '../../../src/agent/tools';

const ctx = { orgId: 'org-1', orgSlug: 'acme', spaceSlug: 'library' };

function fakeSend(routes: Record<string, [number, unknown]>): { send: Send; calls: any[] } {
  const calls: any[] = [];
  const send: Send = async (method, path, body) => {
    calls.push({ method, path, body });
    const hit = routes[`${method} ${path}`];
    return hit ? { status: hit[0], body: hit[1] } : { status: 404, body: { message: 'not found' } };
  };
  return { send, calls };
}

describe('agent tool catalog (shared with forge)', () => {
  it('has unique tool names with an http mapping', () => {
    const names = CATALOG.tools.map(t => t.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toEqual(expect.arrayContaining(['create_context_type', 'create_node', 'save_app_package', 'deploy_app_package', 'call_app_endpoint']));
    for (const t of CATALOG.tools) expect(t.http.path).toMatch(/^(\/api\/|\{path\})/);
  });

  it('classifies risk', () => {
    expect(toolRisk('list_spaces')).toBe('read');
    expect(toolRisk('create_node')).toBe('write');
    expect(toolRisk('api_request', { method: 'GET' })).toBe('read');
    expect(toolRisk('api_request', { method: 'POST' })).toBe('write');
  });
});

describe('buildRequest', () => {
  const { send } = fakeSend({ 'GET /api/spaces/slug/library': [200, { id: 'sp-1' }] });

  it('uses the default space and sends the rest as the body', async () => {
    expect(await buildRequest(getTool('create_node')!, { title: 'Dune' }, ctx, send)).toEqual({ method: 'POST', path: '/api/spaces/library/nodes', body: { nodeType: 'REGULAR', title: 'Dune' } });
  });

  it('resolves the space id for schema tools', async () => {
    const req = await buildRequest(getTool('create_context_type')!, { name: 'Book', attributeSchema: {} }, ctx, send);
    expect(req.path).toBe('/api/spaces/sp-1/context-types');
  });

  it('fills the organization for create_space and app calls', async () => {
    expect((await buildRequest(getTool('create_space')!, { name: 'L', slug: 'l' }, ctx, send)).body).toEqual({ projectType: 'BACKEND', organizationId: 'org-1', name: 'L', slug: 'l' });
    expect((await buildRequest(getTool('call_app_endpoint')!, { key: 'k', method: 'GET', path: '/hi?x=1' }, ctx, send)).path).toBe('/api/apps/acme/k/hi?x=1');
  });

  it('refuses unsafe api_request paths', async () => {
    await expect(buildRequest(getTool('api_request')!, { method: 'GET', path: '/api/auth/me' }, ctx, send)).rejects.toThrow();
    await expect(buildRequest(getTool('api_request')!, { method: 'GET', path: '/api/../x' }, ctx, send)).rejects.toThrow();
    await expect(buildRequest(getTool('api_request')!, { method: 'GET', path: 'http://evil' }, ctx, send)).rejects.toThrow();
  });
});

describe('runTool', () => {
  it('returns status and body, and flags HTTP errors', async () => {
    const { send } = fakeSend({ 'POST /api/spaces/library/nodes': [422, { message: 'author is required' }] });
    const r = await runTool('create_node', { title: 'x' }, ctx, send);
    expect(r.isError).toBe(true);
    expect(JSON.parse(r.text)).toEqual({ status: 422, body: { message: 'author is required' } });
  });

  it('reports a missing space as a tool error', async () => {
    const { send, calls } = fakeSend({});
    const r = await runTool('list_nodes', {}, {}, send);
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/No space/);
    expect(calls).toHaveLength(0);
  });
});
