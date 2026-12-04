// 本地发版入口：pnpm release <版本号> [--dry-run] [--yes]
//
// 1. 校验：版本号规范、当前在 main、工作区干净、与远端同步、版本高于已有 tag。
// 2. 改写 package.json / tauri.conf.json / Cargo.toml / Cargo.lock 四处版本号。
// 3. 预览更新日志并确认。
// 4. 提交「chore(release): 发布 vX」、打 tag、推送 main 与 tag。
//    推送 tag 会触发 GitHub Actions 构建并生成 Release 草稿，人工检查后点 Publish 才对用户可见。

import readline from "node:readline/promises"
import { generateNotes } from "./notes.mjs"
import {
  compareVersions,
  git,
  listVersionTags,
  parseVersion,
  readVersionFiles,
  writeVersionFiles,
} from "./version.mjs"

const args = process.argv.slice(2)
const dryRun = args.includes("--dry-run")
const assumeYes = args.includes("--yes")
const input = args.find((arg) => !arg.startsWith("--"))

const fail = (message) => {
  process.stderr.write(`\n✖ ${message}\n`)
  process.exit(1)
}

const version = parseVersion(input)
if (!version) {
  fail(
    [
      `版本号不规范：${input ?? "（未提供）"}`,
      "正式版：1.2.0；测试版：1.2.0-beta.1 或 1.2.0-rc.1",
      "用法：pnpm release 1.2.0 [--dry-run] [--yes]",
    ].join("\n")
  )
}
const tag = `v${version.raw}`
const root = git(["rev-parse", "--show-toplevel"])

const branch = git(["rev-parse", "--abbrev-ref", "HEAD"])
if (branch !== "main") fail(`只能在 main 分支发版，当前在 ${branch}`)

if (git(["status", "--porcelain", "--untracked-files=no"])) {
  fail("工作区有未提交的修改，请先提交或暂存")
}

git(["fetch", "--quiet", "--tags", "origin", "main"])
if (git(["rev-parse", "HEAD"]) !== git(["rev-parse", "origin/main"])) {
  fail("本地 main 与 origin/main 不一致，请先 pull / push")
}

const tags = listVersionTags()
if (tags.some((item) => item.tag === tag)) fail(`tag ${tag} 已存在`)
const latest = tags.at(-1)
if (latest && compareVersions(version, latest.version) <= 0) {
  fail(`新版本 ${tag} 必须高于已有的最高版本 ${latest.tag}`)
}

const notes = generateNotes(tag)
process.stdout.write(
  [
    "",
    `即将发布 ${tag}（${version.prerelease ? "测试版 / beta 渠道" : "正式版 / stable 渠道"}）`,
    `上一个版本：${latest?.tag ?? "无"}`,
    "",
    "当前版本号：",
    ...Object.entries(readVersionFiles(root)).map(([file, value]) => `  ${file}: ${value}`),
    "",
    "----- 更新日志预览 -----",
    notes.trimEnd(),
    "------------------------",
    "",
  ].join("\n")
)

if (dryRun) {
  process.stdout.write("--dry-run：未做任何修改。\n")
  process.exit(0)
}

if (!assumeYes) {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout })
  const answer = await rl.question(`确认提交、打 tag 并推送 ${tag}？(y/N) `)
  rl.close()
  if (!/^y(es)?$/i.test(answer.trim())) fail("已取消")
}

const files = writeVersionFiles(root, version.raw)
git(["add", ...files], { cwd: root })
git(["commit", "-m", `chore(release): 发布 ${tag}`], { cwd: root, stdio: "inherit" })
git(["tag", "-a", tag, "-m", `SecScore ${tag}`], { cwd: root })
git(["push", "origin", "main"], { cwd: root, stdio: "inherit" })
git(["push", "origin", tag], { cwd: root, stdio: "inherit" })

process.stdout.write(
  [
    "",
    `✔ 已推送 ${tag}。`,
    "接下来：",
    "  1. 等待 GitHub Actions「release」构建完成，会生成 Release 草稿；",
    "  2. 在草稿里检查安装包与更新日志，确认后点 Publish；",
    "  3. 发布后客户端会在数小时内自动检测到更新（SECTL 镜像同步后国内下载更快）。",
    "",
  ].join("\n")
)
