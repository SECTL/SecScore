import {
  AppstoreOutlined,
  PlusOutlined,
  ReloadOutlined,
  SwapOutlined,
  TeamOutlined,
} from "@ant-design/icons"
import { Alert, Button, Divider, Input, List, Modal, Space, Tag, Typography, message } from "antd"
import dayjs from "dayjs"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { OAuthLogin } from "./OAuth/OAuthLogin"
import { ClassMembersDrawer, type ClassMembersTarget } from "./ClassMembersDrawer"
import type { ClassRecord, WorkspaceState } from "../preload/types"
import { getBackendBaseUrl } from "../services/backendApi"
import {
  INVITE_STATUS_LABELS,
  ROLE_COLORS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  classApi,
  isClassRole,
  parseInviteToken,
  parseJoinCode,
  roleAtLeast,
  takePendingInvite,
  type InvitePreview,
  type RemoteClassSummary,
} from "../services/classApi"
import { sectlAuth } from "../services/sectlAuth"
import { syncClient } from "../services/syncClient"

/** 软删除后可恢复的天数，与服务器一致。 */
const RESTORE_WINDOW_DAYS = 30

/** 本地班级或角色未知时由服务器把关，界面不提前隐藏操作。 */
const canAdminClass = (item: ClassRecord) =>
  item.kind === "local" || !item.role || roleAtLeast(item.role, "admin")
const canDeleteClass = (item: ClassRecord) =>
  item.kind === "local" || !item.role || item.role === "owner"

interface InviteFlow {
  token: string
  preview: InvitePreview | null
  error: string | null
}

interface WorkspaceManagerProps {
  compact?: boolean
}

const maskIdentifier = (value: string | null | undefined): string => {
  if (!value) return "none"
  if (value.length <= 8) return "***"
  return `${value.slice(0, 4)}…${value.slice(-4)}`
}

const workspaceLog = (
  level: "debug" | "info" | "warn" | "error",
  event: string,
  meta: Record<string, unknown> = {}
) => {
  try {
    void (window as any).api?.writeLog?.({
      level,
      message: `[workspace] ${event}`,
      meta: { ...meta, at: new Date().toISOString() },
    })
  } catch {
    // 日志失败不能影响工作空间操作。
  }
}

export function WorkspaceManager({ compact = false }: WorkspaceManagerProps): React.JSX.Element {
  const [state, setState] = useState<WorkspaceState | null>(null)
  const [open, setOpen] = useState(false)
  const [oauthOpen, setOAuthOpen] = useState(false)
  const [oauthSessionExpired, setOAuthSessionExpired] = useState(false)
  const [loadingId, setLoadingId] = useState<string | null>(null)
  const [newClassName, setNewClassName] = useState("")
  const [joinInput, setJoinInput] = useState("")
  const [messageApi, contextHolder] = message.useMessage()
  const currentClassIdRef = useRef<string | null>(null)
  const [remoteSummaries, setRemoteSummaries] = useState<Record<string, RemoteClassSummary>>({})
  const [membersTarget, setMembersTarget] = useState<ClassMembersTarget | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<ClassRecord | null>(null)
  const [deleteConfirmText, setDeleteConfirmText] = useState("")
  const [inviteFlow, setInviteFlow] = useState<InviteFlow | null>(null)
  const reportedProfilesRef = useRef(new Set<string>())

  const applyState = useCallback((next: WorkspaceState) => {
    const previousClassId = currentClassIdRef.current
    currentClassIdRef.current = next.current_class_id
    setState(next)
    workspaceLog("debug", "state_applied", {
      account_count: next.accounts.length,
      class_count: next.classes.length,
      current_account_id: maskIdentifier(next.current_account_id),
      current_class_id: maskIdentifier(next.current_class_id),
    })
    try {
      localStorage.setItem("ss_current_class_id", next.current_class_id)
      localStorage.setItem("ss_current_account_id", next.current_account_id)
    } catch {
      // 非桌面环境可能没有持久化存储，Tauri 目录库仍是最终状态。
    }

    if (previousClassId && previousClassId !== next.current_class_id) {
      window.dispatchEvent(
        new CustomEvent("ss:data-updated", {
          detail: { category: "all", source: "workspace" },
        })
      )
    }
  }, [])

  const load = useCallback(async () => {
    const startedAt = performance.now()
    workspaceLog("info", "state_load_start")
    try {
      const result = await (window as any).api?.workspaceGetState?.()
      if (result?.success && result.data) {
        applyState(result.data)
        workspaceLog("info", "state_load_complete", {
          duration_ms: Math.round(performance.now() - startedAt),
        })
      } else {
        workspaceLog("warn", "state_load_failed", { message: result?.message || "empty_response" })
      }
    } catch (error) {
      workspaceLog("error", "state_load_exception", {
        duration_ms: Math.round(performance.now() - startedAt),
        error: String(error),
      })
    }
  }, [applyState])

  useEffect(() => {
    void load()
    const api = (window as any).api
    if (!api?.onWorkspaceChanged) return
    let disposed = false
    let unlisten: (() => void) | null = null
    Promise.resolve(api.onWorkspaceChanged((next: WorkspaceState) => applyState(next)))
      .then((fn: (() => void) | undefined) => {
        if (disposed) fn?.()
        else unlisten = fn || null
      })
      .catch(() => void 0)
    return () => {
      disposed = true
      unlisten?.()
    }
  }, [applyState, load])

  const currentAccount = useMemo(
    () => state?.accounts.find((item) => item.is_active) || state?.accounts[0],
    [state]
  )
  const currentClass = useMemo(
    () => state?.classes.find((item) => item.is_current) || state?.classes[0],
    [state]
  )

  const run = async (id: string, action: () => Promise<any>) => {
    const startedAt = performance.now()
    workspaceLog("info", "operation_start", {
      operation: id,
      account_id: maskIdentifier(state?.current_account_id),
      class_id: maskIdentifier(state?.current_class_id),
    })
    setLoadingId(id)
    try {
      const result = await action()
      if (!result?.success) {
        workspaceLog("warn", "operation_failed", {
          operation: id,
          duration_ms: Math.round(performance.now() - startedAt),
          message: result?.message || "操作失败",
        })
        messageApi.error(result?.message || "操作失败")
      } else {
        if (result.data) applyState(result.data)
        workspaceLog("info", "operation_complete", {
          operation: id,
          duration_ms: Math.round(performance.now() - startedAt),
        })
      }
    } catch (error: any) {
      workspaceLog("error", "operation_exception", {
        operation: id,
        duration_ms: Math.round(performance.now() - startedAt),
        error: String(error?.message || error),
      })
      messageApi.error(
        typeof error === "string" ? error : error?.message || String(error) || "操作失败"
      )
    } finally {
      setLoadingId(null)
    }
  }

  const openClass = (classId: string) =>
    run(`class:${classId}`, async () => {
      const result = await (window as any).api.workspaceSwitchClass(classId)
      if (result?.success) {
        applyState(result.data)
        syncClient.switchClass()
      }
      return result
    })

  const openAccount = (accountId: string) =>
    run(`account:${accountId}`, async () => {
      persistCurrentToken()
      const result = await (window as any).api.workspaceSwitchAccount(accountId)
      if (result?.success) {
        const target = result.data?.accounts?.find((item: { id: string }) => item.id === accountId)
        applyState(result.data)
        if (target?.user_id) restoreStoredToken(target.user_id)
        syncClient.switchClass()
      }
      return result
    })

  const persistCurrentToken = () => {
    const userId = sectlAuth.getUserId()
    const token = sectlAuth.getToken()
    if (!userId || !token) {
      workspaceLog("debug", "account_token_persist_skipped", {
        user_id: maskIdentifier(userId),
        has_token: Boolean(token),
      })
      return
    }
    try {
      localStorage.setItem(`sectl_token:${userId}`, JSON.stringify(token))
      workspaceLog("info", "account_token_persisted", {
        user_id: maskIdentifier(userId),
        token_kind: token.access_token?.split(".").length === 3 ? "jwt_like" : "opaque",
      })
    } catch {
      workspaceLog("warn", "account_token_persist_failed", { user_id: maskIdentifier(userId) })
      // token 持久化失败不阻断当前会话。
    }
  }

  const restoreStoredToken = useCallback((userId: string) => {
    try {
      const raw = localStorage.getItem(`sectl_token:${userId}`)
      if (raw) {
        const token = JSON.parse(raw)
        if (sectlAuth.restoreToken(token)) {
          workspaceLog("info", "account_token_restored", { user_id: maskIdentifier(userId) })
        } else {
          localStorage.removeItem(`sectl_token:${userId}`)
          workspaceLog("warn", "account_token_expired_removed", {
            user_id: maskIdentifier(userId),
          })
        }
      } else {
        workspaceLog("debug", "account_token_restore_skipped", { user_id: maskIdentifier(userId) })
      }
    } catch {
      workspaceLog("warn", "account_token_restore_failed", { user_id: maskIdentifier(userId) })
      // 该账号没有可恢复的凭据时，保留未登录状态。
    }
  }, [])

  const remoteRequest = useCallback(async (path: string, init: RequestInit = {}) => {
    const startedAt = performance.now()
    const method = init.method || "GET"
    const token = sectlAuth.getAccessToken()
    if (!token || !sectlAuth.isAuthenticated()) {
      setOAuthSessionExpired(true)
      workspaceLog("warn", "remote_request_skipped_no_token", { method, path })
      throw new Error("SECTL 会话已失效，请点击‘添加 SECTL 账号’重新登录")
    }
    const serverUrl = getBackendBaseUrl()
    workspaceLog("info", "remote_request_start", { method, path })
    try {
      const response = await fetch(`${serverUrl}${path}`, {
        ...init,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(init.headers || {}),
        },
      })
      const body = await response.json().catch(() => ({}))
      if (!response.ok) {
        workspaceLog("warn", "remote_request_failed", {
          method,
          path,
          status: response.status,
          duration_ms: Math.round(performance.now() - startedAt),
          message: body.error || body.message || `请求失败 (${response.status})`,
        })
        throw new Error(body.error || body.message || `请求失败 (${response.status})`)
      }
      workspaceLog("info", "remote_request_complete", {
        method,
        path,
        status: response.status,
        duration_ms: Math.round(performance.now() - startedAt),
      })
      return body
    } catch (error) {
      workspaceLog("error", "remote_request_exception", {
        method,
        path,
        duration_ms: Math.round(performance.now() - startedAt),
        error: String(error),
      })
      throw error
    }
  }, [])

  const activeAccountId = state?.current_account_id
  const activeAccountKind = currentAccount?.kind
  const activeUserId = currentAccount?.user_id || undefined
  const currentAccountName = currentAccount?.name

  const refreshRemoteClasses = useCallback(async () => {
    if (activeAccountKind !== "sectl" || !activeUserId) {
      workspaceLog("debug", "remote_classes_refresh_skipped", {
        reason: "current_account_is_not_sectl",
        account_id: maskIdentifier(activeAccountId),
      })
      return { success: true }
    }

    if (sectlAuth.getUserId() !== activeUserId) {
      restoreStoredToken(activeUserId)
    }
    if (!sectlAuth.getAccessToken() || !sectlAuth.isAuthenticated()) {
      setOAuthSessionExpired(true)
      workspaceLog("warn", "remote_classes_refresh_skipped", {
        reason: "current_account_token_missing",
        user_id: maskIdentifier(activeUserId),
      })
      return { success: true }
    }

    const startedAt = performance.now()
    workspaceLog("info", "remote_classes_refresh_start", {
      account_id: maskIdentifier(activeAccountId),
      user_id: maskIdentifier(activeUserId),
    })
    try {
      const remoteClasses = await remoteRequest("/v1/classes")
      if (!Array.isArray(remoteClasses)) {
        throw new Error("在线班级列表格式无效")
      }

      const validClasses: Array<{
        name: string
        remote_id: string
        join_code: string
        status: string
        role: string | null
      }> = []
      const summaries: Record<string, RemoteClassSummary> = {}
      for (const item of remoteClasses) {
        const name = typeof item?.name === "string" ? item.name.trim() : ""
        const remoteId = typeof item?.id === "string" ? item.id.trim() : ""
        const joinCode = typeof item?.join_code === "string" ? item.join_code.toUpperCase() : ""
        if (!name || !remoteId || !/^[A-Z]{6}$/.test(joinCode)) {
          workspaceLog("warn", "remote_class_skipped_invalid", {
            remote_id: maskIdentifier(remoteId),
            has_name: Boolean(name),
            join_code_length: joinCode.length,
          })
          continue
        }
        validClasses.push({
          name,
          remote_id: remoteId,
          join_code: joinCode,
          status: typeof item.status === "string" ? item.status : "active",
          role: isClassRole(item.role) ? item.role : null,
        })
        summaries[remoteId] = {
          ...item,
          name,
          id: remoteId,
          join_code: joinCode,
          role: isClassRole(item.role) ? item.role : undefined,
        }
      }
      setRemoteSummaries(summaries)

      const result = await (window as any).api.workspaceUpsertOnlineClasses(validClasses)
      if (!result?.success) throw new Error(result?.message || "缓存班级失败")
      if (result.data) applyState(result.data)
      // 上报昵称，供其他成员在成员列表中识别（每个账号每次启动一次，只含昵称不含邮箱）。
      // 账号没有 SECTL 昵称时本地名称会回退成邮箱或用户 ID，这些不能当昵称上报。
      const displayName = currentAccountName?.trim()
      const isRealNickname =
        Boolean(displayName) && !displayName!.includes("@") && displayName !== activeUserId
      if (displayName && isRealNickname && !reportedProfilesRef.current.has(activeUserId)) {
        reportedProfilesRef.current.add(activeUserId)
        void classApi.reportProfile(remoteRequest, displayName).catch((error) => {
          reportedProfilesRef.current.delete(activeUserId)
          workspaceLog("warn", "profile_report_failed", { error: String(error) })
        })
      }
      workspaceLog("info", "remote_classes_refresh_complete", {
        account_id: maskIdentifier(activeAccountId),
        remote_count: remoteClasses.length,
        upserted_count: validClasses.length,
        duration_ms: Math.round(performance.now() - startedAt),
      })
      return result
    } catch (error) {
      workspaceLog("warn", "remote_classes_refresh_failed", {
        account_id: maskIdentifier(activeAccountId),
        duration_ms: Math.round(performance.now() - startedAt),
        error: String(error),
      })
      throw error
    }
  }, [
    activeAccountId,
    activeAccountKind,
    activeUserId,
    applyState,
    currentAccountName,
    remoteRequest,
    restoreStoredToken,
  ])

  useEffect(() => {
    if (!activeAccountId || activeAccountKind !== "sectl") return
    void refreshRemoteClasses().catch(() => void 0)
  }, [activeAccountId, activeAccountKind, activeUserId, refreshRemoteClasses])

  const refreshClasses = () => {
    void run("refresh-classes", () => refreshRemoteClasses())
  }

  const createClass = () => {
    const name = newClassName.trim()
    if (!name) return
    void run("create", async () => {
      const result = await (window as any).api.workspaceCreateLocalClass(name)
      if (result?.success) setNewClassName("")
      return result
    })
  }

  const handleOAuthSuccess = (userInfo: {
    user_id?: string
    id?: string
    email?: string
    name?: string
  }) => {
    const userId = userInfo.user_id || userInfo.id
    if (!userId) {
      workspaceLog("warn", "oauth_success_missing_user_id")
      messageApi.error("登录结果缺少用户 ID")
      return
    }
    workspaceLog("info", "oauth_login_success", {
      user_id: maskIdentifier(userId),
      has_email: Boolean(userInfo.email),
    })
    setOAuthSessionExpired(false)
    persistCurrentToken()
    try {
      const token = sectlAuth.getToken()
      if (token) localStorage.setItem(`sectl_token:${userId}`, JSON.stringify(token))
    } catch {
      // 当前会话仍可继续使用。
    }
    void run("account:add", async () => {
      const result = await (window as any).api.workspaceUpsertSectlAccount(
        userId,
        userInfo.name || userInfo.email || userId,
        userInfo.email || null
      )
      if (!result?.success) return result
      const current = result.data?.classes?.find((item: { is_current?: boolean }) => item.is_current)
      if (current?.kind === "local") {
        const created = await remoteRequest("/v1/classes", {
          method: "POST",
          body: JSON.stringify({ name: current.name }),
        })
        const online = await (window as any).api.workspaceMarkClassOnline(
          current.id,
          created.id,
          created.join_code
        )
        if (online?.success) syncClient.requestSnapshot()
        return online
      }
      return result
    })
  }

  const addJoinedClass = async (summary: RemoteClassSummary, role: string | null | undefined) => {
    const result = await (window as any).api.workspaceAddOnlineClass(
      summary.name,
      summary.id,
      summary.join_code,
      isClassRole(role) ? role : null
    )
    if (result?.success) syncClient.requestSnapshot()
    return result
  }

  const startInvite = useCallback(
    async (token: string) => {
      setOpen(true)
      setInviteFlow({ token, preview: null, error: null })
      if (activeAccountKind !== "sectl" || !sectlAuth.isAuthenticated()) {
        setInviteFlow({
          token,
          preview: null,
          error: "请先登录 SECTL 账号并切换到该账号，再打开邀请链接。",
        })
        return
      }
      try {
        const preview = await classApi.previewInvite(remoteRequest, token)
        setInviteFlow({ token, preview, error: null })
      } catch (error: any) {
        const text = String(error?.message || error)
        setInviteFlow({
          token,
          preview: null,
          error: text.includes("too many")
            ? "尝试次数过多，请 10 分钟后再试"
            : "邀请链接无效或已被删除",
        })
      }
    },
    [activeAccountKind, remoteRequest]
  )

  const acceptInvite = () => {
    const flow = inviteFlow
    if (!flow?.preview) return
    void run("accept-invite", async () => {
      const accepted = await classApi.acceptInvite(remoteRequest, flow.token)
      const result = await addJoinedClass(accepted.class, accepted.role)
      if (result?.success) {
        setInviteFlow(null)
        messageApi.success(
          accepted.changed
            ? `已以${ROLE_LABELS[accepted.role]}身份加入「${accepted.class.name}」`
            : `你已是「${accepted.class.name}」的${ROLE_LABELS[accepted.role]}`
        )
      }
      return result
    })
  }

  // 深链接 secscore://invite/<token> 或其他窗口转来的邀请。
  useEffect(() => {
    if (!state) return
    const pending = takePendingInvite()
    if (pending) void startInvite(pending)
    const handler = (event: Event) => {
      const token = (event as CustomEvent<{ token?: string }>).detail?.token
      if (token) {
        takePendingInvite()
        void startInvite(token)
      }
    }
    window.addEventListener("ss:invite-link", handler)
    return () => window.removeEventListener("ss:invite-link", handler)
  }, [state, startInvite])

  // 同步时服务器提示角色不足：刷新班级列表以获取最新角色。
  useEffect(() => {
    const handler = () => void refreshRemoteClasses().catch(() => void 0)
    window.addEventListener("ss:class-role-stale", handler)
    return () => window.removeEventListener("ss:class-role-stale", handler)
  }, [refreshRemoteClasses])

  const joinOnlineClass = () => {
    const token = parseInviteToken(joinInput)
    if (token) {
      setJoinInput("")
      void startInvite(token)
      return
    }
    const code = parseJoinCode(joinInput)
    if (!code) {
      messageApi.warning("请输入邀请链接或 6 位班级 ID")
      return
    }
    void run("join", async () => {
      const joined: RemoteClassSummary = await remoteRequest("/v1/classes/join", {
        method: "POST",
        body: JSON.stringify({ join_code: code }),
      })
      const result = await addJoinedClass(joined, joined.role)
      if (result?.success) {
        setJoinInput("")
        if (joined.role === "viewer") {
          messageApi.info("已通过班级 ID 以只读身份加入；如需记分，请让管理员发送邀请链接或调整角色")
        }
      }
      return result
    })
  }

  const publishClass = (item: { id: string; name: string }) => {
    void run(`publish:${item.id}`, async () => {
      const created = await remoteRequest("/v1/classes", {
        method: "POST",
        body: JSON.stringify({ name: item.name }),
      })
      const result = await (window as any).api.workspaceMarkClassOnline(
        item.id,
        created.id,
        created.join_code
      )
      if (result?.success) syncClient.requestSnapshot()
      return result
    })
  }

  const renameClass = (item: { id: string; name: string; remote_id?: string | null }) => {
    const name = window.prompt("请输入新的班级名称", item.name)?.trim()
    if (!name || name === item.name) return
    void run(`rename:${item.id}`, async () => {
      if (item.remote_id) {
        await remoteRequest(`/v1/classes/${item.remote_id}`, {
          method: "PATCH",
          body: JSON.stringify({ name }),
        })
      }
      return (window as any).api.workspaceRenameClass(item.id, name)
    })
  }

  const deleteClass = (item: ClassRecord) => {
    setDeleteConfirmText("")
    setDeleteTarget(item)
  }

  const confirmDeleteClass = () => {
    const item = deleteTarget
    if (!item || deleteConfirmText.trim() !== item.name) return
    void run(`delete:${item.id}`, async () => {
      if (item.remote_id) {
        await remoteRequest(`/v1/classes/${item.remote_id}`, { method: "DELETE" })
      }
      const result = await (window as any).api.workspaceMarkClassDeleted(item.id)
      if (result?.success) {
        setDeleteTarget(null)
        if (item.remote_id) void refreshRemoteClasses().catch(() => void 0)
      }
      return result
    })
  }

  const restoreClass = (summary: RemoteClassSummary) => {
    void run(`restore:${summary.id}`, async () => {
      await classApi.restore(remoteRequest, summary.id)
      const result = await refreshRemoteClasses()
      messageApi.success(`已恢复「${summary.name}」`)
      return result
    })
  }

  const restorableClasses = useMemo(
    () =>
      Object.values(remoteSummaries).filter(
        (item) =>
          item.status === "deleted" &&
          item.role === "owner" &&
          (!item.deleted_at ||
            dayjs().diff(dayjs(item.deleted_at), "day", true) < RESTORE_WINDOW_DAYS)
      ),
    [remoteSummaries]
  )

  const openMembers = (item: ClassRecord) => {
    if (!item.remote_id) return
    const summary = remoteSummaries[item.remote_id]
    setMembersTarget({
      id: item.id,
      name: item.name,
      remote_id: item.remote_id,
      join_code: item.join_code,
      role: item.role ?? summary?.role ?? null,
      join_code_enabled: summary?.join_code_enabled,
    })
  }

  const handleJoinCodeRotated = async (classId: string, joinCode: string) => {
    const result = await (window as any).api.workspaceUpdateClassCode(classId, joinCode)
    if (result?.success && result.data) applyState(result.data)
  }

  const leaveClass = (item: { id: string; remote_id?: string | null; name: string }) => {
    if (!window.confirm(`确定退出班级“${item.name}”吗？`)) return
    void run(`leave:${item.id}`, async () => {
      if (item.remote_id) {
        await remoteRequest(`/v1/classes/${item.remote_id}/leave`, { method: "POST" })
      }
      return (window as any).api.workspaceLeaveClass(item.id)
    })
  }

  const currentRole = currentClass?.role ?? null
  const invitePreview = inviteFlow?.preview ?? null

  return (
    <>
      {contextHolder}
      <Button
        size={compact ? "small" : "middle"}
        icon={<AppstoreOutlined />}
        onClick={() => {
          setOpen(true)
          void refreshRemoteClasses().catch(() => void 0)
        }}
        title={
          currentRole === "viewer"
            ? "账号和班级（你是该班级的只读成员，不能修改数据）"
            : "账号和班级"
        }
      >
        {currentClass?.name || "我的班级"} · {currentAccount?.name || "本地账号"}
        {currentRole === "viewer" ? (
          <Tag color={ROLE_COLORS.viewer} style={{ marginInlineStart: 6, marginInlineEnd: 0 }}>
            只读
          </Tag>
        ) : null}
      </Button>
      <Modal
        title="账号和班级"
        open={open}
        onCancel={() => setOpen(false)}
        footer={null}
        destroyOnHidden
        width={680}
      >
        <Space direction="vertical" size={14} style={{ width: "100%" }}>
          <div>
            <div style={{ fontWeight: 600, marginBottom: 8 }}>账号</div>
            <List
              size="small"
              bordered
              dataSource={state?.accounts || []}
              locale={{ emptyText: "暂无账号" }}
              renderItem={(account) => (
                <List.Item
                  actions={[
                    <Button
                      key="switch"
                      type={account.is_active ? "link" : "default"}
                      size="small"
                      loading={loadingId === `account:${account.id}`}
                      disabled={account.is_active}
                      icon={<SwapOutlined />}
                      onClick={() => openAccount(account.id)}
                    >
                      {account.is_active ? "当前账号" : "切换"}
                    </Button>,
                  ]}
                >
                  <List.Item.Meta
                    title={account.name}
                    description={account.email || (account.kind === "local" ? "离线本地账号" : account.user_id)}
                  />
                </List.Item>
              )}
            />
              <Button
                type="primary"
                style={{ marginTop: 8 }}
                onClick={() => setOAuthOpen(true)}
              >
                {oauthSessionExpired ? "SECTL 会话已失效，重新登录" : "添加 SECTL 账号"}
              </Button>
          </div>

          <Divider style={{ margin: 0 }} />

          <div>
            <Space style={{ width: "100%", justifyContent: "space-between", marginBottom: 8 }}>
              <div style={{ fontWeight: 600 }}>班级</div>
              <Button
                size="small"
                icon={<ReloadOutlined />}
                loading={loadingId === "refresh-classes"}
                onClick={refreshClasses}
              >
                刷新在线班级
              </Button>
            </Space>
            <List
              size="small"
              bordered
              dataSource={state?.classes || []}
              locale={{ emptyText: "暂无班级" }}
              renderItem={(item) => (
                <List.Item
                  actions={[
                    <Button
                      key="switch"
                      type={item.is_current ? "link" : "default"}
                      size="small"
                      loading={loadingId === `class:${item.id}`}
                      disabled={item.is_current}
                      onClick={() => openClass(item.id)}
                    >
                      {item.is_current ? "当前班级" : "切换"}
                    </Button>,
                    ...(item.kind === "local" && currentAccount?.kind === "sectl"
                      ? [
                          <Button
                            key="publish"
                            type="link"
                            size="small"
                            loading={loadingId === `publish:${item.id}`}
                            onClick={() => publishClass(item)}
                          >
                            发布
                          </Button>,
                        ]
                      : []),
                    ...(item.remote_id
                      ? [
                          <Button
                            key="members"
                            type="link"
                            size="small"
                            icon={<TeamOutlined />}
                            onClick={() => openMembers(item)}
                          >
                            成员
                          </Button>,
                        ]
                      : []),
                    ...(canAdminClass(item)
                      ? [
                          <Button
                            key="rename"
                            type="link"
                            size="small"
                            loading={loadingId === `rename:${item.id}`}
                            onClick={() => renameClass(item)}
                          >
                            改名
                          </Button>,
                        ]
                      : []),
                    ...(canDeleteClass(item)
                      ? [
                          <Button
                            key="delete"
                            type="link"
                            danger
                            size="small"
                            loading={loadingId === `delete:${item.id}`}
                            onClick={() => deleteClass(item)}
                          >
                            删除
                          </Button>,
                        ]
                      : []),
                    ...(item.kind === "online" && item.role !== "owner"
                      ? [
                          <Button
                            key="leave"
                            type="link"
                            size="small"
                            loading={loadingId === `leave:${item.id}`}
                            onClick={() => leaveClass(item)}
                          >
                            退出
                          </Button>,
                        ]
                      : []),
                  ]}
                >
                  <List.Item.Meta
                    title={
                      <Space>
                        {item.name}
                        <Tag color={item.kind === "online" ? "blue" : "default"}>
                          {item.kind === "online" ? "在线" : "本地"}
                        </Tag>
                        {item.role ? (
                          <Tag color={ROLE_COLORS[item.role]} title={ROLE_DESCRIPTIONS[item.role]}>
                            {ROLE_LABELS[item.role]}
                          </Tag>
                        ) : null}
                      </Space>
                    }
                    description={
                      item.kind === "online"
                        ? item.role === "viewer"
                          ? "只读成员：可以查看，不能修改班级数据"
                          : "在线班级 · 点击「成员」管理成员与邀请"
                        : "尚未发布到云端"
                    }
                  />
                </List.Item>
              )}
            />
            {restorableClasses.length > 0 ? (
              <div style={{ marginTop: 12 }}>
                <Typography.Text type="secondary">
                  最近删除（{RESTORE_WINDOW_DAYS} 天内可由创建者恢复）
                </Typography.Text>
                <List
                  size="small"
                  bordered
                  style={{ marginTop: 6 }}
                  dataSource={restorableClasses}
                  renderItem={(summary) => (
                    <List.Item
                      actions={[
                        <Button
                          key="restore"
                          size="small"
                          loading={loadingId === `restore:${summary.id}`}
                          onClick={() => restoreClass(summary)}
                        >
                          恢复
                        </Button>,
                      ]}
                    >
                      <List.Item.Meta
                        title={summary.name}
                        description={
                          summary.deleted_at
                            ? `删除于 ${dayjs(summary.deleted_at).format("YYYY-MM-DD HH:mm")}`
                            : "已删除"
                        }
                      />
                    </List.Item>
                  )}
                />
              </div>
            ) : null}
            <Space.Compact style={{ width: "100%", marginTop: 8 }}>
              <Input
                placeholder="新建本地班级名称"
                value={newClassName}
                onChange={(event) => setNewClassName(event.target.value)}
                onPressEnter={createClass}
              />
              <Button
                type="primary"
                icon={<PlusOutlined />}
                loading={loadingId === "create"}
                onClick={createClass}
              >
                创建
              </Button>
            </Space.Compact>
            <Space.Compact style={{ width: "100%", marginTop: 8 }}>
              <Input
                placeholder="粘贴邀请链接，或输入 6 位班级 ID（只读加入）"
                value={joinInput}
                onChange={(event) => setJoinInput(event.target.value)}
                onPressEnter={joinOnlineClass}
              />
              <Button
                disabled={!joinInput.trim()}
                loading={loadingId === "join"}
                onClick={joinOnlineClass}
              >
                加入
              </Button>
            </Space.Compact>
          </div>
        </Space>
      </Modal>
      <Modal
        title="删除班级"
        open={Boolean(deleteTarget)}
        onCancel={() => setDeleteTarget(null)}
        okText="删除"
        okButtonProps={{
          danger: true,
          disabled: !deleteTarget || deleteConfirmText.trim() !== deleteTarget.name,
          loading: Boolean(deleteTarget) && loadingId === `delete:${deleteTarget?.id}`,
        }}
        onOk={confirmDeleteClass}
        destroyOnHidden
      >
        {deleteTarget ? (
          <Space direction="vertical" style={{ width: "100%" }}>
            <Alert
              type="warning"
              showIcon
              message={
                deleteTarget.remote_id
                  ? `删除后所有成员都将无法访问「${deleteTarget.name}」。${RESTORE_WINDOW_DAYS} 天内你可以在班级列表的「最近删除」中恢复。`
                  : `删除本地班级「${deleteTarget.name}」后，本地缓存将变为只读。`
              }
            />
            <span>
              请输入班级名称 <Typography.Text code>{deleteTarget.name}</Typography.Text> 确认删除：
            </span>
            <Input
              value={deleteConfirmText}
              onChange={(event) => setDeleteConfirmText(event.target.value)}
              onPressEnter={confirmDeleteClass}
              autoFocus
            />
          </Space>
        ) : null}
      </Modal>
      <Modal
        title="加入班级"
        open={Boolean(inviteFlow)}
        onCancel={() => setInviteFlow(null)}
        okText="接受邀请"
        okButtonProps={{
          disabled: !invitePreview || invitePreview.status !== "active",
          loading: loadingId === "accept-invite",
        }}
        onOk={acceptInvite}
        destroyOnHidden
      >
        {inviteFlow?.error ? (
          <Alert type="error" showIcon message={inviteFlow.error} />
        ) : invitePreview ? (
          <Space direction="vertical" style={{ width: "100%" }}>
            <div>
              {invitePreview.inviter_name || "班级管理员"} 邀请你以
              <Tag color={ROLE_COLORS[invitePreview.role]} style={{ marginInline: 4 }}>
                {ROLE_LABELS[invitePreview.role]}
              </Tag>
              身份加入「{invitePreview.class_name}」
            </div>
            <Typography.Text type="secondary">{ROLE_DESCRIPTIONS[invitePreview.role]}</Typography.Text>
            <Typography.Text type="secondary">
              链接 {dayjs(invitePreview.expires_at).format("YYYY-MM-DD HH:mm")} 过期
            </Typography.Text>
            {invitePreview.my_role ? (
              <Alert
                type="info"
                showIcon
                message={`你已是该班级的${ROLE_LABELS[invitePreview.my_role]}；接受邀请只会提升角色，不会降低。`}
              />
            ) : null}
            {invitePreview.status !== "active" ? (
              <Alert type="warning" showIcon message={`该邀请${INVITE_STATUS_LABELS[invitePreview.status]}`} />
            ) : null}
          </Space>
        ) : (
          <span>正在读取邀请信息…</span>
        )}
      </Modal>
      <ClassMembersDrawer
        open={Boolean(membersTarget)}
        target={membersTarget}
        onClose={() => setMembersTarget(null)}
        request={remoteRequest}
        onChanged={() => void refreshRemoteClasses().catch(() => void 0)}
        onJoinCodeRotated={handleJoinCodeRotated}
      />
      <OAuthLogin
        visible={oauthOpen}
        onClose={() => setOAuthOpen(false)}
        onSuccess={handleOAuthSuccess}
      />
    </>
  )
}
