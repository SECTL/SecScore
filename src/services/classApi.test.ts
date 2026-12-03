import { describe, expect, it } from "vitest"
import {
  canGrant,
  canManageMember,
  describeAuditEntry,
  grantableRoles,
  isInsufficientRoleError,
  memberName,
  parseInviteToken,
  parseJoinCode,
  roleAtLeast,
  type AuditEntry,
} from "./classApi"

const TOKEN = "QSTAaao-zXpwcIKSs766YtscJ4WffR5860-JDbG-Aq0"

describe("role rules mirror the sync server", () => {
  it("orders roles", () => {
    expect(roleAtLeast("owner", "admin")).toBe(true)
    expect(roleAtLeast("editor", "admin")).toBe(false)
    expect(roleAtLeast("viewer", "viewer")).toBe(true)
    expect(roleAtLeast(null, "viewer")).toBe(false)
  })

  it("limits who can grant which role", () => {
    expect(canGrant("owner", "admin")).toBe(true)
    expect(canGrant("owner", "owner")).toBe(false)
    expect(canGrant("admin", "editor")).toBe(true)
    expect(canGrant("admin", "admin")).toBe(false)
    expect(canGrant("editor", "viewer")).toBe(false)
    expect(grantableRoles("admin")).toEqual(["editor", "viewer"])
    expect(grantableRoles("owner")).toEqual(["admin", "editor", "viewer"])
    expect(grantableRoles("viewer")).toEqual([])
  })

  it("limits who can manage which member", () => {
    expect(canManageMember("owner", "admin")).toBe(true)
    expect(canManageMember("owner", "owner")).toBe(false)
    expect(canManageMember("admin", "viewer")).toBe(true)
    expect(canManageMember("admin", "admin")).toBe(false)
    expect(canManageMember("editor", "viewer")).toBe(false)
  })
})

describe("invite and join input parsing", () => {
  it("accepts bare tokens, web links and desktop deep links", () => {
    expect(TOKEN).toHaveLength(43)
    expect(parseInviteToken(TOKEN)).toBe(TOKEN)
    expect(parseInviteToken(`  https://secscore-api.sectl.cn/invite/${TOKEN}  `)).toBe(TOKEN)
    expect(parseInviteToken(`https://secscore-api.sectl.cn/invite/${TOKEN}?from=qq`)).toBe(TOKEN)
    expect(parseInviteToken(`secscore://invite/${TOKEN}`)).toBe(TOKEN)
    expect(parseInviteToken(`/invite/${TOKEN}`)).toBe(TOKEN)
  })

  it("rejects things that are not invites", () => {
    expect(parseInviteToken("")).toBeNull()
    expect(parseInviteToken("MFZDTW")).toBeNull()
    expect(parseInviteToken(`https://example.com/invite/${TOKEN}extra`)).toBeNull()
    expect(parseInviteToken(`${TOKEN.slice(0, 42)}!`)).toBeNull()
  })

  it("normalizes legacy six-letter class IDs", () => {
    expect(parseJoinCode(" mfzdtw ")).toBe("MFZDTW")
    expect(parseJoinCode("MFZDT")).toBeNull()
    expect(parseJoinCode("MFZDT1")).toBeNull()
  })
})

describe("display helpers", () => {
  it("falls back to a masked user id", () => {
    expect(memberName("  张老师 ", "69cf9938003909dd39cb")).toBe("张老师")
    expect(memberName(null, "69cf9938003909dd39cb")).toBe("用户 69cf…39cb")
  })

  it("detects insufficient role errors", () => {
    expect(isInsufficientRoleError(new Error("insufficient_role: requires owner"))).toBe(true)
    expect(isInsufficientRoleError(new Error("not a member of this class"))).toBe(false)
  })

  it("describes audit entries", () => {
    const base: AuditEntry = {
      id: "1",
      actor: "6a9412570025aed05eb2",
      actor_name: null,
      action: "class_deleted",
      target: null,
      target_name: null,
      detail: {},
      created_at: "2026-12-02T12:12:28Z",
    }
    expect(describeAuditEntry(base)).toBe("用户 6a94…5eb2 删除了班级")
    expect(
      describeAuditEntry({
        ...base,
        actor_name: "班主任",
        action: "role_changed",
        target: "u2",
        target_name: "李老师",
        detail: { from: "viewer", to: "editor" },
      })
    ).toBe("班主任 把 李老师 从只读改为记分员")
    expect(
      describeAuditEntry({
        ...base,
        actor_name: "王同学",
        action: "member_joined",
        detail: { via: "join_code", role: "viewer" },
      })
    ).toBe("王同学 通过班级 ID 加入，角色为只读")
  })
})
