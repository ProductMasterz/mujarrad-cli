/**
 * Mujarrad agent tools for the CLI's MCP server.
 *
 * The tool list is data: src/agent/catalog.ts, generated from forge's build agent catalog
 * (Wider-Community/mujarrad-forge nextjs-app/lib/agent/catalog.json) by scripts/sync-agent-catalog.mjs.
 * Each tool is one HTTP call. This module turns a tool call into that call.
 */
import { CATALOG_DATA } from './catalog.js';

export interface CatalogTool {
  name: string;
  risk: string;
  description: string;
  /** forge's undo strategy for this write; not used by the MCP server. */
  undo?: string;
  input_schema: { type: 'object'; properties?: Record<string, any>; required?: string[]; additionalProperties?: boolean };
  http: {
    method: string;
    path: string;
    query?: string[];
    body?: string;
    defaults?: Record<string, unknown>;
    keepPathFields?: boolean;
    rawPath?: string[];
  };
}

export interface ToolContext {
  orgId?: string;
  orgSlug?: string;
  spaceSlug?: string;
  spaceId?: string;
}

export interface HttpResult {
  status: number;
  body: unknown;
}

/** Sends one request as the signed-in user and never throws for HTTP errors. */
export type Send = (method: string, path: string, body?: unknown) => Promise<HttpResult>;

export interface Catalog {
  version: number;
  notes?: string;
  tools: CatalogTool[];
}

export const CATALOG: Catalog = CATALOG_DATA;

const LOCATOR_FIELDS = ['spaceSlug', 'spaceId', 'orgId', 'orgSlug'];
export const MAX_RESULT_CHARS = 24_000;

export function getTool(name: string): CatalogTool | undefined {
  return CATALOG.tools.find(t => t.name === name);
}

export function toolRisk(name: string, input: Record<string, any> = {}): 'read' | 'write' {
  const t = getTool(name);
  if (!t) return 'write';
  if (t.risk === 'dynamic') return String(input.method || '').toUpperCase() === 'GET' ? 'read' : 'write';
  return t.risk === 'read' ? 'read' : 'write';
}

class ToolInputError extends Error {}

async function resolveSpaceId(input: Record<string, any>, ctx: ToolContext, send: Send): Promise<string> {
  if (input.spaceId) return String(input.spaceId);
  const slug = input.spaceSlug || (ctx.spaceId ? undefined : ctx.spaceSlug);
  if (slug) {
    const r = await send('GET', `/api/spaces/slug/${encodeURIComponent(slug)}`);
    const id = (r.body as any)?.id;
    if (r.status >= 300 || !id) throw new ToolInputError(`Space "${slug}" was not found`);
    return id;
  }
  if (ctx.spaceId) return ctx.spaceId;
  throw new ToolInputError('No space given. Pass spaceSlug (or start the server with --space).');
}

/** Builds { method, path, body } for a tool call. */
export async function buildRequest(tool: CatalogTool, input: Record<string, any>, ctx: ToolContext, send: Send): Promise<{ method: string; path: string; body?: unknown }> {
  const http = tool.http;
  const used = new Set<string>();
  const raw = new Set(http.rawPath || []);
  const method = http.method === '{method}' ? String(input.method || '').toUpperCase() : http.method;
  if (!['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new ToolInputError(`Unsupported method "${input.method}"`);
  if (http.method === '{method}') used.add('method');

  let path = http.path;
  for (const [, name] of [...path.matchAll(/\{(\w+)\}/g)]) {
    const value = name === 'spaceId' ? await resolveSpaceId(input, ctx, send) : (input[name] ?? (ctx as any)[name]);
    if (value === undefined || value === null || value === '') {
      throw new ToolInputError(name === 'spaceSlug' ? 'No space given. Pass spaceSlug (or start the server with --space).' : `Missing "${name}"`);
    }
    used.add(name);
    let text = String(value);
    if (raw.has(name)) {
      if (http.path === '{path}') {
        if (!text.startsWith('/api/') || text.startsWith('/api/auth/')) throw new ToolInputError('path must start with /api/ and /api/auth/ is not available to agents');
      } else if (!text.startsWith('/')) {
        text = `/${text}`;
      }
      if (text.includes('..')) throw new ToolInputError('path must not contain ".."');
    } else {
      text = encodeURIComponent(text);
    }
    path = path.replace(`{${name}}`, text);
  }

  const query = new URLSearchParams();
  for (const q of http.query || []) {
    used.add(q);
    if (input[q] !== undefined && input[q] !== null && input[q] !== '') query.set(q, String(input[q]));
  }
  const qs = query.toString();
  if (qs) path += (path.includes('?') ? '&' : '?') + qs;

  let body: unknown;
  if (http.body === 'rest') {
    const b: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(http.defaults || {})) {
      const m = typeof v === 'string' ? v.match(/^\{(\w+)\}$/) : null;
      const val = m ? (ctx as any)[m[1]] : v;
      if (val !== undefined && val !== null) b[k] = val;
    }
    for (const [k, v] of Object.entries(input)) {
      if (http.keepPathFields && used.has(k) && !LOCATOR_FIELDS.includes(k)) { b[k] = v; continue; }
      if (used.has(k) || LOCATOR_FIELDS.includes(k)) continue;
      b[k] = v;
    }
    body = b;
  } else if (http.body?.startsWith('field:')) {
    body = input[http.body.slice(6)];
  }
  return { method, path, body };
}

/** Runs a tool call. Returns the text the model reads and whether it failed. */
export async function runTool(name: string, input: Record<string, any> | undefined, ctx: ToolContext, send: Send): Promise<{ text: string; isError: boolean }> {
  const tool = getTool(name);
  if (!tool) return { text: `Error: unknown tool "${name}"`, isError: true };
  let req;
  try {
    req = await buildRequest(tool, input || {}, ctx, send);
  } catch (e: any) {
    return { text: `Error: ${e.message}`, isError: true };
  }
  const res = await send(req.method, req.path, req.body);
  let text = JSON.stringify({ status: res.status, body: res.body });
  if (text.length > MAX_RESULT_CHARS) {
    text = `${text.slice(0, MAX_RESULT_CHARS)}\n...[cut: ${text.length - MAX_RESULT_CHARS} more characters. Ask for a smaller page or one item.]`;
  }
  return { text, isError: res.status < 200 || res.status >= 300 };
}
