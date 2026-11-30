// src/errors.mjs —— 错误语义只在这里定义一次（词表与 ERROR-CODES.md 同步）。
//
// 三条规矩：
//   ① 每个出口都带 status + code + 有信息量的 message
//   ② 登录失效才用 401；模型级错误用 404，绝不拿 401 顶
//   ③ 超时 / 连不上落 503 / 504（可重试），不落 502（宿主不换号）

export const CODES = Object.freeze({
  signInRequired: "sign_in_required",
  sessionExpired: "session_expired",
  invalidRequest: "invalid_request",
  rateLimited: "rate_limited",
  upstreamUnavailable: "upstream_unavailable",
  upstreamTimeout: "upstream_timeout",
  clientCanceled: "client_canceled",
  upstreamError: "upstream_error",
  internalError: "internal_error",
  notImplemented: "not_implemented",
})

export class ApiError extends Error {
  constructor(message, { status = 0, code = "" } = {}) {
    super(String(message ?? ""))
    this.name = "ApiError"
    this.status = status
    this.code = code
  }
}

/** 上游 body 里的 code（顶层或 error.code）。 */
export function codeOfBody(data) {
  const code = data?.code ?? data?.error?.code
  return code === null || code === undefined ? "" : String(code)
}

/** 上游 body 里的 message；没有就是空串。 */
export function messageOfBody(data) {
  const message = data?.message || data?.error?.message
  return message ? String(message) : ""
}

/** ` · 上游 message`（错误文案 / 日志共用）。 */
export function detailOf(res, limit = 160) {
  const message = messageOfBody(res?.data)
  return message ? ` · ${message.slice(0, limit)}` : ""
}

/** JSON 端点非 200 → ApiError（5xx 可重试，归 503；其它归 502）。 */
export function upstreamFailure(label, res) {
  return new ApiError(`${label}：HTTP ${res?.status ?? 0}${detailOf(res)}`, {
    status: (res?.status ?? 0) >= 500 ? 503 : 502,
    code: CODES.upstreamError,
  })
}

/** 任意异常 → 带 status/code 的 ApiError。 */
export function asApiError(error) {
  if (error instanceof ApiError) return error
  const message = error?.message ?? String(error ?? "插件内部错误")
  if (error?.name === "AbortError" || error?.name === "TimeoutError") {
    return new ApiError(`上游等待超时：${message}`, { status: 504, code: CODES.upstreamTimeout })
  }
  return new ApiError(message, { status: 502, code: CODES.internalError })
}

/** 非 2xx 的 OpenAI 形状响应；所有错误出口都走这里。 */
export function errorResponse(status, code, message, headers = {}) {
  const payload = {
    error: {
      message: String(message ?? ""),
      type: "upstream_error",
      code,
      status,
    },
  }
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", ...headers },
  })
}
