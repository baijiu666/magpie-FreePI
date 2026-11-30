// token 的形状、身份与设备码登录；协议事实见 docs/protocol.md。

import { ORIGIN } from "./provider.mjs"
import { ApiError, CODES, detailOf, upstreamFailure } from "./errors.mjs"

/** getAuth 的对象可能是 oauth（access）也可能是 api（key），两种都认。 */
export function tokenOf(auth) {
  return String(auth?.access || auth?.key || "").trim()
}

export function normalizeToken(raw) {
  return String(raw ?? "").trim().replace(/^Bearer\s+/iu, "")
}

/** 不验签，只读 payload。 */
export function jwtPayload(token) {
  const parts = String(token ?? "").trim().split(".")
  if (parts.length < 2) return null
  try {
    const b64 = parts[1].replace(/-/gu, "+").replace(/_/gu, "/")
    const padded = b64 + "=".repeat((4 - (b64.length % 4)) % 4)
    const bin = atob(padded)
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0))
    const data = JSON.parse(new TextDecoder().decode(bytes))
    return data && typeof data === "object" ? data : null
  } catch {
    return null
  }
}

export function uidOf(auth, token = tokenOf(auth)) {
  return String(auth?.uid || jwtPayload(token)?.sub || "")
}

export function expiresAt(token, payload = jwtPayload(token)) {
  const exp = Number(payload?.exp)
  return Number.isFinite(exp) && exp > 0 ? exp * 1000 : 0
}

/** 卡片显示名用 /me 的 handle；user_id 是 UUID，只进 uid。 */
export function handleOf(me) {
  return String(me?.handle ?? "").trim()
}

export function sessionIdOf(auth, token = tokenOf(auth)) {
  const uid = uidOf(auth, token).replace(/-/gu, "").slice(0, 12)
  return `magpie-${uid || "anon"}`
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
      return
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort)
      resolve()
    }, ms)
    const onAbort = () => {
      clearTimeout(timer)
      reject(Object.assign(new Error("登录已取消"), { name: "AbortError" }))
    }
    signal?.addEventListener("abort", onAbort, { once: true })
  })
}

export async function startDeviceFlow({ client }) {
  const res = await client.deviceStart()
  if (res.status !== 200 || !res.data?.session_id) {
    throw new ApiError(
      `free-pi 设备码登录发起失败：HTTP ${res.status}${detailOf(res)}`,
      { status: res.status === 429 ? 429 : 503, code: CODES.upstreamUnavailable },
    )
  }

  const d = res.data
  const sessionId = String(d.session_id)
  const intervalMs = Math.max(3, Number(d.interval) || 5) * 1000
  const expiresInMs = (Number(d.expires_in) || 15 * 60) * 1000

  return {
    sessionId,
    userCode: String(d.user_code ?? ""),
    verificationUri: String(d.verification_uri ?? ""),
    verificationUriComplete: String(d.verification_uri_complete || d.verification_uri || ""),
    intervalMs,
    expiresInMs,

    /** 轮询 /auth/token；pending 不是错误，明确的过期/拒绝立刻失败。 */
    async waitForToken({ signal, sleepImpl = sleep, now = () => Date.now() } = {}) {
      const deadline = now() + expiresInMs
      let wait = intervalMs
      let networkErrors = 0

      while (now() < deadline) {
        await sleepImpl(wait, signal)
        let r
        try {
          r = await client.deviceToken(sessionId, { signal })
        } catch (error) {
          if (error?.name === "AbortError") throw new ApiError("登录已取消", { status: 499, code: CODES.signInRequired })
          networkErrors += 1
          if (networkErrors >= 3) {
            throw new ApiError(`轮询登录状态失败：${error?.message ?? error}`, {
              status: 503,
              code: CODES.upstreamUnavailable,
            })
          }
          continue
        }
        networkErrors = 0

        if (r.status === 200 && r.data?.token) return String(r.data.token)
        if (r.status === 200) {
          throw new ApiError("设备码登录返回成功但没有 token，请重新发起登录", {
            status: 502,
            code: CODES.upstreamError,
          })
        }
        const code = String(r.data?.code ?? "").toLowerCase()
        if (code === "slow_down") {
          wait += 5_000
          continue
        }
        if (code === "authorization_pending" || code === "pending") continue
        if (code === "expired_token" || code === "access_denied" || code === "invalid_grant") {
          throw new ApiError(`GitHub 授权未完成（${code}）`, { status: 401, code: CODES.signInRequired })
        }
        if (r.status === 404) {
          throw new ApiError("设备码会话已失效，请重新发起登录", { status: 401, code: CODES.signInRequired })
        }
        // 其余非 200（含上游偶发 5xx）继续轮询，直到设备码过期。
      }
      throw new ApiError("设备码已过期，请重新发起登录", { status: 401, code: CODES.signInRequired })
    },
  }
}

/**
 * token → magpie 登录态。先打一次 /me 验证并拿 handle。
 * refresh 必须在（宿主靠它判断这是 oauth 账号），值可以是空串。
 */
export async function completeLogin(raw, { client, adKeeper } = {}) {
  const token = normalizeToken(raw)
  if (!token) throw new ApiError("登录凭据为空", { status: 400, code: CODES.invalidRequest })

  let res
  try {
    res = await client.me(token)
  } catch (error) {
    throw new ApiError(`连接 free-pi 失败：${error?.message ?? error}`, {
      status: 503,
      code: CODES.upstreamUnavailable,
    })
  }

  if (res.status === 401 || res.status === 403) {
    throw new ApiError(`free-pi token 无效或已过期，请重新登录${detailOf(res)}`, {
      status: 401,
      code: CODES.sessionExpired,
    })
  }
  if (res.status !== 200 || !res.data) {
    throw upstreamFailure("读取 free-pi 账号信息失败", res)
  }

  const me = res.data
  const payload = jwtPayload(token)
  const handle = handleOf(me)
  const uid = String(me.user_id || payload?.sub || "")
  const auth = { access: token, uid }

  // 登录成功立刻在后台刷一次 launch banner（CLI 的 session_start），不阻塞登录返回。
  if (adKeeper) adKeeper.kick(auth)

  return {
    type: "success",
    access: token,
    // 没有 refresh_token；空串只是让宿主知道这是 oauth 账号。
    refresh: "",
    expires: expiresAt(token, payload),
    ...(handle ? { accountId: handle } : {}),
    ...(uid ? { uid } : {}),
    metadata: {
      site: ORIGIN,
      ...(handle ? { handle } : {}),
      ...(uid ? { userId: uid } : {}),
      ...(me.tier ? { tier: me.tier } : {}),
    },
  }
}
