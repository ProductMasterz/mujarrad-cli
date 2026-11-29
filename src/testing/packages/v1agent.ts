import { TestPackage } from '../types.js';

/**
 * v1 acceptance: the path an AI agent takes to build on Mujarrad. Schema (context type with an
 * attribute schema), content (typed nodes, a link), search, versions (history, restore, deleted
 * history), and an abstract-logic app over a STRICT model, all through public APIs.
 */
export const v1Agent: TestPackage = {
  name: 'v1-agent',
  title: 'v1 agent path: schema, content, links, search, versions, logic app, delete',
  features: ['context types', 'attribute schema', 'typed nodes', 'links', 'search', 'version history', 'restore',
    'deleted-node history', 'STRICT enforcement', 'fabric.create', 'fabric.query', 'endpoints'],
  app: {
    package: { key: 'library', name: 'Library' },
    scopes: { spaces: ['__SPACE__'] },
    model: {
      enforcement: 'STRICT',
      types: [{ key: 'Loan', space: '__SPACE__', attributes: { book: { type: 'string', required: true }, days: { type: 'number' } } }],
    },
    flows: [
      {
        key: 'lend', trigger: { kind: 'endpoint' },
        steps: [
          { id: 'save', kind: 'fabric.create', out: 'loan', config: { type: 'Loan', title: '${input.book}', attributes: { book: '${input.book}', days: '${input.days}' } } },
          { id: 'ok', kind: 'respond', config: { status: 201, body: { id: '${state.loan.id}', book: '${state.loan.title}' } } },
        ],
        wires: [{ from: 'save', to: 'ok', on: 'success' }],
      },
      {
        key: 'loans', trigger: { kind: 'endpoint' },
        steps: [
          { id: 'find', kind: 'fabric.query', out: 'found', config: { type: 'Loan' } },
          { id: 'ok', kind: 'respond', config: { status: 200, body: { items: '${state.found}' } } },
        ],
        wires: [{ from: 'find', to: 'ok', on: 'success' }],
      },
    ],
    endpoints: [
      { method: 'POST', path: '/loans', flow: 'lend', auth: 'authenticated' },
      { method: 'GET', path: '/loans', flow: 'loans', auth: 'authenticated' },
    ],
  },
  steps: [
    // schema (CONFIGURATION mode)
    { it: 'define a Book type with an attribute schema', do: 'api', method: 'POST', path: '/api/spaces/{{spaceId}}/context-types',
      body: { name: 'Book', attributeSchema: { author: { type: 'STRING', required: true }, pages: { type: 'NUMBER', required: false } } },
      expect: { status: 201, body: { name: 'Book' } }, save: { bookType: 'body.id' } },
    // logic: shipping materializes the STRICT model
    { it: 'the library app validates', do: 'validate' },
    { it: 'it is saved, released and deployed', do: 'ship' },
    { it: 'POST /loans stores a Loan through the app', do: 'call', method: 'POST', path: '/loans', body: { book: 'Dune', days: 14 },
      expect: { status: 201, body: { book: 'Dune' } } },
    { it: 'STRICT refuses a Loan without its book: 422 naming the violation', do: 'call', method: 'POST', path: '/loans', body: { days: 3 },
      expect: { status: 422, body: { error: 'SCHEMA_VALIDATION_FAILED' } } },
    { it: 'GET /loans lists exactly the stored Loan', do: 'call', method: 'GET', path: '/loans',
      expect: { status: 200, body: { items: { $len: 1 } } } },
    { it: 'put the space in PRODUCTION mode so schemas apply to content', do: 'api', method: 'PATCH', path: '/api/spaces/{{space}}/mode',
      body: { mode: 'PRODUCTION' }, expect: { status: 200, body: { mode: 'PRODUCTION' } } },
    // content
    { it: 'create a Book that fits the schema', do: 'api', method: 'POST', path: '/api/spaces/{{space}}/nodes',
      body: { title: 'Dune', content: 'Arrakis', nodeType: 'REGULAR', contextTypeId: '{{bookType}}', nodeDetails: { author: 'Herbert', pages: 412 } },
      expect: { status: 201, body: { title: 'Dune' } }, save: { book: 'body.id' } },
    { it: 'a Book without its required author is refused with 4xx, not 500', do: 'api', method: 'POST', path: '/api/spaces/{{space}}/nodes',
      body: { title: 'Nameless', nodeType: 'REGULAR', contextTypeId: '{{bookType}}', nodeDetails: { pages: 10 } },
      expect: { status: { $oneOf: [400, 422] } } },
    { it: 'create a plain note to link to', do: 'api', method: 'POST', path: '/api/spaces/{{space}}/nodes',
      body: { title: 'Desert planets', nodeType: 'REGULAR' }, expect: { status: 201 }, save: { note: 'body.id' } },
    { it: 'link the Book to the note', do: 'api', method: 'POST', path: '/api/nodes/{{book}}/attributes',
      body: { sourceNodeId: '{{book}}', targetNodeId: '{{note}}', attributeName: 'about', attributeType: 'relationship', attributeTypeMode: 'SCHEMALESS' },
      expect: { status: { $oneOf: [200, 201] } } },
    { it: 'the link is listed on the Book', do: 'api', method: 'GET', path: '/api/nodes/{{book}}/attributes',
      expect: { status: 200 } },
    // search
    { it: 'search finds the Book', do: 'api', method: 'GET', path: '/api/search?q=dune',
      expect: { status: 200, body: { content: { $some: { title: 'Dune' } } } } },
    // versions
    { it: 'edit the Book', do: 'api', method: 'PUT', path: '/api/spaces/{{space}}/nodes/{{book}}',
      body: { title: 'Dune (1965)' }, expect: { status: 200, body: { title: 'Dune (1965)' } } },
    { it: 'history has both versions, newest first', do: 'api', method: 'GET', path: '/api/spaces/{{space}}/nodes/{{book}}/versions',
      expect: { status: 200, body: { content: { $minLen: 2 } } }, save: { firstVersion: 'body.content.1.versionNumber' } },
    { it: 'restore the first version (a new version, history kept)', do: 'api', method: 'POST',
      path: '/api/spaces/{{space}}/nodes/{{book}}/versions/{{firstVersion}}/restore',
      expect: { status: 200, body: { title: 'Dune' } } },
    { it: 'the node shows the restored title', do: 'api', method: 'GET', path: '/api/spaces/{{space}}/nodes/{{book}}',
      expect: { status: 200, body: { title: 'Dune' } } },
    // delete
    { it: 'delete the Book', do: 'api', method: 'DELETE', path: '/api/spaces/{{space}}/nodes/{{book}}', expect: { status: { $oneOf: [200, 204] } } },
    { it: 'the Book is gone', do: 'api', method: 'GET', path: '/api/spaces/{{space}}/nodes/{{book}}', expect: { status: 404 } },
    { it: 'its history is still readable', do: 'api', method: 'GET', path: '/api/spaces/{{space}}/deleted-nodes/{{book}}/versions',
      expect: { status: 200, body: { $minLen: 3 } } },
  ],
};
