/** Offline tests: the client and printers against a fake Teltaq API (no key, no network). */
import { afterEach, describe, expect, it, vi } from "vitest"
import { printAppRun, printRunStream } from "../src/print.js"
import { Teltaq, describeError, teltaqOf, withTeltaq } from "../src/teltaq.js"

const BASE = "https://api.example.test/v1"

type Handler = (url: URL, init: RequestInit) => Response

function fake(handler: Handler, seen: { url: URL; init: RequestInit }[] = []): Teltaq {
  const fetch = async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input))
    seen.push({ url, init })
    return handler(url, init)
  }
  return new Teltaq({ apiKey: "tq_sk_test", baseURL: BASE, fetch: fetch as typeof globalThis.fetch })
}

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } })

const sse = (...frames: [string | null, unknown][]) =>
  new Response(
    frames.map(([event, data]) => `${event ? `event: ${event}\n` : ""}data: ${JSON.stringify(data)}\n\n`).join("") + "data: [DONE]\n\n",
    { headers: { "content-type": "text/event-stream" } },
  )

function captured(): () => string {
  let out = ""
  vi.spyOn(process.stdout, "write").mockImplementation((chunk: string | Uint8Array) => {
    out += String(chunk)
    return true
  })
  return () => out
}

afterEach(() => vi.restoreAllMocks())

describe("Teltaq client", () => {
  it("lists models with the teltaq extension and sends the key", async () => {
    const seen: { url: URL; init: RequestInit }[] = []
    const api = fake(() => json({ object: "list", data: [{ id: "conn_1", object: "model", created: 0, owned_by: "teltaq",
      teltaq: { name: "Support model" } }] }), seen)
    const models = await api.client.models.list()
    expect(teltaqOf(models.data[0]).name).toBe("Support model")
    expect(seen[0].url.pathname).toBe("/v1/models")
    expect(new Headers(seen[0].init.headers).get("authorization")).toBe("Bearer tq_sk_test")
  })

  it("sends Teltaq options in the body and reads sources back", async () => {
    const seen: { url: URL; init: RequestInit }[] = []
    const api = fake(() => json({ id: "c1", object: "chat.completion", created: 0, model: "conn_1",
      choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: "Five days." } }],
      teltaq: { rag_sources: [{ n: 1, filename: "refunds.pdf" }] } }), seen)
    const resp = await api.client.chat.completions.create(
      withTeltaq({ model: "conn_1", messages: [{ role: "user" as const, content: "Refunds?" }] }, { documents: "on" }))
    expect(JSON.parse(String(seen[0].init.body)).teltaq).toEqual({ documents: "on" })
    expect(teltaqOf(resp).rag_sources[0].filename).toBe("refunds.pdf")
  })

  it("passes query parameters on generic GETs", async () => {
    const seen: { url: URL; init: RequestInit }[] = []
    const api = fake(() => json({ id: "run_1", status: "running" }), seen)
    await api.get("/apps/app_1/runs/run_1", { wait: 20 })
    expect(seen[0].url.pathname).toBe("/v1/apps/app_1/runs/run_1")
    expect(seen[0].url.searchParams.get("wait")).toBe("20")
  })

  it("streams a run's named events and prints them", async () => {
    const out = captured()
    const run = { id: "run_1", status: "completed", usage: { total_tokens: 42 }, output: [] }
    const api = fake(() => sse(
      ["run.created", { type: "run.created", run }],
      ["run.agent.started", { type: "run.agent.started", agent: "Triage" }],
      ["run.output_text.delta", { type: "run.output_text.delta", agent: "Triage", delta: "Looking" }],
      ["run.tool_call", { type: "run.tool_call", name: "lookup_order", arguments: { id: "NW-1" } }],
      ["run.completed", { type: "run.completed", run }],
    ))
    await printRunStream(await api.postStream("/agents/agent_1/runs", { input: "Where is NW-1?", stream: true }))
    const text = out()
    expect(text).toContain(">> Triage")
    expect(text).toContain("Looking")
    expect(text).toContain("[tool call] lookup_order")
    expect(text).toContain("Run completed")
  })

  it("explains an error envelope with its request id", async () => {
    const api = fake(() => json({ error: { type: "permission_error", code: "feature_locked",
      message: "Upgrade to use the API.", required_plan: "pro" } }, 403, { "x-request-id": "req_123" }))
    const err = await api.get("/apps").catch((e: unknown) => e)
    const lines = describeError(err).join("\n")
    expect(lines).toContain("HTTP 403")
    expect(lines).toContain("feature_locked")
    expect(lines).toContain("required_plan")
    expect(lines).toContain("req_123")
  })
})

describe("printers", () => {
  it("prints an app run's steps and output", () => {
    const out = captured()
    printAppRun({ id: "r1", status: "completed", usage: {}, steps: [{ id: "draft", status: "completed", attempt: 1 }],
      output: { text: "Done." } })
    expect(out()).toContain("draft")
    expect(out()).toContain("Output: Done.")
  })
})
