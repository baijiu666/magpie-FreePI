import { CLIENT_VERSION, PROVIDER, modelsForProvider, stripModelPrefix } from "./provider.mjs"
import { CODES, asApiError, codeOfBody, errorResponse, messageOfBody } from "./errors.mjs"
import { sessionIdOf, tokenOf } from "./auth.mjs"
import { newTurnId } from "./ids.mjs"

const MODELS_PATH = /\/models\/?$/u
const CHAT_PATH = /\/chat\/completions\/?$/u
const MAX_RETRY_WAIT_MS = 2_000
const NETWORK_RETRIES = 1

const ACCOUNT_RETRY_CODES = new Set([
  "model_requires_credits",
  "premium_allowance",
  "reward_required",
])

function parseErrorBody(text) {
  let data = null
  try {
    data = text ? JSON.parse(text) : null
  } catch {
    data = null
  }
  return {
    data,
    code: codeOfBody(data),
    message: (messageOfBody(data) || String(text ?? "")).slice(0, 300),
  }
}

function responseFrom(status, text, headers) {
  const h = new Headers(headers)
  h.set("content-type", headers?.get?.("content-type") || "application/json; charset=utf-8")
  return new Response(text, { status, headers: h })
}

function modelsResponse(models = modelsForProvider()) {
  const data = Object.values(models).map((m) => ({
    id: m.id,
    object: "model",
    created: 0,
    owned_by: PROVIDER,
    name: m.name,
  }))
  return new Response(JSON.stringify({ object: "list", data }), {
    status: 200,
    headers: { "content-type": "application/json; charset=utf-8" },
  })
}

async function readRequestBody(input, init) {
  const body = init?.body
  if (typeof body === "string") return body
  if (body instanceof Uint8Array) return new TextDecoder().decode(body)
  if (body instanceof ArrayBuffer) return new TextDecoder().decode(new Uint8Array(body))
  if (body && typeof body.getReader === "function") return await new Response(body).text()
  if (input instanceof Request) return await input.text()
  return ""
}

function retryAfterMs(headers, fallback = 0) {
  const raw = headers?.get?.("retry-after")
  if (!raw) return fallback
  const seconds = Number(raw)
  if (Number.isFinite(seconds)) return Math.max(0, Math.round(seconds * 1000))
  const at = Date.parse(raw)
  return Number.isNaN(at) ? fallback : Math.max(0, at - Date.now())
}

function bodyRetryAfter(data) {
  const seconds = Number(data?.retry_after_seconds ?? data?.retry_after)
  if (Number.isFinite(seconds) && seconds >= 0) return Math.max(1, Math.round(seconds))
  const at = data?.clears_at ?? data?.refill_at
  if (typeof at === "string") {
    const ms = Date.parse(at)
    if (!Number.isNaN(ms)) return Math.max(1, Math.round((ms - Date.now()) / 1000))
  }
  return undefined
}

function bodyFingerprint(text) {
  let hash = 2166136261
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return `${text.length}:${(hash >>> 0).toString(36)}`
}

export function createRelay({
  getAuth,
  client,
  adKeeper,
  catalogReader,
  sleepImpl = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  retryDelayMs = 600,
  maxAttempts = 4,
} = {}) {
  if (typeof getAuth !== "function") throw new Error("createRelay 需要 getAuth")
  if (!client) throw new Error("createRelay 需要 client")

  async function sendWithRetry({ auth, token, bodyText, model, stream, signal, turnId }) {
    const sessionId = adKeeper?.sessionFor(auth) || sessionIdOf(auth, token)
    const headers = {
      "x-session-id": sessionId,
      "x-client-version": CLIENT_VERSION,
      "x-ad-context": "none",
      "x-turn-id": turnId || newTurnId(),
    }
    let last = null
    let adsRetried = false
    let resets = 0
    let attempts = 0

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      let res
      try {
        res = await client.chat({ token, bodyText, stream, signal, headers })
      } catch (error) {
        const err = asApiError(error)
        if (signal?.aborted) {
          return errorResponse(499, CODES.clientCanceled, "客户端已取消请求")
        }
        if (err.status === 504) {
          return errorResponse(504, CODES.upstreamTimeout, `等待 free-pi 超时：${err.message}`)
        }
        if (attempt <= NETWORK_RETRIES) {
          await sleepImpl(retryDelayMs)
          continue
        }
        return errorResponse(503, CODES.upstreamUnavailable, `连接 free-pi 失败：${err.message}`)
      }

      if (res.status === 200) return res

      const text = await res.text().catch(() => "")
      const parsed = parseErrorBody(text)
      const { code, message } = parsed
      attempts = attempt
      last = { status: res.status, text, code, message, headers: res.headers, data: parsed.data }

      if (res.status === 426 || code === "upgrade_required") {
        return errorResponse(
          503,
          CODES.upstreamUnavailable,
          `free-pi 要求更新客户端版本（插件按 ${CLIENT_VERSION} 发送 x-client-version）：`
            + `${message || "请更新 magpie-FreePI"}`,
          { "retry-after": res.headers?.get("retry-after") || "3600" },
        )
      }

      if (res.status === 401) {
        return errorResponse(
          401,
          CODES.sessionExpired,
          `free-pi 登录已失效，请重新登录${message ? `（${message}）` : ""}`,
        )
      }

      if (code === "consent_required") {
        return errorResponse(
          401,
          CODES.sessionExpired,
          `free-pi 要求重新同意条款，请重新登录：${message || "consent_required"}`,
        )
      }

      if (res.status === 403 && ACCOUNT_RETRY_CODES.has(code)) {
        return errorResponse(
          429,
          CODES.rateLimited,
          `free-pi 账号${auth?.accountId ? ` ${auth.accountId}` : ""} 不能用 ${model}：`
            + `${message || "该模型需要购买 credits"}；正在尝试其他账号`,
          { "retry-after": "1" },
        )
      }

      if (res.status === 402 && code !== "ads_required") {
        return errorResponse(
          429,
          CODES.rateLimited,
          `free-pi 免费额度已用尽${message ? `：${message}` : ""}`,
          { "retry-after": String(bodyRetryAfter(parsed.data) ?? 60) },
        )
      }

      const concurrent = res.status === 429 && code === "concurrent"
      const sessionStuck = (res.status === 409 || res.status === 429) && code === "concurrent_session"
      const adsRequired = (res.status === 402 || res.status === 403 || res.status === 429)
        && code === "ads_required"

      if (!concurrent && !sessionStuck && !adsRequired) {
        return responseFrom(res.status, text, res.headers)
      }

      if (sessionStuck) {
        if (resets >= 2 || attempt === maxAttempts) break
        resets += 1
        try {
          await client.sessionReset(token)
        } catch {
        }
        await sleepImpl(Math.min(retryAfterMs(res.headers, retryDelayMs), MAX_RETRY_WAIT_MS))
        continue
      }

      if (concurrent) {
        if (attempt === maxAttempts) break
        const hinted = retryAfterMs(res.headers, 0)
        if (hinted > MAX_RETRY_WAIT_MS) break
        await sleepImpl(hinted || retryDelayMs * attempt)
        continue
      }

      if (adsRequired) {
        if (adsRetried || attempt === maxAttempts) break
        adsRetried = true
        try {
          await adKeeper?.force(auth)
        } catch {
        }
        await sleepImpl(retryDelayMs)
        continue
      }
    }

    if (last) {
      if (last.code === "concurrent" || last.code === "concurrent_session") {
        return errorResponse(
          429,
          CODES.rateLimited,
          `free-pi 同一账号同时只允许一个请求；已尝试 ${attempts} 次仍被占用`
            + `${last.message ? `（${last.message}）` : ""}`,
          { "retry-after": last.headers?.get("retry-after") || "2" },
        )
      }
      if (last.code === "ads_required") {
        return errorResponse(
          429,
          CODES.rateLimited,
          `free-pi 要求先看完广告；插件已补刷但仍未通过${last.message ? `（${last.message}）` : ""}`,
          { "retry-after": "5" },
        )
      }
      return responseFrom(last.status, last.text, last.headers)
    }

    return errorResponse(503, CODES.upstreamUnavailable, "free-pi 没有返回响应")
  }

  return async function relayFetch(input, init) {
    let auth
    try {
      auth = await getAuth()
    } catch (error) {
      return errorResponse(503, CODES.upstreamUnavailable, `读取 free-pi 登录态失败：${error?.message ?? error}`)
    }

    const token = tokenOf(auth)
    if (!token) return errorResponse(401, CODES.signInRequired, "还没有登录 free-pi")

    const url = typeof input === "string"
      ? input
      : input instanceof URL
        ? input.toString()
        : (input?.url ?? "")
    const method = String(init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase()
    const path = String(url).split("?")[0]

    if (MODELS_PATH.test(path) && method === "GET") {
      const models = catalogReader ? await catalogReader.read(auth).catch(() => null) : null
      return modelsResponse(models && Object.keys(models).length > 0 ? models : modelsForProvider())
    }

    if (!CHAT_PATH.test(path) || method !== "POST") {
      return errorResponse(
        501,
        CODES.notImplemented,
        `该端点没有实现：${method} ${url}。本插件只提供 /chat/completions 与 /models。`,
      )
    }

    const text = await readRequestBody(input, init)
    let body
    try {
      body = text ? JSON.parse(text) : {}
    } catch {
      return errorResponse(400, CODES.invalidRequest, `请求体不是合法 JSON：${String(text).slice(0, 200)}`)
    }

    const rawModel = body?.model
    const requested = String(rawModel ?? "").trim()
    const model = stripModelPrefix(requested)
    if (!model) return errorResponse(400, CODES.invalidRequest, "请求里没有 model")
    if (rawModel !== model) body.model = model
    const bodyText = rawModel === model ? text : JSON.stringify(body)

    const stream = body.stream === true
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    const messages = Array.isArray(body?.messages) ? body.messages : []
    const lastRole = String(messages[messages.length - 1]?.role ?? "")
    const userTurn = messages.length === 0 || lastRole === "user"

    let turnId = ""
    if (adKeeper) {
      try {
        turnId = userTurn
          ? await adKeeper.noteUserTurn(auth, { fingerprint: bodyFingerprint(bodyText) })
          : adKeeper.turnIdFor(auth)
      } catch {
      }
    }
    if (!turnId) turnId = newTurnId()

    try {
      return await sendWithRetry({ auth, token, bodyText, model, stream, signal, turnId })
    } catch (error) {
      const err = asApiError(error)
      return errorResponse(err.status || 502, err.code || CODES.upstreamError, err.message)
    }
  }
}
