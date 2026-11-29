import { Command } from 'commander';
import { requireClient } from '../api/session.js';
import { action, addApiOptions, ApiCommandOptions, jsonArg, printJson } from './common.js';

/**
 * `mujarrad api <method> <path>`: one call to any backend endpoint as the signed-in user, for
 * scripts and AI agents. Prints `{"status": ..., "body": ...}` as JSON and exits 1 when the status
 * is not 2xx. The full endpoint list is the v1 OpenAPI document (GET /v3/api-docs).
 */
export function apiCommand(program: Command): void {
  addApiOptions(program.command('api <method> <path>')
    .description('Call any backend endpoint as the signed-in user; prints {status, body} as JSON')
    .option('-d, --data <json|@file>', 'Request body as JSON, or @file.json')
    .option('--anonymous', 'Send without the sign-in token'))
    .action(action(async (method: string, path: string, opts: ApiCommandOptions & { data?: string; anonymous?: boolean }) => {
      const client = await requireClient(opts);
      const body = opts.data === undefined ? undefined : await jsonArg(opts.data);
      const res = await client.raw(method.toUpperCase(), path.startsWith('/') ? path : `/${path}`, body, { anonymous: opts.anonymous });
      printJson({ status: res.status, body: res.body });
      if (res.status < 200 || res.status >= 300) process.exitCode = 1;
    }));
}
