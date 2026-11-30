// 按官方 CLI 的节奏取广告并上报曝光。完整行为见 docs/protocol.md「广告保活」。

import { sessionIdOf, tokenOf } from "./auth.mjs"
import { newTurnId } from "./ids.mjs"

const IMP_TIMEOUT_MS = 3_000
const INLINE_EVERY = 5
const LAUNCH_AD_MAX_AGE_MS = 60 * 60_000
const TURN_DEDUPE_MS = 60_000
const MAX_ACCOUNTS = 64

function codeOf(res) {
  const code = res?.data?.code || res?.data?.error?.code
  return code ? ` (${String(code).slice(0, 40)})` : ""
}

function isGravityImpUrl(raw) {
  if (!raw) return false
  try {
    const url = new URL(raw)
    return url.protocol === "https:" && /(^|\.)trygravity\.(ai|com)$/u.test(url.hostname)
  } catch {
    return false
  }
}

/** Gravity 广告先 GET 一次 imp_url，再上报 impression 并把 imp_fired 设为 true。 */
export async function fireGravityImpression(fetchImpl, ad) {
  if (ad?.source !== "gravity" || !isGravityImpUrl(ad?.imp_url)) return false
  try {
    const response = await fetchImpl(ad.imp_url, {
      method: "GET",
      signal: AbortSignal.timeout(IMP_TIMEOUT_MS),
    })
    return response.ok
  } catch {
    return false
  }
}

function blankSlot() {
  return { ok: false, error: "", at: 0, source: "", running: null }
}

export function createAdKeeper({ client, fetchImpl = globalThis.fetch, now = () => Date.now(), logger } = {}) {
  if (!client) throw new Error("createAdKeeper 需要 client")

  /** token → 账号状态。key 必须按账号，不能按数组下标。 */
  const accounts = new Map()
  function pruneAccounts() {
    if (accounts.size <= MAX_ACCOUNTS) return
    let victimToken = ""
    let oldestSeen = Infinity
    for (const [token, rec] of accounts) {
      if (rec.banner?.running || rec.inline?.running) continue
      if (rec.seenAt < oldestSeen) {
        oldestSeen = rec.seenAt
        victimToken = token
      }
    }
    if (victimToken) accounts.delete(victimToken)
  }

  function register(auth) {
    const token = tokenOf(auth)
    if (!token) return null
    let rec = accounts.get(token)
    if (!rec) {
      rec = {
        token,
        session: sessionIdOf(auth, token),
        turns: 0,
        turnId: "",
        launched: false,
        launchedAt: 0,
        launchUnused: false,
        lastFingerprint: "",
        lastFingerprintAt: 0,
        banner: blankSlot(),
        inline: blankSlot(),
      }
      accounts.set(token, rec)
    }
    rec.seenAt = now()
    pruneAccounts()
    return rec
  }

  function statusOf(state) {
    if (!state) return null
    return {
      ok: state.ok,
      error: state.error,
      at: state.at || 0,
      ageMs: state.at ? Math.max(0, now() - state.at) : null,
      running: Boolean(state.running),
      source: state.source || "",
    }
  }

  async function runSlot(rec, slot, { turnId } = {}) {
    if (!rec) return null
    const state = rec[slot]
    if (state.running) return state.running

    const id = turnId || rec.turnId || newTurnId(now)
    state.running = (async () => {
      let next
      try {
        next = await client.adsNext(rec.token, rec.session, slot, { turnId: id })
      } catch (error) {
        state.ok = false
        state.error = `next ${slot}: ${error?.message ?? error}`.slice(0, 200)
        return statusOf(state)
      }
      if (next.status !== 200 || !next.data?.ad_id) {
        state.ok = false
        state.error = `next ${slot}: HTTP ${next.status}${codeOf(next)}`.slice(0, 200)
        return statusOf(state)
      }

      const ad = next.data
      const impFired = await fireGravityImpression(fetchImpl, ad)
      try {
        const imp = await client.adsImpression(rec.token, rec.session, ad, { impFired })
        if (imp.status !== 200) {
          state.ok = false
          state.error = `impression ${slot}: HTTP ${imp.status}${codeOf(imp)}`.slice(0, 200)
          return statusOf(state)
        }
      } catch (error) {
        state.ok = false
        state.error = `impression ${slot}: ${error?.message ?? error}`.slice(0, 200)
        return statusOf(state)
      }

      state.ok = true
      state.error = ""
      state.at = now()
      state.source = String(ad.source ?? "")
      try {
        logger?.(`free-pi ${slot} 广告已上报${state.source === "gravity" ? "（Gravity）" : ""}`)
      } catch {
        // 日志钩子坏掉不影响保活。
      }
      return statusOf(state)
    })().finally(() => {
      state.running = null
    })

    return state.running
  }

  /** 每个新用户消息调用一次：banner + impression；每 5 轮再取 inline。 */
  async function noteUserTurn(auth, { fingerprint = "" } = {}) {
    const rec = register(auth)
    if (!rec) return ""

    const at = now()
    if (fingerprint && rec.lastFingerprint === fingerprint && at - rec.lastFingerprintAt < TURN_DEDUPE_MS) {
      rec.lastFingerprintAt = at
      return rec.turnId
    }

    if (rec.launchUnused) {
      rec.launchUnused = false
      // launch banner 已成功或在途：第一条用户消息直接复用。
      if ((rec.banner.ok || rec.banner.running) && at - rec.launchedAt < LAUNCH_AD_MAX_AGE_MS) {
        rec.turns += 1
        rec.lastFingerprint = fingerprint
        rec.lastFingerprintAt = at
        return rec.turnId
      }
    }

    rec.turns += 1
    rec.turnId = newTurnId(now)
    rec.lastFingerprint = fingerprint
    rec.lastFingerprintAt = at

    // banner 与模型请求并行；inline 在 banner 结束后才决定（Gravity banner 跳过 inline）。
    const banner = runSlot(rec, "banner", { turnId: rec.turnId })
    banner.catch(() => {})
    if (rec.turns % INLINE_EVERY === 0) {
      banner.then(() => {
        if (rec.banner.source !== "gravity") {
          runSlot(rec, "inline", { turnId: rec.turnId }).catch(() => {})
        }
      }).catch(() => {})
    }
    return rec.turnId
  }

  /** 首次登记（usage/loader）时执行一次 launch banner，对应 CLI 的 session_start。 */
  function kick(auth) {
    const rec = register(auth)
    if (!rec) return null
    if (!rec.launched) {
      rec.launched = true
      rec.launchedAt = now()
      rec.launchUnused = true
      rec.turnId = newTurnId(now)
      runSlot(rec, "banner", { turnId: rec.turnId }).catch(() => {})
    }
    return rec
  }

  async function force(auth) {
    const rec = register(auth)
    if (!rec) return null
    rec.launchUnused = false
    rec.turnId ||= newTurnId(now)
    return runSlot(rec, "banner", { turnId: rec.turnId })
  }

  function turnIdFor(auth) {
    const rec = register(auth)
    if (!rec) return ""
    rec.turnId ||= newTurnId(now)
    return rec.turnId
  }

  function statusFor(auth) {
    const rec = accounts.get(tokenOf(auth))
    return rec ? statusOf(rec.banner) : null
  }

  function sessionFor(auth) {
    return register(auth)?.session || sessionIdOf(auth)
  }

  // accounts 只给测试观察后台广告是否收尾，不是稳定 API。
  return { kick, noteUserTurn, force, turnIdFor, statusFor, sessionFor, accounts }
}
