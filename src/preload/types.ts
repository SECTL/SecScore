import { invoke } from "@tauri-apps/api/core"
import { listen, UnlistenFn } from "@tauri-apps/api/event"
import { syncClient } from "../services/syncClient"

const requestSnapshotOnSuccess = <T>(result: T): T => {
  if ((result as any)?.success) syncClient.requestSnapshot()
  return result
}

export interface themeConfig {
  name: string
  id: string
  mode: "light" | "dark"
  config: {
    tdesign: Record<string, string>
    custom: Record<string, string>
  }
}

export interface settingChange {
  key: string
  value: any
  oldValue: any
}

export interface dataUpdatedEvent {
  category?: "events" | "students" | "reasons" | "quick-students" | "all"
  source?: string
}

export interface autoScoreTrigger {
  event: string
  value?: string | null
}

export interface autoScoreAction {
  event: string
  value?: string | null
}

export interface autoScoreExecutionConfig {
  cooldownMinutes?: number | null
  maxRunsPerDay?: number | null
  maxScoreDeltaPerDay?: number | null
  startAt?: string | null
}

export interface autoScoreExecutionBatch {
  id: string
  ruleId: number
  ruleName: string
  runAt: string
  affectedStudents: number
  affectedStudentNames: string[]
  createdEventIds: number[]
  addedStudentTagIds: number[]
  rewardRedemptionIds?: number[]
  scoreDeltaTotal: number
  settled: boolean
  rolledBack: boolean
  rollbackAt?: string | null
}

export interface autoScoreBackfillItem {
  ruleId: number
  runs: number
}

export interface autoScoreBackfillResult {
  appliedRules: number
  appliedRuns: number
  affectedStudents: number
  createdEvents: number
  scoreDeltaTotal: number
}

export interface autoScoreRule {
  id: number
  name: string
  enabled: boolean
  studentNames: string[]
  triggers: autoScoreTrigger[]
  triggerTree?: any | null
  actions: autoScoreAction[]
  execution?: autoScoreExecutionConfig
  lastExecuted?: string | null
}

export type settingsKey =
  | "is_wizard_completed"
  | "log_level"
  | "window_zoom"
  | "search_keyboard_layout"
  | "disable_search_keyboard"
  | "font_family"
  | "themes_custom"
  | "auto_score_enabled"
  | "auto_score_rules"
  | "auto_score_batches"
  | "current_theme_id"
  | "dashboards_config"
  | "pg_connection_string"
  | "pg_connection_status"
  | "mobile_bottom_nav_items"
  | "quick_score_student_ids"
  | "lan_access_enabled"
  | "rest_api_enabled"
  | "rest_api_auth_enabled"

export interface settingsSpec {
  is_wizard_completed: boolean
  log_level: string
  window_zoom: number
  search_keyboard_layout: "t9" | "qwerty26"
  disable_search_keyboard: boolean
  font_family: string
  themes_custom: themeConfig[]
  auto_score_enabled: boolean
  auto_score_rules: autoScoreRule[]
  auto_score_batches: autoScoreExecutionBatch[]
  current_theme_id: string
  dashboards_config: any[]
  pg_connection_string: string
  pg_connection_status: {
    connected: boolean
    type: "sqlite" | "postgresql"
    error?: string
  }
  sync_method: "postgresql" | "sectl_cloud_v2"
  mobile_bottom_nav_items: string[]
  quick_score_student_ids: number[]
  lan_access_enabled: boolean
  rest_api_enabled: boolean
  rest_api_auth_enabled: boolean
}

export interface pluginRuntimeModule {
  id: string
  name: string
  version: string
  description?: string | null
  author?: string | null
  main: string
  code: string
  permissions: string[]
}

export interface httpServerShareUrl {
  ip: string
  url: string
  is_private?: boolean
  is_192_168?: boolean
}

export interface AccountRecord {
  id: string
  kind: "local" | "sectl"
  user_id?: string | null
  name: string
  email?: string | null
  is_active: boolean
}

export interface ClassRecord {
  id: string
  name: string
  kind: "local" | "online"
  remote_id?: string | null
  join_code?: string | null
  status: string
  db_path: string
  is_current: boolean
  is_member: boolean
  /** 当前账号在在线班级中的角色；本地班级或未知时为空。 */
  role?: ClassRole | null
}

export type ClassRole = "owner" | "admin" | "editor" | "viewer"

export interface WorkspaceState {
  current_account_id: string
  current_class_id: string
  accounts: AccountRecord[]
  classes: ClassRecord[]
}

export type UpdateChannel = "stable" | "beta"
export type UpdateSourcePreference = "auto" | "mirror" | "ghproxy" | "github"
export type UpdateSource = "mirror" | "ghproxy" | "github"
export type UpdaterStatus =
  | "idle"
  | "checking"
  | "up_to_date"
  | "available"
  | "downloading"
  | "ready"
  | "error"

export interface UpdaterState {
  supported: boolean
  status: UpdaterStatus
  currentVersion: string
  channel: UpdateChannel
  source: UpdateSourcePreference
  autoUpdate: boolean
  available: {
    version: string
    tag: string
    notes: string | null
    pubDate: string | null
    mandatory: boolean
    releaseUrl: string
  } | null
  progress: { downloaded: number; total: number | null } | null
  activeSource: UpdateSource | null
  lastCheckedAt: string | null
  error: string | null
}

export interface UpdaterConfigPatch {
  channel?: UpdateChannel
  source?: UpdateSourcePreference
  autoUpdate?: boolean
}

const api = {
  workspaceGetState: (): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_get_state"),
  workspaceCreateLocalClass: (
    name: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_create_local_class", { name }),
  workspaceSwitchClass: (
    classId: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_switch_class", { classId }),
  workspaceSwitchAccount: (
    accountId: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_switch_account", { accountId }),
  workspaceUpsertSectlAccount: (
    userId: string,
    name: string,
    email?: string | null
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_upsert_sectl_account", { userId, name, email }),
  workspaceRemoveAccount: (
    accountId: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_remove_account", { accountId }),
  workspaceAddOnlineClass: (
    name: string,
    remoteId: string,
    joinCode: string,
    role?: ClassRole | null
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_add_online_class", { name, remoteId, joinCode, role: role ?? null }),
  workspaceUpsertOnlineClasses: (
    classes: Array<{
      name: string
      remote_id: string
      join_code: string
      status: string
      role?: ClassRole | null
    }>
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_upsert_online_classes", { classes }),
  workspaceUpsertOnlineClass: (
    name: string,
    remoteId: string,
    joinCode: string,
    status: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_upsert_online_class", { name, remoteId, joinCode, status }),
  workspaceMarkClassOnline: (
    classId: string,
    remoteId: string,
    joinCode: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_mark_class_online", { classId, remoteId, joinCode }),
  workspaceRenameClass: (
    classId: string,
    name: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_rename_class", { classId, name }),
  workspaceUpdateClassCode: (
    classId: string,
    joinCode: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_update_class_code", { classId, joinCode }),
  workspaceMarkClassDeleted: (
    classId: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_mark_class_deleted", { classId }),
  workspaceLeaveClass: (
    classId: string
  ): Promise<{ success: boolean; data?: WorkspaceState; message?: string }> =>
    invoke("workspace_leave_class", { classId }),
  onWorkspaceChanged: (callback: (state: WorkspaceState) => void): Promise<UnlistenFn> =>
    listen<WorkspaceState>("workspace:changed", (event) => callback(event.payload)),

  // Theme
  getThemes: (): Promise<{ success: boolean; data: themeConfig[] }> => invoke("theme_list"),
  getCurrentTheme: (): Promise<{ success: boolean; data: themeConfig }> => invoke("theme_current"),
  setTheme: (themeId: string): Promise<{ success: boolean }> => invoke("theme_set", { themeId }),
  saveTheme: (theme: themeConfig): Promise<{ success: boolean }> => invoke("theme_save", { theme }),
  deleteTheme: (themeId: string): Promise<{ success: boolean }> =>
    invoke("theme_delete", { themeId }),
  onThemeChanged: (callback: (theme: themeConfig) => void): Promise<UnlistenFn> => {
    return listen<themeConfig | { theme?: themeConfig }>("theme:updated", (event) => {
      const payload = event.payload as themeConfig | { theme?: themeConfig } | undefined
      const theme =
        payload && typeof payload === "object" && "theme" in payload
          ? payload.theme
          : (payload as themeConfig | undefined)
      if (theme) callback(theme)
    })
  },

  // DB - Student
  queryStudents: (params?: any): Promise<{ success: boolean; data: any[] }> =>
    invoke("student_query", { params }),
  createStudent: (data: {
    name: string
    student_no?: string
    alias?: string
    group_name?: string
  }): Promise<{ success: boolean; data?: number; message?: string }> =>
    invoke("student_create", { data }),
  updateStudent: (id: number, data: any): Promise<{ success: boolean }> =>
    invoke("student_update", { id, data }),
  deleteStudent: (id: number): Promise<{ success: boolean }> => invoke("student_delete", { id }),
  importStudentsFromXlsx: (params: {
    names: string[]
  }): Promise<{ success: boolean; data: { inserted: number; skipped: number; total: number } }> =>
    invoke("student_import_from_xlsx", { params }),
  fetchBanYouCookieWithBrowser: (): Promise<{
    success: boolean
    data?: {
      cookie: string
      count: number
    }
    message?: string
  }> => invoke("student_fetch_banyou_cookie_with_browser"),
  fetchBanYouClassrooms: (params: {
    cookie: string
  }): Promise<{
    success: boolean
    data?: {
      classrooms: Array<{
        classId: string
        classNickName: string
        invitationCode?: string | null
        masterName?: string | null
        studentsNum?: number | null
        praiseCount?: number | null
        classAvatarPath?: string | null
        classAvatarDataUrl?: string | null
        isOwn?: boolean | null
      }>
      administrativeGroups: Array<{
        classId: string
        classNickName: string
        invitationCode?: string | null
        masterName?: string | null
        studentsNum?: number | null
        praiseCount?: number | null
        classAvatarPath?: string | null
        classAvatarDataUrl?: string | null
        isOwn?: boolean | null
      }>
    }
    message?: string
  }> => invoke("student_fetch_banyou_classrooms", { params }),
  fetchBanYouClassroomDetail: (params: {
    cookie: string
    classId: string
    teamPlanId?: number
  }): Promise<{
    success: boolean
    data?: {
      medals: Array<{
        key?: string
        uid?: string
        name: string
        type?: number
        medalType?: number
        value?: number
      }>
      students: Array<{
        studentId: string
        studentName: string
        avatar?: string | null
      }>
      teams: Array<{
        teamId: string
        teamName: string
        students: Array<{
          studentId: string
          studentName: string
        }>
      }>
      ungroupedStudents: Array<{
        studentId: string
        studentName: string
      }>
      teamPlanIdUsed?: number
      teamPlans?: Array<{
        teamPlanId: number
        name?: string
      }>
      teamPlanSource?: string
    }
    message?: string
  }> => invoke("student_fetch_banyou_classroom_detail", { params }),

  // DB - Tags
  tagsGetAll: (): Promise<{ success: boolean; data: any[] }> => invoke("tags_get_all"),
  tagsGetByStudent: (studentId: number): Promise<{ success: boolean; data: any[] }> =>
    invoke("tags_get_by_student", { studentId }),
  tagsCreate: (name: string): Promise<{ success: boolean; data: any }> =>
    invoke<{ success: boolean; data: any }>("tags_create", { name }).then(requestSnapshotOnSuccess),
  tagsDelete: (id: number): Promise<{ success: boolean }> =>
    invoke<{ success: boolean }>("tags_delete", { id }).then(requestSnapshotOnSuccess),
  tagsUpdateStudentTags: (studentId: number, tagIds: number[]): Promise<{ success: boolean }> =>
    invoke<{ success: boolean }>("tags_update_student_tags", { studentId, tagIds }).then(
      requestSnapshotOnSuccess
    ),

  // DB - Reason
  queryReasons: (): Promise<{ success: boolean; data: any[] }> => invoke("reason_query"),
  createReason: (data: any): Promise<{ success: boolean; data?: number; message?: string }> =>
    invoke<{ success: boolean; data?: number; message?: string }>("reason_create", { data }).then(
      requestSnapshotOnSuccess
    ),
  updateReason: (id: number, data: any): Promise<{ success: boolean }> =>
    invoke<{ success: boolean }>("reason_update", { id, data }).then(requestSnapshotOnSuccess),
  deleteReason: (id: number): Promise<{ success: boolean }> =>
    invoke<{ success: boolean }>("reason_delete", { id }).then(requestSnapshotOnSuccess),

  // DB - Reward
  rewardSettingQuery: (): Promise<{ success: boolean; data: any[] }> =>
    invoke("reward_setting_query"),
  rewardSettingCreate: (data: {
    name: string
    cost_points: number
  }): Promise<{ success: boolean; data?: number; message?: string }> =>
    invoke<{ success: boolean; data?: number; message?: string }>("reward_setting_create", {
      data,
    }).then(requestSnapshotOnSuccess),
  rewardSettingUpdate: (id: number, data: any): Promise<{ success: boolean; message?: string }> =>
    invoke<{ success: boolean; message?: string }>("reward_setting_update", { id, data }).then(
      requestSnapshotOnSuccess
    ),
  rewardSettingDelete: (id: number): Promise<{ success: boolean; message?: string }> =>
    invoke<{ success: boolean; message?: string }>("reward_setting_delete", { id }).then(
      requestSnapshotOnSuccess
    ),
  rewardRedeem: async (data: {
    student_name: string
    reward_id: number
  }): Promise<{
    success: boolean
    data?: { redemption_id: number; remaining_reward_points: number }
    message?: string
  }> => {
    const operationId = syncClient.createOperationId()
    const result = await invoke<{
      success: boolean
      data?: { redemption_id: number; remaining_reward_points: number }
      message?: string
    }>("reward_redeem", { data: { ...data, operation_id: operationId } })
    if (result.success) {
      void syncClient.enqueueRewardRedemption({
        student_name: data.student_name,
        reward_id: data.reward_id,
        operation_id: operationId,
      })
    }
    return result
  },
  rewardRedemptionQuery: (params?: {
    limit?: number
  }): Promise<{ success: boolean; data: any[] }> => invoke("reward_redemption_query", { params }),

  // DB - Event
  queryEvents: (params?: { limit?: number }): Promise<{ success: boolean; data: any[] }> =>
    invoke("event_query", { params }),
  createEvent: async (data: {
    student_name?: string
    reason_content?: string
    delta: number
    studentName?: string
    reasonContent?: string
  }): Promise<{ success: boolean; data?: number; message?: string; uuid?: string }> => {
    const normalized = {
      student_name: String(data.student_name ?? data.studentName ?? "").trim(),
      reason_content: String(data.reason_content ?? data.reasonContent ?? "").trim(),
      delta: Number(data.delta),
      operation_id: syncClient.createOperationId(),
    }
    const result = await invoke<{ success: boolean; data?: number; message?: string }>(
      "event_create",
      { data: normalized }
    )
    if (result.success) {
      void syncClient.enqueueScoreAdjustment({
        student_name: normalized.student_name,
        reason_content: normalized.reason_content,
        delta: normalized.delta,
        operation_id: normalized.operation_id,
      })
    }
    return { ...result, uuid: normalized.operation_id }
  },
  syncApplyRemoteOperation: (operation: {
    operation_id: string
    operation_type: string
    payload: Record<string, unknown>
    client_created_at?: string
  }): Promise<{ success: boolean; message?: string }> =>
    invoke("sync_apply_remote_operation", { operation }),
  syncApplySnapshot: (
    snapshot: Record<string, unknown>
  ): Promise<{ success: boolean; message?: string }> => invoke("sync_apply_snapshot", { snapshot }),
  deleteEvent: async (
    uuid: string
  ): Promise<{ success: boolean; message?: string; data?: { uuid: string } }> => {
    const result = await invoke<{
      success: boolean
      message?: string
      data?: { uuid: string; student_name: string; delta: number }
    }>("event_delete", { uuid })
    // 撤销必须作为同步操作上报，否则云端快照仍保留这条记录，
    // 下一次拉取快照时会按 uuid 把它重新插回本地。
    if (result.success && result.data) {
      void syncClient.enqueueEventRevoke({
        event_uuid: result.data.uuid,
        student_name: result.data.student_name,
        delta: result.data.delta,
      })
    }
    return result
  },
  queryEventsByStudent: (params: {
    student_name?: string
    limit?: number
    start_time?: string
    studentName?: string
    startTime?: string
  }): Promise<{ success: boolean; data: any[] }> =>
    invoke("event_query_by_student", {
      params: {
        student_name: String(params.student_name ?? params.studentName ?? "").trim(),
        limit: params.limit,
        start_time: params.start_time ?? params.startTime,
      },
    }),
  queryLeaderboard: (params: {
    range: "today" | "week" | "month"
  }): Promise<{ success: boolean; data: { startTime: string; rows: any[] } }> =>
    invoke("leaderboard_query", { params }),
  queryGroupScores: (): Promise<{
    success: boolean
    data: Array<{ group_name: string; score: number }>
  }> => invoke("group_score_query"),
  createGroupScore: (data: {
    group_name: string
    delta: number
    reason_content: string
  }): Promise<{ success: boolean; data?: number; message?: string }> =>
    invoke<{ success: boolean; data?: number; message?: string }>("group_score_create", {
      data,
    }).then(requestSnapshotOnSuccess),
  renameGroupScore: (data: {
    old_name: string
    new_name: string
  }): Promise<{ success: boolean; message?: string }> => invoke("group_score_rename", { data }),
  boardQuerySql: (params: {
    sql: string
    limit?: number
  }): Promise<{ success: boolean; data: any[]; message?: string }> =>
    invoke("board_query_sql", { params }),
  boardGetConfigs: (): Promise<{ success: boolean; data: any[]; message?: string }> =>
    invoke("board_get_configs"),
  boardSaveConfigs: (configs: any[]): Promise<{ success: boolean; message?: string }> =>
    invoke<{ success: boolean; message?: string }>("board_save_configs", { configs }).then(
      requestSnapshotOnSuccess
    ),

  // Settlement
  querySettlements: (): Promise<{ success: boolean; data: any[] }> => invoke("db_settlement_query"),
  createSettlement: (): Promise<{ success: boolean; data: any }> => invoke("db_settlement_create"),
  querySettlementLeaderboard: (params: {
    settlementId: number
  }): Promise<{ success: boolean; data: any }> => invoke("db_settlement_leaderboard", { params }),

  // Auto Score
  autoScoreGetRules: (): Promise<{
    success: boolean
    data?: autoScoreRule[]
    message?: string
  }> => invoke("auto_score_get_rules"),
  autoScoreAddRule: (rule: {
    name: string
    enabled: boolean
    studentNames: string[]
    triggers: autoScoreTrigger[]
    triggerTree?: any | null
    actions: autoScoreAction[]
    execution?: autoScoreExecutionConfig
  }): Promise<{ success: boolean; data?: number; message?: string }> =>
    invoke<{ success: boolean; data?: number; message?: string }>("auto_score_add_rule", {
      rule,
    }).then(requestSnapshotOnSuccess),
  autoScoreUpdateRule: (rule: {
    id: number
    name: string
    enabled: boolean
    studentNames: string[]
    triggers: autoScoreTrigger[]
    triggerTree?: any | null
    actions: autoScoreAction[]
    execution?: autoScoreExecutionConfig
  }): Promise<{ success: boolean; data?: boolean; message?: string }> =>
    invoke<{ success: boolean; data?: boolean; message?: string }>("auto_score_update_rule", {
      rule,
    }).then(requestSnapshotOnSuccess),
  autoScoreDeleteRule: (
    ruleId: number
  ): Promise<{ success: boolean; data?: boolean; message?: string }> =>
    invoke<{ success: boolean; data?: boolean; message?: string }>("auto_score_delete_rule", {
      ruleId,
    }).then(requestSnapshotOnSuccess),
  autoScoreToggleRule: (params: {
    ruleId: number
    enabled: boolean
  }): Promise<{ success: boolean; data?: boolean; message?: string }> =>
    invoke<{ success: boolean; data?: boolean; message?: string }>("auto_score_toggle_rule", {
      params,
    }).then(requestSnapshotOnSuccess),
  autoScoreGetStatus: (): Promise<{
    success: boolean
    data?: {
      enabled: boolean
    }
    message?: string
  }> => invoke("auto_score_get_status"),
  autoScoreSortRules: (
    ruleIds: number[]
  ): Promise<{ success: boolean; data?: boolean; message?: string }> =>
    invoke<{ success: boolean; data?: boolean; message?: string }>("auto_score_sort_rules", {
      ruleIds,
    }).then(requestSnapshotOnSuccess),
  autoScoreQueryBatches: (): Promise<{
    success: boolean
    data?: autoScoreExecutionBatch[]
    message?: string
  }> => invoke("auto_score_query_batches"),
  autoScoreRollbackBatch: (params: {
    batchId: string
  }): Promise<{ success: boolean; data?: autoScoreExecutionBatch; message?: string }> =>
    invoke<{ success: boolean; data?: autoScoreExecutionBatch; message?: string }>(
      "auto_score_rollback_batch",
      { params }
    ).then(requestSnapshotOnSuccess),
  autoScoreApplyBackfill: (params: {
    items: autoScoreBackfillItem[]
  }): Promise<{ success: boolean; data?: autoScoreBackfillResult; message?: string }> =>
    invoke<{ success: boolean; data?: autoScoreBackfillResult; message?: string }>(
      "auto_score_apply_backfill",
      { params }
    ).then(requestSnapshotOnSuccess),

  // Settings & Sync
  getAllSettings: (): Promise<{ success: boolean; data: settingsSpec }> =>
    invoke("settings_get_all"),
  getSetting: <K extends settingsKey>(
    key: K
  ): Promise<{ success: boolean; data: settingsSpec[K] }> => invoke("settings_get", { key }),
  setSetting: <K extends settingsKey>(
    key: K,
    value: settingsSpec[K]
  ): Promise<{ success: boolean }> =>
    invoke<{ success: boolean }>("settings_set", { key, value }).then((result) => {
      if (result.success) syncClient.requestSnapshot()
      return result
    }),
  getSystemFonts: (): Promise<{ success: boolean; data: string[]; message?: string }> =>
    invoke("settings_get_system_fonts"),
  onSettingChanged: (callback: (change: settingChange) => void): Promise<UnlistenFn> => {
    return listen<settingChange>("settings:changed", (event) => {
      callback(event.payload)
    })
  },

  // Auth & Security
  authGetStatus: (): Promise<{
    success: boolean
    data: {
      permission: string
      hasAdminPassword: boolean
      hasPointsPassword: boolean
      hasRecoveryString: boolean
    }
  }> => invoke("auth_get_status"),
  authLogin: (
    password: string
  ): Promise<{ success: boolean; data?: { permission: string }; message?: string }> =>
    invoke("auth_login", { password }),
  authLogout: (): Promise<{ success: boolean; data: { permission: string } }> =>
    invoke("auth_logout"),
  authSetPasswords: (payload: {
    adminPassword?: string | null
    pointsPassword?: string | null
  }): Promise<{ success: boolean; data?: { recoveryString: string }; message?: string }> =>
    invoke("auth_set_passwords", payload),
  authGenerateRecovery: (): Promise<{ success: boolean; data: { recoveryString: string } }> =>
    invoke("auth_generate_recovery"),
  authResetByRecovery: (
    recoveryString: string
  ): Promise<{ success: boolean; data?: { recoveryString: string }; message?: string }> =>
    invoke("auth_reset_by_recovery", { recoveryString }),
  authClearAll: (): Promise<{ success: boolean }> => invoke("auth_clear_all"),

  // OAuth
  oauthGetAuthorizationUrl: (
    platformId: string,
    callbackUrl: string,
    state?: string
  ): Promise<{
    success: boolean
    data: {
      url: string
      state: string
      code_verifier: string
    }
    message?: string
  }> => invoke("oauth_get_authorization_url", { platformId, callbackUrl, state }),
  oauthExchangeCode: (
    code: string,
    platformId: string,
    callbackUrl: string,
    codeVerifier: string
  ): Promise<{
    success: boolean
    data: {
      access_token: string
      refresh_token: string
      token_type: string
      expires_in: number
    }
    message?: string
  }> => invoke("oauth_exchange_code", { code, platformId, callbackUrl, codeVerifier }),
  oauthGetUserInfo: (
    accessToken: string
  ): Promise<{
    success: boolean
    data: {
      user_id: string
      email: string
      name: string
      github_username?: string
      permission: number
    }
    message?: string
  }> => invoke("oauth_get_user_info", { accessToken }),
  oauthRefreshToken: (
    refreshToken: string,
    platformId: string
  ): Promise<{
    success: boolean
    data: {
      access_token: string
      refresh_token: string
      token_type: string
      expires_in: number
    }
    message?: string
  }> => invoke("oauth_refresh_token", { refreshToken, platformId }),
  oauthRevokeToken: (
    token: string,
    tokenTypeHint: string | null,
    platformId: string
  ): Promise<{
    success: boolean
    message?: string
  }> =>
    invoke("oauth_revoke_token", {
      token,
      tokenTypeHint,
      platformId,
    }),
  oauthIntrospectToken: (
    token: string,
    platformId: string
  ): Promise<{
    success: boolean
    data: {
      active: boolean
      scope?: string
      client_id?: string
      username?: string
      token_type?: string
      exp?: number
      iat?: number
      sub?: string
      aud?: string
      iss?: string
    }
    message?: string
  }> =>
    invoke("oauth_introspect_token", {
      token,
      platformId,
    }),
  oauthStartCallbackServer: (): Promise<{
    success: boolean
    data: {
      url: string
      port: number
    }
    message?: string
  }> => invoke("oauth_start_callback_server"),
  oauthOpenBrowser: (url: string): Promise<{ success: boolean; message?: string }> =>
    invoke("oauth_open_browser", { url }),
  oauthLogError: (message: string): Promise<{ success: boolean; message?: string }> =>
    invoke("oauth_log_error", { message }),
  oauthStopCallbackServer: (): Promise<{
    success: boolean
    message?: string
  }> => invoke("oauth_stop_callback_server"),
  onOAuthCallback: (
    callback: (payload: {
      code?: string | null
      state?: string | null
      error?: string | null
      error_description?: string | null
    }) => void
  ): Promise<UnlistenFn> => {
    return listen<{
      code?: string | null
      state?: string | null
      error?: string | null
      error_description?: string | null
    }>("oauth-callback", (event) => {
      callback(event.payload || {})
    })
  },
  oauthReportOnline: (
    platformId: string,
    deviceType: string,
    customData?: any
  ): Promise<{
    success: boolean
    data: {
      success: boolean
      message: string
    }
    message?: string
  }> => invoke("oauth_report_online", { platformId, deviceType, customData }),
  oauthGetDeviceUuid: (): Promise<{
    success: boolean
    data: string
    message?: string
  }> => invoke("oauth_get_device_uuid"),
  oauthGetStorageUsage: (
    accessToken: string,
    platformId: string,
    userId: string
  ): Promise<{
    success: boolean
    data: {
      used_storage: number
      used_storage_formatted: string
      total_storage: number
      total_storage_formatted: string
      available_storage: number
      available_storage_formatted: string
      percentage: number
      file_count: number
    }
    message?: string
  }> => invoke("oauth_get_storage_usage", { accessToken, platformId, userId }),
  oauthSaveLoginState: (state: {
    access_token: string
    refresh_token: string
    token_type: string
    expires_in: number
    user_id: string
    email: string
    name: string
    github_username?: string
    login_time: string
  }): Promise<{
    success: boolean
    message?: string
  }> => invoke("oauth_save_login_state", { stateData: state }),
  oauthLoadLoginState: (): Promise<{
    success: boolean
    data?: {
      access_token: string
      refresh_token: string
      token_type: string
      expires_in: number
      user_id: string
      email: string
      name: string
      github_username?: string
      login_time: string
    } | null
    message?: string
  }> => invoke("oauth_load_login_state"),
  oauthClearLoginState: (): Promise<{
    success: boolean
    message?: string
  }> => invoke("oauth_clear_login_state"),

  // Data import/export
  exportDataJson: (): Promise<{ success: boolean; data: string }> => invoke("data_export_json"),
  importDataJson: (jsonText: string): Promise<{ success: boolean }> =>
    invoke("data_import_json", { jsonText }),

  // Window
  windowMinimize: (): Promise<void> => invoke("window_minimize"),
  windowMaximize: (): Promise<boolean> => invoke("window_maximize"),
  windowClose: (): Promise<void> => invoke("window_close"),
  windowIsMaximized: (): Promise<boolean> => invoke("window_is_maximized"),
  openManagementWindow: (): Promise<void> => invoke("window_open_management"),
  openReportWindow: (): Promise<void> => invoke("window_open_report"),
  startDraggingWindow: (): Promise<void> => invoke("window_start_dragging"),
  toggleDevTools: (): Promise<void> => invoke("toggle_devtools"),
  windowResize: (width: number, height: number): Promise<void> =>
    invoke("window_resize", { width, height }),
  windowSetResizable: (resizable: boolean): Promise<void> =>
    invoke("window_set_resizable", { resizable }),
  onWindowMaximizedChanged: (callback: (maximized: boolean) => void): Promise<UnlistenFn> => {
    return listen<boolean>("window:maximized-changed", (event) => {
      callback(event.payload)
    })
  },
  onNavigate: (callback: (route: string) => void): Promise<UnlistenFn> => {
    return listen<string>("app:navigate", (event) => {
      callback(event.payload)
    })
  },
  onDataUpdated: (callback: (payload: dataUpdatedEvent) => void): Promise<UnlistenFn> => {
    return listen<dataUpdatedEvent>("ss:data-updated", (event) => {
      callback(event.payload || {})
    })
  },
  /** 取走原生层缓存的班级邀请深链接（secscore://invite/<token>）。 */
  deepLinkTakePendingInvites: (): Promise<string[]> => invoke("deep_link_take_pending_invites"),
  onDeepLink: (callback: (url: string) => void): Promise<UnlistenFn> => {
    return listen<string>("deep-link://new-url", (event) => {
      callback(event.payload)
    })
  },

  // Logger
  queryLogs: (
    input?: number | { lines?: number }
  ): Promise<{ success: boolean; data: string[] }> => {
    const lines = typeof input === "number" ? input : input?.lines
    return invoke("log_query", { lines })
  },
  clearLogs: (): Promise<{ success: boolean }> => invoke("log_clear"),
  setLogLevel: (level: string): Promise<{ success: boolean }> => invoke("log_set_level", { level }),
  writeLog: (payload: {
    level: string
    message: string
    meta?: any
  }): Promise<{ success: boolean }> => invoke("log_write", { payload }),

  // Database Connection
  dbTestConnection: (
    connectionString: string
  ): Promise<{ success: boolean; data: { success: boolean; error?: string } }> =>
    invoke("db_test_connection", { connectionString }),
  dbSwitchConnection: (
    connectionString: string
  ): Promise<{ success: boolean; data: { type: "sqlite" | "postgresql" } }> =>
    invoke("db_switch_connection", { connectionString }),
  dbUseLocalSqlite: (): Promise<{
    success: boolean
    data: { type: "sqlite" }
    message?: string
  }> => invoke("db_use_local_sqlite"),
  dbGetStatus: (): Promise<{
    success: boolean
    data: { type: string; connected: boolean; error?: string }
  }> => invoke("db_get_status"),
  dbSync: (): Promise<{ success: boolean; data: { success: boolean; message?: string } }> =>
    invoke("db_sync"),
  dbSyncPreview: (): Promise<{
    success: boolean
    data: {
      can_sync: boolean
      need_sync: boolean
      local_only: number
      remote_only: number
      conflicts: Array<{
        table: string
        key: string
        local_summary: string
        remote_summary: string
      }>
      message?: string
    }
  }> => invoke("db_sync_preview"),
  dbSyncApply: (
    strategy: "keep_local" | "keep_remote"
  ): Promise<{
    success: boolean
    data: { success: boolean; synced_records: number; resolved_conflicts: number; message?: string }
  }> => invoke("db_sync_apply", { strategy }),

  // HTTP Server
  httpServerStart: (config?: {
    port?: number
    host?: string
    api_port?: number
    corsOrigin?: string
  }): Promise<{
    success: boolean
    data: {
      url: string
      api_url?: string
      share_url?: string
      share_urls?: httpServerShareUrl[]
      token?: string
      config: any
    }
    message?: string
  }> => invoke("http_server_start", { config }),
  httpServerRefreshToken: (): Promise<{
    success: boolean
    data?: {
      url: string
      api_url?: string
      share_url?: string
      share_urls?: httpServerShareUrl[]
      token?: string
      config: any
    }
    message?: string
  }> => invoke("http_server_refresh_token"),
  httpServerStop: (): Promise<{ success: boolean }> => invoke("http_server_stop"),
  httpServerStatus: (): Promise<{
    success: boolean
    data: {
      is_running?: boolean
      isRunning?: boolean
      config?: any
      url?: string
      api_url?: string
      share_url?: string
      share_urls?: httpServerShareUrl[]
      token?: string
    }
  }> => invoke("http_server_status"),

  // REST API
  restApiStart: (): Promise<{
    success: boolean
    data?: {
      is_running: boolean
      host: string
      port: number
      url: string
      auth_enabled: boolean
      token_configured: boolean
      token?: string | null
    }
    message?: string
  }> => invoke("rest_api_start"),
  restApiStop: (): Promise<{
    success: boolean
    data?: {
      is_running: boolean
      host: string
      port: number
      url: string
      auth_enabled: boolean
      token_configured: boolean
      token?: string | null
    }
    message?: string
  }> => invoke("rest_api_stop"),
  restApiStatus: (): Promise<{
    success: boolean
    data?: {
      is_running: boolean
      host: string
      port: number
      url: string
      auth_enabled: boolean
      token_configured: boolean
      token?: string | null
    }
    message?: string
  }> => invoke("rest_api_status"),
  restApiGenerateToken: (): Promise<{
    success: boolean
    data?: {
      is_running: boolean
      host: string
      port: number
      url: string
      auth_enabled: boolean
      token_configured: boolean
      token?: string | null
    }
    message?: string
  }> => invoke("rest_api_generate_token"),
  quickStudentRemove: (studentId: number): Promise<{ success: boolean; message?: string }> =>
    invoke("quick_student_remove", { studentId }),

  // MCP Server
  mcpServerStart: (config?: {
    port?: number
    host?: string
  }): Promise<{
    success: boolean
    data?: { url: string; config: { port: number; host: string } }
  }> => invoke("mcp_server_start", { config }),
  mcpServerStop: (): Promise<{ success: boolean }> => invoke("mcp_server_stop"),
  mcpServerStatus: (): Promise<{
    success: boolean
    data?: {
      is_running: boolean
      config: { port: number; host: string }
      url?: string | null
    }
  }> => invoke("mcp_server_status"),

  // File System
  fsGetConfigStructure: (): Promise<{
    success: boolean
    data: { configRoot: string; automatic: string; script: string }
  }> => invoke("fs_get_config_structure"),
  fsReadJson: (
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean; data: any }> => invoke("fs_read_json", { relativePath, folder }),
  fsWriteJson: (
    relativePath: string,
    data: any,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean }> => invoke("fs_write_json", { relativePath, data, folder }),
  fsReadText: (
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean; data: string }> =>
    invoke("fs_read_text", { relativePath, folder }),
  fsWriteText: (
    content: string,
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean }> => invoke("fs_write_text", { content, relativePath, folder }),
  fsDeleteFile: (
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean }> => invoke("fs_delete_file", { relativePath, folder }),
  fsListFiles: (folder?: "automatic" | "script"): Promise<{ success: boolean; data: any[] }> =>
    invoke("fs_list_files", { folder }),
  fsFileExists: (
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean; data: boolean }> =>
    invoke("fs_file_exists", { relativePath, folder }),
  fsOpenPath: (
    relativePath: string,
    folder?: "automatic" | "script"
  ): Promise<{ success: boolean; message?: string }> =>
    invoke("fs_open_path", { relativePath, folder }),

  // App
  registerUrlProtocol: (): Promise<{
    success: boolean
    data?: { registered: boolean }
    message?: string
  }> => invoke("register_url_protocol"),
  checkUrlProtocolStatus: (): Promise<{
    success: boolean
    data?: {
      registered: boolean
      protocol: string
      platform: string
      details: string
    }
    message?: string
  }> => invoke("check_url_protocol_status"),
  unregisterUrlProtocol: (): Promise<{
    success: boolean
    data?: { registered: boolean }
    message?: string
  }> => invoke("unregister_url_protocol"),
  checkElevation: (): Promise<{
    success: boolean
    data?: { is_elevated: boolean; platform: string; can_request_elevation: boolean }
    message?: string
  }> => invoke("check_elevation"),
  requestElevation: (): Promise<{
    success: boolean
    message?: string
  }> => invoke("request_elevation"),
  appQuit: (): Promise<void> => invoke("app_quit"),
  appRestart: (): Promise<void> => invoke("app_restart"),

  // Updater
  updaterGetState: (): Promise<{ success: boolean; data?: UpdaterState; message?: string }> =>
    invoke("updater_get_state"),
  updaterCheck: (): Promise<{ success: boolean; data?: UpdaterState; message?: string }> =>
    invoke("updater_check"),
  updaterSetConfig: (
    patch: UpdaterConfigPatch
  ): Promise<{ success: boolean; data?: UpdaterState; message?: string }> =>
    invoke("updater_set_config", { patch }),
  updaterInstallNow: (): Promise<{ success: boolean; message?: string }> =>
    invoke("updater_install_now"),
  onUpdaterState: (callback: (state: UpdaterState) => void): Promise<UnlistenFn> =>
    listen<UpdaterState>("updater://state", (event) => callback(event.payload)),

  // Plugin
  pluginGetAll: (): Promise<{
    success: boolean
    data?: any[]
    message?: string
  }> => invoke("plugin_get_all"),
  pluginGet: (
    pluginId: string
  ): Promise<{
    success: boolean
    data?: any
    message?: string
  }> => invoke("plugin_get", { pluginId }),
  pluginGetStats: (): Promise<{
    success: boolean
    data?: {
      total_plugins: number
      enabled_plugins: number
      disabled_plugins: number
    }
    message?: string
  }> => invoke("plugin_get_stats"),
  pluginToggle: (
    pluginId: string,
    enabled: boolean
  ): Promise<{
    success: boolean
    message?: string
  }> => invoke("plugin_toggle", { pluginId, enabled }),
  pluginInstall: (
    manifest: any,
    pluginDir: string
  ): Promise<{
    success: boolean
    data?: any
    message?: string
  }> => invoke("plugin_install", { manifest, pluginDir }),
  pluginUninstall: (
    pluginId: string
  ): Promise<{
    success: boolean
    message?: string
  }> => invoke("plugin_uninstall", { pluginId }),
  pluginLoadManifest: (
    path: string
  ): Promise<{
    success: boolean
    data?: any
    message?: string
  }> => invoke("plugin_load_manifest", { path }),
  pluginGetDir: (
    pluginId: string
  ): Promise<{
    success: boolean
    data?: string
    message?: string
  }> => invoke("plugin_get_dir", { pluginId }),
  pluginGetList: (): Promise<{
    success: boolean
    data?: any[]
    message?: string
  }> => invoke("plugin_get_list"),
  pluginGetRuntimeModules: (): Promise<{
    success: boolean
    data?: pluginRuntimeModule[]
    message?: string
  }> => invoke("plugin_get_runtime_modules"),

  // Generic invoke wrapper for backward compatibility with callers using `api.invoke`
  invoke: async (channel: string): Promise<any> => {
    switch (channel) {
      default:
        throw new Error(`Unsupported legacy invoke channel: ${channel}`)
    }
  },
}

export const READ_ONLY_CLASS_MESSAGE =
  "你是该班级的只读成员，不能修改班级数据。如需记分请联系班级管理员调整角色。"

// 当前班级是否只读（viewer）。写操作前检查；短暂缓存避免批量加分时反复查询目录库。
const READ_ONLY_CACHE_MS = 3000
let readOnlyCache: { value: boolean; at: number } | null = null

const isCurrentClassReadOnly = async (): Promise<boolean> => {
  if (readOnlyCache && Date.now() - readOnlyCache.at < READ_ONLY_CACHE_MS) {
    return readOnlyCache.value
  }
  let value = false
  try {
    const result = await invoke<{ success: boolean; data?: WorkspaceState }>("workspace_get_state")
    const current = result?.data?.classes?.find((item) => item.is_current)
    value = current?.role === "viewer"
  } catch {
    // 读取失败时不阻断本地操作，服务器仍会拒绝只读成员的写入。
    value = false
  }
  readOnlyCache = { value, at: Date.now() }
  return value
}

try {
  void listen("workspace:changed", () => {
    readOnlyCache = null
  }).catch(() => void 0)
} catch {
  // 非 Tauri 环境没有事件通道。
}

/** 会修改班级业务数据的接口：只读成员调用时直接返回失败，不写本地库也不进入同步队列。 */
const READ_ONLY_GUARDED_METHODS = [
  "createStudent",
  "updateStudent",
  "deleteStudent",
  "importStudentsFromXlsx",
  "tagsCreate",
  "tagsDelete",
  "tagsUpdateStudentTags",
  "createReason",
  "updateReason",
  "deleteReason",
  "rewardSettingCreate",
  "rewardSettingUpdate",
  "rewardSettingDelete",
  "rewardRedeem",
  "createEvent",
  "deleteEvent",
  "createGroupScore",
  "renameGroupScore",
  "boardSaveConfigs",
  "createSettlement",
  "autoScoreAddRule",
  "autoScoreUpdateRule",
  "autoScoreDeleteRule",
  "autoScoreToggleRule",
  "autoScoreSortRules",
  "autoScoreRollbackBatch",
  "autoScoreApplyBackfill",
  "importDataJson",
] as const satisfies ReadonlyArray<keyof typeof api>

for (const method of READ_ONLY_GUARDED_METHODS) {
  const original = api[method] as (...args: unknown[]) => Promise<unknown>
  ;(api as Record<string, unknown>)[method] = async (...args: unknown[]) => {
    if (await isCurrentClassReadOnly()) {
      return { success: false, message: READ_ONLY_CLASS_MESSAGE }
    }
    return original(...args)
  }
}

export default api
export { api }
