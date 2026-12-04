// 根据 Conventional Commits 生成更新日志（Markdown）。
//
// 用法：node scripts/release/notes.mjs <tag> [--out <file>]
// 区间为「上一个版本 tag」..<tag>（tag 不存在时用 HEAD），规则见 version.mjs#previousTag。

import fs from "node:fs"
import { pathToFileURL } from "node:url"
import { git, listVersionTags, parseVersion, previousTag } from "./version.mjs"

const SECTIONS = [
  { types: ["feat"], title: "新功能" },
  { types: ["fix"], title: "问题修复" },
  { types: ["perf"], title: "性能优化" },
  { types: ["refactor", "style"], title: "体验与代码改进" },
]

const COMMIT_RE = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/

function tagExists(tag) {
  try {
    git(["rev-parse", "--verify", "--quiet", `refs/tags/${tag}`])
    return true
  } catch {
    return false
  }
}

export function generateNotes(tag) {
  const version = parseVersion(tag)
  if (!version) throw new Error(`版本号不规范：${tag}`)

  const tags = listVersionTags().filter((item) => item.tag !== tag)
  const from = previousTag(version, tags)
  const to = tagExists(tag) ? tag : "HEAD"
  const range = from ? `${from}..${to}` : to
  const subjects = git(["log", range, "--no-merges", "--format=%s"]).split("\n").filter(Boolean)

  const grouped = new Map(SECTIONS.map((section) => [section.title, []]))
  const breaking = []
  for (const subject of subjects) {
    const match = COMMIT_RE.exec(subject)
    if (!match) continue
    const [, type, scope, bang, description] = match
    if (type === "chore" && scope === "release") continue
    const line = scope ? `**${scope}**：${description}` : description
    if (bang) breaking.push(line)
    const section = SECTIONS.find((item) => item.types.includes(type))
    if (section) grouped.get(section.title).push(line)
  }

  const parts = []
  if (version.prerelease) {
    parts.push(
      "> 这是测试版，可能存在未发现的问题。只有在设置中选择「测试版」渠道的设备会收到此更新。"
    )
  }
  if (breaking.length) {
    parts.push(`### 重要变更\n\n${breaking.map((line) => `- ${line}`).join("\n")}`)
  }
  for (const [title, lines] of grouped) {
    if (lines.length) parts.push(`### ${title}\n\n${lines.map((line) => `- ${line}`).join("\n")}`)
  }
  if (parts.length === (version.prerelease ? 1 : 0)) {
    parts.push("常规维护与稳定性改进。")
  }
  if (from) {
    parts.push(`**完整变更**：https://github.com/SECTL/SecScore/compare/${from}...${tag}`)
  }
  return `${parts.join("\n\n")}\n`
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const tag = process.argv[2]
  if (!tag) {
    process.stderr.write("用法：node scripts/release/notes.mjs <tag> [--out <file>]\n")
    process.exit(1)
  }
  const notes = generateNotes(tag)
  const outIndex = process.argv.indexOf("--out")
  if (outIndex > 0 && process.argv[outIndex + 1]) {
    fs.writeFileSync(process.argv[outIndex + 1], notes, "utf-8")
  } else {
    process.stdout.write(notes)
  }
}
