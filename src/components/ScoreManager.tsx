import React, { useState, useEffect, useCallback } from "react"
import {
  Form,
  Select,
  Radio,
  Input,
  InputNumber,
  Button,
  message,
  Card,
  Table,
  Tag,
  Space,
  Popconfirm,
  Modal,
} from "antd"
import type { ColumnsType } from "antd/es/table"
import { useTranslation } from "react-i18next"
import { UndoOutlined } from "@ant-design/icons"
import { matchStudentSearch } from "../utils/studentSearch"

interface student {
  id: number
  name: string
  student_no?: string | null
  alias?: string | null
  group_name?: string | null
  score: number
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

interface groupScore {
  group_name: string
  score: number
}

interface groupScoreEvent {
  uuid: string
  group_name: string
  reason_content: string
  delta: number
  val_prev: number
  val_curr: number
  event_time: string
}

export const ScoreManager: React.FC<{ canEdit: boolean }> = ({ canEdit }) => {
  const { t } = useTranslation()
  const [students, setStudents] = useState<student[]>([])
  const [reasons, setReasons] = useState<reason[]>([])
  const [events, setEvents] = useState<scoreEvent[]>([])
  const [groupScores, setGroupScores] = useState<groupScore[]>([])
  const [selectedGroup, setSelectedGroup] = useState<string | null>(null)
  const [groupEvents, setGroupEvents] = useState<groupScoreEvent[]>([])
  const [groupEventsLoading, setGroupEventsLoading] = useState(false)
  const [recordCurrentPage, setRecordCurrentPage] = useState(1)
  const [recordPageSize, setRecordPageSize] = useState(10)
  const [loading, setLoading] = useState(false)
  const [submitLoading, setSubmitLoading] = useState(false)
  const [form] = Form.useForm()
  const [messageApi, contextHolder] = message.useMessage()
  const selectedStudentNames = Form.useWatch("student_name", form) as string[] | undefined

  useEffect(() => {
    const maxPage = Math.max(1, Math.ceil(events.length / recordPageSize))
    if (recordCurrentPage > maxPage) {
      setRecordCurrentPage(maxPage)
    }
  }, [events.length, recordCurrentPage, recordPageSize])

  const emitDataUpdated = (category: "events" | "students" | "reasons" | "all") => {
    window.dispatchEvent(new CustomEvent("ss:data-updated", { detail: { category } }))
  }

  const fetchData = useCallback(async () => {
    if (!(window as any).api) return
    setTimeout(async () => {
      setLoading(true)
      try {
        const [stuRes, reaRes, eveRes, groupRes] = await Promise.all([
          (window as any).api.queryStudents({}),
          (window as any).api.queryReasons(),
          (window as any).api.queryEvents({ limit: 100 }),
          (window as any).api.queryGroupScores?.(),
        ])

        if (stuRes.success) setStudents(stuRes.data)
        if (reaRes.success) setReasons(reaRes.data)
        if (eveRes.success) setEvents(eveRes.data)
        if (groupRes?.success) {
          // 只展示当前仍有学生的小组：group_scores 里可能残留已无学生的历史组名。
          const studentRows: student[] = Array.isArray(stuRes.data) ? stuRes.data : []
          const currentGroups = new Set(
            studentRows.map((item) => item.group_name?.trim() || "").filter((name) => name !== "")
          )
          setGroupScores(
            (groupRes.data || []).filter((row: groupScore) => currentGroups.has(row.group_name))
          )
        }
      } catch (e) {
        console.error("Failed to fetch data:", e)
      } finally {
        setLoading(false)
      }
    }, 0)
  }, [])

  const loadGroupEvents = useCallback(
    async (groupName: string) => {
      const api = (window as any).api
      if (!api?.boardQuerySql) return
      setGroupEventsLoading(true)
      try {
        const escapedGroupName = groupName.replace(/'/g, "''")
        const res = await api.boardQuerySql({
          sql: `SELECT uuid, group_name, reason_content, delta, val_prev, val_curr, event_time FROM group_score_events WHERE group_name = '${escapedGroupName}' ORDER BY event_time DESC`,
          limit: 200,
        })
        if (res?.success) setGroupEvents(res.data || [])
        else messageApi.error(res?.message || t("score.groupRecordsLoadFailed"))
      } catch (error: any) {
        messageApi.error(error?.message || t("score.groupRecordsLoadFailed"))
      } finally {
        setGroupEventsLoading(false)
      }
    },
    [messageApi, t]
  )

  const openGroupRecords = (groupName: string) => {
    setSelectedGroup(groupName)
    setGroupEvents([])
    void loadGroupEvents(groupName)
  }

  useEffect(() => {
    fetchData()
    const onDataUpdated = (e: any) => {
      const category = e?.detail?.category
      if (
        category === "events" ||
        category === "students" ||
        category === "reasons" ||
        category === "all"
      ) {
        fetchData()
      }
    }
    window.addEventListener("ss:data-updated", onDataUpdated as any)
    return () => window.removeEventListener("ss:data-updated", onDataUpdated as any)
  }, [fetchData])

  const handleSubmit = async () => {
    if (!(window as any).api) return
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    const values = form.getFieldsValue(true) as any

    const studentNames = Array.isArray(values.student_name)
      ? values.student_name
      : [values.student_name]
    if (!studentNames || studentNames.length === 0 || !values.reason_content) {
      messageApi.warning(t("score.pleaseEnterInfo"))
      return
    }

    const deltaInput = Number(values.delta)
    const hasDeltaInput = Number.isFinite(deltaInput) && deltaInput > 0

    const reasonId = Number(values.reason_id)
    const selectedReason = Number.isFinite(reasonId) ? reasons.find((r) => r.id === reasonId) : null

    if (!hasDeltaInput && !selectedReason) {
      messageApi.warning(t("score.pleaseEnterPoints"))
      return
    }

    setSubmitLoading(true)
    const delta = hasDeltaInput
      ? values.type === "subtract"
        ? -Math.abs(deltaInput)
        : Math.abs(deltaInput)
      : Number(selectedReason?.delta ?? 0)

    try {
      let successCount = 0
      for (const studentName of studentNames) {
        const res = await (window as any).api.createEvent({
          student_name: studentName,
          reason_content: values.reason_content,
          delta: delta,
        })
        if (res.success) {
          successCount++
        }
      }

      if (successCount === studentNames.length) {
        messageApi.success(t("score.batchSuccess", { count: successCount }))
        form.setFieldsValue({
          student_name: [],
          delta: undefined,
          reason_content: "",
          reason_id: undefined,
          type: "add",
        })
        fetchData()
        emitDataUpdated("events")
      } else {
        messageApi.warning(
          t("score.batchPartial", { success: successCount, total: studentNames.length })
        )
        fetchData()
        emitDataUpdated("events")
      }
    } finally {
      setSubmitLoading(false)
    }
  }

  const handleSelectAllStudents = () => {
    form.setFieldValue(
      "student_name",
      students.map((s) => s.name)
    )
  }

  const handleClearSelectedStudents = () => {
    form.setFieldValue("student_name", [])
  }

  const handleUndo = async (uuid: string) => {
    if (!(window as any).api) return
    if (!canEdit) {
      messageApi.error(t("common.readOnly"))
      return
    }
    const res = await (window as any).api.deleteEvent(uuid)
    if (res.success) {
      messageApi.success(t("score.undoSuccess"))
      fetchData()
      emitDataUpdated("events")
    } else {
      messageApi.error(res.message || t("score.undoFailed"))
    }
  }

  const columns: ColumnsType<scoreEvent> = [
    { title: t("score.student"), dataIndex: "student_name", key: "student_name", width: 120 },
    {
      title: t("score.change"),
      dataIndex: "delta",
      key: "delta",
      width: 92,
      render: (delta: number) => (
        <Tag color={delta > 0 ? "success" : "error"}>{delta > 0 ? `+${delta}` : delta}</Tag>
      ),
    },
    {
      title: t("score.reason"),
      dataIndex: "reason_content",
      key: "reason_content",
      width: 280,
      ellipsis: true,
    },
    {
      title: t("score.time"),
      dataIndex: "event_time",
      key: "event_time",
      width: 160,
      render: (time: string) => new Date(time).toLocaleString(),
    },
    {
      title: t("common.operation"),
      key: "operation",
      width: 96,
      render: (_, row) => (
        <Popconfirm title={t("score.undoConfirm")} onConfirm={() => handleUndo(row.uuid)}>
          <Button type="link" danger disabled={!canEdit} icon={<UndoOutlined />}>
            {t("score.undo")}
          </Button>
        </Popconfirm>
      ),
    },
  ]

  return (
    <div style={{ padding: "24px" }}>
      {contextHolder}
      <h2 style={{ marginBottom: "24px", color: "var(--ss-text-main)" }}>{t("score.title")}</h2>

      <Card style={{ marginBottom: "24px", backgroundColor: "var(--ss-card-bg)" }}>
        <Form form={form} layout="vertical" initialValues={{ type: "add", student_name: [] }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "24px" }}>
            <Form.Item label={t("score.student")}>
              <Space orientation="vertical" size={8} style={{ width: "100%" }}>
                <Form.Item name="student_name" noStyle>
                  <Select
                    mode="multiple"
                    showSearch
                    placeholder={t("score.pleaseSelectStudent")}
                    filterOption={(input, option) => {
                      const student = (option as any)?.student as student | undefined
                      return Boolean(student && matchStudentSearch(student, input))
                    }}
                    options={students.map((s) => ({
                      label: [s.name, s.student_no, s.alias].filter(Boolean).join(" / "),
                      value: s.name,
                      student: s,
                    }))}
                  />
                </Form.Item>
                <Space size={8} wrap>
                  <Button
                    size="small"
                    onClick={handleSelectAllStudents}
                    disabled={students.length === 0 || !canEdit}
                  >
                    {t("score.selectAllStudents")}
                  </Button>
                  <Button
                    size="small"
                    onClick={handleClearSelectedStudents}
                    disabled={
                      !selectedStudentNames || selectedStudentNames.length === 0 || !canEdit
                    }
                  >
                    {t("score.clearSelectedStudents")}
                  </Button>
                  <span style={{ color: "var(--ss-text-secondary)", fontSize: 12 }}>
                    {t("score.selectedCount", {
                      selected: selectedStudentNames?.length ?? 0,
                      total: students.length,
                    })}
                  </span>
                </Space>
              </Space>
            </Form.Item>

            <Form.Item label={t("score.points")}>
              <Space>
                <Form.Item name="type" noStyle>
                  <Radio.Group optionType="button" buttonStyle="solid">
                    <Radio.Button value="add">{t("score.addPoints")}</Radio.Button>
                    <Radio.Button value="subtract">{t("score.deductPoints")}</Radio.Button>
                  </Radio.Group>
                </Form.Item>
                <Form.Item name="delta" noStyle>
                  <InputNumber min={1} placeholder={t("score.points")} style={{ width: "120px" }} />
                </Form.Item>
              </Space>
            </Form.Item>

            <Form.Item label={t("score.quickReason")} name="reason_id">
              <Select
                placeholder={t("score.selectReason")}
                onChange={(v) => {
                  const id = Number(v)
                  if (!Number.isFinite(id)) return
                  const reason = reasons.find((r) => r.id === id)
                  if (!reason) return

                  const currentDelta = Number(form.getFieldValue("delta"))
                  const hasCurrentDelta = Number.isFinite(currentDelta) && currentDelta > 0

                  if (hasCurrentDelta) {
                    form.setFieldsValue({
                      reason_content: reason.content,
                      type: reason.delta > 0 ? "add" : "subtract",
                    })
                    return
                  }

                  form.setFieldsValue({
                    reason_content: reason.content,
                    delta: Math.abs(reason.delta),
                    type: reason.delta > 0 ? "add" : "subtract",
                  })
                }}
                options={reasons.map((r) => ({
                  label: `${r.content} (${r.delta > 0 ? `+${r.delta}` : r.delta})`,
                  value: r.id,
                }))}
              />
            </Form.Item>

            <Form.Item label={t("score.reasonContent")} name="reason_content">
              <Input placeholder={t("score.reasonPlaceholder")} />
            </Form.Item>
          </div>

          <div style={{ marginTop: "24px", display: "flex", justifyContent: "center" }}>
            <Button
              type="primary"
              size="large"
              disabled={!canEdit}
              onClick={handleSubmit}
              loading={submitLoading}
              style={{ width: "200px" }}
            >
              {t("score.submit")}
            </Button>
          </div>
        </Form>
      </Card>

      <Card style={{ backgroundColor: "var(--ss-card-bg)" }}>
        <div style={{ fontWeight: 600, marginBottom: 16 }}>{t("score.recentRecords")}</div>
        <Table
          dataSource={events}
          columns={columns}
          rowKey="uuid"
          loading={loading}
          pagination={{
            current: recordCurrentPage,
            pageSize: recordPageSize,
            total: events.length,
            showSizeChanger: true,
            showTotal: (total) => t("common.total", { count: total }),
            onChange: (page, size) => {
              setRecordCurrentPage(page)
              setRecordPageSize(size)
            },
          }}
          tableLayout="fixed"
          scroll={{ x: 860 }}
          style={{ color: "var(--ss-text-main)" }}
        />
      </Card>

      <Card style={{ marginTop: "24px", backgroundColor: "var(--ss-card-bg)" }}>
        <div style={{ fontWeight: 600, marginBottom: 16 }}>{t("score.groupScores")}</div>
        <Table<groupScore>
          dataSource={groupScores}
          rowKey="group_name"
          pagination={false}
          locale={{ emptyText: t("score.noGroupScores") }}
          columns={[
            {
              title: t("score.groupName"),
              dataIndex: "group_name",
              key: "group_name",
              render: (name: string) => (
                <Button
                  type="link"
                  onClick={() => openGroupRecords(name)}
                  style={{ paddingInline: 0 }}
                >
                  {name}
                </Button>
              ),
            },
            {
              title: t("score.groupCurrentScore"),
              dataIndex: "score",
              key: "score",
              width: 160,
              render: (score: number) => (
                <Tag color={score > 0 ? "success" : score < 0 ? "error" : "default"}>
                  {score > 0 ? `+${score}` : score}
                </Tag>
              ),
            },
          ]}
        />
      </Card>

      <Modal
        title={t("score.groupRecordsTitle", { name: selectedGroup || "" })}
        open={selectedGroup !== null}
        onCancel={() => setSelectedGroup(null)}
        footer={null}
        width={760}
        destroyOnClose
      >
        <Table<groupScoreEvent>
          dataSource={groupEvents}
          columns={[
            {
              title: t("score.change"),
              dataIndex: "delta",
              key: "delta",
              width: 100,
              render: (delta: number) => (
                <Tag color={delta > 0 ? "success" : "error"}>{delta > 0 ? `+${delta}` : delta}</Tag>
              ),
            },
            {
              title: t("score.reason"),
              dataIndex: "reason_content",
              key: "reason_content",
              ellipsis: true,
            },
            {
              title: t("score.groupScoreAfter"),
              dataIndex: "val_curr",
              key: "val_curr",
              width: 110,
            },
            {
              title: t("score.time"),
              dataIndex: "event_time",
              key: "event_time",
              width: 180,
              render: (time: string) => new Date(time).toLocaleString(),
            },
          ]}
          rowKey="uuid"
          loading={groupEventsLoading}
          pagination={{ pageSize: 10, showSizeChanger: true }}
          locale={{ emptyText: groupEventsLoading ? " " : t("score.noGroupRecords") }}
          scroll={{ x: 600 }}
        />
      </Modal>
    </div>
  )
}
