// 错误语义；词表与出口见 ERROR-CODES.md。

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

export function messageOfBody(data) {
  const message = data?.message || data?.error?.message
  return message ? String(message) : ""
}

export function detailOf(res, limit = 160) {
  const message = messageOfBody(res?.data)
  return message ? ` · ${message.slice(0, limit)}` : ""
}

export function upstreamFailure(label, res) {
  return new ApiError(`${label}：HTTP ${res?.status ?? 0}${detailOf(res)}`, {
    status: (res?.status ?? 0) >= 500 ? 503 : 502,
    code: CODES.upstreamError,
  })
}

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
