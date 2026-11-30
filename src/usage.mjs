import { ME_TTL_MS } from "./provider.mjs"
import { ApiError, CODES, detailOf, upstreamFailure } from "./errors.mjs"
import { tokenOf } from "./auth.mjs"

function finite(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : undefined
  if (typeof value === "string" && value.trim()) {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

function fmt(value) {
  return Number.isFinite(value) ? value.toLocaleString("en-US") : "—"
}

export function toIso(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value
    const d = new Date(ms)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  if (typeof value === "string" && value.trim()) {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? undefined : d.toISOString()
  }
  return undefined
}

export function buildUsage({ auth, me } = {}) {
  const windows = []

  const allowance = finite(me?.allowance_credits)
  const remaining = finite(me?.remaining_credits_today)

  let quota
  if (allowance !== undefined && allowance > 0 && remaining !== undefined) {
    const amount = Math.max(0, allowance - remaining)
    quota = {
      name: "今日额度",
      used: (amount / allowance) * 100,
      amount,
      limit: allowance,
      unit: "积分",
      display: `${fmt(remaining)} / ${fmt(allowance)} 积分`,
    }
  } else if (remaining !== undefined) {
    quota = {
      name: "今日额度",
      balance: remaining,
      unit: "积分",
      display: `${fmt(remaining)} 积分（上限未知）`,
    }
  }

  if (quota) {
    const resetsAt = toIso(me?.refill_at)
    if (resetsAt) quota.resetsAt = resetsAt
    windows.push(quota)
  }

  return {
    ...(me?.handle ? { user: String(me.handle) } : auth?.accountId ? { user: String(auth.accountId) } : {}),
    ...(me?.tier ? { plan: String(me.tier) } : {}),
    windows,
  }
}

export function createUsageReader({ client, adKeeper, ttlMs = ME_TTL_MS, now = () => Date.now() } = {}) {
  if (!client) throw new Error("createUsageReader 需要 client")

  const cache = new Map()
  const inflight = new Map()
  const MAX_ENTRIES = 64

  function prune() {
    while (cache.size > MAX_ENTRIES) {
      const oldest = [...cache.entries()].sort((left, right) => left[1].until - right[1].until)[0]
      if (!oldest) break
      cache.delete(oldest[0])
    }
  }

  async function fetchMe(token) {
    const running = inflight.get(token)
    if (running) return running
    const task = (async () => {
      const res = await client.me(token)
      if (res.status === 401 || res.status === 403) {
        throw new ApiError(`登录已失效，请重新登录${detailOf(res)}`, { status: 401, code: CODES.sessionExpired })
      }
      if (res.status !== 200 || !res.data) {
        throw upstreamFailure("读取 free-pi 额度失败", res)
      }
      return res.data
    })().finally(() => inflight.delete(token))
    inflight.set(token, task)
    return task
  }

  async function read(auth) {
    prune()
    const token = tokenOf(auth)
    if (!token) return { error: "未登录", windows: [] }

    if (adKeeper) adKeeper.kick(auth)

    const hit = cache.get(token)
    if (hit && now() < hit.until) {
      return buildUsage({ auth, me: hit.me })
    }

    try {
      const me = await fetchMe(token)
      cache.set(token, { me, until: now() + ttlMs })
      prune()
      return buildUsage({ auth, me })
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) {
        cache.delete(token)
        return { error: "登录已失效，请重新登录", signIn: "expired", windows: [] }
      }
      if (hit?.me) return buildUsage({ auth, me: hit.me })
      return { error: String(error?.message ?? error), windows: [] }
    }
  }

  return { read }
}
