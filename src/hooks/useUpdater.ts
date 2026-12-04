import { useCallback, useEffect, useState } from "react"
import type { UpdaterConfigPatch, UpdaterState } from "../preload/types"

type UpdaterApi = {
  updaterGetState?: () => Promise<{ success: boolean; data?: UpdaterState }>
  updaterCheck?: () => Promise<{ success: boolean; data?: UpdaterState }>
  updaterSetConfig?: (
    patch: UpdaterConfigPatch
  ) => Promise<{ success: boolean; data?: UpdaterState; message?: string }>
  updaterInstallNow?: () => Promise<{ success: boolean; message?: string }>
  onUpdaterState?: (callback: (state: UpdaterState) => void) => Promise<() => void>
}

const getApi = (): UpdaterApi | undefined => (window as unknown as { api?: UpdaterApi }).api

/** 订阅后端推送的更新状态（`updater://state`），非 Tauri 环境返回 null。 */
export function useUpdater() {
  const [state, setState] = useState<UpdaterState | null>(null)

  useEffect(() => {
    const api = getApi()
    if (!api?.updaterGetState) return
    let disposed = false
    let unlisten: (() => void) | undefined

    api
      .updaterGetState()
      .then((res) => {
        if (!disposed && res?.success && res.data) setState(res.data)
      })
      .catch(() => void 0)

    api
      .onUpdaterState?.((next) => {
        if (!disposed) setState(next)
      })
      .then((fn) => {
        if (disposed) fn()
        else unlisten = fn
      })
      .catch(() => void 0)

    return () => {
      disposed = true
      unlisten?.()
    }
  }, [])

  const check = useCallback(async () => {
    const res = await getApi()?.updaterCheck?.()
    if (res?.success && res.data) setState(res.data)
  }, [])

  const setConfig = useCallback(async (patch: UpdaterConfigPatch) => {
    const res = await getApi()?.updaterSetConfig?.(patch)
    if (res?.success && res.data) setState(res.data)
    return res
  }, [])

  const installNow = useCallback(async () => {
    return getApi()?.updaterInstallNow?.()
  }, [])

  return { state, check, setConfig, installNow }
}
