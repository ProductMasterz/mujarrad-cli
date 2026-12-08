# Build on Mujarrad with an agent

This is the supported v1 path for an AI agent, or any script, to build schemas, content and logic on Mujarrad. Each step below is checked on every backend change by the `v1-agent` test package (`mujarrad test run v1-agent`). If this page and that package disagree, the package is right.

## 1. Set up

```bash
npm install -g mujarrad-cli            # or: npx mujarrad-cli ...
export MUJARRAD_API_BASE_URL=https://<your-backend>
export MUJARRAD_EMAIL=agent@example.com MUJARRAD_PASSWORD='...'   # the CLI signs in for you
export MUJARRAD_ACCEPT_DISCLAIMER=1    # non-interactive
```

For a new account, run `mujarrad auth register --email ... --username ... --password ...` once.

Every command takes `--json` and prints machine-readable output. `mujarrad api` reaches any endpoint:

```bash
mujarrad api GET /api/auth/me
mujarrad api POST /api/spaces/my-space/nodes -d '{"title":"Hello","nodeType":"REGULAR"}'
mujarrad api POST /api/spaces/my-space/nodes -d @node.json
```

`mujarrad api` prints `{"status": <http status>, "body": <response>}` and exits with 1 when the status is not 2xx. The complete list of endpoints is the v1 OpenAPI document, served at `GET /v3/api-docs` and frozen in the backend repo at `Backend/src/test/resources/openapi/v1.json`.

### Connect an agent through MCP

`mujarrad mcp` runs a Model Context Protocol server on stdio. Any MCP client (Claude Code, Claude Desktop, ...) then builds on Mujarrad as the signed-in user, with typed tools instead of raw HTTP: schemas, modes, nodes, bulk writes, links, versions, search, and App Packages (validate, save, release, deploy, roll back, run, call). They are the same tools forge's Build agent uses.

```bash
mujarrad auth login                                  # once; or set MUJARRAD_TOKEN / MUJARRAD_EMAIL+PASSWORD for the server
claude mcp add mujarrad -- npx -y mujarrad-cli mcp --space my-space
```

`--space` and `--org` set the defaults that tools fall back to, `--read-only` offers only tools that change nothing. Tools that read are marked read-only, so clients can run them without asking. `npm run build && node scripts/mcp-smoke.mjs` checks the server end to end against `MUJARRAD_API_BASE_URL`.

## 2. Organization and space

```bash
mujarrad orgs list --json                       # your organizations (one is created at sign-up)
mujarrad spaces create library --type BACKEND --json   # BACKEND spaces hold schemas and app data
```

Save the space's `id` and `slug`. Context-type endpoints take the space id, and everything else takes the slug.

## 3. Schema

A context type is a schema. Define it while the space is in CONFIGURATION mode, which is the default:

```bash
mujarrad api POST /api/spaces/<spaceId>/context-types -d '{
  "name": "Book",
  "attributeSchema": {
    "author": {"type": "STRING", "required": true},
    "pages":  {"type": "NUMBER"}
  }
}'
```

Then switch the space to PRODUCTION mode. Schemas are enforced on content only in PRODUCTION mode, and schema edits need CONFIGURATION mode again.

```bash
mujarrad api PATCH /api/spaces/<slug>/mode -d '{"mode":"PRODUCTION"}'
```

## 4. Content and links

```bash
mujarrad api POST /api/spaces/<slug>/nodes -d '{"title":"Dune","nodeType":"REGULAR",
  "contextTypeId":"<bookTypeId>","nodeDetails":{"author":"Herbert","pages":412}}'
# A node that breaks its schema is refused with 400 or 422 and the reason. It is never stored.

mujarrad api POST /api/nodes/<bookId>/attributes -d '{"sourceNodeId":"<bookId>","targetNodeId":"<noteId>",
  "attributeName":"about","attributeType":"relationship","attributeTypeMode":"SCHEMALESS"}'
```

For many nodes at once, use `POST /api/spaces/<slug>/bulk/nodes` with `{"items":[...]}`, up to 200 items per call. Bulk writes are versioned like single writes.

## 5. Search

```bash
mujarrad api GET '/api/search?q=dune'      # every space you created or that is shared with you
```

The query is matched literally, so `%` and `_` are ordinary characters.

## 6. Versions

Every write creates a version. History is never rewritten.

```bash
mujarrad api GET  /api/spaces/<slug>/nodes/<id>/versions              # newest first
mujarrad api POST /api/spaces/<slug>/nodes/<id>/versions/<n>/restore  # writes a new version with version n's content
mujarrad api DELETE /api/spaces/<slug>/nodes/<id>
mujarrad api GET  /api/spaces/<slug>/deleted-nodes/<id>/versions      # history survives the delete
```

A node is reachable only through its own space's slug. Pairing a node with any other slug gives 404.

## 7. Abstract logic (apps)

An App Package is JSON that holds a model (types with `enforcement: STRICT`), flows (steps and wires) and endpoints. See "Logic tier" in the README for the full format and `mujarrad logic catalog` for the step kinds.

```bash
mujarrad logic validate app.json --json      # issues, if any, with their paths
mujarrad logic ship app.json --json          # save, release and deploy
mujarrad logic call <key> POST /loans --body '{"book":"Dune"}' --json --fail
mujarrad logic runs <key> --json             # run records, including failures
```

When an app write breaks a STRICT model, the call answers 422 with `{"error":"SCHEMA_VALIDATION_FAILED","message":...,"runId":...}`. The whole run rolls back.

## 8. Error contract

| Status | Meaning |
|---|---|
| 400 / 422 | The request or the data broke a rule. The body says which. |
| 401 | Not signed in. |
| 403 | Signed in, but this needs a higher role or another mode. The body names the mode. |
| 404 | It does not exist, or you cannot see it. |
| 409 | It conflicts with the current state (optimistic lock, duplicate slug). |
| 410 | The endpoint is retired. The body's `use` names its replacement. |

A 500 is always a bug. Report it with the response's `traceId`.
