import { Alert, Button, Form, Modal, Progress, Select, Space, Switch, Tag, Typography } from "antd"
import { useTranslation } from "react-i18next"
import { open } from "@tauri-apps/plugin-shell"
import { useUpdater } from "../hooks/useUpdater"
import type { UpdateChannel, UpdateSourcePreference, UpdaterState } from "../preload/types"

const formatBytes = (bytes: number) => {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(bytes / 1024))} KB`
}

const statusColor: Record<UpdaterState["status"], string> = {
  idle: "default",
  checking: "processing",
  up_to_date: "success",
  available: "warning",
  downloading: "processing",
  ready: "success",
  error: "error",
}

export function UpdateSettings({ canAdmin }: { canAdmin: boolean }): React.JSX.Element | null {
  const { t } = useTranslation()
  const { state, check, setConfig, installNow } = useUpdater()

  if (!state) return null

  const busy = state.status === "checking" || state.status === "downloading"
  const progress = state.progress
  const percent =
    progress?.total && progress.total > 0
      ? Math.min(100, Math.round((progress.downloaded / progress.total) * 100))
      : undefined

  const confirmInstall = () => {
    Modal.confirm({
      title: t("settings.update.installConfirmTitle"),
      content: t("settings.update.installConfirmContent"),
      okText: t("settings.update.restartNow"),
      cancelText: t("common.cancel"),
      onOk: async () => {
        const res = await installNow()
        if (res && !res.success) {
          Modal.error({ title: t("settings.update.installFailed"), content: res.message })
        }
      },
    })
  }

  const openReleasePage = () => {
    const url = state.available?.releaseUrl
    if (!url) return
    open(url).catch(() => window.open(url, "_blank"))
  }

  return (
    <>
      <div style={{ fontSize: "16px", fontWeight: 600, marginBottom: "8px" }}>
        {t("settings.update.title")}
      </div>
      <div style={{ color: "var(--ss-text-secondary)", marginBottom: "12px", fontSize: "12px" }}>
        {state.supported ? t("settings.update.description") : t("settings.update.unsupported")}
      </div>

      <Form layout="horizontal" labelCol={{ span: 4 }} wrapperCol={{ span: 20 }}>
        <Form.Item label={t("settings.update.status")}>
          <Space wrap>
            <Tag color={statusColor[state.status]}>
              {t(`settings.update.statusText.${state.status}`, {
                version: state.available?.version ?? "",
              })}
            </Tag>
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {t("settings.update.currentVersion", { version: state.currentVersion })}
            </Typography.Text>
            {state.lastCheckedAt && (
              <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                {t("settings.update.lastChecked", {
                  time: new Date(state.lastCheckedAt).toLocaleString(),
                })}
              </Typography.Text>
            )}
          </Space>
        </Form.Item>

        {state.status === "downloading" && progress && (
          <Form.Item label={t("settings.update.progress")}>
            <Progress percent={percent} status="active" showInfo={percent !== undefined} />
            <Typography.Text type="secondary" style={{ fontSize: 12 }}>
              {formatBytes(progress.downloaded)}
              {progress.total ? ` / ${formatBytes(progress.total)}` : ""}
              {state.activeSource ? ` · ${t(`settings.update.sources.${state.activeSource}`)}` : ""}
            </Typography.Text>
          </Form.Item>
        )}

        {state.available?.mandatory && state.status === "ready" && (
          <Form.Item wrapperCol={{ offset: 4, span: 20 }}>
            <Alert type="warning" showIcon message={t("settings.update.mandatory")} />
          </Form.Item>
        )}

        {state.error && state.status === "error" && (
          <Form.Item wrapperCol={{ offset: 4, span: 20 }}>
            <Alert type="error" showIcon message={state.error} />
          </Form.Item>
        )}

        {state.available?.notes && (state.status === "ready" || state.status === "available") && (
          <Form.Item label={t("settings.update.notes")}>
            <div
              style={{
                maxHeight: 200,
                overflow: "auto",
                whiteSpace: "pre-wrap",
                fontSize: 12,
                padding: "8px 12px",
                background: "var(--ss-bg-secondary)",
                borderRadius: 6,
              }}
            >
              {state.available.notes}
            </div>
          </Form.Item>
        )}

        <Form.Item label={t("settings.update.channel")}>
          <Select<UpdateChannel>
            style={{ width: 220 }}
            value={state.channel}
            disabled={!canAdmin}
            onChange={(channel) => void setConfig({ channel })}
            options={[
              { value: "stable", label: t("settings.update.channels.stable") },
              { value: "beta", label: t("settings.update.channels.beta") },
            ]}
          />
        </Form.Item>

        {state.supported && (
          <>
            <Form.Item label={t("settings.update.source")}>
              <Select<UpdateSourcePreference>
                style={{ width: 220 }}
                value={state.source}
                disabled={!canAdmin}
                onChange={(source) => void setConfig({ source })}
                options={(["auto", "mirror", "ghproxy", "github"] as const).map((value) => ({
                  value,
                  label: t(`settings.update.sources.${value}`),
                }))}
              />
            </Form.Item>

            <Form.Item label={t("settings.update.autoUpdate")}>
              <Space>
                <Switch
                  checked={state.autoUpdate}
                  disabled={!canAdmin}
                  onChange={(autoUpdate) => void setConfig({ autoUpdate })}
                />
                <Typography.Text type="secondary" style={{ fontSize: 12 }}>
                  {t("settings.update.autoUpdateHint")}
                </Typography.Text>
              </Space>
            </Form.Item>
          </>
        )}

        <Form.Item wrapperCol={{ offset: 4, span: 20 }}>
          <Space>
            <Button onClick={() => void check()} loading={busy} disabled={!canAdmin}>
              {t("settings.update.checkNow")}
            </Button>
            {state.status === "ready" && (
              <Button type="primary" onClick={confirmInstall} disabled={!canAdmin}>
                {t("settings.update.restartNow")}
              </Button>
            )}
            {state.status === "available" && !state.supported && (
              <Button type="primary" onClick={openReleasePage}>
                {t("settings.update.openDownload")}
              </Button>
            )}
          </Space>
        </Form.Item>
      </Form>
    </>
  )
}
