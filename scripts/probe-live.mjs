#!/usr/bin/env node

import fs from "node:fs"
import { normalizeToken } from "../src/auth.mjs"
import { createClient } from "../src/client.mjs"
import { createAdKeeper } from "../src/ads.mjs"
import { CLIENT_VERSION } from "../src/provider.mjs"

function argOf(name) {
  const index = process.argv.indexOf(name)
  return index >= 0 ? process.argv[index + 1] : ""
}

let token = normalizeToken(process.env.FREEPI_TOKEN || argOf("--token"))
const accountsPath = argOf("--accounts")
if (!token && accountsPath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(accountsPath, "utf8"))
    if (Array.isArray(parsed)) {
      token = normalizeToken(parsed?.[0]?.token)
      if (token) console.log(`从 ${accountsPath} 读到 ${parsed.length} 个账号，使用第 1 个`)
    } else {
      const entry = parsed?.freepi ?? Object.entries(parsed ?? {}).find(([key]) => key.startsWith("freepi"))?.[1]
      token = normalizeToken(entry?.access || entry?.key)
      if (token) console.log(`从 ${accountsPath} 读到 Magpie 登录态`)
    }
  } catch (error) {
    console.error(`读 ${accountsPath} 失败：${error.message}`)
    process.exit(2)
  }
}
if (!token) {
  console.error("缺 token：设 FREEPI_TOKEN，或传 --token / --accounts <accounts.json | plugin-auth.json>")
  process.exit(2)
}
console.log(`token: ${token.slice(0, 12)}…（${token.length} 字符）`)

const client = createClient()

const meResponse = await client.me(token)
if (meResponse.status !== 200) {
  console.error(`/me 失败：HTTP ${meResponse.status} ${meResponse.text.slice(0, 200)}`)
  process.exit(1)
}
const profile = meResponse.data ?? {}
console.log(`/me 200  handle=${profile.handle ?? "?"} tier=${profile.tier ?? "?"} `
  + `credits=${profile.remaining_credits_today ?? "?"}/${profile.allowance_credits ?? "?"}`)

const keeper = createAdKeeper({ client })
const auth = { access: token, uid: profile.user_id }
const adResult = await keeper.force(auth)
console.log(`ads ${adResult?.ok ? "ok" : "FAILED"}${adResult?.error ? `：${ads.error}` : ""}`)

const chatResponse = await client.chat({
  token,
  stream: false,
  headers: {
    "x-session-id": keeper.sessionFor(auth),
    "x-client-version": CLIENT_VERSION,
    "x-ad-context": "none",
    "x-turn-id": keeper.turnIdFor(auth),
  },
  bodyText: JSON.stringify({
    model: "deepseek-v4.1-flash",
    messages: [{ role: "user", content: "Reply with the single word OK." }],
    max_tokens: 64,
    stream: false,
  }),
})
const text = await chatResponse.text()
let content = ""
let model = ""
try {
  const payload = JSON.parse(text)
  content = payload?.choices?.[0]?.message?.content ?? ""
  model = payload?.model ?? ""
} catch {
}
console.log(`chat ${chatResponse.status} model=${model || "?"} content=${JSON.stringify(content)}`)
if (chatResponse.status !== 200) console.log(text.slice(0, 400))

if (chatResponse.status !== 200 || !adResult?.ok) process.exit(1)
console.log("✓ 真机自检通过")
