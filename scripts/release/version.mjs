// 发版版本号规范：严格 SemVer，测试版只允许 -beta.N / -rc.N。
// release.mjs（本地发版）与 CI 共用这一份规则，避免出现 v1.0.2.202 这类无法比较的 tag。

import { execFileSync } from "node:child_process"
import fs from "node:fs"
import path from "node:path"

export const VERSION_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-(beta|rc)\.([1-9]\d*))?$/

export function parseVersion(input) {
  const raw = String(input ?? "")
    .trim()
    .replace(/^v/, "")
  const match = VERSION_RE.exec(raw)
  if (!match) return null
  return {
    raw,
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    preKind: match[4] ?? null,
    preNum: match[5] ? Number(match[5]) : null,
    prerelease: Boolean(match[4]),
  }
}

const PRE_RANK = { beta: 0, rc: 1 }

export function compareVersions(a, b) {
  for (const key of ["major", "minor", "patch"]) {
    if (a[key] !== b[key]) return a[key] - b[key]
  }
  if (!a.prerelease && !b.prerelease) return 0
  if (!a.prerelease) return 1
  if (!b.prerelease) return -1
  if (a.preKind !== b.preKind) return PRE_RANK[a.preKind] - PRE_RANK[b.preKind]
  return a.preNum - b.preNum
}

export function git(args, options = {}) {
  const output = execFileSync("git", args, { encoding: "utf-8", ...options })
  return typeof output === "string" ? output.trim() : ""
}

/** 仓库里所有符合规范的版本 tag，按版本从低到高排序。不规范的历史 tag 直接忽略。 */
export function listVersionTags() {
  return git(["tag", "--list", "v*"])
    .split("\n")
    .map((tag) => ({ tag, version: parseVersion(tag) }))
    .filter((item) => item.tag.startsWith("v") && item.version)
    .sort((a, b) => compareVersions(a.version, b.version))
}

/**
 * 某个版本的「上一个版本」，用来生成更新日志的起点：
 * 正式版对比上一个正式版（把中间所有 beta 的改动都算进来），测试版对比上一个任意版本。
 */
export function previousTag(version, tags = listVersionTags()) {
  const older = tags.filter((item) => compareVersions(item.version, version) < 0)
  const candidates = version.prerelease ? older : older.filter((item) => !item.version.prerelease)
  return candidates.at(-1)?.tag ?? null
}

const VERSION_FILES = {
  packageJson: "package.json",
  tauriConf: "src-tauri/tauri.conf.json",
  cargoToml: "src-tauri/Cargo.toml",
  cargoLock: "src-tauri/Cargo.lock",
}

/** 读取四处版本号，用于发版前一致性校验。 */
export function readVersionFiles(root) {
  const read = (file) => fs.readFileSync(path.join(root, file), "utf-8")
  return {
    [VERSION_FILES.packageJson]: JSON.parse(read(VERSION_FILES.packageJson)).version,
    [VERSION_FILES.tauriConf]: JSON.parse(read(VERSION_FILES.tauriConf)).version,
    [VERSION_FILES.cargoToml]: /^version = "([^"]+)"/m.exec(read(VERSION_FILES.cargoToml))?.[1],
    [VERSION_FILES.cargoLock]: /name = "secscore"\nversion = "([^"]+)"/.exec(
      read(VERSION_FILES.cargoLock)
    )?.[1],
  }
}

export function writeVersionFiles(root, version) {
  const update = (file, transform) => {
    const full = path.join(root, file)
    const before = fs.readFileSync(full, "utf-8")
    const after = transform(before)
    if (after === before && !before.includes(version)) {
      throw new Error(`未能在 ${file} 中写入版本号`)
    }
    fs.writeFileSync(full, after, "utf-8")
  }
  // 只替换顶层 version 字段（两个文件里都是第一个 "version"），保留原有格式。
  const setJsonVersion = (text) => text.replace(/("version":\s*)"[^"]*"/, `$1"${version}"`)

  update(VERSION_FILES.packageJson, setJsonVersion)
  update(VERSION_FILES.tauriConf, setJsonVersion)
  update(VERSION_FILES.cargoToml, (text) =>
    text.replace(/^version = "[^"]+"/m, `version = "${version}"`)
  )
  update(VERSION_FILES.cargoLock, (text) =>
    text.replace(/(name = "secscore"\nversion = )"[^"]+"/, `$1"${version}"`)
  )
  return Object.values(VERSION_FILES)
}
