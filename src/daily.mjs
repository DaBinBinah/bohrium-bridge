import { createHash } from "node:crypto"
import { existsSync } from "node:fs"
import { mkdir, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { join } from "node:path"
import { executeTasks, taskCenter } from "./tasks.mjs"

export const DAILY_URL = "https://club.bohrium.com/#/daily"
const active = new Set()
const loginRequired = { outcome: "ineligible", message: "请在用量卡片点「执行每日任务」，用专用 Chrome 窗口登录对应的玻尔账号。" }

async function openBrowser(folder, manual) {
  const { chromium } = await import("playwright-core")
  return chromium.launchPersistentContext(join(folder, "chrome"), {
    channel: "chrome", chromiumSandbox: true, headless: !manual, locale: "zh-CN",
    timeout: 12000, acceptDownloads: false,
  })
}

export async function runDaily(key, { manual, signal }, {
  root = join(homedir(), ".bohrium-bridge"), launch = openBrowser,
} = {}) {
  if (!key) return { outcome: "ineligible", message: "请先在 Magpie 登录玻尔。" }
  const account = createHash("sha256").update(key).digest("hex").slice(0, 24)
  const folder = join(root, account)
  const ready = join(folder, "ready")
  if (!manual && !existsSync(ready)) return loginRequired
  if (active.has(account)) return { outcome: "failed", message: "该账号的每日任务正在执行，请稍后查看。" }
  active.add(account)
  const deadline = AbortSignal.timeout(manual ? 108000 : 180000)
  const stop = signal ? AbortSignal.any([signal, deadline]) : deadline
  let context
  const close = () => context?.close().catch(() => {})
  try {
    stop.throwIfAborted()
    await mkdir(folder, { recursive: true, mode: 0o700 })
    context = await launch(folder, manual)
    stop.addEventListener("abort", close, { once: true })
    stop.throwIfAborted()
    context.setDefaultTimeout(8000)
    const page = context.pages()[0] ?? await context.newPage()
    await page.goto(DAILY_URL, { waitUntil: "domcontentloaded", timeout: 15000 })
    const center = taskCenter(page)
    let state = await center.read()
    if (manual && state.login) {
      await center.login()
      state = await center.read({ waitForLogin: true })
    }
    if (state.login) return loginRequired
    if (state.captcha) return { outcome: "captcha", message: "请在玻尔任务中心完成验证后重试。" }
    if (manual) await writeFile(ready, "", { mode: 0o600 })
    return await executeTasks(center, state, folder, stop)
  } catch (error) {
    let message = "任务页未能确认进度，请检查网络或用量卡片中的「任务进度」。"
    if (stop.aborted) message = "任务已取消或超时，请查看玻尔任务进度。"
    else if (error?.code === "ERR_MODULE_NOT_FOUND" || error?.code === "MODULE_NOT_FOUND") {
      message = "请在插件目录执行 npm ci 安装每日任务依赖。"
    } else if (!context) message = "专用 Chrome 启动失败，请确认已安装 Google Chrome 且该窗口未被占用。"
    return { outcome: "failed", message }
  } finally {
    stop.removeEventListener("abort", close)
    await close()
    active.delete(account)
  }
}
