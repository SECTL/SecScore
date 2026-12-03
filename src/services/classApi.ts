import type { ClassRole } from "../preload/types"

export type { ClassRole }

/** 发往同步服务器的已认证请求，失败时抛出带服务器错误文本的 Error。 */
export type RemoteRequest = (path: string, init?: RequestInit) => Promise<any>

export const ROLE_LABELS: Record<ClassRole, string> = {
  owner: "创建者",
  admin: "管理员",
  editor: "记分员",
  viewer: "只读",
}

export const ROLE_COLORS: Record<ClassRole, string> = {
  owner: "gold",
  admin: "purple",
  editor: "blue",
  viewer: "default",
}

export const ROLE_DESCRIPTIONS: Record<ClassRole, string> = {
  owner: "管理全部成员，可删除、恢复与转让班级",
  admin: "管理记分员与只读成员、邀请链接和班级名称",
  editor: "可以加减分、编辑学生和理由",
  viewer: "只能查看班级数据",
}

const ROLE_RANK: Record<ClassRole, number> = { viewer: 0, editor: 1, admin: 2, owner: 3 }

export const isClassRole = (value: unknown): value is ClassRole =>
  value === "owner" || value === "admin" || value === "editor" || value === "viewer"

export const roleAtLeast = (role: ClassRole | null | undefined, min: ClassRole): boolean =>
  Boolean(role) && ROLE_RANK[role as ClassRole] >= ROLE_RANK[min]

/** 与服务器 `can_grant` 一致：actor 能否把 role 授予他人（owner 只能转让）。 */
export const canGrant = (actor: ClassRole | null | undefined, role: ClassRole): boolean => {
  if (actor === "owner") return role !== "owner"
  if (actor === "admin") return ROLE_RANK[role] <= ROLE_RANK.editor
  return false
}

/** 与服务器 `can_manage_member` 一致：actor 能否修改或移除当前角色为 target 的成员。 */
export const canManageMember = (
  actor: ClassRole | null | undefined,
  target: ClassRole
): boolean => {
  if (actor === "owner") return target !== "owner"
  if (actor === "admin") return ROLE_RANK[target] <= ROLE_RANK.editor
  return false
}

export const grantableRoles = (actor: ClassRole | null | undefined): ClassRole[] =>
  (["admin", "editor", "viewer"] as ClassRole[]).filter((role) => canGrant(actor, role))

/** 服务器返回的 403 是「角色不足」而不是「不是成员」。 */
export const isInsufficientRoleError = (error: unknown): boolean =>
  String((error as Error)?.message ?? error).includes("insufficient_role")

const INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/

/**
 * 从用户输入中识别邀请 token：完整链接 `https://…/invite/<token>`、
 * 桌面深链接 `secscore://invite/<token>` 或裸 token。不是邀请时返回 null。
 */
export const parseInviteToken = (input: string): string | null => {
  const trimmed = input.trim()
  if (!trimmed) return null
  if (INVITE_TOKEN_PATTERN.test(trimmed)) return trimmed
  const match = trimmed.match(/\/invite\/([A-Za-z0-9_-]{43})(?:[/?#]|$)/)
  return match ? match[1] : null
}

/** 旧版 6 位班级 ID（大写英文字母，不区分大小写输入）。 */
export const parseJoinCode = (input: string): string | null => {
  const code = input.trim().toUpperCase()
  return /^[A-Z]{6}$/.test(code) ? code : null
}

export interface ClassMember {
  user_id: string
  display_name: string | null
  avatar_url: string | null
  role: ClassRole
  joined_at: string
  invited_by: string | null
  invited_by_name: string | null
  is_me: boolean
}

export interface ClassMembersResponse {
  class_id: string
  my_role: ClassRole
  members: ClassMember[]
}

export type InviteStatus = "active" | "expired" | "exhausted" | "revoked"

export interface ClassInvite {
  id: string
  role: ClassRole
  created_by: string
  created_by_name: string | null
  created_at: string
  expires_at: string
  max_uses: number | null
  use_count: number
  status: InviteStatus
}

export interface CreatedInvite {
  id: string
  token: string
  url: string
  role: ClassRole
  expires_at: string
  max_uses: number | null
}

export interface InvitePreview {
  class_id: string
  class_name: string
  role: ClassRole
  inviter_name: string | null
  expires_at: string
  status: InviteStatus | "class_unavailable"
  my_role: ClassRole | null
}

export interface RemoteClassSummary {
  id: string
  name: string
  join_code: string
  status: string
  created_at: string
  role?: ClassRole
  join_code_enabled?: boolean
  deleted_at?: string | null
}

export interface InviteAccepted {
  class: RemoteClassSummary
  role: ClassRole
  changed: boolean
}

export interface AuditEntry {
  id: string
  actor: string
  actor_name: string | null
  action: string
  target: string | null
  target_name: string | null
  detail: Record<string, unknown>
  created_at: string
}

export const INVITE_STATUS_LABELS: Record<InvitePreview["status"], string> = {
  active: "有效",
  expired: "已过期",
  exhausted: "次数已用完",
  revoked: "已撤销",
  class_unavailable: "班级已不可用",
}

export const shortUserId = (userId: string | null | undefined): string => {
  if (!userId) return "未知用户"
  return userId.length <= 8 ? userId : `${userId.slice(0, 4)}…${userId.slice(-4)}`
}

export const memberName = (name: string | null | undefined, userId: string | null | undefined) =>
  name?.trim() || `用户 ${shortUserId(userId)}`

const roleLabel = (value: unknown): string =>
  isClassRole(value) ? ROLE_LABELS[value] : String(value ?? "")

/** 把审计日志条目转换成一句中文描述。 */
export const describeAuditEntry = (entry: AuditEntry): string => {
  const actor = memberName(entry.actor_name, entry.actor)
  const target = memberName(entry.target_name, entry.target)
  const detail = entry.detail || {}
  switch (entry.action) {
    case "class_created":
      return `${actor} 创建了班级`
    case "member_joined":
      return detail.via === "invite"
        ? `${actor} 通过邀请链接加入，角色为${roleLabel(detail.role)}`
        : `${actor} 通过班级 ID 加入，角色为${roleLabel(detail.role)}`
    case "member_left":
      return `${actor} 退出了班级`
    case "member_removed":
      return `${actor} 移除了 ${target}`
    case "role_changed":
      return detail.via === "invite"
        ? `${actor} 通过邀请链接从${roleLabel(detail.from)}升为${roleLabel(detail.to)}`
        : `${actor} 把 ${target} 从${roleLabel(detail.from)}改为${roleLabel(detail.to)}`
    case "owner_transferred":
      return `${actor} 把班级转让给 ${target}`
    case "invite_created":
      return `${actor} 创建了${roleLabel(detail.role)}邀请链接`
    case "invite_revoked":
      return `${actor} 撤销了${roleLabel(detail.role)}邀请链接`
    case "code_rotated":
      return `${actor} 刷新了班级 ID`
    case "join_code_toggled":
      return detail.enabled
        ? `${actor} 允许用班级 ID 加入`
        : `${actor} 关闭了班级 ID 加入`
    case "class_renamed":
      return `${actor} 把班级名从「${String(detail.from ?? "")}」改为「${String(detail.to ?? "")}」`
    case "class_deleted":
      return `${actor} 删除了班级`
    case "class_restored":
      return `${actor} 恢复了班级`
    default:
      return `${actor} ${entry.action}`
  }
}

export const classApi = {
  members: (request: RemoteRequest, remoteId: string): Promise<ClassMembersResponse> =>
    request(`/v1/classes/${remoteId}/members`),
  updateMemberRole: (request: RemoteRequest, remoteId: string, userId: string, role: ClassRole) =>
    request(`/v1/classes/${remoteId}/members/${encodeURIComponent(userId)}`, {
      method: "PATCH",
      body: JSON.stringify({ role }),
    }),
  removeMember: (request: RemoteRequest, remoteId: string, userId: string) =>
    request(`/v1/classes/${remoteId}/members/${encodeURIComponent(userId)}`, { method: "DELETE" }),
  transfer: (request: RemoteRequest, remoteId: string, userId: string) =>
    request(`/v1/classes/${remoteId}/transfer`, {
      method: "POST",
      body: JSON.stringify({ user_id: userId }),
    }),
  restore: (request: RemoteRequest, remoteId: string) =>
    request(`/v1/classes/${remoteId}/restore`, { method: "POST" }),
  setJoinCodeEnabled: (request: RemoteRequest, remoteId: string, enabled: boolean) =>
    request(`/v1/classes/${remoteId}/join-code`, {
      method: "PATCH",
      body: JSON.stringify({ enabled }),
    }),
  invites: (request: RemoteRequest, remoteId: string): Promise<ClassInvite[]> =>
    request(`/v1/classes/${remoteId}/invites`),
  createInvite: (
    request: RemoteRequest,
    remoteId: string,
    input: { role: ClassRole; expires_in_hours: number; max_uses: number | null }
  ): Promise<CreatedInvite> =>
    request(`/v1/classes/${remoteId}/invites`, {
      method: "POST",
      body: JSON.stringify(input),
    }),
  revokeInvite: (request: RemoteRequest, remoteId: string, inviteId: string) =>
    request(`/v1/classes/${remoteId}/invites/${inviteId}`, { method: "DELETE" }),
  audit: (request: RemoteRequest, remoteId: string, limit = 100): Promise<AuditEntry[]> =>
    request(`/v1/classes/${remoteId}/audit?limit=${limit}`),
  previewInvite: (request: RemoteRequest, token: string): Promise<InvitePreview> =>
    request(`/v1/invites/${token}`),
  acceptInvite: (request: RemoteRequest, token: string): Promise<InviteAccepted> =>
    request(`/v1/invites/${token}/accept`, { method: "POST" }),
  reportProfile: (request: RemoteRequest, displayName: string) =>
    request("/v1/me/profile", {
      method: "PUT",
      body: JSON.stringify({ display_name: displayName }),
    }),
}

/** 待处理的邀请（深链接可能在班级窗口挂载前到达）。 */
const PENDING_INVITE_KEY = "ss_pending_invite_token"

export const setPendingInvite = (token: string): void => {
  try {
    sessionStorage.setItem(PENDING_INVITE_KEY, token)
  } catch {
    // 无法持久化时仍会通过事件传递。
  }
  window.dispatchEvent(new CustomEvent("ss:invite-link", { detail: { token } }))
}

export const takePendingInvite = (): string | null => {
  try {
    const token = sessionStorage.getItem(PENDING_INVITE_KEY)
    if (token) sessionStorage.removeItem(PENDING_INVITE_KEY)
    return token
  } catch {
    return null
  }
}
