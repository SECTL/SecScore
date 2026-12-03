import { CopyOutlined, LinkOutlined, ReloadOutlined } from "@ant-design/icons"
import {
  Alert,
  Button,
  Drawer,
  Empty,
  Input,
  List,
  Popconfirm,
  Select,
  Space,
  Switch,
  Tabs,
  Tag,
  Typography,
  message,
} from "antd"
import dayjs from "dayjs"
import { useCallback, useEffect, useMemo, useState } from "react"
import {
  INVITE_STATUS_LABELS,
  ROLE_COLORS,
  ROLE_DESCRIPTIONS,
  ROLE_LABELS,
  canGrant,
  canManageMember,
  classApi,
  describeAuditEntry,
  grantableRoles,
  memberName,
  roleAtLeast,
  type AuditEntry,
  type ClassInvite,
  type ClassMember,
  type ClassRole,
  type CreatedInvite,
  type RemoteRequest,
} from "../services/classApi"

export interface ClassMembersTarget {
  id: string
  name: string
  remote_id: string
  join_code?: string | null
  role?: ClassRole | null
  join_code_enabled?: boolean
}

interface ClassMembersDrawerProps {
  open: boolean
  onClose: () => void
  target: ClassMembersTarget | null
  request: RemoteRequest
  /** 角色、班级 ID、成员关系变化后让上层刷新在线班级列表。 */
  onChanged: () => void
  /** 刷新班级 ID 后写回本地目录。 */
  onJoinCodeRotated: (classId: string, joinCode: string) => Promise<void>
}

const EXPIRY_OPTIONS = [
  { value: 24, label: "1 天" },
  { value: 72, label: "3 天" },
  { value: 168, label: "7 天" },
  { value: 720, label: "30 天" },
]

const MAX_USES_OPTIONS = [
  { value: 1, label: "1 次" },
  { value: 5, label: "5 次" },
  { value: 30, label: "30 次" },
  { value: 0, label: "不限次数" },
]

const formatTime = (value: string | null | undefined) =>
  value ? dayjs(value).format("YYYY-MM-DD HH:mm") : ""

const friendlyError = (error: unknown): string => {
  const text = String((error as Error)?.message ?? error)
  if (text.includes("insufficient_role")) return "权限不足，无法执行该操作"
  if (text.includes("not a member")) return "你已不是该班级成员，或班级已被删除"
  if (text.includes("member not found")) return "该成员已不在班级中"
  if (text.includes("too many active invites")) return "有效邀请过多，请先撤销部分邀请"
  return text || "操作失败"
}

const roleTag = (role: ClassRole) => <Tag color={ROLE_COLORS[role]}>{ROLE_LABELS[role]}</Tag>

export function ClassMembersDrawer({
  open,
  onClose,
  target,
  request,
  onChanged,
  onJoinCodeRotated,
}: ClassMembersDrawerProps): React.JSX.Element {
  const [messageApi, contextHolder] = message.useMessage()
  const [activeTab, setActiveTab] = useState("members")
  const [myRole, setMyRole] = useState<ClassRole | null>(target?.role ?? null)
  const [members, setMembers] = useState<ClassMember[]>([])
  const [invites, setInvites] = useState<ClassInvite[]>([])
  const [audit, setAudit] = useState<AuditEntry[]>([])
  const [loading, setLoading] = useState<string | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [inviteRole, setInviteRole] = useState<ClassRole>("editor")
  const [inviteHours, setInviteHours] = useState(72)
  const [inviteMaxUses, setInviteMaxUses] = useState(1)
  const [createdInvite, setCreatedInvite] = useState<CreatedInvite | null>(null)
  const [joinCode, setJoinCode] = useState<string | null>(target?.join_code ?? null)
  const [joinCodeEnabled, setJoinCodeEnabled] = useState<boolean>(target?.join_code_enabled ?? true)

  const remoteId = target?.remote_id ?? null
  const isAdmin = roleAtLeast(myRole, "admin")

  const loadMembers = useCallback(async () => {
    if (!remoteId) return
    setLoading("members")
    setLoadError(null)
    try {
      const result = await classApi.members(request, remoteId)
      setMembers(result.members)
      setMyRole(result.my_role)
    } catch (error) {
      setLoadError(friendlyError(error))
    } finally {
      setLoading(null)
    }
  }, [remoteId, request])

  const loadInvites = useCallback(async () => {
    if (!remoteId) return
    setLoading("invites")
    try {
      setInvites(await classApi.invites(request, remoteId))
    } catch (error) {
      messageApi.error(friendlyError(error))
    } finally {
      setLoading(null)
    }
  }, [messageApi, remoteId, request])

  const loadAudit = useCallback(async () => {
    if (!remoteId) return
    setLoading("audit")
    try {
      setAudit(await classApi.audit(request, remoteId))
    } catch (error) {
      messageApi.error(friendlyError(error))
    } finally {
      setLoading(null)
    }
  }, [messageApi, remoteId, request])

  useEffect(() => {
    if (!open || !target) return
    setActiveTab("members")
    setCreatedInvite(null)
    setMyRole(target.role ?? null)
    setJoinCode(target.join_code ?? null)
    setJoinCodeEnabled(target.join_code_enabled ?? true)
    setMembers([])
    setInvites([])
    setAudit([])
    void loadMembers()
  }, [open, target, loadMembers])

  useEffect(() => {
    if (!open || !isAdmin) return
    if (activeTab === "invites") void loadInvites()
    if (activeTab === "audit") void loadAudit()
  }, [activeTab, isAdmin, loadAudit, loadInvites, open])

  const runAction = async (key: string, action: () => Promise<unknown>, success: string) => {
    setLoading(key)
    try {
      await action()
      messageApi.success(success)
      return true
    } catch (error) {
      messageApi.error(friendlyError(error))
      return false
    } finally {
      setLoading(null)
    }
  }

  const changeRole = async (member: ClassMember, role: ClassRole) => {
    if (!remoteId || role === member.role) return
    const ok = await runAction(
      `role:${member.user_id}`,
      () => classApi.updateMemberRole(request, remoteId, member.user_id, role),
      `已将 ${memberName(member.display_name, member.user_id)} 设为${ROLE_LABELS[role]}`
    )
    if (ok) void loadMembers()
  }

  const removeMember = async (member: ClassMember) => {
    if (!remoteId) return
    const ok = await runAction(
      `remove:${member.user_id}`,
      () => classApi.removeMember(request, remoteId, member.user_id),
      `已移除 ${memberName(member.display_name, member.user_id)}`
    )
    if (ok) void loadMembers()
  }

  const transferTo = async (member: ClassMember) => {
    if (!remoteId) return
    const ok = await runAction(
      `transfer:${member.user_id}`,
      () => classApi.transfer(request, remoteId, member.user_id),
      `已把班级转让给 ${memberName(member.display_name, member.user_id)}，你现在是管理员`
    )
    if (ok) {
      void loadMembers()
      onChanged()
    }
  }

  const createInvite = async () => {
    if (!remoteId) return
    setLoading("create-invite")
    try {
      const created = await classApi.createInvite(request, remoteId, {
        role: inviteRole,
        expires_in_hours: inviteHours,
        max_uses: inviteMaxUses > 0 ? inviteMaxUses : null,
      })
      setCreatedInvite(created)
      void loadInvites()
    } catch (error) {
      messageApi.error(friendlyError(error))
    } finally {
      setLoading(null)
    }
  }

  const copyInvite = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url)
      messageApi.success("邀请链接已复制")
    } catch {
      messageApi.warning("复制失败，请手动选中链接复制")
    }
  }

  const revokeInvite = async (invite: ClassInvite) => {
    if (!remoteId) return
    const ok = await runAction(
      `revoke:${invite.id}`,
      () => classApi.revokeInvite(request, remoteId, invite.id),
      "邀请链接已撤销"
    )
    if (ok) {
      if (createdInvite?.id === invite.id) setCreatedInvite(null)
      void loadInvites()
    }
  }

  const toggleJoinCode = async (enabled: boolean) => {
    if (!remoteId) return
    const ok = await runAction(
      "join-code",
      () => classApi.setJoinCodeEnabled(request, remoteId, enabled),
      enabled ? "已允许用班级 ID 以只读身份加入" : "已关闭班级 ID 加入"
    )
    if (ok) {
      setJoinCodeEnabled(enabled)
      onChanged()
    }
  }

  const rotateJoinCode = async () => {
    if (!remoteId || !target) return
    setLoading("rotate")
    try {
      const result = await request(`/v1/classes/${remoteId}/rotate-code`, { method: "POST" })
      await onJoinCodeRotated(target.id, result.join_code)
      setJoinCode(result.join_code)
      messageApi.success("班级 ID 已刷新，旧 ID 立即失效")
    } catch (error) {
      messageApi.error(friendlyError(error))
    } finally {
      setLoading(null)
    }
  }

  const membersTab = (
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      {myRole ? (
        <Typography.Text type="secondary">
          你的角色：{roleTag(myRole)}
          {ROLE_DESCRIPTIONS[myRole]}
        </Typography.Text>
      ) : null}
      {loadError ? <Alert type="error" showIcon message={loadError} /> : null}
      <List
        size="small"
        bordered
        loading={loading === "members"}
        dataSource={members}
        locale={{ emptyText: <Empty description="暂无成员" /> }}
        renderItem={(member) => {
          const manageable = !member.is_me && canManageMember(myRole, member.role)
          const roleOptions = grantableRoles(myRole).map((role) => ({
            value: role,
            label: ROLE_LABELS[role],
          }))
          return (
            <List.Item
              actions={[
                ...(manageable
                  ? [
                      <Select
                        key="role"
                        size="small"
                        style={{ width: 96 }}
                        value={member.role}
                        loading={loading === `role:${member.user_id}`}
                        options={roleOptions}
                        onChange={(role) => void changeRole(member, role)}
                      />,
                      <Popconfirm
                        key="remove"
                        title={`移除 ${memberName(member.display_name, member.user_id)}？`}
                        description="对方将立即失去该班级的访问权限。"
                        okText="移除"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => removeMember(member)}
                      >
                        <Button
                          size="small"
                          type="link"
                          danger
                          loading={loading === `remove:${member.user_id}`}
                        >
                          移除
                        </Button>
                      </Popconfirm>,
                    ]
                  : []),
                ...(myRole === "owner" && !member.is_me
                  ? [
                      <Popconfirm
                        key="transfer"
                        title={`把班级转让给 ${memberName(member.display_name, member.user_id)}？`}
                        description="对方成为创建者，你将降为管理员，且无法再删除班级。"
                        okText="转让"
                        okButtonProps={{ danger: true }}
                        onConfirm={() => transferTo(member)}
                      >
                        <Button
                          size="small"
                          type="link"
                          loading={loading === `transfer:${member.user_id}`}
                        >
                          转让
                        </Button>
                      </Popconfirm>,
                    ]
                  : []),
              ]}
            >
              <List.Item.Meta
                title={
                  <Space size={6}>
                    {memberName(member.display_name, member.user_id)}
                    {member.is_me ? <Tag>我</Tag> : null}
                    {manageable ? null : roleTag(member.role)}
                  </Space>
                }
                description={
                  <>
                    {formatTime(member.joined_at)} 加入
                    {member.invited_by
                      ? ` · 由 ${memberName(member.invited_by_name, member.invited_by)} 邀请`
                      : ""}
                  </>
                }
              />
            </List.Item>
          )
        }}
      />
      <Button size="small" icon={<ReloadOutlined />} onClick={() => void loadMembers()}>
        刷新成员
      </Button>
    </Space>
  )

  const inviteRoleOptions = useMemo(
    () =>
      grantableRoles(myRole).map((role) => ({
        value: role,
        label: `${ROLE_LABELS[role]}：${ROLE_DESCRIPTIONS[role]}`,
      })),
    [myRole]
  )

  const invitesTab = (
    <Space orientation="vertical" size={12} style={{ width: "100%" }}>
      <Typography.Text strong>生成邀请链接</Typography.Text>
      <Select
        value={inviteRole}
        options={inviteRoleOptions}
        onChange={setInviteRole}
        style={{ width: "100%" }}
      />
      <Space wrap>
        <span>有效期</span>
        <Select value={inviteHours} options={EXPIRY_OPTIONS} onChange={setInviteHours} style={{ width: 100 }} />
        <span>可用</span>
        <Select
          value={inviteMaxUses}
          options={MAX_USES_OPTIONS}
          onChange={setInviteMaxUses}
          style={{ width: 110 }}
        />
        <Button
          type="primary"
          icon={<LinkOutlined />}
          loading={loading === "create-invite"}
          onClick={() => void createInvite()}
        >
          生成
        </Button>
      </Space>
      {createdInvite ? (
        <Alert
          type="success"
          showIcon
          message={`${ROLE_LABELS[createdInvite.role]}邀请链接（只显示这一次，请立即复制）`}
          description={
            <Space.Compact style={{ width: "100%", marginTop: 4 }}>
              <Input readOnly value={createdInvite.url} onFocus={(event) => event.target.select()} />
              <Button icon={<CopyOutlined />} onClick={() => void copyInvite(createdInvite.url)}>
                复制
              </Button>
            </Space.Compact>
          }
        />
      ) : null}

      <Typography.Text strong>已创建的邀请</Typography.Text>
      <List
        size="small"
        bordered
        loading={loading === "invites"}
        dataSource={invites}
        locale={{ emptyText: <Empty description="暂无邀请链接" /> }}
        renderItem={(invite) => (
          <List.Item
            actions={
              invite.status === "active" && canGrant(myRole, invite.role)
                ? [
                    <Popconfirm
                      key="revoke"
                      title="撤销该邀请链接？"
                      description="已经通过它加入的成员不受影响。"
                      okText="撤销"
                      okButtonProps={{ danger: true }}
                      onConfirm={() => revokeInvite(invite)}
                    >
                      <Button size="small" type="link" danger loading={loading === `revoke:${invite.id}`}>
                        撤销
                      </Button>
                    </Popconfirm>,
                  ]
                : []
            }
          >
            <List.Item.Meta
              title={
                <Space size={6}>
                  {roleTag(invite.role)}
                  <Tag color={invite.status === "active" ? "green" : "default"}>
                    {INVITE_STATUS_LABELS[invite.status]}
                  </Tag>
                  <span>
                    已用 {invite.use_count}
                    {invite.max_uses ? ` / ${invite.max_uses}` : " 次（不限）"}
                  </span>
                </Space>
              }
              description={`${memberName(invite.created_by_name, invite.created_by)} 创建于 ${formatTime(
                invite.created_at
              )}，${formatTime(invite.expires_at)} 过期`}
            />
          </List.Item>
        )}
      />

      <Typography.Text strong>旧版班级 ID</Typography.Text>
      <Space wrap>
        <Typography.Text code copyable={Boolean(joinCode)}>
          {joinCode || "——"}
        </Typography.Text>
        <Switch
          checked={joinCodeEnabled}
          loading={loading === "join-code"}
          onChange={(checked) => void toggleJoinCode(checked)}
        />
        <span>允许用班级 ID 以只读身份加入</span>
        <Popconfirm
          title="刷新班级 ID？"
          description="旧 ID 立即失效，已加入的成员不受影响。"
          okText="刷新"
          onConfirm={() => rotateJoinCode()}
        >
          <Button size="small" loading={loading === "rotate"}>
            刷新 ID
          </Button>
        </Popconfirm>
      </Space>
    </Space>
  )

  const auditTab = (
    <List
      size="small"
      bordered
      loading={loading === "audit"}
      dataSource={audit}
      locale={{ emptyText: <Empty description="暂无操作记录" /> }}
      renderItem={(entry) => (
        <List.Item>
          <List.Item.Meta title={describeAuditEntry(entry)} description={formatTime(entry.created_at)} />
        </List.Item>
      )}
    />
  )

  const tabItems = [
    { key: "members", label: `成员${members.length ? ` (${members.length})` : ""}`, children: membersTab },
    ...(isAdmin
      ? [
          { key: "invites", label: "邀请链接", children: invitesTab },
          { key: "audit", label: "操作记录", children: auditTab },
        ]
      : []),
  ]

  return (
    <Drawer
      title={target ? `${target.name} · 成员与权限` : "成员与权限"}
      open={open}
      onClose={onClose}
      size={560}
      destroyOnHidden
    >
      {contextHolder}
      <Tabs activeKey={activeTab} onChange={setActiveTab} items={tabItems} />
    </Drawer>
  )
}
