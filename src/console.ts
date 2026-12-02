/**
 * Teltaq Data Plane API console: try every /v1 capability from a menu.
 *
 * Settings (environment variables, or a .env file next to package.json):
 *   TELTAQ_API_KEY    required, a tq_sk_... key (Settings -> API keys)
 *   TELTAQ_BASE_URL   default https://api.teltaq.com/v1
 *   TELTAQ_MODEL      optional default chat model (provider_connection_id)
 *   TELTAQ_VERBOSE    "1" to start with request/response logging on
 *
 * Run: npm start
 */
import { randomUUID } from "node:crypto"
import { existsSync, readFileSync } from "node:fs"
import { basename } from "node:path"
import { createInterface } from "node:readline/promises"
import OpenAI from "openai"
import {
  TERMINAL, bold, cyan, dim, green, line, printAppRun, printBackgroundStream, printChatStream, printCompletion,
  printRun, printRunStream, printSuiteRun, red, statusText, write, yellow,
} from "./print.js"
import { DEFAULT_BASE_URL, type Json, Teltaq, describeError, teltaqOf, withTeltaq } from "./teltaq.js"

// -- prompts and Ctrl+C --------------------------------------------------------

const rl = createInterface({ input: process.stdin, output: process.stdout })
/** Aborted by Ctrl+C: the running command's requests stop and the menu comes back. */
let current = new AbortController()
rl.on("SIGINT", () => {
  current.abort()
  write("\n")
})

async function ask(prompt: string, fallback?: string): Promise<string> {
  const suffix = fallback ? ` [${fallback}]` : ""
  const value = (await rl.question(`${prompt}${suffix}: `, { signal: current.signal })).trim()
  return value || fallback || ""
}

async function askYes(prompt: string, fallback = false): Promise<boolean> {
  return (await ask(`${prompt} (y/n)`, fallback ? "y" : "n")).toLowerCase().startsWith("y")
}

/** Pick one item by number (or paste an id). */
async function choose(items: Json[], label: string, describe: (item: Json) => string, defaultId?: string): Promise<Json | null> {
  if (!items.length) {
    line(yellow(`No ${label} available in this workspace.`))
    return null
  }
  items.forEach((item, i) => line(`  ${String(i + 1).padStart(2)}. ${describe(item)}${defaultId && item.id === defaultId ? " *" : ""}`))
  const index = items.findIndex((it) => it.id === defaultId)
  const raw = await ask(`Choose a ${label} (number or id)`, index >= 0 ? String(index + 1) : "1")
  const n = Number(raw)
  if (Number.isInteger(n) && n >= 1 && n <= items.length) return items[n - 1]
  return items.find((it) => it.id === raw) ?? { id: raw }
}

// -- setup ---------------------------------------------------------------------

function loadDotenv(path = ".env"): void {
  if (!existsSync(path)) return
  for (const raw of readFileSync(path, "utf8").split(/\r?\n/)) {
    const text = raw.trim()
    if (!text || text.startsWith("#") || !text.includes("=")) continue
    const [key, ...rest] = text.split("=")
    const value = rest.join("=").trim().replace(/^["']|["']$/g, "")
    if (value && process.env[key.trim()] === undefined) process.env[key.trim()] = value
  }
}

loadDotenv()
const apiKey = process.env.TELTAQ_API_KEY
if (!apiKey) {
  console.error("Set TELTAQ_API_KEY to a Teltaq API key (Settings -> API keys).")
  process.exit(1)
}
let verbose = process.env.TELTAQ_VERBOSE === "1"
const api = new Teltaq({ apiKey, baseURL: process.env.TELTAQ_BASE_URL || DEFAULT_BASE_URL, verbose: () => verbose,
  log: (text) => line(dim(text)) })
const defaultModel = process.env.TELTAQ_MODEL || undefined
const signal = () => current.signal

const get = (path: string, query?: Json) => api.get(path, query, signal())
const post = (path: string, body: Json, headers?: Record<string, string>) => api.post(path, body, headers, signal())
const postStream = (path: string, body: Json, headers?: Record<string, string>) => api.postStream(path, body, headers, signal())

async function pickModel(purpose: "chat" | "decision" = "chat", allowAuto = false): Promise<string | null> {
  let models: Json[]
  if (purpose === "chat") models = (await api.client.models.list({ signal: signal() })).data as unknown as Json[]
  else models = (await get("/models", { purpose })).data
  if (!allowAuto) models = models.filter((m) => m.id !== "auto")
  const picked = await choose(models, `${purpose} model`,
    (m) => `${teltaqOf(m).name ?? m.id}  ${dim(String(teltaqOf(m).model_name ?? ""))}  ${dim(m.id)}`, defaultModel)
  return picked?.id ?? null
}

async function pickResource(path: string, label: string): Promise<string | null> {
  const items: Json[] = (await get(path)).data
  const picked = await choose(items, label, (it) => `${it.name}  ${dim(it.mode ?? "")}  ${dim(it.id)}`)
  return picked?.id ?? null
}

async function messagesFromPrompt(): Promise<Json[]> {
  const system = await ask("System prompt (optional)")
  const user = await ask("Message", "Explain what a vector database is in two sentences.")
  return [...(system ? [{ role: "system", content: system }] : []), { role: "user", content: user }]
}

// -- chat, tools, agents, documents, decisions ------------------------------------

async function cmdModels(): Promise<void> {
  for (const m of (await api.client.models.list({ signal: signal() })).data) {
    const info = teltaqOf(m)
    line(`  ${m.id}  ${bold(info.name ?? "")}  ${dim(String(info.provider_type ?? ""))} ${dim(String(info.model_name ?? ""))}`)
  }
  const decision: Json[] = (await get("/models", { purpose: "decision" })).data
  if (decision.length) {
    line(dim("Decision models:"))
    for (const m of decision) line(`  ${m.id}  ${m.teltaq.name}`)
  }
}

async function cmdChat(model?: string): Promise<void> {
  const chosen = model ?? (await pickModel())
  if (!chosen) return
  const messages = (await messagesFromPrompt()) as OpenAI.ChatCompletionMessageParam[]
  if (await askYes("Stream the response?", true)) {
    const stream = await api.client.chat.completions.create(
      { model: chosen, messages, stream: true, stream_options: { include_usage: true } }, { signal: signal() })
    write(green(bold("Assistant: ")))
    await printChatStream(stream as unknown as AsyncIterable<Json>)
  } else {
    printCompletion(await api.client.chat.completions.create({ model: chosen, messages }, { signal: signal() }))
  }
}

async function cmdAuto(): Promise<void> {
  line(dim("model='auto': the workspace's decision model picks the chat connection."))
  await cmdChat("auto")
}

async function cmdCompare(): Promise<void> {
  const models = ((await api.client.models.list({ signal: signal() })).data as unknown as Json[]).filter((m) => m.id !== "auto")
  if (models.length < 2) {
    line(yellow("A comparison needs at least two chat models in this workspace."))
    return
  }
  models.forEach((m, i) => line(`  ${String(i + 1).padStart(2)}. ${teltaqOf(m).name}  ${dim(m.id)}`))
  const raw = await ask("Models to compare (comma-separated numbers)", "1,2")
  const chosen = raw.split(",").map((x) => Number(x.trim())).filter((n) => n >= 1 && n <= models.length).map((n) => models[n - 1].id)
  const names = Object.fromEntries(models.map((m) => [m.id, teltaqOf(m).name ?? m.id]))
  const body = { models: chosen, messages: await messagesFromPrompt() }
  if (!(await askYes("Stream the responses?", true))) {
    const result = await post("/chat/comparisons", body)
    for (const r of result.results) {
      line(cyan(bold(`\n## ${names[r.model] ?? r.model}`)))
      if (r.error) line(red(`  error: ${JSON.stringify(r.error)}`))
      else {
        line(`  ${r.completion.choices[0].message.content}`)
        line(dim(`  usage ${JSON.stringify(r.completion.usage)}`))
      }
    }
    line(dim(`\n[total usage] ${JSON.stringify(result.usage)}`))
    return
  }
  let currentModel: string | undefined
  for await (const frame of await postStream("/chat/comparisons", { ...body, stream: true })) {
    if (frame.object === "chat.comparison.completed") {
      line(dim(`\n[total usage] ${JSON.stringify(frame.usage)}`))
      for (const r of frame.teltaq.results) if (r.error) line(red(`[${names[r.model] ?? r.model}] error: ${r.error.message}`))
      continue
    }
    for (const choice of frame.choices ?? []) {
      const text = choice.delta?.content
      if (!text) continue
      if (frame.model !== currentModel) {
        currentModel = frame.model
        write(cyan(bold(`\n## ${names[frame.model] ?? frame.model}: `)))
      }
      write(text)
    }
  }
}

async function cmdListTools(): Promise<void> {
  for (const t of (await get("/tools")).data as Json[]) {
    const flag = t.side_effects ? yellow(" side effects") : green(" read-only")
    line(`  ${String(t.id).padEnd(50)} ${bold(t.name)}${flag}  ${dim(String(t.description ?? "").slice(0, 60))}`)
  }
}

async function cmdInvokeTool(): Promise<void> {
  const tools: Json[] = (await get("/tools")).data
  const tool = await choose(tools.filter((t) => t.type !== "marketplace"), "tool", (t) => `${t.name}  ${dim(t.id)}`)
  if (!tool) return
  if (tool.parameters) line(dim(`Parameters schema: ${JSON.stringify(tool.parameters)}`))
  const args = JSON.parse(await ask("Arguments (JSON)", String(tool.id).includes("time") ? '{"timezone": "UTC"}' : "{}"))
  const mode = await ask("tool_mode (read_only / all / none)", "read_only")
  const result = await post(`/tools/${tool.id}/invocations`, { arguments: args, tool_mode: mode })
  const color = result.status === "succeeded" ? green : result.status === "blocked" ? yellow : red
  line(`${color(bold(result.status))}  ${JSON.stringify(result.output ?? result.error)}`)
}

async function cmdChatWithTools(): Promise<void> {
  const model = await pickModel()
  if (!model) return
  const tools: Json[] = (await get("/tools")).data
  const builtin = tools.filter((t) => t.type === "builtin").map((t) => t.name)
  const dynamic = tools.filter((t) => t.type === "dynamic").map((t) => String(t.id).split(":").slice(1).join(":"))
  const marketplace = tools.filter((t) => t.type === "marketplace").map((t) => String(t.id).split(":").slice(1).join(":"))
  line(dim(`Offering built-ins ${JSON.stringify(builtin)}, ${dynamic.length} HTTP tool(s), ${marketplace.length} marketplace installation(s).`))
  const mode = await ask("tool_mode (read_only / all / none)", "read_only")
  const user = await ask("Message", "What time is it in Tokyo right now?")
  const params = withTeltaq({ model, messages: [{ role: "user" as const, content: user }] }, {
    tools: { builtin, dynamic_tool_ids: dynamic, marketplace_installation_ids: marketplace },
    tool_mode: mode,
  })
  printCompletion(await api.client.chat.completions.create(params, { signal: signal() }))
}

async function run(kind: "agent" | "workflow"): Promise<void> {
  const id = await pickResource(`/${kind}s`, kind)
  if (!id) return
  const input = await ask("Input", "Summarise the benefits of unit testing in three bullet points.")
  const body = { input, teltaq: { tool_mode: await ask("tool_mode", "read_only") } }
  const path = `/${kind}s/${id}/runs`
  if (await askYes("Stream the run?", true)) await printRunStream(await postStream(path, { ...body, stream: true }))
  else printRun(await post(path, body))
}

async function cmdAgentAlias(): Promise<void> {
  line(dim("Runs an agent or workflow through chat.completions with model='agent:<id>' / 'workflow:<id>'."))
  const kind = await ask("agent or workflow", "agent")
  const id = await pickResource(`/${kind}s`, kind)
  if (!id) return
  const content = await ask("Message", "Hello! What can you do?")
  const stream = await api.client.chat.completions.create(
    { model: `${kind}:${id}`, messages: [{ role: "user", content }], stream: true }, { signal: signal() })
  write(green(bold("Assistant: ")))
  await printChatStream(stream as unknown as AsyncIterable<Json>)
}

async function cmdDocuments(): Promise<void> {
  const docs = await get("/documents")
  for (const d of docs.data) line(`  ${d.id}  ${bold(d.filename)}  ${dim(d.status)}`)
  line(dim(`${docs.total ?? docs.data.length} document(s)`))
}

async function cmdSearch(): Promise<void> {
  const query = await ask("Search query", "refund policy")
  const mode = await ask("search_mode (semantic / lexical / hybrid, blank = workspace default)")
  const result = await post("/documents/search", { query, top_k: 5, ...(mode ? { search_mode: mode } : {}) })
  line(dim(`search_mode: ${result.search_mode}`))
  result.data.forEach((hit: Json, i: number) => {
    line(cyan(`[${i + 1}] ${hit.filename} #${hit.chunk_index} (score ${hit.score})`))
    line(`    ${String(hit.content).slice(0, 300).replace(/\n/g, " ")}`)
  })
}

async function cmdRagChat(): Promise<void> {
  const model = await pickModel()
  if (!model) return
  const content = await ask("Question about your documents", "What is our refund policy?")
  const resp = await api.client.chat.completions.create(
    withTeltaq({ model, messages: [{ role: "user" as const, content }] }, { documents: "on" }), { signal: signal() })
  printCompletion(resp)
  if (!teltaqOf(resp).rag_sources?.length) {
    line(yellow("No sources were used: is Documents (RAG) enabled with ready documents in this workspace?"))
  }
}

async function cmdDecision(): Promise<void> {
  const model = (await askYes("Pick a decision model? (no = the workspace default)", false)) ? await pickModel("decision") : null
  const kind = await ask("Question type (choice / yes_no / score)", "choice")
  const ticket = await ask("Text to decide about", "I was charged twice for my subscription this month.")
  const questions =
    kind === "yes_no"
      ? { urgent: { type: "yes_no", instructions: "Does this need a reply within the hour?" } }
      : kind === "score"
        ? { sentiment: { type: "score", instructions: "How negative is the customer?", criteria: ["frustration", "urgency"], min: 0, max: 1 } }
        : { category: { type: "choice", instructions: "Classify the support ticket.",
            criteria: { billing: "Payments, invoices, refunds", bug: "Something is broken", how_to: "A usage question" } } }
  const result = await post("/decisions", { state: { ticket }, questions, ...(model ? { model } : {}) })
  for (const [key, answer] of Object.entries<Json>(result.answers)) {
    line(green(bold(`${key}: `)) + `${answer.value}  ` + dim(`confidence ${answer.confidence}`))
    if (answer.probabilities) line(dim(`   probabilities ${JSON.stringify(answer.probabilities)}`))
  }
  line(dim(`[model ${result.model} | ${result.latency_ms} ms | usage ${JSON.stringify(result.usage)}]`))
}

// -- apps and suites (background runs) ------------------------------------------

/** Ask for each field of an input_schema (blank skips an optional one). */
async function askInputs(fields: Json[]): Promise<Json> {
  const values: Json = {}
  for (const f of fields) {
    const label = f.label || f.name
    const hint = f.required ? " (required)" : ""
    if (f.type === "select") line(dim(`  ${label}: one of ${(f.options ?? []).join(", ")}`))
    if (f.type === "file") {
      const path = await ask(`${label} - path to a text file${hint}`)
      if (path) values[f.name] = { name: basename(path), content: readFileSync(path, "utf8") }
      continue
    }
    const raw = await ask(`${label}${hint}`, f.default != null ? String(f.default) : undefined)
    if (!raw) continue
    values[f.name] = f.type === "number" && !Number.isNaN(Number(raw)) ? Number(raw) : raw
  }
  return values
}

function describeFields(fields: Json[], indent = "    "): void {
  for (const f of fields) {
    const flags = [f.required ? "required" : "", f.options ? `one of ${f.options.join("/")}` : "",
      f.default != null ? `default ${JSON.stringify(f.default)}` : ""].filter(Boolean)
    line(`${indent}${bold(f.name)} ${dim(f.type || "text")}  ${dim(flags.join(", "))}`)
  }
}

const isAbort = (err: unknown) => err instanceof OpenAI.APIUserAbortError || (err as Error)?.name === "AbortError"

/** Long-poll a run until it finishes, printing step changes. Ctrl+C offers to cancel it (else it keeps running). */
async function followRun(path: string, start: Json, key: string, printer: (run: Json) => void): Promise<void> {
  const marks = (r: Json) => new Map<string, string>((r.steps ?? []).map((s: Json) => [s[key], `${s.status}/${s.attempt}`]))
  let runNow = start
  let seen = marks(runNow)
  try {
    while (!TERMINAL.includes(runNow.status)) {
      runNow = await get(`${path}/${runNow.id}`, { wait: 20 })
      for (const step of runNow.steps ?? []) {
        if (seen.get(step[key]) !== `${step.status}/${step.attempt}`) line(dim(`  [${step[key]}] `) + statusText(step.status))
      }
      seen = marks(runNow)
    }
  } catch (err) {
    if (!isAbort(err)) throw err
    current = new AbortController()
    if (await askYes("Cancel the run?", false)) runNow = await post(`${path}/${runNow.id}/cancel`, {})
    else {
      line(dim(`The run keeps going: ${path}/${runNow.id}`))
      return
    }
  }
  printer(runNow)
}

async function startBackgroundRun(path: string, inputs: Json, key: string, printer: (run: Json) => void): Promise<void> {
  const mode = await ask("Follow the run: wait / poll / stream", "wait")
  const headers = { "Idempotency-Key": randomUUID() } // a retried request returns the same run
  if (mode === "stream") {
    await printBackgroundStream(await postStream(path, { input: inputs, stream: true }, headers), key, printer)
    return
  }
  const started = await post(path, { input: inputs, ...(mode === "wait" ? { wait: 60 } : {}) }, headers)
  line(dim(`[run ${started.id} ${started.status}]`))
  await followRun(path, started, key, printer)
}

async function pickApp(): Promise<Json | null> {
  return choose((await get("/apps")).data, "form app", (a) => `${a.name}  ${dim(`${a.mode}, tools ${a.tool_mode}`)}  ${dim(a.id)}`)
}

async function pickSuite(): Promise<Json | null> {
  return choose((await get("/suites")).data, "suite",
    (s) => `${s.name}  ${dim(s.mode)}  ${s.runnable ?? true ? green("runnable") : red("needs attention")}  ${dim(s.id)}`)
}

async function cmdListApps(): Promise<void> {
  const apps: Json[] = (await get("/apps")).data
  if (!apps.length) {
    line(yellow("No published form apps in this workspace."))
    return
  }
  for (const a of apps) {
    line(`  ${bold(a.name)}  v${a.version}  ${dim(a.mode)}  tools ${a.tool_mode}  ${dim(a.id)}`)
    if (a.description) line(dim(`    ${a.description}`))
    line(dim(`    steps: ${a.steps.map((s: Json) => s.id).join(" -> ")} | output: ${a.output_schema?.type}`))
    describeFields(a.input_schema)
  }
  const limits = apps[0].limits
  line(dim(`Limits: ${limits.max_active_runs} active runs, run timeout ${limits.run_timeout_s} s, wait up to ${limits.max_wait_s} s`))
}

async function cmdRunApp(): Promise<void> {
  const picked = await pickApp()
  if (!picked) return
  const detail = await get(`/apps/${picked.id}`)
  await startBackgroundRun(`/apps/${detail.id}/runs`, await askInputs(detail.input_schema), "id", printAppRun)
}

async function manageRuns(path: string, key: string, printer: (run: Json) => void): Promise<void> {
  const via = await ask("Show runs from: all / api", "all")
  const runs = await get(path, { limit: 10, via })
  line(dim(`${runs.total} run(s)${runs.has_more ? ", showing the newest 10" : ""}`))
  const picked = await choose(runs.data, "run", (r) => `${statusText(r.status)}  ${dim(r.id)}${r.via_api ? dim("  via API") : ""}`)
  if (!picked) return
  const action = await ask("show / follow / cancel", "show")
  if (action === "cancel") printer(await post(`${path}/${picked.id}/cancel`, {}))
  else if (action === "follow") await followRun(path, await get(`${path}/${picked.id}`), key, printer)
  else printer(await get(`${path}/${picked.id}`))
}

async function cmdListSuites(): Promise<void> {
  const suites: Json[] = (await get("/suites")).data
  if (!suites.length) {
    line(yellow("No published suites with a flow in this workspace."))
    return
  }
  for (const s of suites) {
    line(`  ${bold(s.name)}  v${s.version}  ${dim(s.mode)}  ${s.runnable ? green("runnable") : red("needs attention")}  ${dim(s.id)}`)
    for (const m of s.members) {
      const drift = m.drift ? yellow(`  republished: v${m.app_version} -> v${m.current_version}`) : ""
      line(dim(`    ${String(m.key).padEnd(14)} ${m.app_name}  v${m.app_version}`) + drift)
    }
    for (const problem of s.needs_attention) line(red(`    ! ${problem}`))
    for (const group of s.input_schema) {
      line(dim(`    ${group.title}:`))
      describeFields(group.fields, "      ")
    }
  }
}

async function cmdRunSuite(): Promise<void> {
  const picked = await pickSuite()
  if (!picked) return
  const detail = await get(`/suites/${picked.id}`)
  for (const problem of detail.needs_attention) line(red(`! ${problem}`))
  const inputs: Json = {}
  for (const group of detail.input_schema) {
    line(cyan(group.title))
    Object.assign(inputs, await askInputs(group.fields))
  }
  await startBackgroundRun(`/suites/${detail.id}/runs`, inputs, "member", printSuiteRun)
}

// -- menu ------------------------------------------------------------------------

const MENU: [string, string, () => Promise<void>][] = [
  ["1", "List models", cmdModels],
  ["2", "Chat - single model (stream or not)", () => cmdChat()],
  ["3", "Chat - Auto routing (model='auto')", cmdAuto],
  ["4", "Compare models (multi-model)", cmdCompare],
  ["5", "List tools", cmdListTools],
  ["6", "Invoke a tool directly", cmdInvokeTool],
  ["7", "Chat with Teltaq tools", cmdChatWithTools],
  ["8", "Run an agent", () => run("agent")],
  ["9", "Run a workflow", () => run("workflow")],
  ["10", "Agent / workflow through chat.completions", cmdAgentAlias],
  ["11", "List documents", cmdDocuments],
  ["12", "Search documents (retrieval only)", cmdSearch],
  ["13", "Chat with documents (RAG)", cmdRagChat],
  ["14", "Ask a decision model", cmdDecision],
  ["15", "List apps (inputs, steps, tool mode)", cmdListApps],
  ["16", "Run an app (wait / poll / stream)", cmdRunApp],
  ["17", "App runs: list / show / follow / cancel", async () => { const a = await pickApp(); if (a) await manageRuns(`/apps/${a.id}/runs`, "id", printAppRun) }],
  ["18", "List suites (members, pinned versions, inputs)", cmdListSuites],
  ["19", "Run a suite (wait / poll / stream)", cmdRunSuite],
  ["20", "Suite runs: list / show / follow / cancel", async () => { const s = await pickSuite(); if (s) await manageRuns(`/suites/${s.id}/runs`, "member", printSuiteRun) }],
  ["v", "Toggle request/response logging", async () => { verbose = !verbose; line(`Request/response logging ${verbose ? "on" : "off"}.`) }],
]

async function main(): Promise<void> {
  line(bold("Teltaq Data Plane API console") + dim(`  ${api.baseURL}`))
  const commands = new Map(MENU.map(([key, label, fn]) => [key, { label, fn }]))
  for (;;) {
    line()
    for (const [key, label] of MENU) line(`  ${key.padStart(2)}  ${label}`)
    line("   q  Quit")
    current = new AbortController()
    let choice: string
    try {
      choice = (await rl.question(bold("> "), { signal: current.signal })).trim().toLowerCase()
    } catch {
      break // Ctrl+C or Ctrl+D at the menu
    }
    if (["q", "quit", "exit"].includes(choice)) break
    const command = commands.get(choice)
    if (!command) continue
    line(cyan(bold(`\n${command.label}`)))
    try {
      await command.fn()
    } catch (err) {
      if (isAbort(err)) line(yellow("(interrupted)"))
      else for (const text of describeError(err)) line(red(text))
    }
  }
  rl.close()
}

await main()
