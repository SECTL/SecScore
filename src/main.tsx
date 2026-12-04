import "./assets/main.css"
import "./i18n"

import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import App from "./App"
import { ClientContext } from "./ClientContext"
import { StudentService } from "./services/StudentService"
import { ServiceProvider } from "./contexts/ServiceContext"
import { api } from "./preload/types"
import { lanApi } from "./services/lanApi"
import { syncClient } from "./services/syncClient"

const hasTauriInvoke =
  typeof (window as any).__TAURI_INTERNALS__?.invoke === "function" ||
  typeof (window as any).__TAURI__?.core?.invoke === "function"
const isTauriWebView =
  hasTauriInvoke ||
  window.location.protocol === "tauri:" ||
  window.location.hostname === "tauri.localhost" ||
  (window.location.hostname === "localhost" && window.location.port === "1420")

if (!isTauriWebView) {
  ;(window as any).__SECSCORE_LAN__ = true
  ;(window as any).api = lanApi
} else if (!(window as any).api) {
  ;(window as any).__SECSCORE_LAN__ = false
  ;(window as any).api = api
}

if (!(window as any).__SECSCORE_LAN__) {
  const initializeSync = async () => {
    const withTimeout = async <T,>(promise: Promise<T> | undefined, timeoutMs: number): Promise<T | undefined> => {
      if (!promise) return undefined
      return Promise.race([
        promise,
        new Promise<undefined>((resolve) => window.setTimeout(() => resolve(undefined), timeoutMs)),
      ])
    }
    const maxAttempts = 20
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      try {
        const status: any = await withTimeout((window as any).api?.dbGetStatus?.(), 800)
        const result: any = await withTimeout((window as any).api?.getAllSettings?.(), 800)
        if (result?.success && typeof result.data?.sync_method === "string") {
          // OAuth 状态必须先恢复/刷新完成，再启动 SSE 和轮询；否则启动首轮请求会携带旧 token 或没有 token。
          const authReady = await withTimeout(
            (window as any).api?.oauthLoadLoginState
              ? syncClient.restoreAuthentication()
              : undefined,
            5000
          )
          if (authReady !== true && result.data.sync_method === "sectl_cloud_v2") {
            // 保留“已启用云同步”的意图，但先以未认证闸门运行；登录成功后
            // session listener 会自动启动首轮同步，不能把 enabled 永久写成 false。
            syncClient.setEnabled(true)
            syncClient.start()
            return
          }
          if (status?.data?.connected) {
            syncClient.setEnabled(result.data.sync_method === "sectl_cloud_v2")
            syncClient.start()
            return
          }
        }
      } catch {
        // Tauri 数据库尚未准备好时重试，避免把默认 PostgreSQL 设置误判为最终设置。
      }
      await new Promise((resolve) => window.setTimeout(resolve, 250))
    }
    syncClient.setEnabled(false)
    syncClient.start()
  }
  void initializeSync()
}

const ctx = new ClientContext()
new StudentService(ctx)

const safeWriteLog = (payload: {
  level: "debug" | "info" | "warn" | "error"
  message: string
  meta?: any
}) => {
  try {
    const api = (window as any).api
    if (!api?.writeLog) return
    Promise.resolve(api.writeLog(payload)).catch(() => void 0)
  } catch {
    return
  }
}

// 控制台日志会逐条经 IPC 落到 Rust 日志文件，必须限流：批量写分时整批学生
// 数据会被反复打印，不加限制就会把 IPC 通道和单连接 SQLite 一起挤爆，
// 界面反而更卡，日志本身也会写入失败。
const LOG_MESSAGE_MAX_CHARS = 400
const LOG_META_MAX_CHARS = 1500
const LOG_DEDUP_WINDOW_MS = 1000
const LOG_DEDUP_CACHE_LIMIT = 200

const truncateLogText = (text: string, max: number) =>
  text.length > max ? `${text.slice(0, max)}…(共 ${text.length} 字)` : text

const normalizeLogMeta = (args: any[]) => {
  if (args.length === 0) return undefined
  const meta = args.length === 1 ? args[0] : args
  try {
    const text = JSON.stringify(meta, (_key, value) =>
      typeof value === "bigint" ? value.toString() : value
    )
    if (!text) return undefined
    if (text.length <= LOG_META_MAX_CHARS) return meta
    return { truncated: true, chars: text.length, preview: text.slice(0, LOG_META_MAX_CHARS) }
  } catch {
    return { unserializable: true }
  }
}

const recentLogKeys = new Map<string, { at: number; suppressed: number }>()

/** 同一级别、同一条消息在窗口内只写一次；返回被压掉的重复次数，null 表示这次跳过。 */
const claimLogSlot = (level: string, message: string): number | null => {
  const key = `${level}\u0000${message}`
  const now = Date.now()
  const prev = recentLogKeys.get(key)
  if (prev && now - prev.at < LOG_DEDUP_WINDOW_MS) {
    prev.suppressed += 1
    return null
  }
  const suppressed = prev?.suppressed ?? 0
  recentLogKeys.set(key, { at: now, suppressed: 0 })
  if (recentLogKeys.size > LOG_DEDUP_CACHE_LIMIT) {
    for (const [cachedKey, entry] of recentLogKeys) {
      if (now - entry.at >= LOG_DEDUP_WINDOW_MS) recentLogKeys.delete(cachedKey)
    }
  }
  return suppressed
}

const writeConsoleLog = (level: "debug" | "info" | "warn" | "error", args: any[]) => {
  const first = args[0]
  const message = truncateLogText(
    first instanceof Error ? first.message : String(first ?? ""),
    LOG_MESSAGE_MAX_CHARS
  )
  const suppressed = claimLogSlot(level, message)
  if (suppressed === null) return
  let meta = normalizeLogMeta(args.slice(1))
  if (first instanceof Error) meta = { stack: first.stack, args: meta }
  if (suppressed > 0) meta = { repeatSuppressed: suppressed, meta }
  safeWriteLog({ level, message, meta })
}

const patchConsole = () => {
  const c = window.console as any
  const original = {
    log: typeof c.log === "function" ? c.log.bind(c) : undefined,
    info: typeof c.info === "function" ? c.info.bind(c) : undefined,
    warn: typeof c.warn === "function" ? c.warn.bind(c) : undefined,
    debug: typeof c.debug === "function" ? c.debug.bind(c) : undefined,
    error: typeof c.error === "function" ? c.error.bind(c) : undefined,
    trace: typeof c.trace === "function" ? c.trace.bind(c) : undefined,
    table: typeof c.table === "function" ? c.table.bind(c) : undefined,
  }
  const set = (name: string, fn: (...args: any[]) => void) => {
    try {
      c[name] = fn
    } catch {
      void 0
    }
  }

  set("log", (...args: any[]) => {
    writeConsoleLog("info", args)
    original.log?.(...args)
  })
  set("info", (...args: any[]) => {
    writeConsoleLog("info", args)
    original.info?.(...args)
  })
  set("warn", (...args: any[]) => {
    writeConsoleLog("warn", args)
    original.warn?.(...args)
  })
  set("debug", (...args: any[]) => {
    writeConsoleLog("debug", args)
    original.debug?.(...args)
  })
  set("error", (...args: any[]) => {
    writeConsoleLog("error", args)
    original.error?.(...args)
  })
  set("trace", (...args: any[]) => {
    writeConsoleLog("debug", ["console.trace", ...args.slice(1)])
    original.trace?.(...args)
  })
  set("table", (...args: any[]) => {
    writeConsoleLog("info", ["console.table", ...args.slice(1)])
    original.table?.(...args)
  })
}
patchConsole()

const disableTouchZoom = () => {
  let lastTouchEnd = 0

  // iOS Safari/WebView 手势事件，直接阻止页面缩放
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    document.addEventListener(
      type,
      (event) => {
        event.preventDefault()
      },
      { passive: false }
    )
  }

  // 双指触摸移动时阻止缩放
  document.addEventListener(
    "touchmove",
    (event) => {
      if (event.touches.length > 1) {
        event.preventDefault()
      }
    },
    { passive: false }
  )

  // 连续快速双击时阻止浏览器放大
  document.addEventListener(
    "touchend",
    (event) => {
      const now = Date.now()
      if (now - lastTouchEnd <= 300) {
        event.preventDefault()
      }
      lastTouchEnd = now
    },
    { passive: false }
  )

  // 部分环境下双击会触发 dblclick，补充阻止
  document.addEventListener(
    "dblclick",
    (event) => {
      event.preventDefault()
    },
    { passive: false }
  )
}
disableTouchZoom()

// 桌面端触屏窗口拖动支持
const enableTouchWindowDrag = () => {
  const api = (window as any).api
  if (!api) return

  let touchStartX = 0
  let touchStartY = 0
  let isDragging = false
  let dragElement: Element | null = null

  document.addEventListener(
    "touchstart",
    (event) => {
      const target = event.target as Element
      if (!target) return

      // 检查是否在可拖动区域内
      const dragRegion = target.closest("[data-tauri-drag-region]")
      if (!dragRegion) return

      // 检查是否点击了不可拖动的元素（如按钮）
      const noDragElement = target.closest('button, input, select, a, [role="button"]')
      if (noDragElement) return

      const touch = event.touches[0]
      if (!touch) return

      touchStartX = touch.clientX
      touchStartY = touch.clientY
      isDragging = true
      dragElement = dragRegion
    },
    { passive: true }
  )

  document.addEventListener(
    "touchmove",
    (event) => {
      if (!isDragging || !dragElement) return

      const touch = event.touches[0]
      if (!touch) return

      const deltaX = touch.clientX - touchStartX
      const deltaY = touch.clientY - touchStartY

      // 只有当移动距离超过阈值时才认为是拖动窗口
      if (Math.abs(deltaX) > 3 || Math.abs(deltaY) > 3) {
        event.preventDefault()
        api.startDraggingWindow?.()
        isDragging = false
        dragElement = null
      }
    },
    { passive: false }
  )

  document.addEventListener(
    "touchend",
    () => {
      isDragging = false
      dragElement = null
    },
    { passive: true }
  )

  document.addEventListener(
    "touchcancel",
    () => {
      isDragging = false
      dragElement = null
    },
    { passive: true }
  )
}
enableTouchWindowDrag()

const platform = navigator.userAgent.toLowerCase()
const isIos = /iphone|ipad|ipod/.test(platform)
const isAndroid = platform.includes("android")
const isMacDesktop = platform.includes("mac") && !isIos

if (isMacDesktop) {
  document.documentElement.classList.add("platform-macos")
}

if (isIos) {
  document.documentElement.classList.add("platform-ios")
}

if (isAndroid) {
  document.documentElement.classList.add("platform-android")
}

window.addEventListener("error", (e: any) => {
  const error = e?.error
  safeWriteLog({
    level: "error",
    message: "renderer:error",
    meta: {
      message: error?.message || e?.message,
      stack: error?.stack,
      filename: e?.filename,
      lineno: e?.lineno,
      colno: e?.colno,
    },
  })
})

window.addEventListener("unhandledrejection", (e: any) => {
  const reason = e?.reason
  safeWriteLog({
    level: "error",
    message: "renderer:unhandledrejection",
    meta: reason instanceof Error ? { message: reason.message, stack: reason.stack } : { reason },
  })
})

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ServiceProvider value={ctx}>
      <App />
    </ServiceProvider>
  </StrictMode>
)
