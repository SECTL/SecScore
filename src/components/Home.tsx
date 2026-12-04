import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useCallback,
  useDeferredValue,
  useMemo,
  useRef,
} from "react"
import {
  Card,
  Space,
  Button,
  Tag,
  Input,
  Select,
  Modal,
  Drawer,
  message,
  InputNumber,
  DatePicker,
  Divider,
  Dropdown,
  Popover,
  Tooltip,
  type InputRef,
} from "antd"
import {
  SearchOutlined,
  DeleteOutlined,
  UndoOutlined,
  UploadOutlined,
  CopyOutlined,
  MenuOutlined,
  LockOutlined,
  UnlockOutlined,
  MinusOutlined,
  PlusOutlined,
  CloseOutlined,
  UserOutlined,
  AppstoreOutlined,
  CheckSquareOutlined,
  PlusCircleOutlined,
  SettingOutlined,
} from "@ant-design/icons"
import { useNavigate } from "react-router-dom"
import { useTranslation } from "react-i18next"
import { pinyin } from "pinyin-pro"
import dayjs from "dayjs"
import { getAvatarFromExtraJson, setAvatarInExtraJson } from "../utils/studentAvatar"
import { matchStudentSearch, splitStudentAliases } from "../utils/studentSearch"
import { useResponsive } from "../hooks/useResponsive"

/** 触屏长按判定时长(ms)。 */
const LONG_PRESS_DELAY_MS = 450
/** 手指移动超过该距离(px)即视为滚动/拖动而非长按。 */
const LONG_PRESS_MOVE_SLOP_PX = 10
const MAX_STUDENT_MULTIPLIER = 999

interface student {
  id: number
  name: string
  student_no?: string | null
  alias?: string | null
  group_name?: string | null
  score: number
  reward_points: number
  extra_json?: string | null
  avatarUrl?: string | null
  pinyinName?: string
  pinyinFirst?: string
  pinyinInitials?: string
  groupScoreExcluded?: boolean
}

const isGroupScoreExcluded = (extraJson?: string | null) => {
  if (!extraJson) return false
  try {
    const parsed = JSON.parse(extraJson)
    return Boolean(parsed && typeof parsed === "object" && parsed.groupScoreExcluded === true)
  } catch {
    return false
  }
}

// 记录"上一步操作"产生的全部积分事件。一次批量加分 = N 条事件，
// 撤销时要一起撤掉，只删最后一条会让其余学生留在加分状态。
const LAST_OPERATION_UUIDS_KEY = "ss_last_operation_uuids"

const classScopedKey = (key: string) => {
  let classId = "default"
  try {
    classId = localStorage.getItem("ss_current_class_id") || "default"
  } catch {
    /* 存储不可用时退化为全局键 */
  }
  return `${key}:${classId}`
}

const saveLastOperationUuids = (uuids: string[]) => {
  try {
    if (uuids.length === 0) localStorage.removeItem(classScopedKey(LAST_OPERATION_UUIDS_KEY))
    else
      localStorage.setItem(classScopedKey(LAST_OPERATION_UUIDS_KEY), JSON.stringify(uuids.slice(-200)))
  } catch {
    /* 存储配额不足时放弃，撤销退化为只撤最新一条 */
  }
}

const readLastOperationUuids = (): string[] => {
  try {
    const raw = localStorage.getItem(classScopedKey(LAST_OPERATION_UUIDS_KEY))
    const parsed = raw ? JSON.parse(raw) : []
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : []
  } catch {
    return []
  }
}

interface reason {
  id: number
  content: string
  delta: number
  category: string
}

interface scoreEvent {
  id: number
  uuid: string
  student_name: string
  reason_content: string
  delta: number
  val_prev: number
  val_curr: number
  event_time: string
}

interface rewardSetting {
  id: number
  name: string
  cost_points: number
}

interface operationMorphElementRects {
  avatar: DOMRect | null
  name: DOMRect | null
  score: DOMRect | null
  avatarBorderRadius: string | null
  surfaceBorderRadius: string | null
}

interface operationScrollbarState {
  visible: boolean
  left: number
  top: number
  height: number
  thumbTop: number
  thumbHeight: number
}

const getOperationElementMorph = (targetRect: DOMRect, sourceRect: DOMRect) => {
  const translateX = sourceRect.left - targetRect.left
  const translateY = sourceRect.top - targetRect.top
  const scale = sourceRect.height / Math.max(1, targetRect.height)
  return {
    transform: `translate3d(${translateX}px, ${translateY}px, 0) scale(${scale})`,
    translateX,
    translateY,
    scale,
  }
}

const getCompensatedBorderRadius = (borderRadius: string, scale: number) => {
  const value = Number.parseFloat(borderRadius)
  if (!Number.isFinite(value) || scale <= 0) return borderRadius
  return `${value / scale}px`
}

type SortType = "alphabet" | "surname" | "group" | "score"
type LayoutType = "grouped" | "squareGrid" | "largeAvatar"
type SearchKeyboardLayout = "t9" | "qwerty26"
type HomeCardStatKey = "score" | "today" | "week" | "month" | "period"
type HomePeriodMode = "week" | "month" | "custom"
type HomeGroupStatKey =
  | "total"
  | "average"
  | "weekTotal"
  | "weekAverage"
  | "periodTotal"
  | "periodAverage"
  | "groupScore"
  | "groupPeriodScore"

const HOME_CARD_STATS_STORAGE_KEY = "ss_home_card_show_stats"
const HOME_GROUP_STATS_STORAGE_KEY = "ss_home_group_show_stats"
const HOME_SORT_STORAGE_KEY = "ss_home_sort_type"
const HOME_LAYOUT_STORAGE_KEY = "ss_home_layout_type"
const HOME_PERIOD_RANGE_STORAGE_KEY = "ss_home_period_range"
const HOME_PERIOD_MODE_STORAGE_KEY = "ss_home_period_mode"
const HOME_SORT_TYPES = new Set<SortType>(["alphabet", "surname", "group", "score"])
const HOME_LAYOUT_TYPES = new Set<LayoutType>(["grouped", "squareGrid", "largeAvatar"])
const HOME_CARD_STAT_OPTIONS: { value: HomeCardStatKey; label: string }[] = [
  { value: "score", label: "总分" },
  { value: "today", label: "今日" },
  { value: "week", label: "本周" },
  { value: "month", label: "本月" },
  { value: "period", label: "本期" },
]
const ALLOWED_HOME_CARD_STATS = new Set<HomeCardStatKey>(
  HOME_CARD_STAT_OPTIONS.map((option) => option.value)
)
const HOME_GROUP_STAT_OPTIONS: { value: HomeGroupStatKey; label: string }[] = [
  { value: "total", label: "总总分" },
  { value: "average", label: "总平均分" },
  { value: "weekTotal", label: "周总分" },
  { value: "weekAverage", label: "周平均分" },
  { value: "periodTotal", label: "本期总分" },
  { value: "periodAverage", label: "本期平均分" },
  { value: "groupScore", label: "小组积分" },
  { value: "groupPeriodScore", label: "期小组积分" },
]
const ALLOWED_HOME_GROUP_STATS = new Set<HomeGroupStatKey>(
  HOME_GROUP_STAT_OPTIONS.map((option) => option.value)
)
const DEFAULT_HOME_GROUP_STATS: HomeGroupStatKey[] = ["total", "average", "groupScore"]

const isHomeDate = (value: unknown): value is string => {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const [year, month, day] = value.split("-").map(Number)
  const parsed = new Date(year, month - 1, day)
  return (
    parsed.getFullYear() === year && parsed.getMonth() === month - 1 && parsed.getDate() === day
  )
}

const isValidHomePeriodRange = (value: unknown): value is [string, string] => {
  return (
    Array.isArray(value) && isHomeDate(value[0]) && isHomeDate(value[1]) && value[0] <= value[1]
  )
}

const loadHomePeriodRange = (): [string, string] => {
  const today = dayjs().format("YYYY-MM-DD")
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(HOME_PERIOD_RANGE_STORAGE_KEY) || "null"
    )
    if (isValidHomePeriodRange(parsed)) return parsed
  } catch {
    // 忽略损坏或不可用的本地值
  }
  return [today, today]
}

const T9_KEY_MAP: Record<string, string> = {
  a: "2",
  b: "2",
  c: "2",
  d: "3",
  e: "3",
  f: "3",
  g: "4",
  h: "4",
  i: "4",
  j: "5",
  k: "5",
  l: "5",
  m: "6",
  n: "6",
  o: "6",
  p: "7",
  q: "7",
  r: "7",
  s: "7",
  t: "8",
  u: "8",
  v: "8",
  w: "9",
  x: "9",
  y: "9",
  z: "9",
}

interface HomeProps {
  canEdit: boolean
  isPortraitMode?: boolean
  immersiveMode?: boolean
  permission?: "admin" | "points" | "view"
  hasAnyPassword?: boolean
  onLock?: () => void
  onUnlock?: () => void
}

export const Home: React.FC<HomeProps> = ({
  canEdit,
  isPortraitMode = false,
  immersiveMode = false,
  permission = "admin",
  hasAnyPassword = false,
  onLock,
  onUnlock,
}) => {
  const { t } = useTranslation()
  const navigate = useNavigate()
  // 只读（view）时底栏不提供写操作入口：撤销、奖励兑换、多选整组隐藏，
  // 只留锁定/解锁按钮。
  const isReadOnly = permission === "view"
  const isWebClient = Boolean((window as any).__SECSCORE_WEB__)
  const breakpoint = useResponsive()
  const isMobile = breakpoint === "xs" || breakpoint === "sm"
  const isTablet = breakpoint === "md"
  const [students, setStudents] = useState<student[]>([])
  const [quickStudentIds, setQuickStudentIds] = useState<number[]>([])
  const [reasons, setReasons] = useState<reason[]>([])
  const [rewards, setRewards] = useState<rewardSetting[]>([])
  const [loading, setLoading] = useState(false)
  const [sortType, setSortType] = useState<SortType>(() => {
    try {
      const stored = localStorage.getItem(HOME_SORT_STORAGE_KEY)
      return stored && HOME_SORT_TYPES.has(stored as SortType) ? (stored as SortType) : "alphabet"
    } catch {
      return "alphabet"
    }
  })
  const [layoutType, setLayoutType] = useState<LayoutType>(() => {
    try {
      const stored = localStorage.getItem(HOME_LAYOUT_STORAGE_KEY)
      return stored && HOME_LAYOUT_TYPES.has(stored as LayoutType)
        ? (stored as LayoutType)
        : "grouped"
    } catch {
      return "grouped"
    }
  })
  const [searchKeyword, setSearchKeyword] = useState("")
  const deferredSearchKeyword = useDeferredValue(searchKeyword)
  const [showPinyinKeyboard, setShowPinyinKeyboard] = useState(false)
  const [immersiveMenuOpen, setImmersiveMenuOpen] = useState(false)
  const [immersiveViewMenuOpen, setImmersiveViewMenuOpen] = useState(false)
  const [searchKeyboardLayout, setSearchKeyboardLayout] = useState<SearchKeyboardLayout>("qwerty26")
  const [disableSearchKeyboard, setDisableSearchKeyboard] = useState(false)
  const canShowSearchKeyboard = !isMobile && !disableSearchKeyboard
  const searchAliasIndex = useMemo(
    () =>
      new Map(
        students.map((student) => [
          student.id,
          splitStudentAliases(student.alias).map((alias) => ({
            text: alias.toLowerCase(),
            compactText: alias.toLowerCase().replace(/\s+/g, ""),
            pinyin: pinyin(alias, { toneType: "none" }).toLowerCase(),
            initials: pinyin(alias, { pattern: "first", toneType: "none" })
              .toLowerCase()
              .replace(/\s+/g, ""),
          })),
        ])
      ),
    [students]
  )

  const scrollContainerRef = useRef<HTMLDivElement>(null)
  const groupRefs = useRef<Record<string, HTMLDivElement | null>>({})
  const searchAreaRef = useRef<HTMLDivElement>(null)
  const searchInputRef = useRef<InputRef>(null)
  const immersiveToolbarRef = useRef<HTMLDivElement>(null)
  const immersiveToolbarContentRef = useRef<HTMLDivElement>(null)
  const [immersiveToolbarWidth, setImmersiveToolbarWidth] = useState<number | null>(null)
  const immersiveToolbarHorizontalPadding = 20

  const [selectedStudent, setSelectedStudent] = useState<student | null>(null)
  const [quickOperationStudentId, setQuickOperationStudentId] = useState<number | null>(null)
  const [batchMode, setBatchMode] = useState(false)
  const [selectedStudentIds, setSelectedStudentIds] = useState<number[]>([])
  const [studentMultipliers, setStudentMultipliers] = useState<Record<number, number>>({})
  const [editingMultiplier, setEditingMultiplier] = useState<{
    studentId: number
    draft: string
  } | null>(null)
  const multiplierEditCancelledRef = useRef(false)
  const [operationVisible, setOperationVisible] = useState(false)
  const [operationScrollbar, setOperationScrollbar] = useState<operationScrollbarState>({
    visible: false,
    left: 0,
    top: 0,
    height: 0,
    thumbTop: 0,
    thumbHeight: 0,
  })
  const [operationOriginRect, setOperationOriginRect] = useState<DOMRect | null>(null)
  const [operationOriginElements, setOperationOriginElements] =
    useState<operationMorphElementRects | null>(null)
  const [customScore, setCustomScore] = useState<number | undefined>(undefined)
  const [reasonContent, setReasonContent] = useState("")
  const [submitLoading, setSubmitLoading] = useState(false)
  const [reasonActionVisible, setReasonActionVisible] = useState(false)
  const [reasonActionDraft, setReasonActionDraft] = useState<reason | null>(null)
  const [reasonActionForGroup, setReasonActionForGroup] = useState(false)
  const [reasonActionMultiplier, setReasonActionMultiplier] = useState(1)
  const [reasonActionNote, setReasonActionNote] = useState("")
  const [undoLoading, setUndoLoading] = useState(false)
  const [latestEvent, setLatestEvent] = useState<scoreEvent | null>(null)
  const [messageApi, contextHolder] = message.useMessage()
  const [homeShowStats, setHomeShowStats] = useState<HomeCardStatKey[]>(() => {
    try {
      const raw = localStorage.getItem(HOME_CARD_STATS_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          return parsed.filter(
            (key: unknown): key is HomeCardStatKey =>
              typeof key === "string" && ALLOWED_HOME_CARD_STATS.has(key as HomeCardStatKey)
          )
        }
      }
    } catch {
      // 忽略损坏/不可用的本地值
    }
    return []
  })
  const [homeGroupShowStats, setHomeGroupShowStats] = useState<HomeGroupStatKey[]>(() => {
    try {
      const raw = localStorage.getItem(HOME_GROUP_STATS_STORAGE_KEY)
      if (raw) {
        const parsed = JSON.parse(raw)
        if (Array.isArray(parsed)) {
          return parsed
            .map((key: unknown) => (key === "groupWeekScore" ? "groupPeriodScore" : key))
            .filter(
              (key: unknown): key is HomeGroupStatKey =>
                typeof key === "string" && ALLOWED_HOME_GROUP_STATS.has(key as HomeGroupStatKey)
            )
        }
      }
    } catch {
      // 忽略损坏/不可用的本地值
    }
    return DEFAULT_HOME_GROUP_STATS
  })
  const [homePeriodRange, setHomePeriodRange] = useState<[string, string]>(loadHomePeriodRange)
  const [homePeriodMode, setHomePeriodMode] = useState<HomePeriodMode>(() => {
    try {
      const stored = localStorage.getItem(HOME_PERIOD_MODE_STORAGE_KEY)
      if (stored === "week" || stored === "month" || stored === "custom") return stored
      return localStorage.getItem(HOME_PERIOD_RANGE_STORAGE_KEY) ? "custom" : "week"
    } catch {
      return "week"
    }
  })
  const [periodSettingsVisible, setPeriodSettingsVisible] = useState(false)
  const [periodSettingsDraftMode, setPeriodSettingsDraftMode] =
    useState<HomePeriodMode>(homePeriodMode)
  const [periodSettingsDraftRange, setPeriodSettingsDraftRange] =
    useState<[string, string]>(homePeriodRange)

  useEffect(() => {
    try {
      localStorage.setItem(HOME_SORT_STORAGE_KEY, sortType)
      localStorage.setItem(HOME_LAYOUT_STORAGE_KEY, layoutType)
    } catch {
      // 忽略不可用的本地存储
    }
  }, [sortType, layoutType])
  useEffect(() => {
    try {
      localStorage.setItem(HOME_PERIOD_RANGE_STORAGE_KEY, JSON.stringify(homePeriodRange))
    } catch {
      // 忽略持久化失败
    }
  }, [homePeriodRange])
  useEffect(() => {
    try {
      localStorage.setItem(HOME_PERIOD_MODE_STORAGE_KEY, homePeriodMode)
    } catch {
      // 忽略持久化失败
    }
  }, [homePeriodMode])
  const [periodStats, setPeriodStats] = useState<
    Record<string, { today: number; week: number; month: number; period: number }>
  >({})
  const [groupWeekStats, setGroupWeekStats] = useState<Record<string, number>>({})
  const [groupPeriodStats, setGroupPeriodStats] = useState<Record<string, number>>({})
  const [groupScores, setGroupScores] = useState<Record<string, number>>({})
  const [groupScoreVisible, setGroupScoreVisible] = useState(false)
  const [groupScoreGroup, setGroupScoreGroup] = useState("")
  const [groupScoreSaving, setGroupScoreSaving] = useState(false)
  const [quickActionStudentId, setQuickActionStudentId] = useState<number | null>(null)
  const [rewardMode, setRewardMode] = useState(false)
  const [rewardStudent, setRewardStudent] = useState<student | null>(null)
  const [rewardModalVisible, setRewardModalVisible] = useState(false)
  const [redeemLoading, setRedeemLoading] = useState(false)
  const [renameVisible, setRenameVisible] = useState(false)
  const [renameSaving, setRenameSaving] = useState(false)
  const [renameStudent, setRenameStudent] = useState<student | null>(null)
  const [renameValue, setRenameValue] = useState("")
  const [avatarEditorVisible, setAvatarEditorVisible] = useState(false)
  const [avatarEditorSaving, setAvatarEditorSaving] = useState(false)
  const [avatarEditorStudent, setAvatarEditorStudent] = useState<student | null>(null)
  const [avatarEditorValue, setAvatarEditorValue] = useState<string | null>(null)
  const avatarInputRef = useRef<HTMLInputElement>(null)
  const longPressTimerRef = useRef<number | null>(null)
  const longPressTouchOriginRef = useRef<{ x: number; y: number } | null>(null)
  const suppressClickRef = useRef(false)
  const fetchRequestIdRef = useRef(0)
  const REFRESH_COALESCE_MS = 300
  const refreshTimerRef = useRef<number | null>(null)
  const operationMorphAnimationRef = useRef<Animation | null>(null)
  const operationMaskAnimationRef = useRef<Animation | null>(null)
  const operationElementAnimationsRef = useRef<Animation[]>([])
  const operationMorphRafRef = useRef<number | null>(null)
  const operationClosingRef = useRef(false)
  const operationCloseTokenRef = useRef(0)
  const submitInFlightRef = useRef(false)
  const operationModalRootClass = "ss-home-operation-morph-root"
  const operationModalClass = "ss-home-operation-morph-modal"
  const operationMorphOpenDuration = 300
  const operationMorphCloseDuration = 240
  const operationMorphEasing = "cubic-bezier(0.2, 0, 0, 1)"
  const operationMorphCloseEasing = "cubic-bezier(0.4, 0, 0.2, 1)"

  const focusAndSelectSearch = useCallback(() => {
    // 移动端/竖屏聚焦会弹出软键盘，不自动聚焦搜索框
    if (isPortraitMode || isMobile) return
    window.requestAnimationFrame(() => {
      const input = searchInputRef.current
      if (!input) return
      input.focus()
      input.select()
    })
  }, [isPortraitMode, isMobile])

  useEffect(() => {
    if (batchMode) focusAndSelectSearch()
  }, [batchMode, focusAndSelectSearch])

  const syncOperationScrollbar = useCallback(() => {
    if (isPortraitMode || !operationVisible) {
      setOperationScrollbar((previous) =>
        previous.visible ? { ...previous, visible: false } : previous
      )
      return
    }
    const modalBody = document.querySelector(
      `.${operationModalClass} .ant-modal-body`
    ) as HTMLElement | null
    if (!modalBody) return

    const computedStyle = window.getComputedStyle(modalBody)
    const canScroll =
      computedStyle.overflowY !== "visible" &&
      modalBody.scrollHeight - modalBody.clientHeight > 1 &&
      modalBody.clientHeight > 0
    if (!canScroll) {
      setOperationScrollbar((previous) =>
        previous.visible ? { ...previous, visible: false } : previous
      )
      return
    }

    const bodyRect = modalBody.getBoundingClientRect()
    const trackHeight = Math.max(0, modalBody.clientHeight - 16)
    const thumbHeight = Math.min(
      trackHeight,
      Math.max(28, (modalBody.clientHeight * trackHeight) / modalBody.scrollHeight)
    )
    const thumbTop =
      (modalBody.scrollTop / Math.max(1, modalBody.scrollHeight - modalBody.clientHeight)) *
      Math.max(0, trackHeight - thumbHeight)
    setOperationScrollbar({
      visible: true,
      left: bodyRect.right - 12,
      top: bodyRect.top + 8,
      height: trackHeight,
      thumbTop,
      thumbHeight,
    })
  }, [isPortraitMode, operationModalClass, operationVisible])

  useEffect(() => {
    if (isPortraitMode || !operationVisible) {
      setOperationScrollbar((previous) =>
        previous.visible ? { ...previous, visible: false } : previous
      )
      return
    }
    const modalBody = document.querySelector(
      `.${operationModalClass} .ant-modal-body`
    ) as HTMLElement | null
    if (!modalBody) return

    const frame = window.requestAnimationFrame(syncOperationScrollbar)
    const delayedSync = window.setTimeout(syncOperationScrollbar, operationMorphOpenDuration + 24)
    modalBody.addEventListener("scroll", syncOperationScrollbar, { passive: true })
    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncOperationScrollbar)
    resizeObserver?.observe(modalBody)

    return () => {
      window.cancelAnimationFrame(frame)
      window.clearTimeout(delayedSync)
      modalBody.removeEventListener("scroll", syncOperationScrollbar)
      resizeObserver?.disconnect()
    }
  }, [
    isPortraitMode,
    operationMorphOpenDuration,
    operationVisible,
    operationModalClass,
    syncOperationScrollbar,
  ])

  const emitDataUpdated = (category: "events" | "students" | "reasons" | "all") => {
    window.dispatchEvent(new CustomEvent("ss:data-updated", { detail: { category } }))
  }

  const logHome = (message: string, meta?: Record<string, unknown>) => {
    try {
      if (meta) {
        console.info(`[Home][积分弹窗] ${message}`, meta)
      } else {
        console.info(`[Home][积分弹窗] ${message}`)
      }
    } catch {
      void 0
    }
  }

  const getSurname = (name: string) => {
    if (!name) return ""
    return name.charAt(0)
  }

  const getFirstLetter = (name: string) => {
    if (!name) return ""
    const firstChar = name.charAt(0)
    if (/^[a-zA-Z]$/.test(firstChar)) return firstChar.toUpperCase()
    const py = pinyin(firstChar, { pattern: "first", toneType: "none" })
    return py ? py.toUpperCase() : "#"
  }

  const getGroupName = useCallback(
    (groupName?: string | null) => groupName?.trim() || t("home.ungrouped"),
    [t]
  )

  const fetchData = useCallback(async (silent = false) => {
    if (!(window as any).api) return
    const requestId = ++fetchRequestIdRef.current
    logHome("fetchData:start", { requestId, silent })
    if (!silent) setLoading(true)
    try {
      const [stuRes, reaRes, rewRes, groupScoreRes, quickStudentsRes] = await Promise.all([
        (window as any).api.queryStudents({}),
        (window as any).api.queryReasons(),
        (window as any).api.rewardSettingQuery(),
        (window as any).api.queryGroupScores?.(),
        (window as any).api.getSetting("quick_score_student_ids"),
      ])
      if (requestId !== fetchRequestIdRef.current) return

      logHome("fetchData:response", {
        requestId,
        silent,
        studentsSuccess: Boolean(stuRes?.success),
        studentsCount: Array.isArray(stuRes?.data) ? stuRes.data.length : 0,
        reasonsSuccess: Boolean(reaRes?.success),
        reasonsCount: Array.isArray(reaRes?.data) ? reaRes.data.length : 0,
      })

      if (stuRes.success) {
        const enrichedStudents = (stuRes.data as student[]).map((s) => ({
          ...s,
          avatarUrl: getAvatarFromExtraJson(s.extra_json),
          pinyinName: pinyin(s.name, { toneType: "none" }).toLowerCase(),
          pinyinInitials: pinyin(s.name, { pattern: "first", toneType: "none" }).toLowerCase(),
          pinyinFirst: getFirstLetter(s.name),
          groupScoreExcluded: isGroupScoreExcluded(s.extra_json),
        }))
        logHome("fetchData:students-received", {
          requestId,
          silent,
          students: enrichedStudents.map((student) => ({
            id: student.id,
            name: student.name,
            score: student.score,
            rewardPoints: student.reward_points,
          })),
        })
        setStudents(enrichedStudents)
      }
      if (reaRes.success) setReasons(reaRes.data)
      if (rewRes.success) setRewards(rewRes.data)
      if (groupScoreRes?.success) {
        setGroupScores(
          Object.fromEntries(
            (groupScoreRes.data || []).map((row: any) => [row.group_name, row.score])
          )
        )
      }
      if (quickStudentsRes?.success && Array.isArray(quickStudentsRes.data)) {
        setQuickStudentIds(
          quickStudentsRes.data.filter(
            (id: unknown): id is number => typeof id === "number" && Number.isInteger(id) && id > 0
          )
        )
      }
    } catch (error) {
      logHome("fetchData:error", { requestId, silent, error: String(error) })
    } finally {
      // 只有仍是最新一次请求时才解除 loading：旧请求回来不能清掉新请求的加载态，
      // 而请求失败时也必须复位，否则主界面会永远停在转圈。
      if (!silent && requestId === fetchRequestIdRef.current) setLoading(false)
    }

  }, [])

  const openGroupScoreEditor = (groupName: string) => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setGroupScoreGroup(groupName)
    setGroupScoreVisible(true)
  }

  const saveGroupScore = async (delta: number, reasonContent = "") => {
    if (!delta || !Number.isFinite(delta)) {
      messageApi.warning(t("students.groupScoreDeltaRequired"))
      return
    }
    setGroupScoreSaving(true)
    try {
      const res = await (window as any).api.createGroupScore({
        group_name: groupScoreGroup,
        delta,
        reason_content:
          reasonContent.trim() || (delta > 0 ? t("home.addPoints") : t("home.deductPoints")),
      })
      if (!res?.success) {
        messageApi.error(res?.message || t("students.groupScoreSaveFailed"))
        return
      }
      setGroupScores((previous) => ({ ...previous, [groupScoreGroup]: res.data }))
      setGroupScoreVisible(false)
      messageApi.success(t("students.groupScoreSaveSuccess"))
      emitDataUpdated("students")
    } finally {
      setGroupScoreSaving(false)
    }
  }

  const fetchLatestEvent = useCallback(async () => {
    if (!(window as any).api) return
    try {
      const res = await (window as any).api.queryEvents({ limit: 1 })
      if (res.success) {
        const latest =
          Array.isArray(res.data) && res.data.length > 0 ? (res.data[0] as scoreEvent) : null
        setLatestEvent(latest)
        logHome("fetchLatestEvent:response", {
          hasLatest: Boolean(latest),
          latestStudent: latest?.student_name,
          latestDelta: latest?.delta,
          latestUuid: latest?.uuid,
        })
      }
    } catch (error) {
      logHome("fetchLatestEvent:error", { error: String(error) })
    }
  }, [])

  // 拉取每名学生的区间积分统计（今日 / 本周 / 本月 / 自定义本期净变化）。
  // 复用只读的 boardQuerySql 跑单条聚合 SELECT，结果按学生姓名映射。
  const fetchPeriodStats = useCallback(async () => {
    const api = (window as any).api
    if (!api?.boardQuerySql) return
    const now = new Date()
    const startOfDayLocal = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate())
    const todayStart = startOfDayLocal(now)
    const monday = startOfDayLocal(now)
    monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
    const nextMonday = new Date(monday)
    nextMonday.setDate(monday.getDate() + 7)
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const periodStart =
      homePeriodMode === "custom"
        ? dayjs(homePeriodRange[0]).startOf("day")
        : homePeriodMode === "month"
          ? dayjs(now).startOf("month")
          : dayjs(monday)
    const periodEndExclusive =
      homePeriodMode === "custom"
        ? dayjs(homePeriodRange[1]).add(1, "day").startOf("day")
        : homePeriodMode === "month"
          ? periodStart.add(1, "month")
          : periodStart.add(1, "week")
    const periodStartDate = periodStart.toDate()
    const periodEndExclusiveDate = periodEndExclusive.toDate()
    const nowIso = now.toISOString()
    const todayStartIso = todayStart.toISOString()
    const mondayIso = monday.toISOString()
    const nextMondayIso = nextMonday.toISOString()
    const monthStartIso = monthStart.toISOString()
    const periodStartIso = periodStartDate.toISOString()
    const periodEndExclusiveIso = periodEndExclusiveDate.toISOString()

    const sql = `SELECT s.name AS name,
      COALESCE(SUM(CASE WHEN e.event_time >= '${todayStartIso}' AND e.event_time < '${nowIso}' THEN e.delta ELSE 0 END), 0) AS today_net,
      COALESCE(SUM(CASE WHEN e.event_time >= '${mondayIso}' AND e.event_time < '${nextMondayIso}' THEN e.delta ELSE 0 END), 0) AS week_net,
      COALESCE(SUM(CASE WHEN e.event_time >= '${monthStartIso}' AND e.event_time < '${nowIso}' THEN e.delta ELSE 0 END), 0) AS month_net,
      COALESCE(SUM(CASE WHEN e.event_time >= '${periodStartIso}' AND e.event_time < '${periodEndExclusiveIso}' THEN e.delta ELSE 0 END), 0) AS period_net
    FROM students s
    LEFT JOIN score_events e ON e.student_name = s.name
    GROUP BY s.name`
    const groupSql = `SELECT group_name,
      COALESCE(SUM(CASE WHEN event_time >= '${mondayIso}' AND event_time < '${nextMondayIso}' THEN delta ELSE 0 END), 0) AS week_net,
      COALESCE(SUM(CASE WHEN event_time >= '${periodStartIso}' AND event_time < '${periodEndExclusiveIso}' THEN delta ELSE 0 END), 0) AS period_net
    FROM group_score_events
    WHERE settlement_id IS NULL
    GROUP BY group_name`

    try {
      logHome("fetchPeriodStats:query", {
        todayStartIso,
        mondayIso,
        nextMondayIso,
        monthStartIso,
        periodStartIso,
        periodEndExclusiveIso,
        nowIso,
      })
      const [res, groupRes] = await Promise.all([
        api.boardQuerySql({ sql, limit: 500 }),
        api.boardQuerySql({ sql: groupSql, limit: 500 }),
      ])
      if (res?.success && Array.isArray(res.data)) {
        const next: Record<string, { today: number; week: number; month: number; period: number }> =
          {}
        res.data.forEach((row: any) => {
          const name = typeof row?.name === "string" ? row.name.trim() : ""
          if (!name) return
          next[name] = {
            today: Number(row.today_net) || 0,
            week: Number(row.week_net) || 0,
            month: Number(row.month_net) || 0,
            period: Number(row.period_net) || 0,
          }
        })
        logHome("fetchPeriodStats:response", {
          rowCount: res.data.length,
          students: Object.entries(next).map(([name, values]) => ({ name, ...values })),
        })
        setPeriodStats(next)
      }
      if (groupRes?.success && Array.isArray(groupRes.data)) {
        const next: Record<string, number> = {}
        const periodNext: Record<string, number> = {}
        groupRes.data.forEach((row: any) => {
          const groupName = typeof row?.group_name === "string" ? row.group_name.trim() : ""
          if (!groupName) return
          next[groupName] = Number(row.week_net) || 0
          periodNext[groupName] = Number(row.period_net) || 0
        })
        setGroupWeekStats(next)
        setGroupPeriodStats(periodNext)
      }
    } catch {
      // 忽略：统计加载失败不应影响主界面使用
    }
  }, [homePeriodMode, homePeriodRange])

  useEffect(() => {
    // 一次批量写分会连着发多个 ss:data-updated，合并成一轮刷新，
    // 避免每个事件都打满 7 次查询（SQLite 只有 1 个连接）。
    const scheduleRefresh = () => {
      if (refreshTimerRef.current !== null) return
      refreshTimerRef.current = window.setTimeout(() => {
        refreshTimerRef.current = null
        void fetchData(true)
        void fetchLatestEvent()
        void fetchPeriodStats()
      }, REFRESH_COALESCE_MS)
    }
    fetchData()
    fetchLatestEvent()
    fetchPeriodStats()
    const onDataUpdated = (e: any) => {
      const category = e?.detail?.category
      logHome("event:ss:data-updated", { detail: e?.detail })
      if (
        category === "events" ||
        category === "students" ||
        category === "reasons" ||
        category === "quick-students" ||
        category === "all"
      ) {
        scheduleRefresh()
      }
    }
    window.addEventListener("ss:data-updated", onDataUpdated as any)
    return () => {
      window.removeEventListener("ss:data-updated", onDataUpdated as any)
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current)
        refreshTimerRef.current = null
      }
    }
  }, [fetchData, fetchLatestEvent, fetchPeriodStats])

  useEffect(() => {
    const api = (window as any).api
    if (!api) return

    let disposed = false
    let unlisten: (() => void) | null = null

    api
      .getSetting("search_keyboard_layout")
      .then((res: any) => {
        if (disposed) return
        const value = res?.data
        if (value === "t9" || value === "qwerty26") {
          setSearchKeyboardLayout(value)
        }
      })
      .catch(() => void 0)

    api
      .getSetting("disable_search_keyboard")
      .then((res: any) => {
        if (disposed) return
        setDisableSearchKeyboard(Boolean(res?.data))
      })
      .catch(() => void 0)

    api
      .onSettingChanged((change: any) => {
        if (
          change?.key === "search_keyboard_layout" &&
          (change?.value === "t9" || change?.value === "qwerty26")
        ) {
          setSearchKeyboardLayout(change.value)
        }
        if (change?.key === "disable_search_keyboard") {
          setDisableSearchKeyboard(Boolean(change?.value))
        }
      })
      .then((fn: () => void) => {
        if (disposed) {
          fn()
          return
        }
        unlisten = fn
      })
      .catch(() => void 0)

    return () => {
      disposed = true
      if (unlisten) unlisten()
    }
  }, [])

  useEffect(() => {
    if (!canShowSearchKeyboard && showPinyinKeyboard) {
      setShowPinyinKeyboard(false)
    }
  }, [canShowSearchKeyboard, showPinyinKeyboard])

  useEffect(() => {
    const onDocumentClick = (e: MouseEvent) => {
      const target = e.target as Node | null
      if (searchAreaRef.current && target && !searchAreaRef.current.contains(target)) {
        setShowPinyinKeyboard(false)
      }

      const quickCard = (target as HTMLElement | null)?.closest?.(
        '[data-student-quick-card="true"]'
      )
      if (!quickCard) {
        setQuickActionStudentId(null)
      }
    }
    document.addEventListener("mousedown", onDocumentClick)
    return () => document.removeEventListener("mousedown", onDocumentClick)
  }, [])

  useEffect(() => {
    if (!immersiveMode || isPortraitMode) {
      setImmersiveToolbarWidth(null)
      return
    }
    const contentEl = immersiveToolbarContentRef.current
    if (!contentEl) return

    let frameId: number | null = null
    const updateToolbarWidth = () => {
      if (frameId !== null) cancelAnimationFrame(frameId)
      frameId = requestAnimationFrame(() => {
        const contentWidth = Math.ceil(contentEl.scrollWidth)
        const nextWidth = contentWidth + immersiveToolbarHorizontalPadding
        setImmersiveToolbarWidth((prev) => (prev === nextWidth ? prev : nextWidth))
      })
    }

    updateToolbarWidth()
    const observer = new ResizeObserver(updateToolbarWidth)
    observer.observe(contentEl)
    window.addEventListener("resize", updateToolbarWidth)

    return () => {
      observer.disconnect()
      window.removeEventListener("resize", updateToolbarWidth)
      if (frameId !== null) cancelAnimationFrame(frameId)
    }
  }, [immersiveMode, immersiveToolbarHorizontalPadding, isPortraitMode])

  useEffect(() => {
    return () => {
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
      }
    }
  }, [])

  // 触屏滚动在部分 WebView2 上不一定会派发 touchcancel，这里兜底：
  // 只要内容真正开始滚动，就取消待触发的长按，并收起已误开的快捷加减分条。
  useEffect(() => {
    const cancelOnScroll = () => {
      longPressTouchOriginRef.current = null
      if (longPressTimerRef.current !== null) {
        window.clearTimeout(longPressTimerRef.current)
        longPressTimerRef.current = null
      }
      setQuickActionStudentId(null)
    }
    document.addEventListener("scroll", cancelOnScroll, true)
    return () => document.removeEventListener("scroll", cancelOnScroll, true)
  }, [])

  useEffect(() => {
    setSelectedStudentIds((prev) => {
      if (prev.length === 0) return prev
      const validIds = new Set(students.map((s) => s.id))
      return prev.filter((id) => validIds.has(id))
    })
    setStudentMultipliers((prev) => {
      const validIds = new Set(students.map((s) => s.id))
      return Object.fromEntries(Object.entries(prev).filter(([id]) => validIds.has(Number(id))))
    })
  }, [students])

  const t9KeyRows = [
    [
      { digit: "2", letters: "ABC" },
      { digit: "3", letters: "DEF" },
      { digit: "4", letters: "GHI" },
    ],
    [
      { digit: "5", letters: "JKL" },
      { digit: "6", letters: "MNO" },
      { digit: "7", letters: "PQRS" },
    ],
    [
      { digit: "8", letters: "TUV" },
      { digit: "9", letters: "WXYZ" },
      { digit: "⌫", letters: "" },
    ],
  ]

  const qwertyKeyRows = [
    ["q", "w", "e", "r", "t", "y", "u", "i", "o", "p"],
    ["a", "s", "d", "f", "g", "h", "j", "k", "l"],
    ["z", "x", "c", "v", "b", "n", "m", "⌫"],
  ]

  const toT9Digits = (text: string) =>
    text
      .toLowerCase()
      .split("")
      .map((ch) => T9_KEY_MAP[ch] || "")
      .join("")

  const handleSearchKeyPress = (keyValue: string) => {
    if (keyValue === "⌫") {
      setSearchKeyword((prev) => prev.slice(0, -1))
      return
    }
    setSearchKeyword((prev) => `${prev}${keyValue}`)
  }

  const handleSearchKeyPointerDown = (event: React.PointerEvent<HTMLElement>, keyValue: string) => {
    if (event.button !== 0) return
    event.preventDefault()
    handleSearchKeyPress(keyValue)
  }

  const getImmersivePopupContainer = useCallback((triggerNode: HTMLElement) => {
    return immersiveToolbarRef.current ?? triggerNode.parentElement ?? document.body
  }, [])

  const getDocumentBodyPopupContainer = useCallback(() => document.body, [])

  const getDisplayText = (name: string) => {
    if (!name) return ""
    return name.length > 2 ? name.substring(name.length - 2) : name
  }

  const matchStudentName = useCallback(
    (s: student, keyword: string) => {
      const q0 = keyword.trim().toLowerCase()
      if (!q0) return true
      const q1 = q0.replace(/\s+/g, "")

      const nameLower = String(s.name).toLowerCase()
      const pyLower = s.pinyinName || ""
      const pyInitialsLower = s.pinyinInitials || ""
      const studentNo = String(s.student_no || "").toLowerCase()
      const aliases = searchAliasIndex.get(s.id) || []
      const matchesText = (text: string) =>
        text.includes(q0) || text.replace(/\s+/g, "").includes(q1)

      if (
        matchesText(nameLower) ||
        matchesText(studentNo) ||
        matchesText(pyLower) ||
        matchesText(pyInitialsLower) ||
        aliases.some(
          (alias) =>
            matchesText(alias.text) ||
            alias.pinyin.replace(/\s+/g, "").includes(q1) ||
            alias.initials.includes(q1)
        )
      ) {
        return true
      }

      const isT9Query = /^[2-9]+$/.test(q1)
      if (isT9Query) {
        const pyDigits = toT9Digits(pyLower.replace(/[^a-z]/g, ""))
        const pyInitialsDigits = toT9Digits(pyInitialsLower.replace(/[^a-z]/g, ""))
        if (pyDigits.includes(q1)) return true
        if (pyInitialsDigits.includes(q1)) return true
      }

      return /[\u3400-\u9fff]/.test(q0) && matchStudentSearch(s, q0)
    },
    [searchAliasIndex]
  )

  const getDisplayPoints = useCallback(
    (s: student) => (rewardMode ? Number(s.reward_points || 0) : Number(s.score || 0)),
    [rewardMode]
  )

  const formatHomeStatValue = (value: number) => (value > 0 ? `+${value}` : String(value))

  /** 根据底部/顶部“显示信息”多选，生成主界面学生卡片上要展示的统计项。 */
  const buildHomeStatItems = (s: student) => {
    if (homeShowStats.length === 0 || rewardMode) return []
    const period = periodStats[s.name]
    const toneOf = (value: number): "success" | "error" => (value >= 0 ? "success" : "error")
    const items: {
      key: HomeCardStatKey
      label: string
      value: number
      tone: "success" | "error"
    }[] = []
    if (homeShowStats.includes("score")) {
      const value = Number(s.score ?? 0)
      items.push({ key: "score", label: "总分", value, tone: toneOf(value) })
    }
    if (period) {
      if (homeShowStats.includes("today")) {
        items.push({ key: "today", label: "今日", value: period.today, tone: toneOf(period.today) })
      }
      if (homeShowStats.includes("week")) {
        items.push({ key: "week", label: "本周", value: period.week, tone: toneOf(period.week) })
      }
      if (homeShowStats.includes("month")) {
        items.push({
          key: "month",
          label: "本月",
          value: period.month,
          tone: toneOf(period.month),
        })
      }
      if (homeShowStats.includes("period")) {
        items.push({
          key: "period",
          label: "本期",
          value: period.period,
          tone: toneOf(period.period),
        })
      }
    }
    return items
  }

  /** 根据底栏菜单的小组显示设置，生成小组标题下要展示的统计项。 */
  const buildGroupStatItems = (groupKey: string, students: student[]) => {
    if (homeGroupShowStats.length === 0) return []
    const includedStudents = students.filter((item) => !item.groupScoreExcluded)
    const total = includedStudents.reduce((sum, item) => sum + Number(item.score || 0), 0)
    const average = includedStudents.length > 0 ? total / includedStudents.length : 0
    const weekTotal = includedStudents.reduce(
      (sum, item) => sum + Number(periodStats[item.name]?.week || 0),
      Number(groupWeekStats[groupKey] || 0)
    )
    const weekAverage = includedStudents.length > 0 ? weekTotal / includedStudents.length : 0
    const periodTotal = includedStudents.reduce(
      (sum, item) => sum + Number(periodStats[item.name]?.period || 0),
      Number(groupPeriodStats[groupKey] || 0)
    )
    const periodAverage = includedStudents.length > 0 ? periodTotal / includedStudents.length : 0
    const values: Record<HomeGroupStatKey, number> = {
      total,
      average,
      weekTotal,
      weekAverage,
      periodTotal,
      periodAverage,
      groupScore: Number(groupScores[groupKey] || 0),
      groupPeriodScore: Number(groupPeriodStats[groupKey] || 0),
    }
    return HOME_GROUP_STAT_OPTIONS.filter((option) =>
      homeGroupShowStats.includes(option.value)
    ).map((option) => ({
      key: option.value,
      label: option.label,
      displayValue:
        option.value === "average" ||
        option.value === "weekAverage" ||
        option.value === "periodAverage"
          ? values[option.value].toFixed(1)
          : String(values[option.value]),
    }))
  }

  /** 单个统计项的小标签（与原来总分标签同款）。 */
  const renderHomeStatTag = (
    item: {
      key: HomeCardStatKey
      label: string
      value: number
      tone: "success" | "error"
    },
    text: string
  ) => (
    <Tag
      key={item.key}
      color={item.tone}
      style={{
        marginInlineEnd: 0,
        fontSize: 11,
        lineHeight: "16px",
        fontWeight: "bold",
        flexShrink: 0,
      }}
    >
      {text}
    </Tag>
  )

  /** 统计行：不换行。放不下时由外层容器把卡片撑宽，而不是折到第二行。 */
  const renderHomeStatRow = (s: student) => {
    const items = buildHomeStatItems(s)
    if (items.length === 0) return null
    // 只选一项时不加“总分：/本周：”等前缀，直接显示数字（同原来单个积分的样子）
    const showLabel = items.length > 1
    return (
      <div
        style={{
          display: "flex",
          flexWrap: "nowrap",
          gap: "4px",
          marginTop: "4px",
          whiteSpace: "nowrap",
        }}
      >
        {items.map((item) =>
          renderHomeStatTag(
            item,
            showLabel
              ? `${item.label}：${formatHomeStatValue(item.value)}`
              : formatHomeStatValue(item.value)
          )
        )}
      </div>
    )
  }

  const sortedStudents = useMemo(() => {
    const filtered = students.filter((s) => matchStudentName(s, deferredSearchKeyword))

    switch (sortType) {
      case "alphabet":
        return filtered.sort((a, b) => {
          const pyA = a.pinyinName || ""
          const pyB = b.pinyinName || ""
          return pyA.localeCompare(pyB)
        })
      case "surname":
        return filtered.sort((a, b) => {
          const surnameA = getSurname(a.name)
          const surnameB = getSurname(b.name)
          if (surnameA === surnameB) {
            return a.name.localeCompare(b.name, "zh-CN")
          }
          return surnameA.localeCompare(surnameB, "zh-CN")
        })
      case "score":
        return filtered.sort(
          (a, b) =>
            getDisplayPoints(b) - getDisplayPoints(a) || a.name.localeCompare(b.name, "zh-CN")
        )
      case "group":
        return filtered.sort((a, b) => {
          const groupA = getGroupName(a.group_name)
          const groupB = getGroupName(b.group_name)
          if (groupA === groupB) {
            return (a.pinyinName || "").localeCompare(b.pinyinName || "")
          }
          if (groupA === t("home.ungrouped")) return 1
          if (groupB === t("home.ungrouped")) return -1
          return groupA.localeCompare(groupB, "zh-CN")
        })
      default:
        return filtered
    }
  }, [
    students,
    deferredSearchKeyword,
    sortType,
    matchStudentName,
    getDisplayPoints,
    getGroupName,
    t,
  ])

  const groupedStudents = useMemo(() => {
    if (sortType === "score" || (sortType === "alphabet" && deferredSearchKeyword)) {
      return [{ key: "all", students: sortedStudents }]
    }

    const groups: Record<string, student[]> = {}
    sortedStudents.forEach((s) => {
      const key =
        sortType === "alphabet"
          ? s.pinyinFirst || "#"
          : sortType === "surname"
            ? getSurname(s.name)
            : getGroupName(s.group_name)
      if (!groups[key]) groups[key] = []
      groups[key].push(s)
    })

    return Object.entries(groups)
      .sort(([a], [b]) => {
        const ungrouped = t("home.ungrouped")
        if (a === ungrouped) return 1
        if (b === ungrouped) return -1
        return a.localeCompare(b, "zh-CN")
      })
      .map(([key, students]) => ({ key, students }))
  }, [sortedStudents, sortType, deferredSearchKeyword, getGroupName, t])

  const firstStudentIdByGroup = useMemo(() => {
    const result = new Map<string, number>()
    groupedStudents.forEach((group) => {
      if (group.key === "all") return
      const first = group.students[0]
      if (first) result.set(group.key, first.id)
    })
    return result
  }, [groupedStudents])

  const groupedReasons = useMemo(() => {
    const groups: Record<string, reason[]> = {}
    reasons.forEach((r) => {
      const cat = r.category || t("home.category.others")
      if (!groups[cat]) groups[cat] = []
      groups[cat].push(r)
    })
    return Object.entries(groups).sort(([a], [b]) => {
      if (a === t("home.category.others")) return 1
      if (b === t("home.category.others")) return -1
      return a.localeCompare(b, "zh-CN")
    })
  }, [reasons, t])

  const selectedStudents = useMemo(() => {
    if (selectedStudentIds.length === 0) return []
    const idSet = new Set(selectedStudentIds)
    return students.filter((s) => idSet.has(s.id))
  }, [students, selectedStudentIds])

  const clampStudentMultiplier = (value: number) =>
    Math.min(MAX_STUDENT_MULTIPLIER, Math.max(1, Math.round(value)))

  const updateStudentMultiplier = (studentId: number, change: number, refocusSearch = true) => {
    setStudentMultipliers((prev) => ({
      ...prev,
      [studentId]: clampStudentMultiplier((prev[studentId] ?? 1) + change),
    }))
    // 触屏上聚焦搜索框会弹出软键盘并打断连续点击，只在鼠标/键盘操作后回到搜索框
    if (refocusSearch) focusAndSelectSearch()
  }

  const startMultiplierEdit = (studentId: number) => {
    multiplierEditCancelledRef.current = false
    setEditingMultiplier({
      studentId,
      draft: String(studentMultipliers[studentId] ?? 1),
    })
  }

  const finishMultiplierEdit = () => {
    const editing = editingMultiplier
    setEditingMultiplier(null)
    if (!editing) return
    if (multiplierEditCancelledRef.current) {
      multiplierEditCancelledRef.current = false
      return
    }
    const parsed = Number.parseInt(editing.draft, 10)
    if (Number.isFinite(parsed)) {
      setStudentMultipliers((prev) => ({
        ...prev,
        [editing.studentId]: clampStudentMultiplier(parsed),
      }))
    }
    focusAndSelectSearch()
  }

  /** 倍率步进按钮：按下即生效（不等 click），避免触屏连续点击时的延迟与丢失。 */
  const getMultiplierStepHandlers = (studentId: number, change: number, disabled: boolean) => ({
    onPointerDown: (event: React.PointerEvent<HTMLButtonElement>) => {
      if (event.pointerType === "mouse" && event.button !== 0) return
      // 阻止兼容鼠标事件与焦点转移；click 仍会触发，但下方只处理键盘触发的 click
      event.preventDefault()
      event.stopPropagation()
      if (disabled) return
      updateStudentMultiplier(studentId, change, event.pointerType !== "touch")
    },
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      event.stopPropagation()
      // detail === 0 表示由键盘（Enter/空格）触发，指针操作已在 pointerdown 处理过
      if (event.detail === 0 && !disabled) updateStudentMultiplier(studentId, change)
    },
  })

  useEffect(() => {
    // 退出批量模式或取消选中后，丢弃未完成的倍率编辑
    if (!editingMultiplier) return
    if (!batchMode || !selectedStudentIds.includes(editingMultiplier.studentId)) {
      setEditingMultiplier(null)
    }
  }, [batchMode, selectedStudentIds, editingMultiplier])

  const renderMultiplierControls = (
    studentId: number,
    placement: "inline" | "overlay" | "corner" = "overlay"
  ) => {
    if (!batchMode || !selectedStudentIds.includes(studentId)) return null
    const multiplier = studentMultipliers[studentId] ?? 1
    const isEditing = editingMultiplier?.studentId === studentId
    const stopPropagation = (event: React.SyntheticEvent) => event.stopPropagation()

    return (
      <div
        className="ss-multiplier-stepper"
        onClick={stopPropagation}
        onDoubleClick={stopPropagation}
        onMouseDown={stopPropagation}
        onTouchStart={stopPropagation}
        onContextMenu={stopPropagation}
        style={
          placement === "overlay"
            ? { position: "absolute", top: 8, right: 8, zIndex: 4 }
            : placement === "corner"
              ? // 悬浮在卡片右上角边框上，不参与卡片内部排版，选中后卡片宽度保持不变
                { position: "absolute", top: -13, right: 10, zIndex: 4 }
              : undefined
        }
      >
        <button
          type="button"
          className="ss-multiplier-stepper-btn"
          disabled={multiplier <= 1}
          aria-label={t("home.multiplierDecrease")}
          {...getMultiplierStepHandlers(studentId, -1, multiplier <= 1)}
        >
          <MinusOutlined />
        </button>
        {isEditing ? (
          <input
            className="ss-multiplier-stepper-input"
            aria-label={t("home.multiplier")}
            autoFocus
            inputMode="numeric"
            value={editingMultiplier.draft}
            onFocus={(event) => event.currentTarget.select()}
            onChange={(event) => {
              const draft = event.target.value.replace(/\D/g, "").slice(0, 3)
              setEditingMultiplier({ studentId, draft })
            }}
            onKeyDown={(event) => {
              event.stopPropagation()
              if (event.key === "Enter") {
                event.preventDefault()
                event.currentTarget.blur()
              } else if (event.key === "Escape") {
                event.preventDefault()
                multiplierEditCancelledRef.current = true
                event.currentTarget.blur()
              }
            }}
            onBlur={finishMultiplierEdit}
          />
        ) : (
          <span
            className="ss-multiplier-stepper-value"
            aria-label={t("home.multiplier")}
            title={t("home.multiplierEditHint")}
            onDoubleClick={(event) => {
              event.stopPropagation()
              startMultiplierEdit(studentId)
            }}
          >
            x{multiplier}
          </span>
        )}
        <button
          type="button"
          className="ss-multiplier-stepper-btn"
          disabled={multiplier >= MAX_STUDENT_MULTIPLIER}
          aria-label={t("home.multiplierIncrease")}
          {...getMultiplierStepHandlers(studentId, 1, multiplier >= MAX_STUDENT_MULTIPLIER)}
        >
          <PlusOutlined />
        </button>
      </div>
    )
  }

  const getAvatarColor = (name: string) => {
    const colors = [
      "#FF6B6B",
      "#4ECDC4",
      "#45B7D1",
      "#FFA07A",
      "#98D8C8",
      "#F7DC6F",
      "#BB8FCE",
      "#85C1E2",
      "#F8B739",
      "#52B788",
    ]
    let hash = 0
    for (let i = 0; i < name.length; i++) {
      hash = name.charCodeAt(i) + ((hash << 5) - hash)
    }
    const index = Math.abs(hash) % colors.length
    return colors[index]
  }

  const scrollToGroup = (key: string) => {
    const element = groupRefs.current[key]
    if (element) {
      element.scrollIntoView({ behavior: "auto", block: "start" })
    }
  }

  const getScrollViewport = useCallback(() => {
    const container = scrollContainerRef.current
    if (!container) return null
    return container.closest(".ss-content-scroll-container") as HTMLElement | null
  }, [])

  const openOperation = (
    student: student,
    sourceEl?: HTMLElement | null,
    fromQuickStudent = false
  ) => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    if (rewardMode) {
      setQuickOperationStudentId(null)
      setRewardStudent(student)
      setRewardModalVisible(true)
      return
    }
    if (batchMode) {
      setQuickOperationStudentId(null)
      const isSelected = selectedStudentIds.includes(student.id)
      setSelectedStudentIds(
        isSelected
          ? selectedStudentIds.filter((id) => id !== student.id)
          : [...selectedStudentIds, student.id]
      )
      setStudentMultipliers((multipliers) => {
        const next = { ...multipliers }
        if (isSelected) {
          delete next[student.id]
        } else {
          next[student.id] = 1
        }
        return next
      })
      focusAndSelectSearch()
      return
    }

    const cardEl = sourceEl?.querySelector(".ant-card") as HTMLElement | null
    const cardBodyEl = sourceEl?.querySelector(".ant-card-body") as HTMLElement | null
    const sourceRect = (cardBodyEl ?? cardEl ?? sourceEl)?.getBoundingClientRect() ?? null
    const findLeafByText = (text: string) => {
      if (!sourceEl) return null
      return (
        Array.from(sourceEl.querySelectorAll<HTMLElement>("div, span"))
          .filter(
            (element) => element.children.length === 0 && element.textContent?.trim() === text
          )
          .sort((a, b) => {
            const aRect = a.getBoundingClientRect()
            const bRect = b.getBoundingClientRect()
            return aRect.width * aRect.height - bRect.width * bRect.height
          })[0] ?? null
      )
    }
    const displayPoints = getDisplayPoints(student)
    const scoreText = displayPoints > 0 ? `+${displayPoints}` : String(displayPoints)
    const sourceAvatarEl =
      (sourceEl?.querySelector('[data-operation-morph="avatar"]') as HTMLElement | null) ??
      (sourceEl?.querySelector(`img[alt="${CSS.escape(student.name)}"]`) as HTMLElement | null)
    const sourceNameEl =
      (sourceEl?.querySelector('[data-operation-morph="name"]') as HTMLElement | null) ??
      findLeafByText(student.name)
    const sourceScoreEl =
      (sourceEl?.querySelector('[data-operation-morph="score"]') as HTMLElement | null) ??
      findLeafByText(scoreText)
    const sourceElements: operationMorphElementRects = {
      avatar: sourceAvatarEl?.getBoundingClientRect() ?? null,
      name: sourceNameEl?.getBoundingClientRect() ?? null,
      score: sourceScoreEl?.getBoundingClientRect() ?? null,
      avatarBorderRadius: sourceAvatarEl
        ? window.getComputedStyle(sourceAvatarEl).borderRadius
        : null,
      surfaceBorderRadius: cardEl ? window.getComputedStyle(cardEl).borderRadius : null,
    }
    logHome("operation:morph:open", {
      student: student.name,
      hasSourceEl: Boolean(sourceEl),
      hasCardEl: Boolean(cardEl),
      hasCardBodyEl: Boolean(cardBodyEl),
      sourceRect: sourceRect
        ? {
            left: sourceRect.left,
            top: sourceRect.top,
            width: sourceRect.width,
            height: sourceRect.height,
          }
        : null,
      sourceElements: {
        avatar: sourceElements.avatar?.toJSON() ?? null,
        name: sourceElements.name?.toJSON() ?? null,
        score: sourceElements.score?.toJSON() ?? null,
        avatarBorderRadius: sourceElements.avatarBorderRadius,
        surfaceBorderRadius: sourceElements.surfaceBorderRadius,
      },
    })
    setOperationOriginRect(sourceRect)
    setOperationOriginElements(sourceElements)
    operationClosingRef.current = false
    operationCloseTokenRef.current += 1
    operationMorphAnimationRef.current?.cancel()
    operationMaskAnimationRef.current?.cancel()
    operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
    operationElementAnimationsRef.current = []

    setSelectedStudent(student)
    setQuickOperationStudentId(fromQuickStudent ? student.id : null)
    setCustomScore(undefined)
    setReasonContent("")
    setOperationVisible(true)
  }

  const playOperationMorph = useCallback(
    (attempt = 0) => {
      if (isPortraitMode) return false
      const modalEl = document.querySelector(`.${operationModalClass}`) as HTMLElement | null
      if (!modalEl) {
        const byClassCount = document.querySelectorAll(`.${operationModalClass}`).length
        const byRootCount = document.querySelectorAll(`.${operationModalRootClass}`).length
        const modalCount = document.querySelectorAll(".ant-modal").length
        const rootExists = Boolean(document.querySelector(`.${operationModalRootClass}`))
        logHome("operation:morph:modal-miss", {
          attempt,
          rootExists,
          byClassCount,
          byRootCount,
          modalCount,
        })
        return false
      }
      const modalSurfaceEl =
        (modalEl.querySelector(".ant-modal-container, .ant-modal-content") as HTMLElement | null) ??
        modalEl

      if (!operationOriginRect) {
        // Batch operation: there is no source card to morph from, so a previous
        // single-student open/close may have left the surface fixed at the old
        // card rect with visibility:hidden. Clear any leftover morph styling and
        // animations so the panel renders in place instead of staying invisible.
        for (const animation of modalSurfaceEl.getAnimations()) animation.cancel()
        modalEl.classList.remove("ss-operation-morph-active", "ss-operation-morph-closing")
        modalSurfaceEl.style.position = ""
        modalSurfaceEl.style.left = ""
        modalSurfaceEl.style.top = ""
        modalSurfaceEl.style.width = ""
        modalSurfaceEl.style.height = ""
        modalSurfaceEl.style.margin = ""
        modalSurfaceEl.style.transform = ""
        modalSurfaceEl.style.visibility = ""
        modalSurfaceEl.style.willChange = ""
        return false
      }

      logHome("operation:morph:surface-found", {
        attempt,
        surfaceTag: modalSurfaceEl.tagName,
        surfaceClassName: modalSurfaceEl.className,
        usesModalContainer: modalSurfaceEl.classList.contains("ant-modal-container"),
        usesModalContent: modalSurfaceEl.classList.contains("ant-modal-content"),
      })
      const maskEl = document.querySelector(
        `.${operationModalRootClass} .ant-modal-mask`
      ) as HTMLElement | null
      if (maskEl) {
        operationMaskAnimationRef.current?.cancel()
        maskEl.style.visibility = "visible"
        operationMaskAnimationRef.current = maskEl.animate(
          [
            { opacity: 0, backdropFilter: "blur(0px)", WebkitBackdropFilter: "blur(0px)" },
            { opacity: 1, backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" },
          ],
          {
            duration: operationMorphOpenDuration,
            easing: operationMorphEasing,
            fill: "both",
          }
        )
        logHome("operation:morph:mask-fade-in", {
          duration: operationMorphOpenDuration,
          easing: operationMorphEasing,
          keyframes: [0, 1],
        })
      } else {
        logHome("operation:morph:mask-miss")
      }

      // Animate the modal surface itself. Animating the outer .ant-modal only moves the
      // layout box; it does not make the card body visually become the modal container.
      operationMorphAnimationRef.current?.cancel()
      for (const animation of modalSurfaceEl.getAnimations()) {
        animation.cancel()
      }
      modalEl.classList.remove("ss-operation-morph-closing")
      modalEl.classList.add("ss-operation-morph-active")
      modalSurfaceEl.style.position = ""
      modalSurfaceEl.style.left = ""
      modalSurfaceEl.style.top = ""
      modalSurfaceEl.style.width = ""
      modalSurfaceEl.style.height = ""
      modalSurfaceEl.style.margin = ""
      modalSurfaceEl.style.transform = ""
      modalSurfaceEl.style.visibility = ""
      const modalRect = modalSurfaceEl.getBoundingClientRect()
      if (modalRect.width <= 0 || modalRect.height <= 0) {
        logHome("operation:morph:modal-rect-invalid", {
          attempt,
          width: modalRect.width,
          height: modalRect.height,
        })
        return false
      }
      logHome("operation:morph:computed", {
        modalRect: {
          left: modalRect.left,
          top: modalRect.top,
          width: modalRect.width,
          height: modalRect.height,
        },
        deltaX: operationOriginRect.left - modalRect.left,
        deltaY: operationOriginRect.top - modalRect.top,
        expectedStartRect: {
          left: operationOriginRect.left,
          top: operationOriginRect.top,
          width: operationOriginRect.width,
          height: operationOriginRect.height,
        },
        animateSupported: typeof modalEl.animate === "function",
        duration: operationMorphOpenDuration,
        easing: operationMorphEasing,
        animation: "ant-card-body 与 ant-modal-container 重合后，真实插值位置与宽高；遮罩同步淡入",
      })

      modalSurfaceEl.style.position = "fixed"
      modalSurfaceEl.style.left = `${operationOriginRect.left}px`
      modalSurfaceEl.style.top = `${operationOriginRect.top}px`
      modalSurfaceEl.style.width = `${operationOriginRect.width}px`
      modalSurfaceEl.style.height = `${operationOriginRect.height}px`
      modalSurfaceEl.style.margin = "0"
      modalSurfaceEl.style.transform = "none"
      const positionedStartRect = modalSurfaceEl.getBoundingClientRect()
      logHome("operation:morph:viewport-start", {
        requested: operationOriginRect.toJSON(),
        actual: positionedStartRect.toJSON(),
        error: {
          left: positionedStartRect.left - operationOriginRect.left,
          top: positionedStartRect.top - operationOriginRect.top,
          width: positionedStartRect.width - operationOriginRect.width,
          height: positionedStartRect.height - operationOriginRect.height,
        },
      })

      operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
      operationElementAnimationsRef.current = []
      const elementMorphTargets = [
        {
          key: "avatar",
          selector: ".ss-operation-designed-avatar",
          sourceRect: operationOriginElements?.avatar ?? null,
        },
        {
          key: "name",
          selector: ".ss-operation-designed-name",
          sourceRect: operationOriginElements?.name ?? null,
        },
        {
          key: "score",
          selector: ".ss-operation-designed-score-value",
          sourceRect: operationOriginElements?.score ?? null,
        },
      ]
      const elementMorphLog: Record<string, unknown> = {}
      for (const item of elementMorphTargets) {
        const targetEl = modalEl.querySelector(item.selector) as HTMLElement | null
        if (!targetEl || !item.sourceRect) {
          elementMorphLog[item.key] = {
            found: Boolean(targetEl),
            hasSourceRect: Boolean(item.sourceRect),
          }
          continue
        }
        const targetRect = targetEl.getBoundingClientRect()
        const morph = getOperationElementMorph(targetRect, item.sourceRect)
        targetEl.style.transformOrigin = "top left"
        const fromKeyframe: Keyframe = { transform: morph.transform }
        const toKeyframe: Keyframe = { transform: "translate3d(0, 0, 0) scale(1, 1)" }
        if (item.key === "avatar" && operationOriginElements?.avatarBorderRadius) {
          fromKeyframe.borderRadius = getCompensatedBorderRadius(
            operationOriginElements.avatarBorderRadius,
            morph.scale
          )
          toKeyframe.borderRadius = "50%"
        }
        const animation = targetEl.animate([fromKeyframe, toKeyframe], {
          duration: operationMorphOpenDuration,
          easing: operationMorphEasing,
          fill: "both",
        })
        operationElementAnimationsRef.current.push(animation)
        elementMorphLog[item.key] = {
          sourceRect: item.sourceRect.toJSON(),
          targetRect: targetRect.toJSON(),
          ...morph,
        }
      }
      logHome("operation:morph:shared-elements-start", elementMorphLog)

      modalSurfaceEl.style.position = "fixed"
      modalSurfaceEl.style.left = `${modalRect.left}px`
      modalSurfaceEl.style.top = `${modalRect.top}px`
      modalSurfaceEl.style.width = `${modalRect.width}px`
      modalSurfaceEl.style.height = `${modalRect.height}px`
      modalSurfaceEl.style.margin = "0"
      modalSurfaceEl.style.transform = "none"
      modalSurfaceEl.style.transformOrigin = "top left"
      modalSurfaceEl.style.willChange = "left, top, width, height"
      operationMorphAnimationRef.current = modalSurfaceEl.animate(
        [
          {
            left: `${operationOriginRect.left}px`,
            top: `${operationOriginRect.top}px`,
            width: `${operationOriginRect.width}px`,
            height: `${operationOriginRect.height}px`,
            borderRadius: operationOriginElements?.surfaceBorderRadius ?? "12px",
          },
          {
            left: `${modalRect.left}px`,
            top: `${modalRect.top}px`,
            width: `${modalRect.width}px`,
            height: `${modalRect.height}px`,
            borderRadius: "20px",
          },
        ],
        {
          duration: operationMorphOpenDuration,
          easing: operationMorphEasing,
          fill: "both",
        }
      )
      logHome("operation:morph:animation-start", {
        attempt,
        currentTime: operationMorphAnimationRef.current.currentTime,
        playState: operationMorphAnimationRef.current.playState,
      })
      operationMorphAnimationRef.current.onfinish = () => {
        modalEl.classList.remove("ss-operation-morph-active")
        operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
        operationElementAnimationsRef.current = []
        logHome("operation:morph:animation-finish")
      }
      operationMorphAnimationRef.current.oncancel = () => {
        modalEl.classList.remove("ss-operation-morph-active")
        logHome("operation:morph:animation-cancel")
      }
      return true
    },
    [
      isPortraitMode,
      operationMorphEasing,
      operationMorphOpenDuration,
      operationOriginElements,
      operationOriginRect,
      operationModalClass,
      operationModalRootClass,
    ]
  )

  useLayoutEffect(() => {
    if (isPortraitMode || !operationVisible) return

    logHome("operation:morph:layout-open", {
      hasOriginRect: Boolean(operationOriginRect),
    })
    let attempt = 0
    const maxAttempts = 120

    const run = () => {
      operationMorphRafRef.current = null
      const done = playOperationMorph(attempt)
      if (done) return
      if (attempt >= maxAttempts) {
        logHome("operation:morph:retry-exhausted", { attempts: attempt + 1 })
        return
      }
      attempt += 1
      operationMorphRafRef.current = window.requestAnimationFrame(run)
    }
    operationMorphRafRef.current = window.requestAnimationFrame(run)

    return () => {
      if (operationMorphRafRef.current !== null) {
        window.cancelAnimationFrame(operationMorphRafRef.current)
        operationMorphRafRef.current = null
      }
    }
  }, [isPortraitMode, operationVisible, operationOriginRect, playOperationMorph])

  const finishCloseOperationModal = useCallback((skipCancelMorph = false) => {
    if (!skipCancelMorph) {
      operationMorphAnimationRef.current?.cancel()
    }
    operationMorphAnimationRef.current = null
    operationMaskAnimationRef.current?.cancel()
    operationMaskAnimationRef.current = null
    operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
    operationElementAnimationsRef.current = []
    if (operationMorphRafRef.current !== null) {
      window.cancelAnimationFrame(operationMorphRafRef.current)
      operationMorphRafRef.current = null
    }
    operationClosingRef.current = false
    setOperationScrollbar((previous) =>
      previous.visible ? { ...previous, visible: false } : previous
    )
    setOperationVisible(false)
    setOperationOriginRect(null)
    setOperationOriginElements(null)
  }, [])

  const closeOperationModal = useCallback(() => {
    logHome("operation:morph:close", {
      hasAnimation: Boolean(operationMorphAnimationRef.current),
      playState: operationMorphAnimationRef.current?.playState,
      currentTime: operationMorphAnimationRef.current?.currentTime,
    })
    setOperationScrollbar((previous) =>
      previous.visible ? { ...previous, visible: false } : previous
    )
    if (operationMorphRafRef.current !== null) {
      window.cancelAnimationFrame(operationMorphRafRef.current)
      operationMorphRafRef.current = null
    }
    if (
      !isPortraitMode &&
      operationVisible &&
      operationOriginRect &&
      !operationClosingRef.current
    ) {
      const modalEl = document.querySelector(`.${operationModalClass}`) as HTMLElement | null
      const modalSurfaceEl = modalEl
        ? ((modalEl.querySelector(
            ".ant-modal-container, .ant-modal-content"
          ) as HTMLElement | null) ?? modalEl)
        : null
      if (modalEl && modalSurfaceEl) {
        const modalRect = modalSurfaceEl.getBoundingClientRect()
        if (modalRect.width > 0 && modalRect.height > 0) {
          const closeToken = ++operationCloseTokenRef.current
          operationClosingRef.current = true
          operationMorphAnimationRef.current?.cancel()
          operationMaskAnimationRef.current?.cancel()
          operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
          operationElementAnimationsRef.current = []
          modalEl.classList.remove("ss-operation-morph-active")
          modalEl.classList.add("ss-operation-morph-closing")
          modalSurfaceEl.style.transformOrigin = "top left"
          modalSurfaceEl.style.willChange = "left, top, width, height"
          const maskEl = document.querySelector(
            `.${operationModalRootClass} .ant-modal-mask`
          ) as HTMLElement | null
          const closingElementTargets = [
            {
              key: "avatar",
              selector: ".ss-operation-designed-avatar",
              sourceRect: operationOriginElements?.avatar ?? null,
            },
            {
              key: "name",
              selector: ".ss-operation-designed-name",
              sourceRect: operationOriginElements?.name ?? null,
            },
            {
              key: "score",
              selector: ".ss-operation-designed-score-value",
              sourceRect: operationOriginElements?.score ?? null,
            },
          ]
          const previousSurfaceStyle = {
            position: modalSurfaceEl.style.position,
            left: modalSurfaceEl.style.left,
            top: modalSurfaceEl.style.top,
            width: modalSurfaceEl.style.width,
            height: modalSurfaceEl.style.height,
            margin: modalSurfaceEl.style.margin,
            transform: modalSurfaceEl.style.transform,
          }
          modalSurfaceEl.style.position = "fixed"
          modalSurfaceEl.style.left = `${operationOriginRect.left}px`
          modalSurfaceEl.style.top = `${operationOriginRect.top}px`
          modalSurfaceEl.style.width = `${operationOriginRect.width}px`
          modalSurfaceEl.style.height = `${operationOriginRect.height}px`
          modalSurfaceEl.style.margin = "0"
          modalSurfaceEl.style.transform = "none"
          const collapsedElementRects = new Map<string, DOMRect>()
          for (const item of closingElementTargets) {
            const targetEl = modalEl.querySelector(item.selector) as HTMLElement | null
            if (targetEl) collapsedElementRects.set(item.key, targetEl.getBoundingClientRect())
          }
          modalSurfaceEl.style.position = previousSurfaceStyle.position
          modalSurfaceEl.style.left = previousSurfaceStyle.left
          modalSurfaceEl.style.top = previousSurfaceStyle.top
          modalSurfaceEl.style.width = previousSurfaceStyle.width
          modalSurfaceEl.style.height = previousSurfaceStyle.height
          modalSurfaceEl.style.margin = previousSurfaceStyle.margin
          modalSurfaceEl.style.transform = previousSurfaceStyle.transform

          for (const item of closingElementTargets) {
            const targetEl = modalEl.querySelector(item.selector) as HTMLElement | null
            const collapsedRect = collapsedElementRects.get(item.key)
            if (!targetEl || !item.sourceRect || !collapsedRect) continue
            const morph = getOperationElementMorph(collapsedRect, item.sourceRect)
            const fromKeyframe: Keyframe = {
              transform: "translate3d(0, 0, 0) scale(1, 1)",
            }
            const toKeyframe: Keyframe = { transform: morph.transform }
            if (item.key === "avatar" && operationOriginElements?.avatarBorderRadius) {
              fromKeyframe.borderRadius = "50%"
              toKeyframe.borderRadius = getCompensatedBorderRadius(
                operationOriginElements.avatarBorderRadius,
                morph.scale
              )
            }
            targetEl.style.transformOrigin = "top left"
            operationElementAnimationsRef.current.push(
              targetEl.animate([fromKeyframe, toKeyframe], {
                duration: operationMorphCloseDuration,
                easing: operationMorphCloseEasing,
                fill: "both",
              })
            )
          }
          logHome("operation:morph:close-keyframes", {
            sourceRect: operationOriginRect.toJSON(),
            targetRect: modalRect.toJSON(),
            deltaX: operationOriginRect.left - modalRect.left,
            deltaY: operationOriginRect.top - modalRect.top,
            duration: operationMorphCloseDuration,
            easing: operationMorphCloseEasing,
            animation: "真实插值位置与宽高；遮罩同步淡出",
          })
          operationMorphAnimationRef.current = modalSurfaceEl.animate(
            [
              {
                left: `${modalRect.left}px`,
                top: `${modalRect.top}px`,
                width: `${modalRect.width}px`,
                height: `${modalRect.height}px`,
                borderRadius: "20px",
              },
              {
                left: `${operationOriginRect.left}px`,
                top: `${operationOriginRect.top}px`,
                width: `${operationOriginRect.width}px`,
                height: `${operationOriginRect.height}px`,
                borderRadius: operationOriginElements?.surfaceBorderRadius ?? "12px",
              },
            ],
            {
              duration: operationMorphCloseDuration,
              easing: operationMorphCloseEasing,
              fill: "both",
            }
          )
          if (maskEl) {
            operationMaskAnimationRef.current = maskEl.animate(
              [
                { opacity: 1, backdropFilter: "blur(8px)", WebkitBackdropFilter: "blur(8px)" },
                { opacity: 0, backdropFilter: "blur(0px)", WebkitBackdropFilter: "blur(0px)" },
              ],
              {
                duration: operationMorphCloseDuration,
                easing: operationMorphCloseEasing,
                fill: "both",
              }
            )
            logHome("operation:morph:mask-fade-out", {
              duration: operationMorphCloseDuration,
              easing: operationMorphCloseEasing,
              keyframes: [1, 0],
            })
          }
          operationMorphAnimationRef.current.onfinish = () => {
            if (operationCloseTokenRef.current !== closeToken || !operationClosingRef.current) {
              logHome("operation:morph:close-animation-finish:stale", { closeToken })
              return
            }
            logHome("operation:morph:close-animation-finish")
            if (maskEl) {
              maskEl.style.visibility = "hidden"
              logHome("operation:morph:mask-fade-out-finish")
            }
            modalSurfaceEl.style.visibility = "hidden"
            modalEl.classList.remove("ss-operation-morph-closing")
            operationElementAnimationsRef.current.forEach((animation) => animation.cancel())
            operationElementAnimationsRef.current = []
            finishCloseOperationModal(true)
          }
          operationMorphAnimationRef.current.oncancel = () => {
            if (operationCloseTokenRef.current !== closeToken || !operationClosingRef.current) {
              logHome("operation:morph:close-animation-cancel:stale", { closeToken })
              return
            }
            logHome("operation:morph:close-animation-cancel")
            modalEl.classList.remove("ss-operation-morph-closing")
            finishCloseOperationModal()
          }
          window.setTimeout(() => {
            if (operationCloseTokenRef.current !== closeToken || !operationClosingRef.current)
              return
            logHome("operation:morph:close-animation-timeout", {
              duration: operationMorphCloseDuration,
            })
            finishCloseOperationModal()
          }, operationMorphCloseDuration + 150)
          return
        }
      }
    }
    finishCloseOperationModal()
  }, [
    finishCloseOperationModal,
    isPortraitMode,
    operationMorphCloseDuration,
    operationMorphCloseEasing,
    operationModalClass,
    operationModalRootClass,
    operationOriginElements,
    operationOriginRect,
    operationVisible,
  ])

  const handleToggleRewardMode = () => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    if (!rewardMode && rewards.length === 0) {
      messageApi.warning(t("rewardExchange.noAffordableRewards"))
      return
    }
    setRewardMode((prev) => !prev)
    setBatchMode(false)
    setSelectedStudentIds([])
    closeOperationModal()
    setQuickActionStudentId(null)
    setRewardStudent(null)
    setRewardModalVisible(false)
  }

  const affordableRewards = useMemo(() => {
    if (!rewardStudent) return []
    return rewards
      .filter((r) => r.cost_points <= Number(rewardStudent.reward_points || 0))
      .sort((a, b) => a.cost_points - b.cost_points || a.name.localeCompare(b.name, "zh-CN"))
  }, [rewards, rewardStudent])

  const handleRedeemReward = async (reward: rewardSetting) => {
    if (!(window as any).api || !rewardStudent) return
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setRedeemLoading(true)
    const res = await (window as any).api.rewardRedeem({
      student_name: rewardStudent.name,
      reward_id: reward.id,
    })
    setRedeemLoading(false)
    if (res.success) {
      messageApi.success(
        t("rewardExchange.redeemSuccess", {
          student: rewardStudent.name,
          reward: reward.name,
          points: reward.cost_points,
        })
      )
      setRewardModalVisible(false)
      setRewardStudent(null)
      setRewardMode(false)
      fetchData(true)
      fetchLatestEvent()
      emitDataUpdated("students")
      return
    }
    messageApi.error(res.message || t("rewardExchange.redeemFailed"))
  }

  // 竖屏积分操作抽屉：支持系统返回键关闭
  const closeOperationModalRef = useRef(closeOperationModal)
  closeOperationModalRef.current = closeOperationModal
  // 由下拉手势 effect 提供：从当前动画位置反向滑出（可打断打开动画），并带动底栏
  const drawerAnimatedCloseRef = useRef<(() => void) | null>(null)
  useEffect(() => {
    if (!isPortraitMode || !operationVisible) return
    const marker = { ssOperationDrawer: true }
    window.history.pushState(marker, "")
    let handledByPopstate = false
    const onPopState = () => {
      handledByPopstate = true
      if (drawerAnimatedCloseRef.current) drawerAnimatedCloseRef.current()
      else closeOperationModalRef.current()
    }
    window.addEventListener("popstate", onPopState)
    return () => {
      window.removeEventListener("popstate", onPopState)
      // 非返回键关闭（点击关闭/提交成功等）时，回退掉我们压入的历史记录
      if (!handledByPopstate && window.history.state?.ssOperationDrawer) {
        window.history.back()
      }
    }
  }, [isPortraitMode, operationVisible])

  // 竖屏多选模式：支持系统返回键退出（积分操作抽屉打开时由抽屉自己处理返回）
  const operationVisibleRef = useRef(operationVisible)
  operationVisibleRef.current = operationVisible
  useEffect(() => {
    if (!isPortraitMode || !batchMode) return
    window.history.pushState({ ssBatchMode: true }, "")
    let handledByPopstate = false
    const onPopState = () => {
      if (operationVisibleRef.current) return
      handledByPopstate = true
      setBatchMode(false)
      setSelectedStudentIds([])
      setStudentMultipliers({})
    }
    window.addEventListener("popstate", onPopState)
    return () => {
      window.removeEventListener("popstate", onPopState)
      if (!handledByPopstate && window.history.state?.ssBatchMode) {
        window.history.back()
      }
    }
  }, [isPortraitMode, batchMode])

  // 竖屏积分操作抽屉：下拉达到一定距离或速度则关闭，否则回弹
  useEffect(() => {
    if (!isPortraitMode || !operationVisible) return
    const CLOSE_DISTANCE = 120
    const CLOSE_VELOCITY = 0.6 // px/ms
    const MIN_FLICK_DISTANCE = 30
    let wrapper: HTMLElement | null = null
    let startY = 0
    let startX = 0
    let startTime = 0
    let dragging = false
    let tracking = false
    let lastDy = 0
    let closing = false
    let rafId: number | null = null

    const getWrapper = () =>
      document
        .querySelector<HTMLElement>(".ss-operation-drawer")
        ?.closest<HTMLElement>(".ant-drawer-content-wrapper") ?? null
    const getMask = (el: HTMLElement) =>
      el.parentElement?.querySelector<HTMLElement>(".ant-drawer-mask") ?? null

    // p: 0=抽屉完全展开，1=完全收起。同步驱动抽屉位移、遮罩透明度与底部工具栏。
    const applyProgress = (el: HTMLElement, p: number, maskK: number) => {
      const q = Math.min(1, Math.max(0, p))
      el.style.transition = "none"
      el.style.transform = `translateY(${q * el.offsetHeight}px)`
      const mask = getMask(el)
      if (mask) {
        mask.style.transition = "none"
        mask.style.opacity = String(Math.min(1, maskK * (1 - q)))
      }
      const tb = immersiveToolbarRef.current
      if (tb) {
        tb.style.transition = "none"
        tb.style.opacity = String(0.22 + 0.78 * q)
        tb.style.filter = `blur(${8 * (1 - q)}px)`
        tb.style.transform = `translateX(-50%) translateY(${84 * (1 - q)}px) rotate(${-5 * (1 - q)}deg) scale(${0.94 + 0.06 * q})`
      }
    }

    const currentMaskK = (el: HTMLElement, p0: number) => {
      const mask = getMask(el)
      if (!mask) return 1
      const o = parseFloat(getComputedStyle(mask).opacity)
      return Number.isFinite(o) ? o / Math.max(0.001, 1 - p0) : 1
    }

    const animateProgress = (
      el: HTMLElement,
      from: number,
      to: number,
      duration: number,
      maskK: number,
      done: () => void
    ) => {
      if (rafId !== null) cancelAnimationFrame(rafId)
      const t0 = performance.now()
      const step = (now: number) => {
        const k = Math.min(1, (now - t0) / duration)
        const e = 1 - Math.pow(1 - k, 3)
        applyProgress(el, from + (to - from) * e, maskK)
        if (k < 1) {
          rafId = requestAnimationFrame(step)
        } else {
          rafId = null
          done()
        }
      }
      rafId = requestAnimationFrame(step)
    }

    const resetInline = (el: HTMLElement) => {
      el.style.transition = ""
      el.style.transform = ""
      const mask = getMask(el)
      if (mask) {
        mask.style.transition = ""
        mask.style.opacity = ""
      }
      const tb = immersiveToolbarRef.current
      if (tb) {
        tb.style.transition = ""
        tb.style.opacity = ""
        tb.style.filter = ""
        tb.style.transform = ""
      }
    }

    // 从当前实际位置（含打开动画进行中）直接反向滑出，不跳到动画终点
    const closeAnimated = () => {
      const el = getWrapper()
      if (!el || closing) {
        if (!el) closeOperationModalRef.current()
        return
      }
      closing = true
      const cs = getComputedStyle(el)
      const h = el.offsetHeight || 1
      const p0 = Math.min(1, Math.max(0, new DOMMatrixReadOnly(cs.transform).m42 / h))
      const maskK = currentMaskK(el, p0)
      el.style.opacity = cs.opacity
      animateProgress(el, p0, 1, Math.max(120, 240 * (1 - p0)), maskK, () =>
        closeOperationModalRef.current()
      )
    }
    drawerAnimatedCloseRef.current = closeAnimated

    const hasScrolledAncestor = (target: HTMLElement) => {
      let el: HTMLElement | null = target
      while (el && wrapper && wrapper.contains(el)) {
        if (el.scrollHeight > el.clientHeight && el.scrollTop > 0) return true
        el = el.parentElement
      }
      return false
    }

    const onStart = (e: TouchEvent) => {
      const target = e.target as HTMLElement | null
      if (closing || !target || e.touches.length !== 1) return
      // antd 6：className 落在内层 .ant-drawer-section 上，content-wrapper 是它的祖先
      const el = target.closest(".ss-operation-drawer")?.closest(".ant-drawer-content-wrapper")
      if (!el) return
      wrapper = el as HTMLElement
      if (hasScrolledAncestor(target)) return
      tracking = true
      dragging = false
      lastDy = 0
      startY = e.touches[0].clientY
      startX = e.touches[0].clientX
      startTime = performance.now()
      scrollBase = bodyEl?.scrollTop ?? 0
    }

    // 内容区在顶部时禁用浏览器竖向原生手势（touch-action 须在 touchstart 前生效），
    // 否则浏览器会抢走手势，touchmove 变为不可取消，抽屉无法跟手；向上滑改为手动滚动。
    const bodyEl = document.querySelector<HTMLElement>(".ss-operation-drawer .ant-drawer-body")
    const syncTouchAction = () => {
      if (!bodyEl) return
      bodyEl.style.touchAction = bodyEl.scrollTop <= 0 ? "pan-x" : ""
    }
    syncTouchAction()
    bodyEl?.addEventListener("scroll", syncTouchAction, { passive: true })
    let scrollBase = 0

    const onMove = (e: TouchEvent) => {
      if (!tracking || !wrapper) return
      const dy = e.touches[0].clientY - startY
      const dx = e.touches[0].clientX - startX
      if (!dragging) {
        if (Math.abs(dx) > Math.abs(dy)) {
          tracking = false
          return
        }
        if (dy < 0) {
          if (bodyEl && bodyEl.contains(e.target as Node)) bodyEl.scrollTop = scrollBase - dy
          return
        }
        if (dy < 8) return
        dragging = true
      }
      if (e.cancelable) e.preventDefault()
      lastDy = Math.max(0, dy)
      applyProgress(wrapper, lastDy / (wrapper.offsetHeight || 1), 1)
    }

    const onEnd = () => {
      if (!tracking || !wrapper) return
      tracking = false
      if (!dragging) return
      dragging = false
      const el = wrapper
      const elapsed = Math.max(1, performance.now() - startTime)
      const velocity = lastDy / elapsed
      const shouldClose =
        lastDy >= CLOSE_DISTANCE || (velocity >= CLOSE_VELOCITY && lastDy >= MIN_FLICK_DISTANCE)
      const p0 = lastDy / (el.offsetHeight || 1)
      if (shouldClose) {
        closing = true
        animateProgress(el, p0, 1, Math.max(120, 240 * (1 - p0)), 1, () =>
          closeOperationModalRef.current()
        )
      } else {
        animateProgress(el, p0, 0, Math.max(120, 260 * p0 + 100), 1, () => resetInline(el))
      }
    }

    document.addEventListener("touchstart", onStart, { passive: true })
    document.addEventListener("touchmove", onMove, { passive: false })
    document.addEventListener("touchend", onEnd, { passive: true })
    document.addEventListener("touchcancel", onEnd, { passive: true })
    return () => {
      document.removeEventListener("touchstart", onStart)
      document.removeEventListener("touchmove", onMove)
      document.removeEventListener("touchend", onEnd)
      document.removeEventListener("touchcancel", onEnd)
      bodyEl?.removeEventListener("scroll", syncTouchAction)
      if (rafId !== null) cancelAnimationFrame(rafId)
      drawerAnimatedCloseRef.current = null
      // 此时抽屉已关闭、底栏 class 已恢复，清掉内联样式不会产生闪动
      const tb = immersiveToolbarRef.current
      if (tb) {
        tb.style.transition = ""
        tb.style.opacity = ""
        tb.style.filter = ""
        tb.style.transform = ""
      }
    }
  }, [isPortraitMode, operationVisible])

  const performSubmit = async (
    targetStudents: student[],
    delta: number,
    content: string,
    operationMultiplier = 1
  ) => {
    if (!(window as any).api) return
    if (submitInFlightRef.current) {
      logHome("performSubmit:ignored-duplicate", { studentCount: targetStudents.length, delta })
      return
    }
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    if (targetStudents.length === 0) {
      messageApi.warning(t("home.selectStudentFirst"))
      return
    }

    setSubmitLoading(true)
    submitInFlightRef.current = true
    logHome("performSubmit:start", { studentCount: targetStudents.length, delta, content })
    try {
      let successCount = 0
      const createdUuids: string[] = []

      for (const student of targetStudents) {
        const multiplier = batchMode ? (studentMultipliers[student.id] ?? 1) : 1
        const effectiveDelta = delta * operationMultiplier * multiplier
        logHome("performSubmit:createEvent:request", {
          student: student.name,
          displayedScore: student.score,
          displayedRewardPoints: student.reward_points,
          delta: effectiveDelta,
          multiplier,
          operationMultiplier,
        })
        const res = await (window as any).api.createEvent({
          student_name: student.name,
          reason_content: content,
          delta: effectiveDelta,
        })

        logHome("performSubmit:createEvent:response", {
          student: student.name,
          delta: effectiveDelta,
          multiplier,
          success: Boolean(res?.success),
          message: (res as any)?.message,
        })
        if (res.success) {
          successCount += 1
          if (res.uuid) createdUuids.push(res.uuid)
        }
      }

      if (createdUuids.length > 0) saveLastOperationUuids(createdUuids)

      if (successCount > 0) {
        const completedQuickStudentId =
          quickOperationStudentId !== null &&
          targetStudents.length === 1 &&
          targetStudents[0]?.id === quickOperationStudentId
            ? quickOperationStudentId
            : null
        if (completedQuickStudentId !== null) {
          const quickStudentRemoveRes = await (window as any).api.quickStudentRemove?.(
            completedQuickStudentId
          )
          if (quickStudentRemoveRes?.success) {
            setQuickStudentIds((previous) =>
              previous.filter((studentId) => studentId !== completedQuickStudentId)
            )
          } else {
            logHome("performSubmit:quick-student-remove-failed", {
              studentId: completedQuickStudentId,
              message: quickStudentRemoveRes?.message,
            })
          }
        }
        if (targetStudents.length === 1) {
          const student = targetStudents[0]
          messageApi.success(
            delta > 0
              ? t("home.scoreAdded", { name: student.name, points: Math.abs(delta) })
              : t("home.scoreDeducted", { name: student.name, points: Math.abs(delta) })
          )
        } else if (successCount === targetStudents.length) {
          messageApi.success(t("home.batchSuccess", { count: successCount }))
        } else {
          messageApi.warning(
            t("home.batchPartial", { success: successCount, total: targetStudents.length })
          )
        }

        setSelectedStudentIds([])
        setStudentMultipliers({})
        setBatchMode(false)
        setSelectedStudent(null)
        setQuickOperationStudentId(null)
        closeOperationModal()
        setCustomScore(undefined)
        setReasonContent("")
        setQuickActionStudentId(null)
        fetchData(true)
        fetchLatestEvent()
        emitDataUpdated("events")
        logHome("performSubmit:afterSuccessRefreshDispatched", {
          studentCount: targetStudents.length,
          delta,
        })
      } else {
        messageApi.warning(
          t("home.batchPartial", { success: successCount, total: targetStudents.length })
        )
      }
    } finally {
      submitInFlightRef.current = false
      setSubmitLoading(false)
    }
  }

  const handleUndoLastEvent = async () => {
    if (!(window as any).api) return
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    // 上一步若是批量操作，这里一次撤掉该批次的全部事件；否则回退到只撤最新一条。
    const batchUuids = readLastOperationUuids()
    const targetUuids =
      batchUuids.length > 0 ? batchUuids : latestEvent ? [latestEvent.uuid] : []
    if (targetUuids.length === 0) {
      messageApi.warning(t("home.undoUnavailable"))
      return
    }

    setUndoLoading(true)
    let undone = 0
    let failure: string | null = null
    for (const uuid of targetUuids) {
      const res = await (window as any).api.deleteEvent(uuid)
      if (res.success) undone += 1
      else if (!failure) failure = (res as any).message || null
    }

    if (undone > 0) {
      saveLastOperationUuids([])
      messageApi.success(
        undone > 1
          ? t("home.undoBatchSuccess", { count: undone })
          : t("home.undoLastSuccess")
      )
      fetchData(true)
      fetchLatestEvent()
      emitDataUpdated("events")
    } else {
      // 这批记录可能已经被结算或被其他设备撤销，清掉记录避免一直撤销失败。
      saveLastOperationUuids([])
      messageApi.error(failure || t("score.undoFailed"))
      fetchData(true)
      fetchLatestEvent()
    }
    setUndoLoading(false)
  }

  const handleReasonSelect = (reason: reason) => {
    const targets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
    if (targets.length === 0) {
      messageApi.warning(t("home.selectStudentFirst"))
      return
    }
    performSubmit(targets, reason.delta, reason.content)
  }

  const openReasonAction = (selectedReason: reason) => {
    const targets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
    if (targets.length === 0) {
      messageApi.warning(t("home.selectStudentFirst"))
      return
    }
    setReasonActionDraft(selectedReason)
    setReasonActionForGroup(false)
    setReasonActionMultiplier(1)
    setReasonActionNote("")
    setReasonActionVisible(true)
  }

  const confirmReasonAction = () => {
    if (!reasonActionDraft) return
    const note = reasonActionNote.trim()
    const content = reasonActionDraft.content
      ? note
        ? `${reasonActionDraft.content}${note}`
        : reasonActionDraft.content
      : note
    setReasonActionVisible(false)
    if (reasonActionForGroup) {
      void saveGroupScore(reasonActionDraft.delta * reasonActionMultiplier, content)
      return
    }
    const targets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
    performSubmit(targets, reasonActionDraft.delta, content, reasonActionMultiplier)
  }

  const openCustomScoreAction = (delta: number, forGroup = false, content = "") => {
    if (!forGroup) {
      const targets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
      if (targets.length === 0) {
        messageApi.warning(t("home.selectStudentFirst"))
        return
      }
    }
    setReasonActionDraft({ id: 0, content, delta, category: "" })
    setReasonActionForGroup(forGroup)
    setReasonActionMultiplier(1)
    setReasonActionNote("")
    setReasonActionVisible(true)
  }

  const handleNoReasonQuickSelect = (delta: number) => {
    const targets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
    if (targets.length === 0) {
      messageApi.warning(t("home.selectStudentFirst"))
      return
    }
    performSubmit(targets, delta, "")
  }

  const cancelLongPress = () => {
    if (longPressTimerRef.current !== null) {
      window.clearTimeout(longPressTimerRef.current)
      longPressTimerRef.current = null
    }
  }

  const startLongPress = (student: student) => {
    if (rewardMode) return
    cancelLongPress()
    longPressTimerRef.current = window.setTimeout(() => {
      if (!canEdit) {
        messageApi.error(t("common.readOnly"))
        return
      }
      setQuickActionStudentId(student.id)
      suppressClickRef.current = true
      longPressTimerRef.current = null
    }, LONG_PRESS_DELAY_MS)
  }

  const handleCardTouchStart = (student: student) => (e: React.TouchEvent) => {
    if (batchMode) return
    const touch = e.touches[0]
    longPressTouchOriginRef.current = touch ? { x: touch.clientX, y: touch.clientY } : null
    startLongPress(student)
  }

  const handleCardTouchMove = (e: React.TouchEvent) => {
    const origin = longPressTouchOriginRef.current
    const touch = e.touches[0]
    if (!origin || !touch) return
    // 手指已明显移动（正在滚动/拖动），不再当作长按。
    if (
      Math.abs(touch.clientX - origin.x) >= LONG_PRESS_MOVE_SLOP_PX ||
      Math.abs(touch.clientY - origin.y) >= LONG_PRESS_MOVE_SLOP_PX
    ) {
      longPressTouchOriginRef.current = null
      cancelLongPress()
    }
  }

  const handleCardTouchEnd = () => {
    longPressTouchOriginRef.current = null
    cancelLongPress()
  }

  const openQuickAction = (student: student) => {
    if (rewardMode) return
    cancelLongPress()
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setQuickActionStudentId(student.id)
    suppressClickRef.current = true
  }

  const handleQuickAdjust = (student: student, delta: number) => {
    if (rewardMode) return
    const content = delta > 0 ? t("home.addPoints") : t("home.deductPoints")
    performSubmit([student], delta, content)
    setQuickActionStudentId(null)
  }

  const handleSelectAllStudents = () => {
    setSelectedStudentIds(students.map((s) => s.id))
    setStudentMultipliers((previous) =>
      Object.fromEntries(students.map((s) => [s.id, previous[s.id] ?? 1]))
    )
  }

  const handleClearSelectedStudents = () => {
    setSelectedStudentIds([])
    setStudentMultipliers({})
  }

  const handleEnterBatchMode = () => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setBatchMode(true)
    setSelectedStudent(null)
    setStudentMultipliers({})
    closeOperationModal()
    setQuickActionStudentId(null)
  }

  const handleExitBatchMode = () => {
    setBatchMode(false)
    setSelectedStudentIds([])
    setStudentMultipliers({})
  }

  const handleOpenBatchOperation = () => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    if (selectedStudents.length === 0) {
      messageApi.warning(t("home.selectStudentFirst"))
      return
    }
    setSelectedStudent(null)
    setCustomScore(undefined)
    setReasonContent("")
    setOperationVisible(true)
  }

  const readFileAsDataUrl = (file: File): Promise<string> => {
    return new Promise((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => {
        const result = reader.result
        if (typeof result === "string") resolve(result)
        else reject(new Error("invalid-result"))
      }
      reader.onerror = () => reject(reader.error || new Error("read-failed"))
      reader.readAsDataURL(file)
    })
  }

  const handleAvatarEditorFileChange = async (file?: File) => {
    if (!file) return
    if (!file.type.startsWith("image/")) {
      messageApi.error(t("students.avatarInvalidFile"))
      return
    }
    const maxSize = 2 * 1024 * 1024
    if (file.size > maxSize) {
      messageApi.error(t("students.avatarTooLarge"))
      return
    }
    try {
      const dataUrl = await readFileAsDataUrl(file)
      setAvatarEditorValue(dataUrl)
    } catch {
      messageApi.error(t("students.avatarReadFailed"))
    }
  }

  const handleAvatarPasteFromClipboard = async () => {
    if (typeof navigator === "undefined" || !navigator.clipboard?.read) {
      messageApi.error(t("students.avatarClipboardUnsupported"))
      return
    }
    try {
      const clipboardItems = await navigator.clipboard.read()
      for (const item of clipboardItems) {
        const imageType = item.types.find((type) => type.startsWith("image/"))
        if (!imageType) continue
        const blob = await item.getType(imageType)
        const ext = imageType.split("/")[1] || "png"
        const file = new File([blob], `avatar-clipboard.${ext}`, { type: imageType })
        await handleAvatarEditorFileChange(file)
        return
      }
      messageApi.warning(t("students.avatarClipboardNoImage"))
    } catch {
      messageApi.error(t("students.avatarClipboardReadFailed"))
    }
  }

  const openRenameStudent = (target: student) => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setRenameStudent(target)
    setRenameValue(target.name)
    setRenameVisible(true)
  }

  const handleRenameStudent = async () => {
    if (!renameStudent || !(window as any).api) return
    const nextName = renameValue.trim()
    if (!nextName) {
      messageApi.warning(`${t("common.pleaseEnter")} ${t("common.name")}`)
      return
    }
    if (nextName === renameStudent.name) {
      setRenameVisible(false)
      setRenameStudent(null)
      setRenameValue("")
      return
    }
    setRenameSaving(true)
    try {
      const res = await (window as any).api.updateStudent(renameStudent.id, { name: nextName })
      if (res?.success) {
        messageApi.success(t("common.success"))
        setRenameVisible(false)
        setRenameStudent(null)
        setRenameValue("")
        await fetchData(true)
        emitDataUpdated("students")
      } else {
        messageApi.error(res?.message || t("home.submitFailed"))
      }
    } catch {
      messageApi.error(t("home.submitFailed"))
    } finally {
      setRenameSaving(false)
    }
  }

  const openAvatarEditor = (target: student) => {
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    setAvatarEditorStudent(target)
    setAvatarEditorValue(target.avatarUrl || null)
    setAvatarEditorVisible(true)
  }

  const handleSaveAvatarEditor = async () => {
    if (!avatarEditorStudent || !(window as any).api) return
    setAvatarEditorSaving(true)
    try {
      const latest =
        students.find((item) => item.id === avatarEditorStudent.id) || avatarEditorStudent
      const payload = setAvatarInExtraJson(latest.extra_json, avatarEditorValue)
      const res = await (window as any).api.updateStudent(avatarEditorStudent.id, {
        extra_json: payload,
      })
      if (res?.success) {
        messageApi.success(t("students.avatarSaveSuccess"))
        setAvatarEditorVisible(false)
        setAvatarEditorStudent(null)
        setAvatarEditorValue(null)
        await fetchData(true)
        emitDataUpdated("students")
      } else {
        messageApi.error(res?.message || t("students.avatarSaveFailed"))
      }
    } catch {
      messageApi.error(t("students.avatarSaveFailed"))
    } finally {
      setAvatarEditorSaving(false)
    }
  }

  const renderStudentCard = (student: student, index: number) => {
    const useHomeStats = homeShowStats.length > 0 && !rewardMode
    const avatarText = getDisplayText(student.name)
    const avatarColor = getAvatarColor(student.name)

    let rankBadge: string | null = null
    if (sortType === "score" && !deferredSearchKeyword) {
      if (index === 0) rankBadge = "🥇"
      else if (index === 1) rankBadge = "🥈"
      else if (index === 2) rankBadge = "🥉"
    }

    const isQuickActionMode = quickActionStudentId === student.id
    const isSelected = selectedStudentIds.includes(student.id)

    return (
      <div
        key={student.id}
        data-student-quick-card="true"
        onClick={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            e.preventDefault()
            e.stopPropagation()
            return
          }
          openOperation(student, e.currentTarget as HTMLElement)
        }}
        onMouseDown={(e) => {
          if (batchMode) return
          if (e.button !== 0) return
          startLongPress(student)
        }}
        onMouseUp={cancelLongPress}
        onMouseLeave={cancelLongPress}
        onTouchStart={handleCardTouchStart(student)}
        onTouchMove={handleCardTouchMove}
        onTouchEnd={handleCardTouchEnd}
        onTouchCancel={handleCardTouchEnd}
        onContextMenu={(e) => {
          if (batchMode) return
          e.preventDefault()
          openQuickAction(student)
        }}
        style={{
          cursor: "pointer",
          position: "relative",
          // 显示信息时给卡片一个最小宽度，保证长按弹出的 +1/-1 按钮能完整放下、不会被压缩
          ...(useHomeStats ? { minWidth: "200px" } : null),
        }}
      >
        <Card
          style={{
            backgroundColor: "var(--ss-card-bg)",
            transition: "all 0.2s cubic-bezier(0.38, 0, 0.24, 1)",
            border: isQuickActionMode
              ? "1px solid var(--ant-color-primary, #1677ff)"
              : isSelected
                ? "1px solid var(--ant-color-primary, #1677ff)"
                : "1px solid var(--ss-border-color)",
            overflow: "visible",
            boxShadow:
              isQuickActionMode || isSelected ? "0 8px 18px rgba(22, 119, 255, 0.18)" : undefined,
          }}
          styles={{ body: { padding: isPortraitMode ? "10px 12px" : "12px" } }}
        >
          {renderMultiplierControls(student.id, "corner")}
          {rankBadge && (
            <div
              style={{
                position: "absolute",
                top: "-10px",
                left: "-10px",
                fontSize: "24px",
                zIndex: 1,
              }}
            >
              {rankBadge}
            </div>
          )}
          <div
            style={{ display: "flex", alignItems: "center", gap: isPortraitMode ? "10px" : "12px" }}
          >
            {student.avatarUrl ? (
              <img
                data-operation-morph="avatar"
                src={student.avatarUrl}
                alt={student.name}
                style={{
                  width: isPortraitMode ? "40px" : "44px",
                  height: isPortraitMode ? "40px" : "44px",
                  borderRadius: "12px",
                  objectFit: "cover",
                  flexShrink: 0,
                  boxShadow: `0 4px 10px ${avatarColor}40`,
                  border: "1px solid var(--ss-border-color)",
                  backgroundColor: "var(--ss-bg-color)",
                }}
              />
            ) : (
              <div
                data-operation-morph="avatar"
                style={{
                  width: isPortraitMode ? "40px" : "44px",
                  height: isPortraitMode ? "40px" : "44px",
                  borderRadius: "12px",
                  backgroundColor: avatarColor,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "white",
                  fontWeight: "bold",
                  fontSize: isPortraitMode
                    ? avatarText.length > 1
                      ? "13px"
                      : "16px"
                    : avatarText.length > 1
                      ? "14px"
                      : "18px",
                  flexShrink: 0,
                  boxShadow: `0 4px 10px ${avatarColor}40`,
                }}
              >
                {avatarText}
              </div>
            )}
            <div
              style={{
                flex: 1,
                overflow: useHomeStats ? "visible" : "hidden",
                position: "relative",
                // 显示信息时按内容高度自适应（统计行一直占位），长按按钮随名字列高度即可完整放下
                minHeight: useHomeStats ? "auto" : isPortraitMode ? "40px" : "44px",
              }}
            >
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  gap: "8px",
                  opacity: isQuickActionMode ? 1 : 0,
                  transform: isQuickActionMode ? "translateY(0)" : "translateY(6px)",
                  transition: "opacity 180ms ease, transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)",
                  pointerEvents: isQuickActionMode ? "auto" : "none",
                }}
              >
                <Button
                  type="primary"
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, 1)
                  }}
                  style={{
                    minWidth: "54px",
                    height: "36px",
                    borderRadius: "18px",
                    flexShrink: 0,
                    fontWeight: 700,
                    paddingInline: "12px",
                  }}
                >
                  +1
                </Button>
                <Button
                  danger
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, -1)
                  }}
                  style={{
                    minWidth: "54px",
                    height: "36px",
                    borderRadius: "18px",
                    flexShrink: 0,
                    fontWeight: 700,
                    paddingInline: "12px",
                  }}
                >
                  -1
                </Button>
              </div>
              <div
                style={{
                  opacity: isQuickActionMode ? 0 : 1,
                  transform: isQuickActionMode ? "translateY(-6px)" : "translateY(0)",
                  transition: "opacity 180ms ease, transform 220ms cubic-bezier(0.2, 0.8, 0.2, 1)",
                  pointerEvents: isQuickActionMode ? "none" : "auto",
                }}
              >
                <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
                  <div
                    data-operation-morph="name"
                    style={{
                      fontWeight: 600,
                      fontSize: "15px",
                      color: "var(--ss-text-main)",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {student.name}
                  </div>
                </div>
                {useHomeStats && renderHomeStatRow(student)}
                {!useHomeStats && (
                  <div
                    style={{ display: "flex", alignItems: "center", gap: "4px", marginTop: "2px" }}
                  >
                    {isSelected && (
                      <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                        {t("home.selected")}
                      </Tag>
                    )}
                    <Tag
                      data-operation-morph="score"
                      color={
                        getDisplayPoints(student) > 0
                          ? "success"
                          : getDisplayPoints(student) < 0
                            ? "error"
                            : "default"
                      }
                      style={{ fontWeight: "bold" }}
                    >
                      {getDisplayPoints(student) > 0
                        ? `+${getDisplayPoints(student)}`
                        : getDisplayPoints(student)}
                    </Tag>
                  </div>
                )}
              </div>
            </div>
          </div>
        </Card>
      </div>
    )
  }

  const renderStudentRowCompact = (student: student, isLast: boolean) => {
    const useHomeStats = homeShowStats.length > 0 && !rewardMode
    const avatarText = getDisplayText(student.name)
    const avatarColor = getAvatarColor(student.name)
    const isQuickActionMode = quickActionStudentId === student.id
    const isSelected = selectedStudentIds.includes(student.id)

    return (
      <div
        key={student.id}
        data-student-quick-card="true"
        onClick={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            e.preventDefault()
            e.stopPropagation()
            return
          }
          openOperation(student, e.currentTarget as HTMLElement)
        }}
        onMouseDown={(e) => {
          if (batchMode) return
          if (e.button !== 0) return
          startLongPress(student)
        }}
        onMouseUp={cancelLongPress}
        onMouseLeave={cancelLongPress}
        onTouchStart={handleCardTouchStart(student)}
        onTouchMove={handleCardTouchMove}
        onTouchEnd={handleCardTouchEnd}
        onTouchCancel={handleCardTouchEnd}
        onContextMenu={(e) => {
          if (batchMode) return
          e.preventDefault()
          openQuickAction(student)
        }}
        style={{
          cursor: "pointer",
          position: "relative",
          padding: "8px 10px",
          borderBottom: isLast ? "none" : "1px solid var(--ss-border-color)",
          background: isQuickActionMode || isSelected ? "rgba(22, 119, 255, 0.06)" : "transparent",
          transition: "background-color 160ms ease",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px", minHeight: "32px" }}>
          {student.avatarUrl ? (
            <img
              src={student.avatarUrl}
              alt={student.name}
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "9px",
                objectFit: "cover",
                flexShrink: 0,
                border: "1px solid var(--ss-border-color)",
                backgroundColor: "var(--ss-bg-color)",
              }}
            />
          ) : (
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "9px",
                backgroundColor: avatarColor,
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                color: "white",
                fontWeight: "bold",
                fontSize: avatarText.length > 1 ? "12px" : "14px",
                flexShrink: 0,
              }}
            >
              {avatarText}
            </div>
          )}

          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 6, minWidth: 0 }}>
              <div
                style={{
                  fontWeight: 600,
                  fontSize: "14px",
                  color: "var(--ss-text-main)",
                  whiteSpace: "nowrap",
                  overflow: "hidden",
                  textOverflow: "ellipsis",
                  lineHeight: 1.25,
                }}
              >
                {student.name}
              </div>
              {renderMultiplierControls(student.id, "inline")}
            </div>
            {useHomeStats && !isQuickActionMode && renderHomeStatRow(student)}
          </div>

          {isQuickActionMode ? (
            <Space size={6}>
              <Button
                type="primary"
                size="small"
                onClick={(e) => {
                  e.stopPropagation()
                  handleQuickAdjust(student, 1)
                }}
                style={{
                  minWidth: "44px",
                  height: "26px",
                  borderRadius: "13px",
                  paddingInline: "8px",
                }}
              >
                +1
              </Button>
              <Button
                danger
                size="small"
                onClick={(e) => {
                  e.stopPropagation()
                  handleQuickAdjust(student, -1)
                }}
                style={{
                  minWidth: "44px",
                  height: "26px",
                  borderRadius: "13px",
                  paddingInline: "8px",
                }}
              >
                -1
              </Button>
            </Space>
          ) : (
            <Space size={4}>
              {isSelected && (
                <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                  {t("home.selected")}
                </Tag>
              )}
              {!useHomeStats && (
                <Tag
                  color={
                    getDisplayPoints(student) > 0
                      ? "success"
                      : getDisplayPoints(student) < 0
                        ? "error"
                        : "default"
                  }
                  style={{ fontWeight: "bold", marginInlineEnd: 0 }}
                >
                  {getDisplayPoints(student) > 0
                    ? `+${getDisplayPoints(student)}`
                    : getDisplayPoints(student)}
                </Tag>
              )}
            </Space>
          )}
        </div>
      </div>
    )
  }

  const renderStudentSquareCard = (student: student, index: number) => {
    const useHomeStats = homeShowStats.length > 0 && !rewardMode
    const avatarText = getDisplayText(student.name)
    const avatarColor = getAvatarColor(student.name)
    const isQuickActionMode = quickActionStudentId === student.id
    const isSelected = selectedStudentIds.includes(student.id)

    let rankBadge: string | null = null
    if (sortType === "score" && !deferredSearchKeyword) {
      if (index === 0) rankBadge = "🥇"
      else if (index === 1) rankBadge = "🥈"
      else if (index === 2) rankBadge = "🥉"
    }

    return (
      <div
        key={student.id}
        data-student-quick-card="true"
        onClick={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            e.preventDefault()
            e.stopPropagation()
            return
          }
          openOperation(student, e.currentTarget as HTMLElement)
        }}
        onMouseDown={(e) => {
          if (batchMode) return
          if (e.button !== 0) return
          startLongPress(student)
        }}
        onMouseUp={cancelLongPress}
        onMouseLeave={cancelLongPress}
        onTouchStart={handleCardTouchStart(student)}
        onTouchMove={handleCardTouchMove}
        onTouchEnd={handleCardTouchEnd}
        onTouchCancel={handleCardTouchEnd}
        onContextMenu={(e) => {
          if (batchMode) return
          e.preventDefault()
          openQuickAction(student)
        }}
        style={{
          cursor: "pointer",
          position: "relative",
          aspectRatio: "1 / 1",
        }}
        ref={(el) => {
          groupedStudents.forEach((group) => {
            if (group.key === "all") return
            if (firstStudentIdByGroup.get(group.key) === student.id) {
              groupRefs.current[group.key] = el
            }
          })
        }}
      >
        <Card
          style={{
            width: "100%",
            height: "100%",
            backgroundColor: "var(--ss-card-bg)",
            transition: "all 0.2s cubic-bezier(0.38, 0, 0.24, 1)",
            border: isQuickActionMode
              ? "1px solid var(--ant-color-primary, #1677ff)"
              : isSelected
                ? "1px solid var(--ant-color-primary, #1677ff)"
                : "1px solid var(--ss-border-color)",
            overflow: "visible",
            boxShadow:
              isQuickActionMode || isSelected ? "0 8px 18px rgba(22, 119, 255, 0.18)" : undefined,
          }}
          styles={{ body: { height: "100%", padding: "8px" } }}
        >
          {rankBadge && (
            <div
              style={{
                position: "absolute",
                top: "-10px",
                left: "-10px",
                fontSize: "24px",
                zIndex: 1,
              }}
            >
              {rankBadge}
            </div>
          )}
          {renderMultiplierControls(student.id)}
          <div
            style={{
              height: "100%",
              display: "flex",
              flexDirection: "column",
              alignItems: "center",
              justifyContent: "center",
              gap: "8px",
              textAlign: "center",
            }}
          >
            {student.avatarUrl ? (
              <img
                src={student.avatarUrl}
                alt={student.name}
                style={{
                  width: "42px",
                  height: "42px",
                  borderRadius: "12px",
                  objectFit: "cover",
                  flexShrink: 0,
                  boxShadow: `0 4px 10px ${avatarColor}40`,
                  border: "1px solid var(--ss-border-color)",
                  backgroundColor: "var(--ss-bg-color)",
                }}
              />
            ) : (
              <div
                style={{
                  width: "42px",
                  height: "42px",
                  borderRadius: "12px",
                  backgroundColor: avatarColor,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "white",
                  fontWeight: "bold",
                  fontSize: avatarText.length > 1 ? "14px" : "18px",
                  flexShrink: 0,
                  boxShadow: `0 4px 10px ${avatarColor}40`,
                }}
              >
                {avatarText}
              </div>
            )}
            {isQuickActionMode ? (
              <Space size={6}>
                <Button
                  type="primary"
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, 1)
                  }}
                  style={{
                    minWidth: "44px",
                    height: "28px",
                    borderRadius: "14px",
                    paddingInline: "8px",
                  }}
                >
                  +1
                </Button>
                <Button
                  danger
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, -1)
                  }}
                  style={{
                    minWidth: "44px",
                    height: "28px",
                    borderRadius: "14px",
                    paddingInline: "8px",
                  }}
                >
                  -1
                </Button>
              </Space>
            ) : (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    gap: "6px",
                    width: "100%",
                    minWidth: 0,
                  }}
                >
                  <div
                    style={{
                      fontWeight: 600,
                      fontSize: "13px",
                      color: "var(--ss-text-main)",
                      maxWidth: "100%",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                    }}
                  >
                    {student.name}
                  </div>
                  {!useHomeStats && (
                    <Tag
                      color={
                        getDisplayPoints(student) > 0
                          ? "success"
                          : getDisplayPoints(student) < 0
                            ? "error"
                            : "default"
                      }
                      style={{ fontWeight: "bold", marginInlineEnd: 0 }}
                    >
                      {getDisplayPoints(student) > 0
                        ? `+${getDisplayPoints(student)}`
                        : getDisplayPoints(student)}
                    </Tag>
                  )}
                  {isSelected && (
                    <Tag color="processing" style={{ marginInlineEnd: 0 }}>
                      {t("home.selected")}
                    </Tag>
                  )}
                </div>
                {useHomeStats && renderHomeStatRow(student)}
              </>
            )}
          </div>
        </Card>
      </div>
    )
  }

  const renderStudentLargeAvatarCard = (student: student, index: number) => {
    const avatarText = getDisplayText(student.name)
    const avatarColor = getAvatarColor(student.name)
    const isQuickActionMode = quickActionStudentId === student.id
    const isSelected = selectedStudentIds.includes(student.id)
    const displayPoints = getDisplayPoints(student)
    const scoreColor = displayPoints > 0 ? "#52c41a" : displayPoints < 0 ? "#ff4d4f" : "#595959"
    const useHomeStats = homeShowStats.length > 0 && !rewardMode

    let rankBadge: string | null = null
    if (sortType === "score" && !deferredSearchKeyword) {
      if (index === 0) rankBadge = "🥇"
      else if (index === 1) rankBadge = "🥈"
      else if (index === 2) rankBadge = "🥉"
    }

    return (
      <div
        key={student.id}
        data-student-quick-card="true"
        onClick={(e) => {
          if (suppressClickRef.current) {
            suppressClickRef.current = false
            e.preventDefault()
            e.stopPropagation()
            return
          }
          openOperation(student, e.currentTarget as HTMLElement)
        }}
        onMouseDown={(e) => {
          if (batchMode) return
          if (e.button !== 0) return
          startLongPress(student)
        }}
        onMouseUp={cancelLongPress}
        onMouseLeave={cancelLongPress}
        onTouchStart={handleCardTouchStart(student)}
        onTouchMove={handleCardTouchMove}
        onTouchEnd={handleCardTouchEnd}
        onTouchCancel={handleCardTouchEnd}
        onContextMenu={(e) => {
          if (batchMode) return
          e.preventDefault()
          openQuickAction(student)
        }}
        style={{
          cursor: "pointer",
          position: "relative",
          aspectRatio: "1.2 / 1",
        }}
        ref={(el) => {
          groupedStudents.forEach((group) => {
            if (group.key === "all") return
            if (firstStudentIdByGroup.get(group.key) === student.id) {
              groupRefs.current[group.key] = el
            }
          })
        }}
      >
        <Card
          style={{
            width: "100%",
            height: "100%",
            backgroundColor: "var(--ss-card-bg)",
            transition: "all 0.2s cubic-bezier(0.38, 0, 0.24, 1)",
            border: isQuickActionMode
              ? "1px solid var(--ant-color-primary, #1677ff)"
              : isSelected
                ? "1px solid var(--ant-color-primary, #1677ff)"
                : "1px solid var(--ss-border-color)",
            overflow: "hidden",
            borderRadius: "18px",
            boxShadow:
              isQuickActionMode || isSelected ? "0 8px 18px rgba(22, 119, 255, 0.18)" : undefined,
          }}
          styles={{ body: { height: "100%", padding: 0 } }}
        >
          <div style={{ position: "relative", width: "100%", height: "100%" }}>
            {student.avatarUrl ? (
              <img
                src={student.avatarUrl}
                alt={student.name}
                style={{ width: "100%", height: "100%", objectFit: "cover" }}
              />
            ) : (
              <div
                style={{
                  width: "100%",
                  height: "100%",
                  background: `linear-gradient(140deg, ${avatarColor} 0%, ${avatarColor}aa 100%)`,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  color: "rgba(255,255,255,0.95)",
                  fontWeight: 700,
                  fontSize: avatarText.length > 1 ? "46px" : "56px",
                  letterSpacing: "0.02em",
                }}
              >
                {avatarText}
              </div>
            )}

            <div
              style={{
                position: "absolute",
                inset: 0,
                background:
                  "linear-gradient(180deg, rgba(255,255,255,0) 56%, rgba(255,255,255,0.72) 84%, rgba(255,255,255,0.95) 100%)",
                pointerEvents: "none",
              }}
            />

            {rankBadge && (
              <div
                style={{
                  position: "absolute",
                  top: 8,
                  right: 10,
                  fontSize: "24px",
                  lineHeight: 1,
                  zIndex: 2,
                }}
              >
                {rankBadge}
              </div>
            )}

            {isSelected && (
              <Tag
                color="processing"
                style={{
                  position: "absolute",
                  top: 8,
                  left: 8,
                  marginInlineEnd: 0,
                  zIndex: 2,
                  backdropFilter: "blur(4px)",
                }}
              >
                {t("home.selected")}
              </Tag>
            )}
            {renderMultiplierControls(student.id)}

            {isQuickActionMode ? (
              <div
                style={{
                  position: "absolute",
                  inset: 0,
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                  gap: "10px",
                  zIndex: 3,
                  background: "rgba(0, 0, 0, 0.18)",
                }}
              >
                <Button
                  type="primary"
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, 1)
                  }}
                  style={{
                    minWidth: "52px",
                    height: "32px",
                    borderRadius: "16px",
                    fontWeight: 700,
                    paddingInline: "10px",
                  }}
                >
                  +1
                </Button>
                <Button
                  danger
                  size="small"
                  onClick={(e) => {
                    e.stopPropagation()
                    handleQuickAdjust(student, -1)
                  }}
                  style={{
                    minWidth: "52px",
                    height: "32px",
                    borderRadius: "16px",
                    fontWeight: 700,
                    paddingInline: "10px",
                  }}
                >
                  -1
                </Button>
              </div>
            ) : (
              <div
                style={{
                  position: "absolute",
                  left: 8,
                  right: 8,
                  bottom: 8,
                  display: "flex",
                  flexDirection: useHomeStats ? "column" : "row",
                  alignItems: useHomeStats ? "flex-start" : "center",
                  justifyContent: useHomeStats ? "flex-start" : "space-between",
                  gap: useHomeStats ? "5px" : "8px",
                  zIndex: 2,
                }}
              >
                <Dropdown
                  trigger={["contextMenu"]}
                  menu={{
                    items: [
                      { key: "rename", label: "改名", disabled: !canEdit },
                      { key: "avatar", label: t("students.editAvatar"), disabled: !canEdit },
                    ],
                    onClick: ({ key, domEvent }) => {
                      domEvent.stopPropagation()
                      if (key === "rename") openRenameStudent(student)
                      if (key === "avatar") openAvatarEditor(student)
                    },
                  }}
                >
                  <div
                    onContextMenu={(e) => e.stopPropagation()}
                    style={{
                      maxWidth: "65%",
                      fontWeight: 700,
                      fontSize: "22px",
                      lineHeight: 1,
                      color: "#111",
                      whiteSpace: "nowrap",
                      overflow: "hidden",
                      textOverflow: "ellipsis",
                      background: "rgba(255,255,255,0.62)",
                      border: "1px solid rgba(255,255,255,0.82)",
                      borderRadius: "8px",
                      padding: "3px 9px",
                      backdropFilter: "blur(4px)",
                    }}
                  >
                    {student.name}
                  </div>
                </Dropdown>
                {!useHomeStats && (
                  <div
                    style={{
                      fontWeight: 800,
                      fontSize: "28px",
                      lineHeight: 1,
                      color: scoreColor,
                      background: "rgba(255,255,255,0.62)",
                      border: "1px solid rgba(255,255,255,0.82)",
                      borderRadius: "8px",
                      padding: "2px 9px",
                      backdropFilter: "blur(4px)",
                    }}
                  >
                    {displayPoints > 0 ? `+${displayPoints}` : displayPoints}
                  </div>
                )}
                {useHomeStats &&
                  (() => {
                    const statItems = buildHomeStatItems(student)
                    if (statItems.length === 0) return null
                    // 只选一项时不加“总分：/本周：”等前缀，直接显示数字
                    const statShowLabel = statItems.length > 1
                    return (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {statItems.map((item) => (
                          <span
                            key={item.key}
                            style={{
                              fontSize: 11,
                              lineHeight: 1.3,
                              fontWeight: 700,
                              color: "#111",
                              background: "rgba(255,255,255,0.7)",
                              border: "1px solid rgba(255,255,255,0.85)",
                              borderRadius: 999,
                              padding: "1px 7px",
                              whiteSpace: "nowrap",
                            }}
                          >
                            {statShowLabel
                              ? `${item.label}：${formatHomeStatValue(item.value)}`
                              : formatHomeStatValue(item.value)}
                          </span>
                        ))}
                      </div>
                    )
                  })()}
              </div>
            )}
          </div>
        </Card>
      </div>
    )
  }

  const renderGroupedCards = () => {
    const homeStatsActive = homeShowStats.length > 0 && !rewardMode
    if (layoutType === "squareGrid") {
      return (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${homeStatsActive ? 150 : 102}px, 1fr))`,
            gap: isPortraitMode ? "8px" : "10px",
          }}
        >
          {sortedStudents.map((student, idx) => renderStudentSquareCard(student, idx))}
        </div>
      )
    }

    if (layoutType === "largeAvatar") {
      return (
        <div
          style={{
            display: "grid",
            gridTemplateColumns: `repeat(auto-fill, minmax(${homeStatsActive ? 200 : 180}px, 1fr))`,
            gap: isPortraitMode ? "10px" : "14px",
          }}
        >
          {sortedStudents.map((student, idx) => renderStudentLargeAvatarCard(student, idx))}
        </div>
      )
    }

    return groupedStudents.map((group) => (
      <div
        key={group.key}
        style={{ marginBottom: isPortraitMode ? "20px" : "32px" }}
        ref={(el) => {
          groupRefs.current[group.key] = el
        }}
      >
        {group.key !== "all" && sortType === "group" && (
          <div
            style={{
              fontSize: "18px",
              fontWeight: "bold",
              color: "var(--ss-text-main)",
              marginBottom: "16px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              flexWrap: "wrap",
              borderLeft: "4px solid var(--ant-color-primary, #1890ff)",
              paddingLeft: "12px",
            }}
          >
            <div
              style={{
                display: "flex",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                width: "100%",
              }}
            >
              <span
                role="button"
                tabIndex={0}
                onClick={() => openGroupScoreEditor(group.key)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault()
                    openGroupScoreEditor(group.key)
                  }
                }}
                style={{
                  color: "var(--ant-color-primary, #1890ff)",
                  overflowWrap: "anywhere",
                  cursor: "pointer",
                }}
              >
                {group.key}
              </span>
              <span
                style={{
                  fontSize: "12px",
                  color: "var(--ss-text-secondary)",
                  fontWeight: "normal",
                }}
              >
                ({t("home.studentCount", { count: group.students.length })})
              </span>
            </div>
            <div
              style={{
                display: "flex",
                flexWrap: "wrap",
                gap: "4px 12px",
                width: "100%",
                fontSize: "12px",
                color: "var(--ss-text-secondary)",
                fontWeight: "normal",
              }}
            >
              {buildGroupStatItems(group.key, group.students).map((item) => (
                <span key={item.key}>
                  {item.label}: {item.displayValue}
                </span>
              ))}
            </div>
          </div>
        )}
        {group.key !== "all" && sortType !== "group" && (
          <div
            style={{
              fontSize: "18px",
              fontWeight: "bold",
              color: "var(--ss-text-main)",
              marginBottom: "16px",
              display: "flex",
              alignItems: "center",
              gap: "8px",
              borderLeft: "4px solid var(--ant-color-primary, #1890ff)",
              paddingLeft: "12px",
            }}
          >
            <span style={{ color: "var(--ant-color-primary, #1890ff)" }}>{group.key}</span>
            <span
              style={{ fontSize: "12px", color: "var(--ss-text-secondary)", fontWeight: "normal" }}
            >
              ({t("home.studentCount", { count: group.students.length })})
            </span>
          </div>
        )}
        {isPortraitMode ? (
          <div
            style={{
              backgroundColor: "var(--ss-card-bg)",
              border: "1px solid var(--ss-border-color)",
              borderRadius: "10px",
              overflow: "hidden",
            }}
          >
            {group.students.map((student, idx) =>
              renderStudentRowCompact(student, idx === group.students.length - 1)
            )}
          </div>
        ) : (
          <div
            style={
              homeStatsActive
                ? // 显示信息时改为“卡片按内容自动变宽、可换行排列”，数字不换行而是撑宽卡片
                  { display: "flex", flexWrap: "wrap", gap: "16px", alignItems: "flex-start" }
                : {
                    display: "grid",
                    gridTemplateColumns: "repeat(auto-fill, minmax(180px, 1fr))",
                    gap: "16px",
                  }
            }
          >
            {group.students.map((student, idx) => renderStudentCard(student, idx))}
          </div>
        )}
      </div>
    ))
  }

  const navContainerRef = useRef<HTMLDivElement>(null)
  const isNavDragging = useRef(false)
  const navHapticIndexRef = useRef<number | null>(null)
  const bodyUserSelectRef = useRef("")
  const bodyWebkitUserSelectRef = useRef("")
  const [viewportHeight, setViewportHeight] = useState(() =>
    typeof window === "undefined" ? 900 : window.innerHeight
  )
  const [navActiveKey, setNavActiveKey] = useState<string | null>(null)
  const [navIndicatorY, setNavIndicatorY] = useState(0)
  const [isNavDraggingState, setIsNavDraggingState] = useState(false)

  const triggerNavHaptic = useCallback(() => {
    // 仅 Android 浏览器等支持 Vibration API 的环境会震动；不再按视口宽度限制，平板同样生效。
    if (typeof navigator === "undefined" || typeof navigator.vibrate !== "function") return
    // 过短的脉冲在不少 Android 机型上感知不到，用 15ms。
    navigator.vibrate(15)
  }, [])

  const quickNavLayout = useMemo(() => {
    const baseItemSize = 24
    const baseFontSize = 11
    const basePaddingY = 8
    const basePaddingX = 4
    const baseBorderRadius = 20
    const baseBubbleSize = 34
    const baseBubbleFontSize = 13
    const minScale = 0.58
    const maxHeight = Math.max(120, Math.floor(viewportHeight * 0.8))
    const count = groupedStudents.length

    if (count <= 0) {
      return {
        maxHeight,
        itemSize: baseItemSize,
        fontSize: baseFontSize,
        paddingY: basePaddingY,
        paddingX: basePaddingX,
        borderRadius: baseBorderRadius,
        bubbleSize: baseBubbleSize,
        bubbleFontSize: baseBubbleFontSize,
      }
    }

    const baseContentHeight = count * baseItemSize + basePaddingY * 2
    const rawScale = Math.min(1, maxHeight / baseContentHeight)
    const scale = Math.max(minScale, rawScale)

    return {
      maxHeight,
      itemSize: Math.max(14, baseItemSize * scale),
      fontSize: Math.max(8, baseFontSize * scale),
      paddingY: Math.max(4, basePaddingY * scale),
      paddingX: Math.max(3, basePaddingX * scale),
      borderRadius: Math.max(12, baseBorderRadius * scale),
      bubbleSize: Math.max(22, baseBubbleSize * scale),
      bubbleFontSize: Math.max(10, baseBubbleFontSize * scale),
    }
  }, [groupedStudents.length, viewportHeight])

  const setNavDraggingState = useCallback((dragging: boolean) => {
    isNavDragging.current = dragging
    setIsNavDraggingState(dragging)
    if (dragging) {
      bodyUserSelectRef.current = document.body.style.userSelect
      bodyWebkitUserSelectRef.current = document.body.style.webkitUserSelect
      document.body.style.userSelect = "none"
      document.body.style.webkitUserSelect = "none"
      return
    }

    document.body.style.userSelect = bodyUserSelectRef.current
    document.body.style.webkitUserSelect = bodyWebkitUserSelectRef.current
  }, [])

  const handleNavAction = useCallback(
    (clientY: number) => {
      if (!navContainerRef.current) return
      const rect = navContainerRef.current.getBoundingClientRect()
      const y = clientY - rect.top
      const itemCount = groupedStudents.length
      if (itemCount === 0) return

      const innerTop = quickNavLayout.paddingY
      const innerBottom = rect.height - quickNavLayout.paddingY
      const clampedY = Math.max(innerTop, Math.min(innerBottom - 0.001, y))
      const index = Math.floor((clampedY - innerTop) / quickNavLayout.itemSize)
      const safeIndex = Math.max(0, Math.min(itemCount - 1, index))
      if (safeIndex !== navHapticIndexRef.current) {
        navHapticIndexRef.current = safeIndex
        triggerNavHaptic()
      }

      const targetGroup = groupedStudents[safeIndex]
      if (targetGroup) {
        setNavActiveKey(targetGroup.key)
        setNavIndicatorY(quickNavLayout.paddingY + (safeIndex + 0.5) * quickNavLayout.itemSize)
        scrollToGroup(targetGroup.key)
      }
    },
    [groupedStudents, quickNavLayout.itemSize, quickNavLayout.paddingY, triggerNavHaptic]
  )

  const onNavMouseDown = (e: React.MouseEvent) => {
    e.preventDefault()
    navHapticIndexRef.current = null
    setNavDraggingState(true)
    handleNavAction(e.clientY)
    document.addEventListener("mousemove", onGlobalMouseMove)
    document.addEventListener("mouseup", onGlobalMouseUp)
  }

  const onGlobalMouseMove = useCallback(
    (e: MouseEvent) => {
      if (isNavDragging.current) {
        if (e.cancelable) e.preventDefault()
        handleNavAction(e.clientY)
      }
    },
    [handleNavAction]
  )

  const onGlobalMouseUp = useCallback(() => {
    setNavDraggingState(false)
    document.removeEventListener("mousemove", onGlobalMouseMove)
    document.removeEventListener("mouseup", onGlobalMouseUp)
  }, [onGlobalMouseMove, setNavDraggingState])

  const onNavTouchStart = (e: React.TouchEvent) => {
    navHapticIndexRef.current = null
    setNavDraggingState(true)
    if (e.touches[0]) {
      handleNavAction(e.touches[0].clientY)
    }
    if (e.cancelable) e.preventDefault()
  }

  const onNavTouchMove = (e: React.TouchEvent) => {
    if (isNavDragging.current && e.touches[0]) {
      handleNavAction(e.touches[0].clientY)
      if (e.cancelable) e.preventDefault()
    }
  }

  const onNavTouchEnd = () => {
    navHapticIndexRef.current = null
    setNavDraggingState(false)
  }

  useEffect(() => {
    const onResize = () => setViewportHeight(window.innerHeight)
    window.addEventListener("resize", onResize)
    return () => window.removeEventListener("resize", onResize)
  }, [])

  useEffect(() => {
    return () => {
      document.removeEventListener("mousemove", onGlobalMouseMove)
      document.removeEventListener("mouseup", onGlobalMouseUp)
      document.body.style.userSelect = bodyUserSelectRef.current
      document.body.style.webkitUserSelect = bodyWebkitUserSelectRef.current
    }
  }, [onGlobalMouseMove, onGlobalMouseUp])

  useEffect(() => {
    if (!groupedStudents.length) {
      setNavActiveKey(null)
      return
    }

    const scrollViewport = getScrollViewport()
    const refreshActiveByScroll = () => {
      let currentKey = groupedStudents[0]?.key || null
      const viewportTop = scrollViewport?.getBoundingClientRect().top ?? 0
      const anchorY = viewportTop + 96

      groupedStudents.forEach((group) => {
        const el = groupRefs.current[group.key]
        if (!el) return
        const top = el.getBoundingClientRect().top
        if (top <= anchorY) {
          currentKey = group.key
        }
      })

      if (currentKey) {
        setNavActiveKey(currentKey)
        const idx = groupedStudents.findIndex((g) => g.key === currentKey)
        if (idx >= 0 && navContainerRef.current) {
          setNavIndicatorY(quickNavLayout.paddingY + (idx + 0.5) * quickNavLayout.itemSize)
        }
      }
    }

    refreshActiveByScroll()
    scrollViewport?.addEventListener("scroll", refreshActiveByScroll, { passive: true })
    window.addEventListener("resize", refreshActiveByScroll)
    return () => {
      scrollViewport?.removeEventListener("scroll", refreshActiveByScroll)
      window.removeEventListener("resize", refreshActiveByScroll)
    }
  }, [getScrollViewport, groupedStudents, quickNavLayout.itemSize, quickNavLayout.paddingY])

  const shouldShowQuickNav =
    groupedStudents.length > 1 &&
    sortType !== "score" &&
    !(sortType === "alphabet" && deferredSearchKeyword)

  const portraitListRightPadding =
    isPortraitMode && shouldShowQuickNav
      ? quickNavLayout.itemSize + quickNavLayout.paddingX * 2 + 2
      : 0

  const renderQuickNav = () => {
    if (!shouldShowQuickNav) return null

    return (
      <div
        ref={navContainerRef}
        onMouseDown={onNavMouseDown}
        onTouchStart={onNavTouchStart}
        onTouchMove={onNavTouchMove}
        onTouchEnd={onNavTouchEnd}
        onContextMenu={(e) => e.preventDefault()}
        style={{
          position: "fixed",
          right: "12px",
          top: "50%",
          transform: "translateY(-50%)",
          display: "flex",
          flexDirection: "column",
          backgroundColor: "var(--ss-card-bg)",
          padding: `${quickNavLayout.paddingY}px ${quickNavLayout.paddingX}px`,
          borderRadius: `${quickNavLayout.borderRadius}px`,
          boxShadow: "0 4px 12px rgba(0,0,0,0.1)",
          zIndex: 100,
          maxHeight: `${quickNavLayout.maxHeight}px`,
          border: "1px solid var(--ss-border-color)",
          cursor: "pointer",
          userSelect: "none",
          touchAction: "none",
        }}
      >
        {isNavDraggingState && navActiveKey && (
          <div
            style={{
              position: "absolute",
              left: "-10px",
              top: `${navIndicatorY}px`,
              minWidth: `${quickNavLayout.bubbleSize}px`,
              minHeight: `${quickNavLayout.bubbleSize}px`,
              maxWidth: "min(160px, 60vw)",
              maxHeight: "60vh",
              boxSizing: "border-box",
              padding: "8px 12px",
              transform: "translate(-100%, -50%)",
              borderRadius: "16px",
              backgroundColor: isNavDraggingState
                ? "var(--ant-color-primary, #1890ff)"
                : "rgba(24, 144, 255, 0.16)",
              border: isNavDraggingState
                ? "1px solid transparent"
                : "1px solid rgba(24, 144, 255, 0.32)",
              boxShadow: isNavDraggingState ? "0 6px 16px rgba(0,0,0,0.2)" : "none",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              textAlign: "center",
              overflowWrap: "anywhere",
              overflow: "hidden",
              pointerEvents: "none",
              zIndex: 2,
            }}
          >
            <div
              style={{
                position: "absolute",
                right: "-8px",
                top: "50%",
                width: 0,
                height: 0,
                transform: "translateY(-50%)",
                borderTop: "6px solid transparent",
                borderBottom: "6px solid transparent",
                borderLeft: `8px solid ${
                  isNavDraggingState
                    ? "var(--ant-color-primary, #1890ff)"
                    : "rgba(24, 144, 255, 0.16)"
                }`,
              }}
            />
            <span
              style={{
                color: isNavDraggingState ? "#fff" : "var(--ant-color-primary, #1890ff)",
                fontSize: `${quickNavLayout.bubbleFontSize}px`,
                fontWeight: 700,
                lineHeight: 1.15,
                overflowWrap: "anywhere",
              }}
            >
              {navActiveKey}
            </span>
          </div>
        )}
        {groupedStudents.map((group) => (
          <div
            key={group.key}
            style={{
              width: `${quickNavLayout.itemSize}px`,
              height: `${quickNavLayout.itemSize}px`,
              boxSizing: "border-box",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
              fontSize: `${quickNavLayout.fontSize}px`,
              fontWeight: "bold",
              lineHeight: 1,
              textAlign: "center",
              overflowWrap: "anywhere",
              wordBreak: "break-all",
              color:
                navActiveKey === group.key
                  ? isNavDraggingState
                    ? "#ffffff"
                    : "var(--ant-color-primary, #1890ff)"
                  : "var(--ant-color-primary, #1890ff)",
              borderRadius: "50%",
              backgroundColor:
                navActiveKey === group.key
                  ? isNavDraggingState
                    ? "var(--ant-color-primary, #1890ff)"
                    : "rgba(24, 144, 255, 0.36)"
                  : "transparent",
              pointerEvents: "none",
            }}
          >
            {group.key}
          </div>
        ))}
      </div>
    )
  }

  const operationTargets = batchMode ? selectedStudents : selectedStudent ? [selectedStudent] : []
  const isBatchOperation = operationTargets.length > 1 || (batchMode && operationTargets.length > 0)

  const legacyOperationPanelContent = operationTargets.length > 0 && (
    <div
      className="ss-operation-panel"
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "16px",
        padding: "4px 0 0",
        overflowX: "hidden",
      }}
    >
      <div
        className="ss-operation-panel-header"
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          flexWrap: "wrap",
          gap: "8px",
          padding: "12px 16px",
          backgroundColor: "var(--ss-bg-color)",
          borderRadius: "14px",
        }}
      >
        <div
          className="ss-operation-panel-student"
          style={{ display: "flex", alignItems: "center", gap: "12px", minWidth: 0, flex: 1 }}
        >
          {!isBatchOperation && selectedStudent?.avatarUrl ? (
            <img
              src={selectedStudent.avatarUrl}
              alt={selectedStudent.name}
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "50%",
                objectFit: "cover",
                border: "1px solid var(--ss-border-color)",
              }}
            />
          ) : !isBatchOperation ? (
            <div
              style={{
                width: "32px",
                height: "32px",
                borderRadius: "50%",
                backgroundColor: getAvatarColor(selectedStudent?.name || ""),
                color: "white",
                display: "flex",
                alignItems: "center",
                justifyContent: "center",
                fontSize: "14px",
                fontWeight: "bold",
              }}
            >
              {getDisplayText(selectedStudent?.name || "")}
            </div>
          ) : (
            <Tag color="processing">{t("home.batchMode")}</Tag>
          )}
          <span
            className="ss-operation-panel-student-name"
            style={{
              fontWeight: 600,
              minWidth: 0,
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {!isBatchOperation
              ? selectedStudent?.name
              : t("home.selectedCount", { count: operationTargets.length })}
          </span>
        </div>
        {!isBatchOperation && selectedStudent && (
          <div
            className="ss-operation-panel-score"
            style={{ display: "flex", alignItems: "center", gap: "8px", flexShrink: 0 }}
          >
            <span style={{ color: "var(--ss-text-secondary)", fontSize: "13px" }}>
              {t("home.currentScore")}：
            </span>
            <Tag
              color={
                selectedStudent.score > 0
                  ? "success"
                  : selectedStudent.score < 0
                    ? "error"
                    : "default"
              }
              style={{ fontWeight: "bold" }}
            >
              {selectedStudent.score > 0 ? `+${selectedStudent.score}` : selectedStudent.score}
            </Tag>
          </div>
        )}
      </div>

      {!isBatchOperation && (
        <div className="ss-operation-quick-strip">
          <div className="ss-operation-quick-strip-label">{t("home.noReasonQuickActions")}</div>
          <div className="ss-no-reason-quick-buttons ss-operation-quick-buttons">
            {[-3, -2, -1, 1, 2, 3, 4, 5].map((num) => (
              <Button key={num} danger={num < 0} onClick={() => handleNoReasonQuickSelect(num)}>
                {num > 0 ? `+${num}` : num}
              </Button>
            ))}
          </div>
        </div>
      )}

      <div
        className="ss-operation-panel-grid"
        style={{
          display: "grid",
          gridTemplateColumns: isPortraitMode ? "1fr" : "minmax(0, 0.95fr) minmax(0, 1.25fr)",
          gap: "16px",
          alignItems: "start",
        }}
      >
        <div className="ss-operation-panel-section">
          <div
            className="ss-operation-section-title"
            style={{ marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}
          >
            <span
              style={{
                fontWeight: 600,
                fontSize: "14px",
                whiteSpace: "nowrap",
                wordBreak: "keep-all",
                flexShrink: 0,
              }}
            >
              {t("home.customOperation")}
            </span>
            <Divider style={{ flex: 1, margin: 0 }} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
            <div>
              <div
                style={{
                  color: "var(--ss-text-secondary)",
                  fontSize: "13px",
                  marginBottom: "8px",
                }}
              >
                {t("home.adjustPoints")}
              </div>
              <div className="ss-custom-score-buttons">
                {[-5, -3, -2, -1, 1, 2, 3, 5, 10].map((num) => (
                  <Button
                    key={num}
                    type={customScore === num ? "primary" : "default"}
                    danger={num < 0}
                    onClick={() => setCustomScore(num)}
                  >
                    {num > 0 ? `+${num}` : num}
                  </Button>
                ))}
                <Button onClick={() => setCustomScore(0)}>0</Button>
              </div>
              <div
                style={{
                  display: "flex",
                  gap: "12px",
                  alignItems: "center",
                  flexWrap: "wrap",
                  marginTop: "12px",
                }}
              >
                <InputNumber
                  value={customScore}
                  onChange={(v) => setCustomScore(v as number)}
                  min={-99}
                  max={99}
                  step={1}
                  style={{ width: "140px" }}
                  placeholder={t("home.customPoints")}
                />
                <span style={{ fontSize: "13px", color: "var(--ss-text-secondary)" }}>
                  {t("home.customPointsHint")}
                </span>
              </div>
            </div>

            <div>
              <div
                style={{
                  color: "var(--ss-text-secondary)",
                  fontSize: "13px",
                  marginBottom: "8px",
                }}
              >
                {t("home.reason")}
              </div>
              <Input
                value={reasonContent}
                onChange={(e) => setReasonContent(e.target.value)}
                placeholder={t("home.reasonPlaceholder")}
                suffix={
                  reasonContent ? (
                    <DeleteOutlined
                      onClick={() => setReasonContent("")}
                      style={{ cursor: "pointer" }}
                    />
                  ) : undefined
                }
              />
            </div>

            {customScore !== undefined && (
              <div
                style={{
                  padding: "16px",
                  background:
                    customScore > 0
                      ? "var(--ant-color-success-bg, #f6ffed)"
                      : customScore < 0
                        ? "var(--ant-color-error-bg, #fff2f0)"
                        : "var(--ss-bg-color)",
                  borderRadius: "8px",
                  border: `1px solid ${customScore > 0 ? "var(--ant-color-success-border, #b7eb8f)" : customScore < 0 ? "var(--ant-color-error-border, #ffccc7)" : "var(--ss-border-color)"}`,
                  marginTop: "2px",
                }}
              >
                <div
                  style={{
                    fontSize: "13px",
                    fontWeight: 600,
                    marginBottom: "4px",
                    color: "var(--ss-text-main)",
                  }}
                >
                  {t("home.preview")}：
                </div>
                <div style={{ fontSize: "15px" }}>
                  {isBatchOperation
                    ? t("home.selectedCount", { count: operationTargets.length })
                    : selectedStudent?.name}{" "}
                  <span
                    style={{
                      fontWeight: "bold",
                      color:
                        customScore > 0
                          ? "var(--ant-color-success, #52c41a)"
                          : customScore < 0
                            ? "var(--ant-color-error, #ff4d4f)"
                            : "inherit",
                    }}
                  >
                    {customScore > 0 ? `+${customScore}` : customScore}
                  </span>{" "}
                  {t("home.points")}
                  <span style={{ color: "var(--ss-text-secondary)", marginLeft: "8px" }}>
                    {reasonContent
                      ? `${t("home.reasonLabel")}${reasonContent}`
                      : t("home.noReason")}
                  </span>
                </div>
              </div>
            )}
          </div>
        </div>

        <div className="ss-operation-panel-section">
          <div
            className="ss-operation-section-title"
            style={{ marginBottom: "12px", display: "flex", alignItems: "center", gap: "8px" }}
          >
            <span
              style={{
                fontWeight: 600,
                fontSize: "14px",
                whiteSpace: "nowrap",
                wordBreak: "keep-all",
                flexShrink: 0,
              }}
            >
              {t("home.quickOptions")}
            </span>
            <Divider style={{ flex: 1, margin: 0 }} />
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            {groupedReasons.length > 0 && (
              <div>
                <div
                  style={{
                    color: "var(--ss-text-secondary)",
                    fontSize: "13px",
                    marginBottom: "8px",
                  }}
                >
                  {t("home.reasonPresets")}
                </div>
                <div
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                    maxHeight: isPortraitMode ? "none" : "320px",
                    overflowY: isPortraitMode ? "visible" : "auto",
                    paddingRight: "4px",
                  }}
                >
                  {groupedReasons.map(([category, items]) => (
                    <div key={category}>
                      <div
                        style={{
                          fontSize: "12px",
                          color: "var(--ss-text-secondary)",
                          marginBottom: "6px",
                          paddingLeft: "2px",
                        }}
                      >
                        {category}
                      </div>
                      <div className="ss-reason-preset-buttons">
                        {items.map((r) => (
                          <Button
                            key={r.id}
                            onClick={() => handleReasonSelect(r)}
                            style={{
                              whiteSpace: "nowrap",
                              wordBreak: "keep-all",
                              borderColor:
                                r.delta > 0
                                  ? "var(--ant-color-success, #52c41a)"
                                  : r.delta < 0
                                    ? "var(--ant-color-error, #ff4d4f)"
                                    : undefined,
                            }}
                          >
                            {r.content}{" "}
                            <span
                              style={{
                                marginLeft: "4px",
                                color:
                                  r.delta > 0
                                    ? "var(--ant-color-success, #52c41a)"
                                    : r.delta < 0
                                      ? "var(--ant-color-error, #ff4d4f)"
                                      : "inherit",
                                fontWeight: "bold",
                              }}
                            >
                              {r.delta > 0 ? `+${r.delta}` : r.delta}
                            </span>
                          </Button>
                        ))}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  )

  const operationPanelContent = operationTargets.length > 0 && (
    <div className="ss-operation-panel ss-operation-panel-designed">
      <div className="ss-operation-designed-header">
        <div className="ss-operation-designed-student">
          {!isBatchOperation && selectedStudent?.avatarUrl ? (
            <img
              className="ss-operation-designed-avatar"
              src={selectedStudent.avatarUrl}
              alt={selectedStudent.name}
            />
          ) : !isBatchOperation ? (
            <div
              className="ss-operation-designed-avatar ss-operation-designed-avatar-fallback"
              style={{ backgroundColor: getAvatarColor(selectedStudent?.name || "") }}
            >
              {getDisplayText(selectedStudent?.name || "")}
            </div>
          ) : (
            <Tag color="processing">{t("home.batchMode")}</Tag>
          )}
          <span className="ss-operation-designed-name">
            {!isBatchOperation
              ? selectedStudent?.name
              : t("home.selectedCount", { count: operationTargets.length })}
          </span>
        </div>
        {!isBatchOperation && selectedStudent && (
          <div className="ss-operation-designed-score">
            <span className="ss-operation-designed-score-label">{t("home.currentScore")}</span>
            <Tag
              className="ss-operation-designed-score-value"
              color={
                selectedStudent.score > 0
                  ? "success"
                  : selectedStudent.score < 0
                    ? "error"
                    : "default"
              }
            >
              {selectedStudent.score > 0 ? `+${selectedStudent.score}` : selectedStudent.score}
            </Tag>
          </div>
        )}
        {!isPortraitMode && (
          <Button
            type="text"
            className="ss-operation-designed-close"
            aria-label={t("common.cancel")}
            onClick={closeOperationModal}
          >
            ×
          </Button>
        )}
      </div>

      <div className="ss-operation-designed-quick-buttons">
        {[-5, -3, -2, -1, 1, 2, 3, 4, 5].map((num) => (
          <Button
            key={num}
            onClick={() => handleNoReasonQuickSelect(num)}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              openCustomScoreAction(num)
            }}
          >
            {num > 0 ? `+${num}` : num}
          </Button>
        ))}
      </div>

      <div className="ss-operation-designed-divider" />

      <div className="ss-operation-designed-reasons">
        {groupedReasons.map(([category, items]) => (
          <section className="ss-operation-designed-category" key={category}>
            <div className="ss-operation-designed-category-title">{category}</div>
            <div className="ss-operation-designed-reason-buttons">
              {items.map((r) => (
                <Button
                  key={r.id}
                  className={r.delta >= 0 ? "is-positive" : "is-negative"}
                  onClick={() => handleReasonSelect(r)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    openReasonAction(r)
                  }}
                >
                  <span>{r.content}</span>
                  <strong>{r.delta > 0 ? `+${r.delta}` : r.delta}</strong>
                </Button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )

  const groupScorePanelContent = (
    <div className="ss-operation-panel ss-operation-panel-designed">
      <div className="ss-operation-designed-header">
        <div className="ss-operation-designed-student">
          <div
            className="ss-operation-designed-avatar ss-operation-designed-avatar-fallback"
            style={{ backgroundColor: getAvatarColor(groupScoreGroup) }}
          >
            {getDisplayText(groupScoreGroup)}
          </div>
          <span className="ss-operation-designed-name">{groupScoreGroup}</span>
        </div>
        <div className="ss-operation-designed-score">
          <span className="ss-operation-designed-score-label">
            {t("students.groupScoreCurrent")}
          </span>
          <Tag
            className="ss-operation-designed-score-value"
            color={
              (groupScores[groupScoreGroup] || 0) > 0
                ? "success"
                : (groupScores[groupScoreGroup] || 0) < 0
                  ? "error"
                  : "default"
            }
          >
            {(groupScores[groupScoreGroup] || 0) > 0
              ? `+${groupScores[groupScoreGroup]}`
              : groupScores[groupScoreGroup] || 0}
          </Tag>
        </div>
        <Button
          type="text"
          className="ss-operation-designed-close"
          aria-label={t("common.cancel")}
          icon={<CloseOutlined />}
          onClick={() => setGroupScoreVisible(false)}
        />
      </div>

      <div className="ss-operation-designed-quick-buttons">
        {[-5, -3, -2, -1, 1, 2, 3, 4, 5].map((num) => (
          <Button
            key={num}
            loading={groupScoreSaving}
            disabled={groupScoreSaving}
            onClick={() => void saveGroupScore(num)}
            onContextMenu={(event) => {
              event.preventDefault()
              event.stopPropagation()
              openCustomScoreAction(num, true)
            }}
          >
            {num > 0 ? `+${num}` : num}
          </Button>
        ))}
      </div>

      <div className="ss-operation-designed-divider" />

      <div className="ss-operation-designed-reasons">
        {groupedReasons.map(([category, items]) => (
          <section className="ss-operation-designed-category" key={category}>
            <div className="ss-operation-designed-category-title">{category}</div>
            <div className="ss-operation-designed-reason-buttons">
              {items.map((r) => (
                <Button
                  key={r.id}
                  className={r.delta >= 0 ? "is-positive" : "is-negative"}
                  loading={groupScoreSaving}
                  disabled={groupScoreSaving}
                  onClick={() => void saveGroupScore(r.delta, r.content)}
                  onContextMenu={(event) => {
                    event.preventDefault()
                    event.stopPropagation()
                    openCustomScoreAction(r.delta, true, r.content)
                  }}
                >
                  <span>{r.content}</span>
                  <strong>{r.delta > 0 ? `+${r.delta}` : r.delta}</strong>
                </Button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </div>
  )

  void legacyOperationPanelContent

  const applyDrawerDragRegion = useCallback((open: boolean) => {
    if (!open || typeof document === "undefined") return
    requestAnimationFrame(() => {
      const drawerRoot = document.querySelector(".ss-operation-drawer")
      if (!drawerRoot) return

      const dragTargets = drawerRoot.querySelectorAll(".ant-drawer-header, .ant-drawer-title")
      dragTargets.forEach((el) => el.setAttribute("data-tauri-drag-region", "true"))

      const noDragTargets = drawerRoot.querySelectorAll(".ant-drawer-close, button, input")
      noDragTargets.forEach((el) => el.removeAttribute("data-tauri-drag-region"))
    })
  }, [])

  const batchToolbar = rewardMode ? null : !batchMode ? (
    <Button onClick={handleEnterBatchMode} disabled={!canEdit} style={{ borderRadius: "999px" }}>
      {t("home.multiSelect")}
    </Button>
  ) : (
    <Space size={8} wrap>
      <Button
        onClick={handleSelectAllStudents}
        disabled={!canEdit || students.length === 0}
        style={{ borderRadius: "999px" }}
      >
        {t("home.selectAll")}
      </Button>
      <Button
        onClick={handleClearSelectedStudents}
        disabled={!canEdit || selectedStudentIds.length === 0}
        style={{ borderRadius: "999px" }}
      >
        {t("home.clearSelected")}
      </Button>
      <Button
        type="primary"
        onClick={handleOpenBatchOperation}
        disabled={!canEdit || selectedStudentIds.length === 0}
        style={{ borderRadius: "999px" }}
      >
        {t("home.batchOperate")}
      </Button>
      <Button onClick={handleExitBatchMode} style={{ borderRadius: "999px" }}>
        {t("common.cancel")}
      </Button>
    </Space>
  )

  const immersiveActionButtonStyle: React.CSSProperties = {
    width: "100%",
    justifyContent: "center",
    borderRadius: "8px",
  }

  // 锁定 / 解锁控制按钮：可在不同布局下复用。
  // - fullWidth：沉浸模式竖屏「更多」菜单里全宽展示
  // - 否则以胶囊/普通按钮内联展示在标题栏或沉浸横屏工具栏
  const lockControl = (opts: { fullWidth?: boolean; closeMenu?: () => void } = {}) => {
    const { fullWidth = false, closeMenu } = opts
    const handleUnlock = () => {
      closeMenu?.()
      onUnlock?.()
    }
    const handleLock = () => {
      closeMenu?.()
      onLock?.()
    }
    const btnStyle: React.CSSProperties = fullWidth
      ? immersiveActionButtonStyle
      : {
          borderRadius: immersiveMode ? "999px" : undefined,
          flexShrink: isMobile ? 1 : 0,
        }

    if (isWebClient) {
      return (
        <Button
          icon={<AppstoreOutlined />}
          onClick={() => {
            closeMenu?.()
            navigate("/manage/students")
          }}
          style={btnStyle}
        >
          管理
        </Button>
      )
    }

    if (permission === "view") {
      return (
        <Button icon={<UnlockOutlined />} onClick={handleUnlock} style={btnStyle}>
          {t("auth.enterPassword")}
        </Button>
      )
    }

    const lockBtn = (
      <Button icon={<LockOutlined />} disabled style={btnStyle}>
        {t("auth.lock")}
      </Button>
    )

    if (!hasAnyPassword) {
      // 禁用态 Button 不触发悬浮事件，包一层 span 让 Tooltip 生效
      return fullWidth ? (
        <Tooltip title={t("auth.needToSetPassword")}>{lockBtn}</Tooltip>
      ) : (
        <Tooltip title={t("auth.needToSetPassword")}>
          <span style={{ display: "inline-block" }}>{lockBtn}</span>
        </Tooltip>
      )
    }

    return (
      <Button icon={<LockOutlined />} onClick={handleLock} style={btnStyle}>
        {t("auth.lock")}
      </Button>
    )
  }

  // 触屏设备上关闭多选框的搜索输入，避免点开下拉就弹出软键盘
  const isCoarsePointer =
    typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches

  const renderHomeStatPicker = (variant: "header" | "toolbar" | "menu") => {
    const isImmersive = variant !== "header"
    const widthStyle: React.CSSProperties =
      variant === "menu"
        ? { width: "100%" }
        : variant === "toolbar"
          ? { width: 138, flexShrink: 0, fontSize: 12 }
          : { width: 150, minWidth: 120, flexShrink: 1 }
    return (
      <Select
        mode="multiple"
        showSearch={!isCoarsePointer}
        allowClear
        maxTagCount="responsive"
        placeholder={isImmersive ? "显示" : "卡片显示"}
        value={homeShowStats}
        options={HOME_CARD_STAT_OPTIONS}
        getPopupContainer={
          variant === "header"
            ? undefined
            : variant === "toolbar"
              ? getImmersivePopupContainer
              : getDocumentBodyPopupContainer
        }
        // 底栏里的下拉改为向上弹出、并把浮层提到底栏之上，避免被底栏遮挡
        placement={isImmersive ? "topLeft" : "bottomLeft"}
        dropdownStyle={{ zIndex: 1300 }}
        popupClassName={variant === "menu" ? "ss-immersive-toolbar-select-popup" : undefined}
        style={widthStyle}
        onChange={(values) => {
          const next = ((values ?? []) as HomeCardStatKey[]).filter(
            (key) => typeof key === "string" && ALLOWED_HOME_CARD_STATS.has(key as HomeCardStatKey)
          )
          setHomeShowStats(next)
          try {
            localStorage.setItem(HOME_CARD_STATS_STORAGE_KEY, JSON.stringify(next))
          } catch {
            // 忽略持久化失败
          }
        }}
      />
    )
  }

  const quickStudents = useMemo(() => {
    const studentsById = new Map(students.map((student) => [student.id, student]))
    return quickStudentIds
      .map((id) => studentsById.get(id))
      .filter((student): student is student => Boolean(student))
  }, [quickStudentIds, students])

  const renderQuickStudentButtons = (compact = false) => {
    if (quickStudents.length === 0) return null
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: compact ? "4px" : "6px",
          maxWidth: compact ? "100%" : undefined,
          overflowX: compact ? "auto" : "visible",
          flexShrink: 0,
        }}
      >
        {quickStudents.map((student) => (
          <Button
            key={student.id}
            type={compact ? "text" : "default"}
            icon={<UserOutlined />}
            onClick={() => {
              setImmersiveMenuOpen(false)
              setImmersiveViewMenuOpen(false)
              openOperation(student, null, true)
            }}
            title={t("home.quickStudentHint", { name: student.name })}
            style={{
              borderRadius: "999px",
              flexShrink: 0,
              maxWidth: compact ? "150px" : "180px",
              overflow: "hidden",
              textOverflow: "ellipsis",
              whiteSpace: "nowrap",
            }}
          >
            {student.name}
          </Button>
        ))}
      </div>
    )
  }

  const renderGroupStatPicker = () => (
    <Select
      mode="multiple"
      showSearch={!isCoarsePointer}
      allowClear
      maxTagCount="responsive"
      placeholder="小组显示"
      value={homeGroupShowStats}
      options={HOME_GROUP_STAT_OPTIONS}
      getPopupContainer={getDocumentBodyPopupContainer}
      placement="topLeft"
      dropdownStyle={{ zIndex: 1300 }}
      popupClassName="ss-immersive-toolbar-select-popup"
      style={{ width: "100%" }}
      onChange={(values) => {
        const next = ((values ?? []) as HomeGroupStatKey[]).filter(
          (key) => typeof key === "string" && ALLOWED_HOME_GROUP_STATS.has(key as HomeGroupStatKey)
        )
        setHomeGroupShowStats(next)
        try {
          localStorage.setItem(HOME_GROUP_STATS_STORAGE_KEY, JSON.stringify(next))
        } catch {
          // 忽略持久化失败
        }
      }}
    />
  )

  const openPeriodSettings = () => {
    setPeriodSettingsDraftMode(homePeriodMode)
    setPeriodSettingsDraftRange(homePeriodRange)
    setPeriodSettingsVisible(true)
  }

  const periodSettingsButton = (
    <Button
      icon={<SettingOutlined />}
      onClick={() => {
        setImmersiveMenuOpen(false)
        setImmersiveViewMenuOpen(false)
        openPeriodSettings()
      }}
      style={{ width: "100%", marginTop: 8 }}
    >
      期设置
    </Button>
  )

  // 底栏(横屏)里“排序 / 展示样式 / 显示信息”折叠进一个 ≡ 菜单的内容
  const immersiveViewMenuContent = (
    <div className="ss-immersive-toolbar-menu">
      {renderQuickStudentButtons(true)}
      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)", marginBottom: 4 }}>排序</div>
      <Select
        value={sortType}
        onChange={(v) => setSortType(v as SortType)}
        getPopupContainer={getDocumentBodyPopupContainer}
        popupClassName="ss-immersive-toolbar-select-popup"
        style={{ width: "100%", marginBottom: 8 }}
        options={[
          { value: "alphabet", label: t("home.sortBy.alphabet") },
          { value: "surname", label: t("home.sortBy.surname") },
          { value: "group", label: t("home.sortBy.group") },
          { value: "score", label: t("home.sortBy.score") },
        ]}
      />
      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)", marginBottom: 4 }}>
        展示样式
      </div>
      <Select
        value={layoutType}
        onChange={(v) => setLayoutType(v as LayoutType)}
        getPopupContainer={getDocumentBodyPopupContainer}
        popupClassName="ss-immersive-toolbar-select-popup"
        style={{ width: "100%", marginBottom: 8 }}
        options={[
          { value: "grouped", label: t("home.layoutBy.grouped") },
          { value: "squareGrid", label: t("home.layoutBy.squareGrid") },
          { value: "largeAvatar", label: t("home.layoutBy.largeAvatar") },
        ]}
      />
      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)", marginBottom: 4 }}>
        显示信息
      </div>
      {renderHomeStatPicker("menu")}
      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)", margin: "8px 0 4px" }}>
        小组显示信息
      </div>
      {renderGroupStatPicker()}
      {periodSettingsButton}
    </div>
  )

  const immersiveMenuContent = (
    <div className="ss-immersive-toolbar-menu">
      {renderQuickStudentButtons(true)}
      <Select
        value={sortType}
        onChange={(v) => setSortType(v as SortType)}
        getPopupContainer={getDocumentBodyPopupContainer}
        popupClassName="ss-immersive-toolbar-select-popup"
        style={{ width: "100%" }}
        options={[
          { value: "alphabet", label: t("home.sortBy.alphabet") },
          { value: "surname", label: t("home.sortBy.surname") },
          { value: "group", label: t("home.sortBy.group") },
          { value: "score", label: t("home.sortBy.score") },
        ]}
      />
      <Select
        value={layoutType}
        onChange={(v) => setLayoutType(v as LayoutType)}
        getPopupContainer={getDocumentBodyPopupContainer}
        popupClassName="ss-immersive-toolbar-select-popup"
        style={{ width: "100%" }}
        options={[
          { value: "grouped", label: t("home.layoutBy.grouped") },
          { value: "squareGrid", label: t("home.layoutBy.squareGrid") },
          { value: "largeAvatar", label: t("home.layoutBy.largeAvatar") },
        ]}
      />
      {renderHomeStatPicker("menu")}
      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)", margin: "8px 0 4px" }}>
        小组显示信息
      </div>
      {renderGroupStatPicker()}
      {!isReadOnly && (
        <Button
          icon={<UndoOutlined />}
          onClick={() => {
            setImmersiveMenuOpen(false)
            handleUndoLastEvent()
          }}
          loading={undoLoading}
          disabled={!canEdit || !latestEvent || rewardMode}
          title={
            latestEvent
              ? t("home.undoLastHint", {
                  name: latestEvent.student_name,
                  delta: latestEvent.delta > 0 ? `+${latestEvent.delta}` : latestEvent.delta,
                })
              : t("home.undoUnavailable")
          }
          style={immersiveActionButtonStyle}
        >
          {t("home.undoLastAction")}
        </Button>
      )}
      {!isReadOnly && (
        <Button
          type={rewardMode ? "default" : "primary"}
          onClick={() => {
            setImmersiveMenuOpen(false)
            handleToggleRewardMode()
          }}
          disabled={!canEdit}
          style={immersiveActionButtonStyle}
        >
          {rewardMode ? t("rewardExchange.exitMode") : t("rewardExchange.enterMode")}
        </Button>
      )}
      {!isReadOnly &&
        !rewardMode &&
        (!batchMode ? (
          <Button
            onClick={() => {
              setImmersiveMenuOpen(false)
              handleEnterBatchMode()
            }}
            disabled={!canEdit}
            style={immersiveActionButtonStyle}
          >
            {t("home.multiSelect")}
          </Button>
        ) : (
          <Space direction="vertical" size={8} style={{ width: "100%" }}>
            <Button
              onClick={handleSelectAllStudents}
              disabled={!canEdit || students.length === 0}
              style={immersiveActionButtonStyle}
            >
              {t("home.selectAll")}
            </Button>
            <Button
              onClick={handleClearSelectedStudents}
              disabled={!canEdit || selectedStudentIds.length === 0}
              style={immersiveActionButtonStyle}
            >
              {t("home.clearSelected")}
            </Button>
            <Button
              type="primary"
              onClick={() => {
                setImmersiveMenuOpen(false)
                handleOpenBatchOperation()
              }}
              disabled={!canEdit || selectedStudentIds.length === 0}
              style={immersiveActionButtonStyle}
            >
              {t("home.batchOperate")}
            </Button>
            <Button
              onClick={() => {
                setImmersiveMenuOpen(false)
                handleExitBatchMode()
              }}
              style={immersiveActionButtonStyle}
            >
              {t("common.cancel")}
            </Button>
          </Space>
        ))}
      <div
        style={{
          borderTop: "1px solid var(--ss-border-color)",
          margin: "6px 0",
          paddingTop: "6px",
        }}
      >
        {lockControl({ fullWidth: true, closeMenu: () => setImmersiveMenuOpen(false) })}
      </div>
      {periodSettingsButton}
    </div>
  )

  return (
    <div
      style={{
        padding: isPortraitMode ? "16px" : "24px",
        paddingBottom: immersiveMode ? (isPortraitMode ? "108px" : "124px") : undefined,
        width: "100%",
        boxSizing: "border-box",
        maxWidth: isPortraitMode ? "100%" : "1200px",
        margin: "0 auto",
        position: "relative",
        overflowX: "hidden",
      }}
    >
      {contextHolder}
      <div
        style={{
          marginBottom: immersiveMode ? "8px" : "32px",
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          gap: "16px",
          flexWrap: "wrap",
        }}
      >
        {!immersiveMode && (
          <>
            <div>
              <h2 style={{ margin: 0, color: "var(--ss-text-main)", fontSize: "24px" }}>
                {rewardMode ? t("rewardExchange.title") : t("home.title")}
              </h2>
              <p style={{ margin: "4px 0 0", color: "var(--ss-text-secondary)", fontSize: "13px" }}>
                {t("home.subtitle", { count: students.length })}
              </p>
              {permission === "view" && (
                <Tag style={{ marginTop: 6 }} color="default">
                  {t("common.readOnly")}
                </Tag>
              )}
            </div>

            <Space
              size="middle"
              align="start"
              wrap
              style={{
                width: isPortraitMode ? "100%" : undefined,
                justifyContent: isPortraitMode ? "flex-start" : undefined,
              }}
            >
              <div
                ref={searchAreaRef}
                style={{
                  position: "relative",
                  width: isMobile ? "100%" : isTablet ? "180px" : "220px",
                  minWidth: isMobile ? "100%" : isTablet ? "150px" : "180px",
                  flexShrink: isMobile ? 0 : 1,
                }}
              >
                <Input
                  ref={searchInputRef}
                  value={searchKeyword}
                  onChange={(e) => setSearchKeyword(e.target.value)}
                  onFocus={() => {
                    if (canShowSearchKeyboard) setShowPinyinKeyboard(true)
                  }}
                  onClick={() => {
                    if (canShowSearchKeyboard) setShowPinyinKeyboard(true)
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") setShowPinyinKeyboard(false)
                  }}
                  placeholder={t("home.searchPlaceholder")}
                  prefix={<SearchOutlined />}
                  allowClear
                  style={{ width: "100%" }}
                />
                {canShowSearchKeyboard && showPinyinKeyboard && (
                  <div
                    className="ss-search-keyboard"
                    style={{
                      position: "absolute",
                      top: "calc(100% + 8px)",
                      left: isPortraitMode ? "0" : "50%",
                      transform: isPortraitMode ? "none" : "translateX(-50%)",
                      width: isPortraitMode
                        ? `min(calc(100vw - 32px), ${searchKeyboardLayout === "qwerty26" ? "288px" : "220px"})`
                        : searchKeyboardLayout === "qwerty26"
                          ? "288px"
                          : "220px",
                      padding: "8px",
                      borderRadius: "10px",
                      border: "1px solid var(--ss-border-color)",
                      backgroundColor: "var(--ss-card-bg)",
                      boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
                      zIndex: 20,
                    }}
                  >
                    <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                      {searchKeyboardLayout === "qwerty26"
                        ? qwertyKeyRows.map((row, rowIndex) => (
                            <div
                              key={`qwerty-row-${rowIndex}`}
                              style={{
                                display: "grid",
                                gridTemplateColumns: `repeat(${row.length}, 1fr)`,
                                gap: "7px",
                              }}
                            >
                              {row.map((keyItem) => (
                                <Button
                                  key={keyItem}
                                  size="small"
                                  onPointerDown={(event) =>
                                    handleSearchKeyPointerDown(event, keyItem)
                                  }
                                  onClick={(event) => {
                                    if (event.detail === 0) handleSearchKeyPress(keyItem)
                                  }}
                                  style={{ height: "32px", fontSize: "12px", padding: 0 }}
                                >
                                  {keyItem === "⌫" ? "⌫" : keyItem.toUpperCase()}
                                </Button>
                              ))}
                            </div>
                          ))
                        : t9KeyRows.map((row, rowIndex) => (
                            <div
                              key={`pinyin-row-${rowIndex}`}
                              style={{
                                display: "grid",
                                gridTemplateColumns: "repeat(3, 1fr)",
                                gap: "6px",
                              }}
                            >
                              {row.map((keyItem) => (
                                <Button
                                  key={keyItem.digit}
                                  size="small"
                                  onPointerDown={(event) =>
                                    handleSearchKeyPointerDown(event, keyItem.digit)
                                  }
                                  onClick={(event) => {
                                    if (event.detail === 0) handleSearchKeyPress(keyItem.digit)
                                  }}
                                  style={{ height: "28px", fontSize: "11px", padding: 0 }}
                                >
                                  {keyItem.digit === "⌫"
                                    ? "⌫"
                                    : `${keyItem.digit} ${keyItem.letters}`}
                                </Button>
                              ))}
                            </div>
                          ))}
                    </div>
                  </div>
                )}
              </div>
              {!immersiveMode && renderQuickStudentButtons(true)}

              <Select
                value={sortType}
                onChange={(v) => setSortType(v as SortType)}
                style={{
                  width: isMobile ? "calc(50% - 8px)" : isTablet ? "130px" : "140px",
                  minWidth: isMobile ? "100px" : "120px",
                  flexShrink: isMobile ? 1 : 0,
                }}
                options={[
                  { value: "alphabet", label: t("home.sortBy.alphabet") },
                  { value: "surname", label: t("home.sortBy.surname") },
                  { value: "group", label: t("home.sortBy.group") },
                  { value: "score", label: t("home.sortBy.score") },
                ]}
              />
              <Select
                value={layoutType}
                onChange={(v) => setLayoutType(v as LayoutType)}
                style={{
                  width: isMobile ? "calc(50% - 8px)" : isTablet ? "130px" : "140px",
                  minWidth: isMobile ? "100px" : "120px",
                  flexShrink: isMobile ? 1 : 0,
                }}
                options={[
                  { value: "grouped", label: t("home.layoutBy.grouped") },
                  { value: "squareGrid", label: t("home.layoutBy.squareGrid") },
                  { value: "largeAvatar", label: t("home.layoutBy.largeAvatar") },
                ]}
              />
              {renderHomeStatPicker("header")}
              {!isReadOnly && (
                <>
                  <Button
                    icon={<UndoOutlined />}
                    onClick={handleUndoLastEvent}
                    loading={undoLoading}
                    disabled={!canEdit || !latestEvent || rewardMode}
                    title={
                      latestEvent
                        ? t("home.undoLastHint", {
                            name: latestEvent.student_name,
                            delta:
                              latestEvent.delta > 0 ? `+${latestEvent.delta}` : latestEvent.delta,
                          })
                        : t("home.undoUnavailable")
                    }
                    style={{
                      flexShrink: isMobile ? 1 : 0,
                    }}
                  >
                    {t("home.undoLastAction")}
                  </Button>
                  <Button
                    type={rewardMode ? "default" : "primary"}
                    onClick={handleToggleRewardMode}
                    disabled={!canEdit}
                    style={{
                      flexShrink: isMobile ? 1 : 0,
                    }}
                  >
                    {rewardMode ? t("rewardExchange.exitMode") : t("rewardExchange.enterMode")}
                  </Button>
                  {batchToolbar}
                </>
              )}
              {lockControl()}
            </Space>
          </>
        )}
      </div>

      {renderQuickNav()}

      <div
        style={{
          minHeight: "400px",
          paddingRight: portraitListRightPadding ? `${portraitListRightPadding}px` : undefined,
        }}
        ref={scrollContainerRef}
      >
        {loading ? (
          <div style={{ textAlign: "center", padding: "100px 0" }}>
            <div style={{ color: "var(--ss-text-secondary)" }}>{t("common.loading")}</div>
          </div>
        ) : sortedStudents.length === 0 ? (
          <div
            style={{
              textAlign: "center",
              padding: "100px 0",
              backgroundColor: "var(--ss-card-bg)",
              borderRadius: "12px",
              border: "1px dashed var(--ss-border-color)",
            }}
          >
            <div style={{ fontSize: "16px", color: "var(--ss-text-secondary)" }}>
              {deferredSearchKeyword ? t("home.noMatch") : t("home.noStudents")}
            </div>
            {deferredSearchKeyword && (
              <Button type="link" onClick={() => setSearchKeyword("")} style={{ marginTop: "8px" }}>
                {t("home.clearSearch")}
              </Button>
            )}
          </div>
        ) : (
          renderGroupedCards()
        )}
      </div>

      <Modal
        title={t("rewardExchange.chooseRewardTitle", { name: rewardStudent?.name || "" })}
        open={rewardModalVisible}
        onCancel={() => {
          setRewardModalVisible(false)
          setRewardStudent(null)
        }}
        footer={null}
        destroyOnHidden
      >
        {!rewardStudent ? null : (
          <>
            <div style={{ marginBottom: "12px", color: "var(--ss-text-secondary)", fontSize: 13 }}>
              {t("rewardExchange.currentRewardPoints", { points: rewardStudent.reward_points })}
            </div>
            {affordableRewards.length === 0 ? (
              <div style={{ color: "var(--ss-text-secondary)" }}>
                {t("rewardExchange.noAffordableRewards")}
              </div>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
                {affordableRewards.map((reward) => (
                  <div
                    key={reward.id}
                    style={{
                      border: "1px solid var(--ss-border-color)",
                      borderRadius: 8,
                      padding: "10px 12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                    }}
                  >
                    <div>
                      <div style={{ fontWeight: 600 }}>{reward.name}</div>
                      <div style={{ fontSize: 12, color: "var(--ss-text-secondary)" }}>
                        {t("rewardExchange.costLabel", { points: reward.cost_points })}
                      </div>
                    </div>
                    <Button
                      type="primary"
                      loading={redeemLoading}
                      onClick={() => handleRedeemReward(reward)}
                    >
                      {t("rewardExchange.redeemNow")}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </>
        )}
      </Modal>

      <Modal
        title={`${t("common.edit")} ${t("common.name")} - ${renameStudent?.name || ""}`}
        open={renameVisible}
        onCancel={() => {
          setRenameVisible(false)
          setRenameStudent(null)
          setRenameValue("")
        }}
        onOk={handleRenameStudent}
        okButtonProps={{ loading: renameSaving, disabled: !renameValue.trim() }}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        destroyOnHidden
      >
        <Input
          value={renameValue}
          onChange={(e) => setRenameValue(e.target.value)}
          placeholder={`${t("common.pleaseEnter")} ${t("common.name")}`}
          maxLength={32}
          autoFocus
          onPressEnter={() => {
            if (!renameSaving && renameValue.trim()) handleRenameStudent()
          }}
        />
      </Modal>

      <Modal
        title={t("students.editAvatarTitle", { name: avatarEditorStudent?.name || "" })}
        open={avatarEditorVisible}
        onCancel={() => {
          setAvatarEditorVisible(false)
          setAvatarEditorStudent(null)
          setAvatarEditorValue(null)
        }}
        onOk={handleSaveAvatarEditor}
        okButtonProps={{ loading: avatarEditorSaving, disabled: !avatarEditorStudent }}
        okText={t("common.save")}
        cancelText={t("common.cancel")}
        destroyOnHidden
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", justifyContent: "center", padding: "8px 0" }}>
            {avatarEditorValue ? (
              <img
                src={avatarEditorValue}
                alt={avatarEditorStudent?.name || "avatar"}
                style={{
                  width: 96,
                  height: 96,
                  borderRadius: "50%",
                  objectFit: "cover",
                  border: "1px solid var(--ss-border-color)",
                }}
              />
            ) : (
              <div
                style={{
                  width: 96,
                  height: 96,
                  borderRadius: "50%",
                  border: "1px dashed var(--ss-border-color)",
                  backgroundColor: "var(--ss-bg-color)",
                  color: "var(--ss-text-secondary)",
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "center",
                }}
              >
                {t("students.noAvatar")}
              </div>
            )}
          </div>
          <div style={{ display: "flex", gap: 8 }}>
            <Button
              icon={<UploadOutlined />}
              onClick={() => avatarInputRef.current?.click()}
              disabled={!canEdit}
            >
              {t("students.avatarUpload")}
            </Button>
            <Button
              icon={<CopyOutlined />}
              onClick={handleAvatarPasteFromClipboard}
              disabled={!canEdit}
            >
              {t("students.avatarClipboardImport")}
            </Button>
            <Button onClick={() => setAvatarEditorValue(null)} disabled={!canEdit}>
              {t("students.avatarClear")}
            </Button>
          </div>
          <input
            ref={avatarInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={(e) => {
              const file = e.target.files?.[0]
              handleAvatarEditorFileChange(file)
              if (avatarInputRef.current) avatarInputRef.current.value = ""
            }}
          />
          <div style={{ color: "var(--ss-text-secondary)", fontSize: 12 }}>
            {t("students.avatarTip")}
          </div>
        </div>
      </Modal>

      <div
        ref={immersiveToolbarRef}
        data-immersive-toolbar="true"
        className={`ss-immersive-toolbar ${immersiveMode ? "is-visible" : "is-hidden"} ${
          operationVisible ? "is-operation-active" : ""
        }`}
        aria-hidden={!immersiveMode}
        style={{
          position: "fixed",
          left: "50%",
          bottom: isPortraitMode ? "12px" : "16px",
          zIndex: 1100,
          width: isPortraitMode
            ? "calc(100vw - 20px)"
            : immersiveToolbarWidth
              ? `${immersiveToolbarWidth}px`
              : "max-content",
          maxWidth: "calc(100vw - 20px)",
          display: isPortraitMode ? "flex" : undefined,
          alignItems: isPortraitMode ? "center" : undefined,
          justifyContent: isPortraitMode ? "flex-start" : undefined,
          gap: isPortraitMode ? "4px" : undefined,
          borderRadius: isPortraitMode ? undefined : "999px",
          border: isPortraitMode
            ? undefined
            : "1px solid color-mix(in srgb, var(--ss-border-color) 80%, transparent)",
          backgroundColor: isPortraitMode ? undefined : "var(--ss-card-bg)",
          background: isPortraitMode
            ? undefined
            : "color-mix(in srgb, var(--ss-card-bg) 62%, transparent)",
          backdropFilter: isPortraitMode ? undefined : "blur(16px)",
          WebkitBackdropFilter: isPortraitMode ? undefined : "blur(16px)",
          boxShadow: isPortraitMode ? undefined : "0 8px 30px rgba(0, 0, 0, 0.16)",
          padding: isPortraitMode ? 0 : "10px",
          overflow: "visible",
        }}
      >
        {isPortraitMode && !rewardMode && (
          <div className="ss-immersive-toolbar-segment ss-immersive-toolbar-menu-segment">
            <Button
              type="text"
              icon={
                !batchMode ? (
                  <CheckSquareOutlined />
                ) : selectedStudentIds.length > 0 ? (
                  <PlusCircleOutlined />
                ) : (
                  <CloseOutlined />
                )
              }
              aria-label={
                !batchMode
                  ? t("home.multiSelect")
                  : selectedStudentIds.length > 0
                    ? t("home.batchOperate")
                    : t("common.cancel")
              }
              title={
                !batchMode
                  ? t("home.multiSelect")
                  : selectedStudentIds.length > 0
                    ? t("home.batchOperate")
                    : t("common.cancel")
              }
              onClick={() => {
                if (!batchMode) handleEnterBatchMode()
                else if (selectedStudentIds.length > 0) handleOpenBatchOperation()
                else handleExitBatchMode()
              }}
              style={{ width: 32, height: 32, borderRadius: "999px", flexShrink: 0 }}
            />
          </div>
        )}
        <div
          ref={(node) => {
            searchAreaRef.current = node
            immersiveToolbarContentRef.current = isPortraitMode ? null : node
          }}
          className={isPortraitMode ? "ss-immersive-toolbar-segment" : undefined}
          style={{
            display: isPortraitMode ? "flex" : "inline-flex",
            alignItems: "center",
            gap: "8px",
            overflowX: "visible",
            justifyContent: isPortraitMode ? "center" : "flex-start",
            flex: isPortraitMode ? "1 1 auto" : undefined,
            minWidth: isPortraitMode ? 0 : undefined,
          }}
        >
          <Input
            ref={searchInputRef}
            value={searchKeyword}
            onChange={(e) => setSearchKeyword(e.target.value)}
            onFocus={() => {
              if (canShowSearchKeyboard) setShowPinyinKeyboard(true)
            }}
            onClick={() => {
              if (canShowSearchKeyboard) setShowPinyinKeyboard(true)
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape") setShowPinyinKeyboard(false)
            }}
            placeholder={t("home.searchPlaceholder")}
            prefix={<SearchOutlined />}
            allowClear
            className={isPortraitMode ? "ss-immersive-toolbar-search" : undefined}
            style={{
              width: isPortraitMode ? "100%" : "220px",
              borderRadius: "999px",
              flexShrink: isPortraitMode ? 1 : 0,
            }}
          />
          {!isPortraitMode && renderQuickStudentButtons()}
          {!isPortraitMode && (
            <>
              <Popover
                trigger="click"
                placement="top"
                open={immersiveViewMenuOpen}
                onOpenChange={setImmersiveViewMenuOpen}
                content={immersiveViewMenuContent}
                overlayClassName="ss-immersive-toolbar-popover"
              >
                <Button
                  type="text"
                  icon={<MenuOutlined />}
                  aria-label="显示设置"
                  title="显示设置"
                  style={{
                    width: 34,
                    height: 34,
                    borderRadius: "999px",
                    flexShrink: 0,
                  }}
                />
              </Popover>
              {!isReadOnly && (
                <>
                  <Button
                    icon={<UndoOutlined />}
                    onClick={handleUndoLastEvent}
                    loading={undoLoading}
                    disabled={!canEdit || !latestEvent || rewardMode}
                    title={
                      latestEvent
                        ? t("home.undoLastHint", {
                            name: latestEvent.student_name,
                            delta:
                              latestEvent.delta > 0 ? `+${latestEvent.delta}` : latestEvent.delta,
                          })
                        : t("home.undoUnavailable")
                    }
                    style={{ borderRadius: "999px", flexShrink: 0 }}
                  >
                    {t("home.undoLastAction")}
                  </Button>
                  <Button
                    type={rewardMode ? "default" : "primary"}
                    onClick={handleToggleRewardMode}
                    disabled={!canEdit}
                    style={{ borderRadius: "999px", flexShrink: 0 }}
                  >
                    {rewardMode ? t("rewardExchange.exitMode") : t("rewardExchange.enterMode")}
                  </Button>
                  <div style={{ flexShrink: 0 }}>{batchToolbar}</div>
                </>
              )}
              <div style={{ flexShrink: 0 }}>{lockControl()}</div>
            </>
          )}
          {canShowSearchKeyboard && showPinyinKeyboard && (
            <div
              className="ss-search-keyboard"
              style={{
                position: "absolute",
                bottom: "calc(100% + 8px)",
                left: isPortraitMode ? "8px" : "12px",
                width: searchKeyboardLayout === "qwerty26" ? "288px" : "220px",
                padding: "8px",
                borderRadius: "10px",
                border: "1px solid var(--ss-border-color)",
                backgroundColor: "var(--ss-card-bg)",
                boxShadow: "0 8px 24px rgba(0, 0, 0, 0.12)",
                zIndex: 20,
              }}
            >
              <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                {searchKeyboardLayout === "qwerty26"
                  ? qwertyKeyRows.map((row, rowIndex) => (
                      <div
                        key={`qwerty-immersive-row-${rowIndex}`}
                        style={{
                          display: "grid",
                          gridTemplateColumns: `repeat(${row.length}, 1fr)`,
                          gap: "7px",
                        }}
                      >
                        {row.map((keyItem) => (
                          <Button
                            key={keyItem}
                            size="small"
                            onPointerDown={(event) => handleSearchKeyPointerDown(event, keyItem)}
                            onClick={(event) => {
                              if (event.detail === 0) handleSearchKeyPress(keyItem)
                            }}
                            style={{ height: "32px", fontSize: "12px", padding: 0 }}
                          >
                            {keyItem === "⌫" ? "⌫" : keyItem.toUpperCase()}
                          </Button>
                        ))}
                      </div>
                    ))
                  : t9KeyRows.map((row, rowIndex) => (
                      <div
                        key={`pinyin-immersive-row-${rowIndex}`}
                        style={{
                          display: "grid",
                          gridTemplateColumns: "repeat(3, 1fr)",
                          gap: "6px",
                        }}
                      >
                        {row.map((keyItem) => (
                          <Button
                            key={keyItem.digit}
                            size="small"
                            onPointerDown={(event) =>
                              handleSearchKeyPointerDown(event, keyItem.digit)
                            }
                            onClick={(event) => {
                              if (event.detail === 0) handleSearchKeyPress(keyItem.digit)
                            }}
                            style={{ height: "28px", fontSize: "11px", padding: 0 }}
                          >
                            {keyItem.digit === "⌫" ? "⌫" : `${keyItem.digit} ${keyItem.letters}`}
                          </Button>
                        ))}
                      </div>
                    ))}
              </div>
            </div>
          )}
        </div>
        {isPortraitMode && (
          <Popover
            trigger="click"
            placement="topRight"
            open={immersiveMenuOpen}
            onOpenChange={setImmersiveMenuOpen}
            content={immersiveMenuContent}
            overlayClassName="ss-immersive-toolbar-popover is-full-width"
            arrow={false}
          >
            <div className="ss-immersive-toolbar-segment ss-immersive-toolbar-menu-segment">
              <Button
                type="text"
                icon={<MenuOutlined />}
                aria-label="更多操作"
                title="更多操作"
                style={{
                  width: 32,
                  height: 32,
                  borderRadius: "999px",
                }}
              />
            </div>
          </Popover>
        )}
      </div>

      <Modal
        title="期设置"
        open={periodSettingsVisible}
        onCancel={() => setPeriodSettingsVisible(false)}
        onOk={() => {
          if (
            periodSettingsDraftMode === "custom" &&
            !isValidHomePeriodRange(periodSettingsDraftRange)
          ) {
            messageApi.warning("请选择有效的开始和结束日期")
            return
          }
          setHomePeriodMode(periodSettingsDraftMode)
          if (periodSettingsDraftMode === "custom") setHomePeriodRange(periodSettingsDraftRange)
          setPeriodSettingsVisible(false)
        }}
        okText={t("common.confirm")}
        cancelText={t("common.cancel")}
        destroyOnHidden
      >
        <Space direction="vertical" size={16} style={{ width: "100%" }}>
          <div>
            <div style={{ marginBottom: 6 }}>当前期范围</div>
            <Select
              value={periodSettingsDraftMode}
              onChange={(value: HomePeriodMode) => setPeriodSettingsDraftMode(value)}
              style={{ width: "100%" }}
              options={[
                { value: "week", label: "自然周（周一至周日）" },
                { value: "month", label: "自然月" },
                { value: "custom", label: "自定义区间" },
              ]}
            />
          </div>
          {periodSettingsDraftMode === "custom" && (
            <div>
              <div style={{ marginBottom: 6 }}>自定义日期</div>
              <DatePicker.RangePicker
                value={[
                  isHomeDate(periodSettingsDraftRange[0])
                    ? dayjs(periodSettingsDraftRange[0])
                    : null,
                  isHomeDate(periodSettingsDraftRange[1])
                    ? dayjs(periodSettingsDraftRange[1])
                    : null,
                ]}
                format="YYYY-MM-DD"
                allowClear={false}
                placeholder={[t("home.startDate"), t("home.endDate")]}
                style={{ width: "100%" }}
                onChange={(values) => {
                  if (!values?.[0] || !values[1]) return
                  setPeriodSettingsDraftRange([
                    values[0].format("YYYY-MM-DD"),
                    values[1].format("YYYY-MM-DD"),
                  ])
                }}
              />
            </div>
          )}
        </Space>
      </Modal>

      <Modal
        title={null}
        open={groupScoreVisible}
        onCancel={() => setGroupScoreVisible(false)}
        closable={false}
        footer={null}
        className={operationModalClass}
        width={820}
        centered
        styles={{
          body: {
            maxHeight: "calc(100vh - 140px)",
            padding: "0 20px 34px",
            overflowY: "auto",
          },
        }}
        destroyOnHidden
      >
        {groupScorePanelContent}
      </Modal>

      {isPortraitMode ? (
        <Drawer
          title={
            <div data-tauri-drag-region>
              {isBatchOperation
                ? t("home.operationTitleBatch", { count: operationTargets.length })
                : t("home.operationTitle", { name: selectedStudent?.name })}
            </div>
          }
          className="ss-operation-drawer"
          placement="bottom"
          size="100%"
          open={operationVisible}
          onClose={closeOperationModal}
          afterOpenChange={applyDrawerDragRegion}
          destroyOnHidden
          styles={{
            body: {
              padding: "12px 16px calc(24px + env(safe-area-inset-bottom, 0px))",
              overflowX: "hidden",
              overscrollBehavior: "contain",
            },
          }}
        >
          {operationPanelContent}
        </Drawer>
      ) : (
        <>
          <Modal
            title={null}
            open={operationVisible}
            onCancel={closeOperationModal}
            closable={false}
            footer={null}
            width={820}
            centered
            forceRender
            transitionName=""
            maskTransitionName=""
            rootClassName={operationModalRootClass}
            className={operationModalClass}
            styles={{
              body: {
                maxHeight: "calc(100vh - 140px)",
                padding: "0 20px 34px",
                overflowY: "auto",
              },
            }}
            destroyOnHidden
          >
            {operationPanelContent}
          </Modal>
          <Modal
            title={
              reasonActionForGroup
                ? reasonActionDraft?.content || `${groupScoreGroup} 小组积分`
                : reasonActionDraft?.content || "自定义积分操作"
            }
            open={reasonActionVisible}
            onCancel={() => setReasonActionVisible(false)}
            onOk={confirmReasonAction}
            confirmLoading={submitLoading}
            okText={t("common.confirm")}
            cancelText={t("common.cancel")}
            destroyOnHidden
          >
            <Space direction="vertical" size={16} style={{ width: "100%" }}>
              <div>
                <div style={{ marginBottom: 6 }}>本次操作倍率</div>
                <InputNumber
                  min={1}
                  step={1}
                  precision={0}
                  value={reasonActionMultiplier}
                  onChange={(value) => setReasonActionMultiplier(value ?? 1)}
                  style={{ width: "100%" }}
                  addonAfter="×"
                />
              </div>
              <div>
                <div style={{ marginBottom: 6 }}>
                  {reasonActionForGroup && reasonActionDraft?.content ? "备注" : "自定义理由 / 备注"}
                </div>
                <Input.TextArea
                  value={reasonActionNote}
                  onChange={(event) => setReasonActionNote(event.target.value)}
                  autoSize={{ minRows: 2, maxRows: 5 }}
                  placeholder={
                    reasonActionForGroup && reasonActionDraft?.content
                      ? "填写本次操作备注"
                      : "填写本次积分操作理由"
                  }
                  maxLength={200}
                  showCount
                />
              </div>
            </Space>
          </Modal>
          {operationScrollbar.visible && (
            <div
              className="ss-operation-designed-scrollbar"
              aria-hidden="true"
              style={{
                left: operationScrollbar.left,
                top: operationScrollbar.top,
                height: operationScrollbar.height,
              }}
            >
              <span
                style={{
                  top: operationScrollbar.thumbTop,
                  height: operationScrollbar.thumbHeight,
                }}
              />
            </div>
          )}
        </>
      )}
    </div>
  )
}
