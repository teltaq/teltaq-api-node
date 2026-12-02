/** Console output: colours, and printers for completions, chat streams and runs. */
import { type Json, teltaqOf } from "./teltaq.js"

const COLOR = process.stdout.isTTY && !process.env.NO_COLOR
const paint = (code: string) => (text: string) => (COLOR ? `\u001b[${code}m${text}\u001b[0m` : text)
export const dim = paint("2")
export const bold = paint("1")
export const green = paint("32")
export const cyan = paint("36")
export const yellow = paint("33")
export const red = paint("31")

export const write = (text: string) => process.stdout.write(text)
export const line = (text = "") => process.stdout.write(`${text}\n`)
const json = (value: unknown) => JSON.stringify(value)

export const TERMINAL = ["completed", "failed", "cancelled"]

export function statusText(status: string): string {
  const color = { completed: green, failed: red, cancelled: yellow, skipped: dim }[status] ?? cyan
  return color(status)
}

/** A streamed chat completion: answer tokens inline, Teltaq events (tools, routing, sources) on their own lines. */
export async function printChatStream(stream: AsyncIterable<Json>): Promise<void> {
  let usage: Json | undefined
  for await (const chunk of stream) {
    const info = teltaqOf(chunk)
    if (info.routing) {
      line(dim(`[routing: ${info.routing.outcome} -> ${info.provider_connection_id} (${info.model_name})]`))
    }
    if (info.event === "tool_call") line(yellow(`\n[tool call] ${info.name}(${json(info.arguments ?? {})})`))
    else if (info.event === "tool_result") line(yellow(`[tool result] ${String(info.result).slice(0, 300)}`))
    else if (info.event === "completed") {
      if (info.rag_sources?.length) {
        line(dim(`\n[sources] ${info.rag_sources.map((s: Json) => `[${s.n}] ${s.filename}`).join(", ")}`))
      }
      if (info.decisions) line(dim(`[decisions] ${json(info.decisions)}`))
      if (info.run) line(dim(`\n[run status: ${info.run.status}]`))
    }
    for (const choice of chunk.choices ?? []) {
      const delta = choice.delta ?? {}
      if (delta.reasoning_content) write(dim(delta.reasoning_content))
      if (delta.content) write(delta.content)
      if (choice.finish_reason) line(dim(`\n[finish_reason: ${choice.finish_reason}]`))
    }
    if (chunk.usage) usage = chunk.usage
  }
  if (usage) line(dim(`[usage] ${json(usage)}`))
}

export function printCompletion(resp: Json): void {
  const choice = resp.choices[0]
  line(green(bold("Assistant: ")) + (choice.message.content ?? ""))
  const info = teltaqOf(resp)
  line(dim(`[model ${resp.model} | finish_reason ${choice.finish_reason} | usage ${json(resp.usage)}]`))
  if (info.routing) line(dim(`[routing] ${json(info.routing)}`))
  for (const call of info.tool_calls ?? []) {
    const flag = call.blocked ? red(" BLOCKED") : ""
    line(yellow(`[tool] ${call.name}(${json(call.arguments ?? {})})${flag} -> ${String(call.result).slice(0, 200)}`))
  }
  for (const src of info.rag_sources ?? []) line(dim(`[source ${src.n}] ${src.filename} (score ${src.score})`))
}

/** An agent or workflow run's named events. */
export async function printRunStream(stream: AsyncIterable<Json>): Promise<void> {
  let current: string | undefined
  const announce = (agent: string | undefined) => {
    if (agent && agent !== current) {
      current = agent
      line(cyan(`\n>> ${agent}`))
    }
  }
  for await (const ev of stream) {
    const agent: string | undefined = ev.agent
    switch (ev.type) {
      case "run.created":
        line(dim(`[run ${ev.run.id} created]`))
        break
      case "run.agent.started":
        announce(agent) // may arrive after the agent's first tokens
        break
      case "run.output_text.delta":
        announce(agent)
        write(ev.delta ?? "")
        break
      case "run.reasoning.delta":
        write(dim(ev.delta ?? ""))
        break
      case "run.tool_call":
        line(yellow(`\n[tool call] ${ev.name}(${json(ev.arguments ?? {})})`))
        break
      case "run.tool_result":
        line(yellow(`[tool result]${ev.blocked ? red(" BLOCKED") : ""} ${String(ev.result).slice(0, 300)}`))
        break
      case "run.route":
        line(dim(`\n[route -> ${agent}] ${ev.reason ?? ""}`))
        break
      case "run.handoff":
        line(dim(`\n[handoff ${ev.from} -> ${ev.to}]`))
        break
      case "run.parallel":
        line(dim(`\n[parallel ${agent}]`))
        break
      case "run.agent.completed":
        line(dim(`\n[${agent} done]`))
        break
      case "run.completed":
      case "run.requires_input":
      case "run.incomplete":
      case "run.failed":
        printRun(ev.run, false)
        break
    }
  }
}

export function printRun(run: Json, header = true): void {
  const status: string = run.status
  const color = status === "completed" ? green : ["requires_input", "incomplete"].includes(status) ? yellow : red
  line(`\n${color(bold(`Run ${status}`))}${dim(`  ${run.id} | usage ${json(run.usage)}`)}`)
  if (header && run.output_text) line(green(bold("Output: ")) + run.output_text)
  if (run.requires_input) line(yellow(`The agent asks: ${run.requires_input.question}`))
  if (run.incomplete_details) line(yellow(`Incomplete: ${json(run.incomplete_details)}`))
  if (run.error) line(red(`Error: ${json(run.error)}`))
  for (const step of (run.output ?? []).filter((s: Json) => s.type !== "agent_step")) {
    const rest = Object.fromEntries(Object.entries(step).filter(([k, v]) => k !== "type" && v != null))
    line(dim(`  | ${step.type}: ${json(rest).slice(0, 200)}`))
  }
}

export function printOutput(output: unknown): void {
  const out = output as Json | null
  if (out && typeof out === "object" && out.text && Object.keys(out).length <= 3) {
    line(green(bold("Output: ")) + String(out.text))
    if (out.data != null) line(dim(JSON.stringify(out.data, null, 2)))
  } else if (output != null) {
    line(green(bold("Output:")))
    line(JSON.stringify(output, null, 2))
  }
}

export function printAppRun(run: Json): void {
  line(`\n${bold("App run ")}${statusText(run.status)}${dim(`  ${run.id} | usage ${json(run.usage)}`)}${run.via_api ? dim(" via API") : ""}`)
  for (const step of run.steps ?? []) {
    const attempt = step.attempt > 1 ? ` attempt ${step.attempt}` : ""
    line(`  | ${String(step.id).padEnd(16)} ${statusText(step.status)}${dim(attempt)}${step.error ? red(`  ${step.error}`) : ""}`)
  }
  if (run.status === "completed") printOutput(run.output)
  if (run.error) line(red(`Error: ${run.error.code}: ${run.error.message}`))
}

export function printSuiteRun(run: Json): void {
  line(`\n${bold(`Suite run (${run.mode}) `)}${statusText(run.status)}${dim(`  ${run.id} | usage ${json(run.usage)}`)}${run.via_api ? dim(" via API") : ""}`)
  for (const step of run.steps ?? []) {
    const notes: string[] = []
    if (step.attempt > 1) notes.push(`attempt ${step.attempt}/${step.max_attempts}`)
    if (step.handled) notes.push("failure allowed")
    if (step.status === "skipped" && step.error_code) notes.push(step.error_code)
    const error = step.status === "failed" && step.error ? red(`  ${step.error}`) : ""
    line(`  | ${String(step.member).padEnd(16)} ${statusText(step.status)}  ${dim(notes.join(", "))}${error}`)
  }
  if (run.status === "completed") {
    for (const step of run.steps ?? []) {
      if (step.output != null) {
        line(cyan(`\n## ${step.app_name}`))
        printOutput(step.output)
      }
    }
  }
  if (run.error) line(red(`Error: ${run.error.code}: ${run.error.message}`))
}

/** Background run events (apps and suites). `key` is the step's name field: `id` for apps, `member` for suites. */
export async function printBackgroundStream(stream: AsyncIterable<Json>, key: string, printer: (run: Json) => void): Promise<void> {
  for await (const ev of stream) {
    if (ev.type === "run.created") line(dim(`[run ${ev.run.id} created]`))
    else if (ev.type === "run.updated") line(dim(`[run ${ev.run.status}]`))
    else if (ev.type === "run.step.updated") line(dim(`  [${ev.step[key]}] `) + statusText(ev.step.status))
    else if (["run.completed", "run.failed", "run.cancelled"].includes(ev.type)) printer(ev.run)
  }
}
