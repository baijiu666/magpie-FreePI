// 官方 CLI 的模型目录；响应形状与缓存规则见 docs/protocol.md。

import { modelEntry } from "./provider.mjs"
import { tokenOf } from "./auth.mjs"
import { messageOfBody } from "./errors.mjs"

const CATALOG_TTL_MS = 10 * 60_000
const CATALOG_FAILURE_TTL_MS = 30_000

/** display_name 偶尔带用量后缀；rate 胶囊会单独显示用量。 */
function cleanName(value) {
  return String(value ?? "")
    .replace(/\s*·\s*🔥?\s*Free Unlimited: limited time\s*$/iu, "")
    .replace(/\s*·\s*daily limit(?:\s*·\s*~\d+(?:\.\d+)?x usage)?\s*$/iu, "")
    .replace(/\s*·\s*~\d+(?:\.\d+)?x usage\s*$/iu, "")
    .replace(/\s*·\s*unavailable\s*$/iu, "")
    .replace(/\s*🔥+$/u, "")
    .trim()
}

export function catalogName(model) {
  const base = cleanName(model?.display_name || model?.name || model?.id)
  const parts = [base]
  if (model?.section === "defense") parts.push("Defense")
  if (model?.note) parts.push(String(model.note))
  return parts.filter(Boolean).join(" · ")
}

/** 返回 null 表示不列：unavailable 的模型选中必报错。 */
export function entryFromCatalog(model, { defaultId } = {}) {
  const id = String(model?.id ?? "").trim()
  if (!id || model?.unavailable === true) return null

  const free = model?.free === true
  const usage = model?.usage_x === null || model?.usage_x === undefined
    ? ""
    : String(model.usage_x).trim()

  return modelEntry({
    id,
    name: catalogName(model),
    free,
    rate: free || !usage ? undefined : `x${usage}`,
    default: id === defaultId,
  })
}

export function modelsFromCatalog(catalog, { defaultId } = {}) {
  const out = {}
  const list = Array.isArray(catalog?.models) ? catalog.models : []
  // CLI 的默认是 models[0]（第一条非 defense）。
  const firstMain = list.find((m) => m?.section !== "defense" && m?.unavailable !== true)
  const chosenDefault = defaultId ?? (firstMain?.id ? String(firstMain.id) : "")
  for (const model of list) {
    const entry = entryFromCatalog(model, { defaultId: chosenDefault })
    if (entry) out[entry.id] = entry
  }
  return out
}

/** 按账号缓存；失败回上次成功的表，再不行回 null 让调用方用静态兜底。 */
export function createCatalogReader({ client, ttlMs = CATALOG_TTL_MS, failureTtlMs = CATALOG_FAILURE_TTL_MS, now = () => Date.now() } = {}) {
  if (!client) throw new Error("createCatalogReader 需要 client")

  const cache = new Map()
  const inflight = new Map()
  const failures = new Map()
  const MAX_ENTRIES = 64

  function prune() {
    while (cache.size > MAX_ENTRIES) {
      const oldest = [...cache.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (!oldest) break
      cache.delete(oldest[0])
    }
    while (failures.size > MAX_ENTRIES) {
      const oldest = [...failures.entries()].sort((left, right) => left[1].at - right[1].at)[0]
      if (!oldest) break
      failures.delete(oldest[0])
    }
  }

  async function fetchCatalog(token) {
    const running = inflight.get(token)
    if (running) return running
    const task = (async () => {
      const res = await client.clientVersion(token)
      if (res.status !== 200 || !res.data) {
        const message = messageOfBody(res.data)
        throw new Error(`/client-version HTTP ${res.status}${message ? ` · ${message.slice(0, 120)}` : ""}`)
      }
      return res.data
    })().finally(() => inflight.delete(token))
    inflight.set(token, task)
    return task
  }

  async function refresh(token, key, defaultId) {
    try {
      const catalog = await fetchCatalog(token)
      const models = modelsFromCatalog(catalog, { defaultId })
      if (Object.keys(models).length === 0) return cache.get(key)?.models ?? null
      cache.set(key, { at: now(), models })
      failures.delete(key)
      prune()
      return models
    } catch (error) {
      failures.set(key, {
        at: now(),
        message: String(error?.message ?? error ?? "").slice(0, 120),
      })
      prune()
      return cache.get(key)?.models ?? null
    }
  }

  async function read(auth, { defaultId } = {}) {
    prune()
    const token = tokenOf(auth)
    if (!token) return null

    const key = `${token}\0${defaultId ?? ""}`
    const hit = cache.get(key)
    if (hit && now() - hit.at < ttlMs) return hit.models

    const failedAt = failures.get(key)
    if (failedAt && now() - failedAt.at < failureTtlMs) return hit?.models ?? null

    if (hit) {
      // 旧表能用；刷新在后台跑，失败不影响本次返回。
      refresh(token, key, defaultId).catch(() => {})
      return hit.models
    }
    return refresh(token, key, defaultId)
  }

  return { read }
}
