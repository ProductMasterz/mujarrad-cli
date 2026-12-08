import { Command } from 'commander';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { requireClient } from '../api/session.js';
import { CATALOG, runTool, Send, ToolContext, toolRisk } from '../agent/tools.js';
import { AGENT_INSTRUCTIONS } from '../agent/instructions.js';
import { getVersion } from '../utils/version.js';

interface McpOptions {
  apiUrl?: string;
  org?: string;
  space?: string;
  readOnly?: boolean;
}

/** MCP tool annotations from the catalog's risk. */
function annotations(name: string, risk: string) {
  const write = risk !== 'read';
  return {
    title: name.replace(/_/g, ' '),
    readOnlyHint: !write,
    destructiveHint: write && /^(delete_|rollback_|deploy_|set_space_mode|api_request)/.test(name),
    idempotentHint: !write,
    openWorldHint: false,
  };
}

/**
 * `mujarrad mcp`: a Model Context Protocol server on stdio that lets any MCP client (Claude Code,
 * Claude Desktop, ...) build on Mujarrad as the signed-in user: schemas, content, links and
 * App Packages. The tools are the same catalog forge's build agent uses.
 */
export function mcpCommand(program: Command): void {
  program.command('mcp')
    .description('Run an MCP server (stdio) that exposes Mujarrad as agent tools, as the signed-in user')
    .option('--api-url <url>', 'Backend base URL (default: MUJARRAD_API_BASE_URL or config)')
    .option('--org <id|slug>', 'Default organization (default: MUJARRAD_ORG or your first organization)')
    .option('--space <slug>', 'Default space for node and schema tools (default: MUJARRAD_SPACE)')
    .option('--read-only', 'Only offer tools that do not change anything')
    .addHelpText('after', `
Add it to Claude Code:
  $ claude mcp add mujarrad -- npx -y mujarrad-cli mcp --space my-space
Credentials: "mujarrad auth login" first, or MUJARRAD_TOKEN / MUJARRAD_API_KEY+MUJARRAD_API_SECRET /
MUJARRAD_EMAIL+MUJARRAD_PASSWORD in the server's environment.`)
    .action(async (opts: McpOptions) => {
      try {
        await serveMcp(opts);
      } catch (e: any) {
        // stdout belongs to the protocol: errors go to stderr.
        console.error(`mujarrad mcp: ${e.message}`);
        process.exit(1);
      }
    });
}

export async function serveMcp(opts: McpOptions): Promise<void> {
  const client = await requireClient({ apiUrl: opts.apiUrl });
  const ctx: ToolContext = { spaceSlug: opts.space || process.env.MUJARRAD_SPACE || undefined };
  let orgLoaded = false;
  const send: Send = async (method, path, body) => {
    const r = await client.raw(method, path, method === 'GET' || method === 'DELETE' ? undefined : body);
    return { status: r.status, body: r.body };
  };
  const ensureOrg = async () => {
    if (orgLoaded) return;
    const org = await client.resolveOrganization(opts.org || process.env.MUJARRAD_ORG || null);
    ctx.orgId = org.id;
    ctx.orgSlug = (org as any).slug;
    orgLoaded = true;
  };

  const tools = CATALOG.tools.filter(t => !opts.readOnly || t.risk === 'read' || t.risk === 'dynamic');
  const server = new Server(
    { name: 'mujarrad', version: getVersion() },
    { capabilities: { tools: {} }, instructions: AGENT_INSTRUCTIONS },
  );

  server.setRequestHandler(ListToolsRequestSchema, async () => ({
    tools: tools.map(t => ({ name: t.name, description: t.description, inputSchema: t.input_schema, annotations: annotations(t.name, t.risk) })),
  }));

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const input = (request.params.arguments || {}) as Record<string, any>;
    if (!tools.some(t => t.name === name)) {
      return { content: [{ type: 'text' as const, text: `Error: unknown tool "${name}"` }], isError: true };
    }
    if (opts.readOnly && toolRisk(name, input) === 'write') {
      return { content: [{ type: 'text' as const, text: 'Error: this server is read-only (--read-only).' }], isError: true };
    }
    let orgProblem = '';
    try {
      await ensureOrg();
    } catch (e: any) {
      orgProblem = e.message;
    }
    const result = await runTool(name, input, ctx, send);
    const text = orgProblem && result.isError && /orgId|orgSlug/.test(result.text) ? `${result.text} (${orgProblem})` : result.text;
    return { content: [{ type: 'text' as const, text }], isError: result.isError };
  });

  const transport = new StdioServerTransport();
  const closed = new Promise<void>(resolve => {
    transport.onclose = () => resolve();
    process.stdin.on('end', () => resolve());
  });
  await server.connect(transport);
  await closed;
}
