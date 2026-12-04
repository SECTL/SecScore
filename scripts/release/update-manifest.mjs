// 生成 Release 资产 latest.json（Tauri updater 静态清单格式 + minimum_version 扩展字段）。
//
// 用法：node scripts/release/update-manifest.mjs --tag v1.2.0 --bundle-dir <dir>
//        [--notes-file notes.md] [--minimum-version 1.1.0] [--out latest.json]
//
// 客户端只信任内置公钥验签，清单里的 url 仅作文件名来源，实际下载地址由客户端按镜像策略拼出。

import fs from "node:fs"
import path from "node:path"
import { compareVersions, parseVersion } from "./version.mjs"

const REPO = "SECTL/SecScore"

const args = process.argv.slice(2)
const option = (name) => {
  const index = args.indexOf(`--${name}`)
  return index >= 0 ? args[index + 1] : undefined
}
const fail = (message) => {
  process.stderr.write(`${message}\n`)
  process.exit(1)
}

const tag = option("tag")
const bundleDir = option("bundle-dir")
const version = parseVersion(tag)
if (!version || !tag?.startsWith("v")) fail(`tag 不规范：${tag}`)
if (!bundleDir) fail("缺少 --bundle-dir")

function findFile(dir, name) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      const found = findFile(full, name)
      if (found) return found
    } else if (entry.name === name) {
      return full
    }
  }
  return null
}

const installerName = `SecScore_${version.raw}_x64-setup.exe`
const installer = findFile(bundleDir, installerName)
const signatureFile = findFile(bundleDir, `${installerName}.sig`)
if (!installer) fail(`未找到安装包 ${installerName}`)
if (!signatureFile)
  fail(`未找到签名 ${installerName}.sig（检查 TAURI_SIGNING_PRIVATE_KEY 是否配置）`)

const minimumRaw = option("minimum-version")?.trim()
let minimumVersion
if (minimumRaw) {
  const minimum = parseVersion(minimumRaw)
  if (!minimum) fail(`minimum-version 不规范：${minimumRaw}`)
  if (compareVersions(minimum, version) > 0) fail("minimum-version 不能高于本次发布的版本")
  minimumVersion = minimum.raw
}

const notesFile = option("notes-file")
const platform = {
  signature: fs.readFileSync(signatureFile, "utf-8").trim(),
  url: `https://github.com/${REPO}/releases/download/${tag}/${installerName}`,
}

const manifest = {
  version: version.raw,
  notes: notesFile ? fs.readFileSync(notesFile, "utf-8").trim() : "",
  pub_date: new Date().toISOString(),
  ...(minimumVersion ? { minimum_version: minimumVersion } : {}),
  platforms: {
    "windows-x86_64": platform,
    "windows-x86_64-nsis": platform,
  },
}

const out = option("out") ?? "latest.json"
fs.writeFileSync(out, `${JSON.stringify(manifest, null, 2)}\n`, "utf-8")
process.stdout.write(
  `已生成 ${out}：${installerName}${minimumVersion ? `，最低版本 ${minimumVersion}` : ""}\n`
)
