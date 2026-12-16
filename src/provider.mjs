import { BASE, ID, catalog, initialModels } from "./catalog.mjs"
import { forward } from "./transport.mjs"
import { DAILY_URL, runDaily } from "./daily.mjs"

const PORTAL = "https://token.bohrium.com"
const BILLING = "https://open.bohrium.com/openapi/v1/billing/balance"
const LINKS = [
  { id: "portal", label: "模型与账单", url: PORTAL },
  { id: "daily", label: "任务进度", url: DAILY_URL },
  { id: "invite", label: "邀请活动", url: "https://www.bohrium.com/bohrscience/invite?activityId=2" },
]

function keyOf(auth) {
  if (auth?.type !== "api" || typeof auth.key !== "string") return ""
  const key = auth.key.trim().replace(/^Bearer\s+/i, "")
  return /^[\w.+/=-]+$/.test(key) ? key : ""
}

async function readJSON(fetchImpl, url, key, signal) {
  const timeout = AbortSignal.timeout(12000)
  let response
  try {
    response = await fetchImpl(url, {
      headers: { authorization: "Bearer " + key, accept: "application/json" },
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
      redirect: "error",
    })
  } catch {
    throw new Error("无法连接玻尔，请检查网络后重试")
  }
  if (!response.ok) {
    await response.body?.cancel()
    const status = response.status
    if (status === 401 || status === 403) {
      throw Object.assign(new Error("玻尔拒绝了此 AccessKey，请检查密钥或权限"), { status })
    }
    throw new Error("玻尔服务返回 HTTP " + status)
  }
  try {
    return await response.json()
  } catch {
    throw new Error("玻尔返回了无法解析的数据")
  }
}

async function modelsFor(fetchImpl, key, signal, aliases = false) {
  try {
    return catalog(await readJSON(fetchImpl, BASE + "/models", key, signal), aliases)
  } catch (error) {
    if (error.status === 401) error.signIn = "expired"
    throw error
  }
}

function wallet(body) {
  const data = body?.data ?? body
  const windows = []
  function add(name, amount, unit) {
    if (typeof amount !== "number" && typeof amount !== "string") return
    if (!String(amount).trim() || !Number.isFinite(Number(amount))) return
    windows.push({ name, balance: Number(amount), unit, display: String(amount) + " " + unit, aside: true })
  }
  add("剩余光子", data?.photon, "光子")
  add("账户余额", data?.balance?.amount, data?.balance?.currency || "CNY")
  if (!windows.length) throw new Error("当前密钥未返回余额")
  return { plan: typeof data.plan === "string" ? data.plan : "Bohrium", windows }
}

export function createProvider(fetchImpl, magpie, daily = runDaily) {
  const actions = magpie?.cardActions ? LINKS.map(({ id, label }) => ({ id, label })) : []
  if (magpie?.cardActions) {
    actions.unshift({
      id: "run_daily", label: "执行每日任务",
      confirm: "用独立 Chrome 窗口登录对应玻尔账号并领取任务。将按需提交网页提问、学术写作和你指定的 PDF，可能消耗光子。登录仅保存在本机专用浏览器中。",
    })
  }
  return {
    async config(config) {
      config.provider ??= {}
      const current = config.provider[ID] ?? {}
      config.provider[ID] = {
        name: "玻尔 · Bohrium", npm: "@ai-sdk/openai-compatible", api: BASE,
        ...current, models: { ...initialModels(), ...current.models },
      }
    },
    provider: {
      id: ID,
      async models(provider, { auth, signal } = {}) {
        if (typeof provider === "function") auth = await provider()
        const previous = provider?.models ?? initialModels()
        const key = keyOf(auth)
        if (!key) return previous
        try {
          return await modelsFor(fetchImpl, key, signal, magpie?.option?.(ID, "protocol_aliases"))
        } catch (error) {
          signal?.throwIfAborted()
          if (error.status || !Object.keys(previous).length) throw error
          return previous
        }
      },
    },
    auth: {
      provider: ID,
      options: [{
        key: "protocol_aliases", default: false,
        label: "显示原生协议别名",
        description: "开启后重新获取模型，可用 @messages 或 @responses 指定上游协议。",
      }],
      methods: [
        {
          type: "oauth", label: "打开玻尔模型网关，粘贴并验证 AccessKey",
          async authorize() {
            return {
              url: PORTAL, method: "code",
              instructions: "在玻尔门户选择已有密钥或创建密钥，确认付费方式后粘贴 AccessKey。",
              async callback(code, { signal } = {}) {
                const key = keyOf({ type: "api", key: code })
                if (!key) return { type: "failed", error: "请粘贴完整的玻尔 AccessKey" }
                try {
                  await modelsFor(fetchImpl, key, signal)
                  return { type: "success", key }
                } catch (error) {
                  return { type: "failed", error: error.message }
                }
              },
            }
          },
        },
        { type: "api", label: "已有 AccessKey，直接填写", placeholder: "token.bohrium.com" },
      ],
      async loader(getAuth) {
        if (!keyOf(await getAuth())) return {}
        return {
          baseURL: BASE, apiKey: ID,
          async fetch(input, init) {
            return forward(fetchImpl, keyOf(await getAuth()), input, init)
          },
        }
      },
      async checkin(getAuth, _provider, { signal } = {}) {
        return daily(keyOf(await getAuth()), { manual: false, signal })
      },
      async action(getAuth, _provider, { id, signal } = {}) {
        if (id === "run_daily") {
          const result = await daily(keyOf(await getAuth()), { manual: true, signal })
          return { message: result.message }
        }
        const link = LINKS.find(item => item.id === id)
        if (!link) throw new Error("未知的玻尔用量操作")
        return { url: link.url }
      },
      async usage(getAuth, _provider, { signal } = {}) {
        const key = keyOf(await getAuth())
        if (!key) return { signIn: "expired", error: "请登录玻尔", windows: [] }
        try {
          return { ...wallet(await readJSON(fetchImpl, BILLING, key, signal)), actions }
        } catch {
          // A model-only key can lack billing access. Check the gateway independently.
          try {
            signal?.throwIfAborted()
            const models = await modelsFor(fetchImpl, key, signal)
            return {
              actions,
              plan: "Bohrium · " + Object.keys(models).length + " 个模型",
              windows: [{ name: "余额", display: "请到 token.bohrium.com 查看", aside: true }],
            }
          } catch (error) {
            signal?.throwIfAborted()
            return { error: error.message, signIn: error.signIn, windows: [], actions }
          }
        }
      },
    },
  }
}
