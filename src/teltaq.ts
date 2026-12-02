/**
 * A thin wrapper over the official OpenAI Node SDK for the Teltaq Data Plane API (/v1).
 *
 * - OpenAI-compatible endpoints use the SDK's typed calls (`client.models.list()`,
 *   `client.chat.completions.create(...)`). Teltaq options go in an extra `teltaq` body
 *   property and Teltaq output comes back in an extra `teltaq` field (see `withTeltaq` / `teltaqOf`).
 * - Teltaq-native endpoints use the SDK's generic `client.get` / `client.post`, so authentication,
 *   retries, the `{"error": {...}}` envelope (thrown as `OpenAI.APIError`) and SSE parsing are the SDK's own.
 */
import OpenAI from "openai"
import type { Stream } from "openai/streaming"

export type Json = Record<string, any>

export interface TeltaqOptions {
  apiKey: string
  baseURL?: string
  /** Print each request and response (the key masked). */
  verbose?: () => boolean
  /** Replace fetch, e.g. with a fake in tests. */
  fetch?: typeof fetch
  log?: (line: string) => void
}

export const DEFAULT_BASE_URL = "https://api.teltaq.com/v1"

export class Teltaq {
  readonly client: OpenAI
  readonly baseURL: string

  constructor(options: TeltaqOptions) {
    this.baseURL = (options.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, "")
    const log = options.log ?? ((line: string) => console.log(line))
    const inner = options.fetch ?? fetch
    const verbose = options.verbose ?? (() => false)
    // A fetch wrapper shows what goes over the wire when logging is on.
    const logged: typeof fetch = async (input, init) => {
      if (verbose()) {
        const auth = new Headers(init?.headers).get("authorization") ?? ""
        log(`> ${init?.method ?? "GET"} ${String(input)}`)
        if (auth) log(`  Authorization: ${auth.slice(0, 20)}...`)
        if (typeof init?.body === "string") log(`  ${init.body.slice(0, 2000)}`)
      }
      const response = await inner(input, init)
      if (verbose()) {
        const extra = ["x-request-id", "x-ratelimit-remaining-requests"]
          .filter((h) => response.headers.has(h))
          .map((h) => `${h}=${response.headers.get(h)}`)
        log(`< ${response.status} ${response.headers.get("content-type") ?? ""} ${extra.join(" ")}`)
      }
      return response
    }
    this.client = new OpenAI({
      apiKey: options.apiKey,
      baseURL: this.baseURL,
      fetch: logged,
      maxRetries: 1,
      timeout: 300_000,
    })
  }

  get<T = Json>(path: string, query?: Json, signal?: AbortSignal): Promise<T> {
    return this.client.get<T>(path, { query, signal })
  }

  post<T = Json>(path: string, body: Json, headers?: Record<string, string>, signal?: AbortSignal): Promise<T> {
    return this.client.post<T>(path, { body, headers, signal })
  }

  /** Server-sent events from a Teltaq-native endpoint. Each item is the event's JSON (named events carry `type`). */
  postStream(path: string, body: Json, headers?: Record<string, string>, signal?: AbortSignal): Promise<Stream<Json>> {
    return this.client.post<Stream<Json>>(path, { body, headers, signal, stream: true })
  }
}

/** The `teltaq` extension field on any API response or stream chunk. */
export function teltaqOf(obj: unknown): Json {
  return ((obj as Json | null)?.teltaq as Json) ?? {}
}

/** Add Teltaq options to an OpenAI request's params (the SDK sends extra properties as they are). */
export function withTeltaq<P extends object>(params: P, teltaq: Json): P {
  return { ...params, teltaq } as P
}

/** The parts of an API error worth showing, from the `{"error": {...}}` envelope. */
export function describeError(err: unknown): string[] {
  if (err instanceof OpenAI.APIConnectionError) {
    return ["Could not reach the API.", `  ${err.message}`, "  Check TELTAQ_BASE_URL."]
  }
  if (err instanceof OpenAI.APIError) {
    const body = (err.error as Json | undefined) ?? {}
    const envelope = (body.error as Json | undefined) ?? body
    const lines = [`HTTP ${err.status ?? "?"}  ${envelope.type ?? ""} / ${envelope.code ?? ""}`, `  ${envelope.message ?? err.message}`]
    const extras = Object.fromEntries(
      Object.entries(envelope).filter(([k, v]) => !["message", "type", "code"].includes(k) && v != null),
    )
    if (Object.keys(extras).length) lines.push(`  ${JSON.stringify(extras)}`)
    const requestId = err.headers?.get?.("x-request-id")
    if (requestId) lines.push(`  x-request-id: ${requestId}`)
    return lines
  }
  if (err instanceof SyntaxError) return [`Invalid JSON: ${err.message}`]
  throw err
}
