import { lstat, readFile, writeFile } from "node:fs/promises"
import { join } from "node:path"

const products = {
  web: { path: "/", prompt: "如何判断一篇论文的实验结果是否可复现？请给出三个检查点。" },
  writing: { path: "/academic-writing", prompt: "请拟一段关于科研数据可复现性的中文写作提纲，包含研究问题和验证方法。" },
  reading: { path: "/agent/chat-with-paper", prompt: "请按本文内容概括研究问题、方法和局限，并指出对应页码。" },
}
const names = {
  web: "Web", writing: "写作", reading: "阅读", client: "客户端", app: "App", other: "其他任务",
}

function beijingDay() {
  return new Date(Date.now() + 8 * 3600000).toISOString().slice(0, 10)
}

// This function runs inside the community page. Both its sidebar and dialog render the same tasks.
export function readPanel({ waitForLogin, afterClaim }, doc = document, url = location) {
  if (url.origin !== "https://club.bohrium.com") return false
  const root = doc.querySelector("dialog[open] [data-daily-group]") ?? doc.querySelector("[data-daily-group]")
  if (!root || root.closest('[aria-busy="true"]')) return false
  const feedback = root.querySelector("[data-daily-feedback]")?.textContent ?? ""
  if (/验证码|人机验证/.test(feedback)) return { captcha: true }
  const login = root.querySelector("[data-daily-login]")
  if (login && !login.hidden) return waitForLogin ? false : { login: true }
  const rows = [...root.querySelectorAll("[data-daily-list] .daily-task-row:not(.daily-task-preview)")]
  if (!rows.length && !feedback.includes("今天暂无每日任务")) return false
  const tasks = rows.map(row => {
    const type = ["web", "writing", "reading", "app", "client"].find(kind => row.querySelector(".task-icon." + kind))
    const unclaimed = !!row.querySelector("[data-daily-task-key]")
    const done = row.classList.contains("is-settled-row")
    return { type: type ?? "other", unclaimed, done, ready: !done && !unclaimed && !!row.querySelector("a.task-action") }
  })
  if (afterClaim && tasks.some(task => task.unclaimed)) return false
  return { tasks }
}

function verifyProduct(page) {
  if (new URL(page.url()).origin !== "https://www.bohrium.com") throw new Error("玻尔产品页需要登录")
}

async function submit(page, product, prompt, paper, reserve) {
  await page.goto("https://www.bohrium.com" + product.path, { waitUntil: "domcontentloaded", timeout: 12000 })
  verifyProduct(page)
  if (paper) {
    const upload = page.locator('input[type="file"][accept*="pdf" i], input[type="file"]:not([accept])')
    await upload.waitFor({ state: "attached" })
    verifyProduct(page)
    await reserve()
    await upload.setInputFiles(paper)
    await page.getByText(/解析中|上传中|正在解析/).first().waitFor({ state: "hidden", timeout: 20000 })
  }
  const editor = page.locator([
    'textarea:visible:not([disabled]):not([readonly]):not([placeholder*="搜索"])',
    '[contenteditable="true"]:visible:not([aria-disabled="true"])',
  ].join(", "))
  await editor.waitFor({ timeout: paper ? 20000 : 8000 })
  verifyProduct(page)
  await editor.fill(prompt)
  const send = page.getByRole("button", { name: /^(发送|发送消息|开始写作|提交|Send)$/i })
  verifyProduct(page)
  if (!paper) await reserve()
  if (await send.count()) await send.click()
  else await editor.press("Enter")
}

export function taskCenter(page) {
  async function read({ waitForLogin = false, afterClaim = false } = {}) {
    const handle = await page.waitForFunction(readPanel, { waitForLogin, afterClaim }, {
      polling: 300, timeout: waitForLogin ? 65000 : 12000,
    })
    return handle.jsonValue()
  }
  const control = name => {
    if (new URL(page.url()).origin !== "https://club.bohrium.com") throw new Error("任务页已跳转")
    return page.locator("[data-daily-" + name + "]:visible").last()
  }
  return {
    read,
    login: () => control("login").click(),
    async claim() {
      await control("claim-all").click()
      return read({ afterClaim: true })
    },
    async submit(type, prompt, paper, reserve) {
      // Keep product tabs open until the task center has been checked again.
      const tab = await page.context().newPage()
      await submit(tab, products[type], prompt, paper, reserve)
    },
    async refresh() {
      await page.reload({ waitUntil: "domcontentloaded", timeout: 12000 })
      return read()
    },
    pause: () => page.waitForTimeout(4000),
  }
}

async function personalFile(folder, name) {
  const path = join(folder, name)
  try {
    const stat = await lstat(path)
    if (!stat.isFile() || !stat.size) return
    if (name.endsWith(".pdf")) return path
    if (stat.size > 16000) throw new Error("任务文本太长")
    return (await readFile(path, "utf8")).trim()
  } catch (error) {
    if (error.code !== "ENOENT") throw error
  }
}

function unavailable(state) {
  if (state.login) return { outcome: "ineligible", message: "请点「执行每日任务」重新登录玻尔网页。" }
  if (state.captcha) return { outcome: "captcha", message: "请在玻尔任务中心完成验证后重试。" }
  if (!state.tasks.length) return { outcome: "inactive", message: "玻尔今天暂无每日任务。" }
}

export async function executeTasks(center, state, folder, signal) {
  signal.throwIfAborted()
  const date = beijingDay()
  const claimed = state.tasks.some(task => task.unclaimed)
  if (claimed) state = await center.claim()
  const issue = unavailable(state)
  if (issue) return issue
  const before = state.tasks.filter(task => task.done).length
  const notes = new Map()
  const failed = new Set()
  const attempted = new Set()
  for (const { type, ready } of state.tasks) {
    if (!ready || !Object.hasOwn(products, type) || attempted.has(type)) continue
    signal.throwIfAborted()
    if (beijingDay() !== date) return { outcome: "failed", message: "已跨日，请重新获取任务。" }
    const marker = join(folder, type + ".date")
    try {
      const paper = type === "reading" ? await personalFile(folder, "paper.pdf") : undefined
      if (type === "reading" && !paper) {
        notes.set(type, "阅读需指定 paper.pdf")
        continue
      }
      if (await personalFile(folder, type + ".date") === date) {
        notes.set(type, names[type] + "今日已尝试")
        continue
      }
      const prompt = await personalFile(folder, type + ".txt") || products[type].prompt
      await center.submit(type, prompt, paper, async () => {
        signal.throwIfAborted()
        if (beijingDay() !== date) throw new Error("任务已跨日")
        // Record before the first side effect. A timeout after submission must not cause a duplicate charge.
        await writeFile(marker, date, { mode: 0o600 })
        attempted.add(type)
      })
      notes.set(type, names[type] + "待确认")
    } catch {
      signal.throwIfAborted()
      if (!attempted.has(type)) failed.add(type)
      notes.set(type, names[type] + "需检查")
    }
  }
  for (let i = 0; i < 3 && attempted.size; i++) {
    await center.pause()
    state = await center.refresh()
    const problem = unavailable(state)
    if (problem) return problem
    if (!state.tasks.some(task => attempted.has(task.type) && !task.done)) break
  }
  const pending = state.tasks.filter(task => !task.done)
  const count = state.tasks.length - pending.length
  const details = pending.map(task => notes.get(task.type) ?? names[task.type])
  let message = (claimed ? "已领取任务，" : "") + "玻尔已完成 " + count + "/" + state.tasks.length + " 项"
  if (pending.length) message += "，待完成：" + details.join("、")
  if (notes.get("reading")?.includes("paper.pdf")) message += "。材料目录 " + folder
  if (pending.some(task => failed.has(task.type))) return { outcome: "failed", message }
  if (pending.length && !claimed && count <= before) return { outcome: "ineligible", message }
  return { outcome: claimed || count > before ? "claimed" : "done", message }
}
