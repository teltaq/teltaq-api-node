/**
 * Live smoke check against a real Teltaq workspace (read-only, no messages spent).
 *   TELTAQ_API_KEY=tq_sk_... npm run smoke
 */
import { Teltaq } from "../src/teltaq.js"

const apiKey = process.env.TELTAQ_API_KEY
if (!apiKey) {
  console.error("Set TELTAQ_API_KEY.")
  process.exit(2)
}
const api = new Teltaq({ apiKey, baseURL: process.env.TELTAQ_BASE_URL })
console.log(`models: ${(await api.client.models.list()).data.length}`)
for (const path of ["/tools", "/agents", "/workflows", "/apps", "/suites"]) {
  console.log(`${path.slice(1)}: ${(await api.get(path)).data.length}`)
}
