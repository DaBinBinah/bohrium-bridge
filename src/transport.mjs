import { BASE, ID } from "./catalog.mjs"
import { gatewayError, normalizeResponse } from "./response.mjs"

const POST = new Set([
  "/chat/completions", "/responses", "/messages", "/embeddings", "/rerank",
  "/audio/speech", "/images/generations", "/images/edits", "/videos", "/systemone",
])
const BASE_PATH = new URL(BASE).pathname

function allowed(path, method) {
  if (method === "POST") return POST.has(path)
  return method === "GET" && (path === "/models" || /^\/videos\/[\w.-]+(?:\/content)?$/.test(path))
}

function prepareBody(payload, path, effort) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) throw new TypeError()
  if (typeof payload.model === "string") {
    if (payload.model.startsWith(ID + "/")) payload.model = payload.model.slice(ID.length + 1)
    if (path === "/responses" || path === "/messages") {
      const suffix = "@" + path.slice(1)
      if (payload.model.endsWith(suffix)) payload.model = payload.model.slice(0, -suffix.length)
    }
  }
  if (!effort || !/^[\w-]+$/.test(effort)) return
  if (path === "/chat/completions") payload.reasoning_effort ??= effort
  if (path === "/responses") {
    payload.reasoning ??= {}
    payload.reasoning.effort ??= effort
  }
  if (path === "/messages") {
    payload.output_config ??= {}
    payload.output_config.effort ??= effort
  }
}

export async function forward(fetchImpl, key, input, init = {}) {
  if (!key) return gatewayError(401)
  const request = new Request(input, init)
  const url = new URL(request.url)
  const path = url.pathname.slice(BASE_PATH.length)
  if (!url.href.startsWith(BASE + "/") || !allowed(path, request.method)) {
    return gatewayError(400, "不支持的玻尔网关地址或请求方法")
  }

  const headers = new Headers({ authorization: "Bearer " + key })
  for (const name of ["accept", "content-type", "anthropic-version", "anthropic-beta"]) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name))
  }
  if (path === "/messages" && !headers.has("anthropic-version")) headers.set("anthropic-version", "2023-06-01")
  let body
  if (request.method === "POST") {
    if (headers.get("content-type")?.startsWith("multipart/form-data")) {
      body = await request.arrayBuffer()
    } else {
      try {
        const payload = await request.json()
        prepareBody(payload, path, request.headers.get("x-magpie-effort"))
        body = JSON.stringify(payload)
        headers.set("content-type", "application/json")
      } catch {
        request.signal.throwIfAborted()
        return gatewayError(400, "请求正文必须是有效的 JSON 对象")
      }
    }
  }
  try {
    const response = await fetchImpl(url.href, {
      method: request.method, headers, body, signal: request.signal, redirect: "error",
    })
    return await normalizeResponse(response, path)
  } catch {
    request.signal.throwIfAborted()
    return gatewayError(502)
  }
}
