# Teltaq API console for Node

[![CI](https://github.com/teltaq/teltaq-api-node/actions/workflows/ci.yml/badge.svg)](https://github.com/teltaq/teltaq-api-node/actions/workflows/ci.yml)

A menu-driven console, in TypeScript, for trying every capability of the
[Teltaq](https://teltaq.com) Data Plane API (`/v1`): chat, model comparisons, Auto routing,
tools, agents and workflows, documents (RAG), decision models, and background runs of form
apps and suites. It uses the **official OpenAI Node SDK** (`openai`) as its only client.

It's the Node twin of [teltaq-api-python](https://github.com/teltaq/teltaq-api-python): the same
menu, the same settings, the same output.

- **OpenAI-compatible endpoints** (`/v1/models`, `/v1/chat/completions`) use the SDK's typed calls.
  Teltaq options go in an extra `teltaq` property of the request, and Teltaq output comes back in
  an extra `teltaq` field (`withTeltaq` / `teltaqOf` in [`src/teltaq.ts`](src/teltaq.ts)).
- **Teltaq-native endpoints** (comparisons, tools, agent and workflow runs, documents, decisions,
  app and suite runs) use the SDK's generic `client.get` / `client.post`, including
  `stream: true` for server-sent events. Authentication, retries and errors (`OpenAI.APIError`)
  are the SDK's own.

## What you need

- Node 22 or later.
- A Teltaq account on the **Pro** or **Team** plan (API access).
- An API key. In Teltaq, open **Settings → API keys** (personal workspace) or
  **Team settings → API keys** (team workspace), create a key and copy the secret (`tq_sk_...`);
  it is shown only once. Options 15–17 need the `apps` scope and 18–20 the `suites` scope.

## Run it

```bash
git clone https://github.com/teltaq/teltaq-api-node
cd teltaq-api-node
npm install
cp .env.example .env              # then put your key in .env
npm start
```

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `TELTAQ_API_KEY` | yes | | Your `tq_sk_...` key |
| `TELTAQ_BASE_URL` | no | `https://api.teltaq.com/v1` | API base URL |
| `TELTAQ_MODEL` | no | | A chat `provider_connection_id` to pre-select in pickers |
| `TELTAQ_VERBOSE` | no | `0` | `1` starts with request/response logging on |

Settings come from `.env` (read automatically, and git-ignored) or from your shell.

## The menu

| # | Command | Endpoint |
|---|---|---|
| 1 | List models | `GET /v1/models`, `GET /v1/models?purpose=decision` |
| 2 | Chat with a single model, streamed or not | `POST /v1/chat/completions` |
| 3 | Chat with Auto routing (`model: "auto"`) | `POST /v1/chat/completions` |
| 4 | Compare models, streamed or not | `POST /v1/chat/comparisons` |
| 5 | List tools | `GET /v1/tools` |
| 6 | Invoke a tool directly | `POST /v1/tools/{tool_id}/invocations` |
| 7 | Chat with Teltaq tools (run server-side) | `POST /v1/chat/completions` + `teltaq.tools` |
| 8 | Run an agent, streamed or not | `POST /v1/agents/{id}/runs` |
| 9 | Run a workflow, streamed or not | `POST /v1/workflows/{id}/runs` |
| 10 | Run an agent or workflow as a chat model (`model: "agent:<id>"`) | `POST /v1/chat/completions` |
| 11 | List documents | `GET /v1/documents` |
| 12 | Search documents (retrieval only) | `POST /v1/documents/search` |
| 13 | Chat with documents (RAG) | `POST /v1/chat/completions` + `teltaq.documents` |
| 14 | Ask a decision model (choice / yes_no / score) | `POST /v1/decisions` |
| 15 | List form apps | `GET /v1/apps` |
| 16 | Run a form app, then wait, poll or stream it | `POST /v1/apps/{id}/runs` |
| 17 | An app's runs: list, show, follow or cancel one | `GET /v1/apps/{id}/runs[/{run_id}]`, `POST .../cancel` |
| 18 | List suites | `GET /v1/suites` |
| 19 | Run a suite, then wait, poll or stream it | `POST /v1/suites/{id}/runs` |
| 20 | A suite's runs: list, show, follow or cancel one | `GET /v1/suites/{id}/runs[/{run_id}]`, `POST .../cancel` |
| v | Toggle request/response logging | |

Each command asks for what it needs and offers a default; press Enter to accept it. **Ctrl+C**
stops the current command and returns to the menu. While following an app or suite run, it
offers to cancel the run. App and suite runs carry a fresh `Idempotency-Key`, so a retried
request returns the same run instead of starting another.

## The SDK calls, at a glance

```ts
import OpenAI from "openai"

const client = new OpenAI({ baseURL: "https://api.teltaq.com/v1", apiKey: process.env.TELTAQ_API_KEY })

// OpenAI-compatible: model = a provider_connection_id, "auto", or "agent:<id>"
const resp = await client.chat.completions.create({
  model: "<connection id>",
  messages: [{ role: "user", content: "What is our refund policy?" }],
  // @ts-expect-error: a Teltaq option the SDK sends as it is
  teltaq: { documents: "on" },
})
console.log(resp.choices[0].message.content, (resp as any).teltaq.rag_sources)

// Teltaq-native: the SDK's generic requests
const comparison = await client.post("/chat/comparisons", {
  body: { models: ["<id A>", "<id B>"], messages: [{ role: "user", content: "Hi" }] },
})

// Named SSE events from an agent run
const events = await client.post<AsyncIterable<any>>("/agents/<agent id>/runs", {
  body: { input: "Summarise this week's tickets", stream: true },
  stream: true,
})
for await (const event of events) console.log(event.type, event.delta ?? "")

// App runs run in the background: start one, then long-poll until it finishes
let run: any = await client.post("/apps/<app id>/runs", {
  body: { input: { topic: "owls" }, wait: 60 },
  headers: { "Idempotency-Key": "order-42" },
})
while (!["completed", "failed", "cancelled"].includes(run.status)) {
  run = await client.get(`/apps/<app id>/runs/${run.id}`, { query: { wait: 30 } })
}
console.log(run.output)
```

## Troubleshooting

| Symptom | Cause |
|---|---|
| `Could not reach the API` | Nothing is listening at `TELTAQ_BASE_URL`, or a proxy blocks it |
| `401 invalid_api_key` | Wrong key, or a key from a different Teltaq environment |
| `403 feature_locked` | Your plan doesn't include API access (Pro / Team) or the capability |
| `403 insufficient_scope` | The key lacks the endpoint's scope; create a key with it |
| `404 ..._not_found` | The id doesn't exist **in the key's workspace** |
| `409 decision_not_configured` | No decision model in the workspace |
| `429 too_many_active_runs` | The maximum number of app and suite runs are already going |

Every error prints the API's type, code, message and `x-request-id`; quote the id when you report a problem.

## Tests

```bash
npm test             # offline: a fake API, no key needed
npm run typecheck
npm run smoke        # read-only check against a real workspace (needs TELTAQ_API_KEY)
```

## Learn more

- [API documentation](https://teltaq.com/docs/api) and the OpenAPI document at
  `https://api.teltaq.com/v1/openapi.json`
- The Python version: [teltaq-api-python](https://github.com/teltaq/teltaq-api-python)
- More samples: [github.com/teltaq](https://github.com/teltaq)

## Licence

MIT. See [LICENSE](LICENSE).
