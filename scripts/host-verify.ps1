#Requires -Version 7.0
<#
.SYNOPSIS
  FastLDA 宿主验证入口（在普通 PowerShell 里跑，不要放进 DSH 会话）。

.DESCRIPTION
  为什么要这个脚本：
  本项目的开发会话里，DSH 的 Windows ACL 沙箱把所有"起进程"的工具都挡住了——
  pwsh / glob / grep 在命令真正执行之前就失败，报
    EPERM: mkdir 'C:\Users\Administrator\AppData\Local\Temp\FastLDA\dsh-acl-locks'
  因此七个开发角色的全部产出都是"未执行验证"。本脚本把该补的验证一次做完，
  并把每个阶段的原始输出落到日志文件，便于按 文件:行 + 消息 回派给负责人。

  脚本做四件事：
    1. 把 TMP/TEMP/TMPDIR 指到一个**工作区之外**且确认可写的目录
       （工作区内的临时目录会被沙箱的 assertTempRootOutsideWorkspace 直接拒绝）；
    2. pnpm install（首次会生成 pnpm-lock.yaml —— 必须提交）；
    3. pnpm verify（= typecheck + vitest + 五道门禁，跳过项会显式打印）；
    4. 可选 pnpm build，以及可选的"死代码"裁剪（默认关闭，且只在 verify 全绿时才允许）。

.PARAMETER TempRoot
  TMP/TEMP 的落点。必须在工作区之外、且当前用户可写。默认 D:\多旋翼调研\FastLDA-tmp。

.PARAMETER SkipInstall
  跳过 pnpm install（node_modules 已就绪且锁文件已提交时用）。

.PARAMETER Build
  在 verify 全绿后追加 pnpm build（electron-vite 构建，不打包）。

.PARAMETER PruneDeadIoCode
  在 verify 全绿后删除 packages/io/src 下六个死代码文件，并复核 io 包。
  见 docs/ENGINEERING.md §8 的"待判据"一行；判据是 check-process-boundaries 的深路径门禁。
  删除后如 typecheck/test 变红，脚本会立刻停下并打印回滚命令（git 恢复）。

.EXAMPLE
  pwsh -File scripts/host-verify.ps1

.EXAMPLE
  pwsh -File scripts/host-verify.ps1 -Build
#>
[CmdletBinding()]
param(
  [string]$TempRoot = 'D:\多旋翼调研\FastLDA-tmp',
  [switch]$SkipInstall,
  [switch]$Build,
  [switch]$PruneDeadIoCode
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
Set-Location $repo

$workspace = (Resolve-Path -LiteralPath $repo).Path
$logDir = Join-Path (Split-Path -Parent $workspace) 'FastLDA开发工具'
if (-not (Test-Path -LiteralPath $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
$stamp = Get-Date -Format 'yyyyMMdd-HHmmss'

function Write-Step([string]$text) {
  Write-Host ''
  Write-Host "=== $text ===" -ForegroundColor Cyan
}

function Save-Log([string]$name) {
  return (Join-Path $logDir "$name-$stamp.log")
}

# ---------------------------------------------------------------- 0. 环境自检
Write-Step '0. 环境'

$nodeVersion = (& node -v) 2>$null
if ($LASTEXITCODE -ne 0) { throw '找不到 node，请先在 PATH 里装好 Node.js 22+。' }
$pnpmVersion = (& pnpm -v) 2>$null
if ($LASTEXITCODE -ne 0) { throw '找不到 pnpm，请先 corepack enable 或 npm i -g pnpm@9。' }
Write-Host "node   = $nodeVersion"
Write-Host "pnpm   = $pnpmVersion"
Write-Host "repo   = $workspace"

if ($TempRoot.StartsWith($workspace, [System.StringComparison]::OrdinalIgnoreCase)) {
  throw "TempRoot 必须在工作区之外（当前工作区：$workspace；传入：$TempRoot）。"
}

New-Item -ItemType Directory -Force -Path $TempRoot | Out-Null
$probe = Join-Path $TempRoot ("probe-" + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $probe | Out-Null
Remove-Item -LiteralPath $probe -Recurse -Force
$env:TMP = $TempRoot
$env:TEMP = $TempRoot
$env:TMPDIR = $TempRoot
Write-Host "TMP    = $env:TMP" -ForegroundColor DarkGray

# ------------------------------------------------------------ 1. pnpm install
if (-not $SkipInstall) {
  Write-Step '1. pnpm install'
  $installLog = Save-Log 'install'
  & pnpm install 2>&1 | Tee-Object -FilePath $installLog
  $installExit = $LASTEXITCODE
  Write-Host "install 退出码 = $installExit（日志：$installLog）"
  if ($installExit -ne 0) {
    throw "pnpm install 失败，先修安装问题；日志见 $installLog"
  }
  if (Test-Path -LiteralPath (Join-Path $repo 'pnpm-lock.yaml')) {
    Write-Host 'pnpm-lock.yaml 已存在 —— 首次生成后请提交它，并把 CI 切到 --frozen-lockfile。' -ForegroundColor Yellow
  }
} else {
  Write-Step '1. pnpm install（已跳过）'
}

# ------------------------------------------------------------------ 2. verify
Write-Step '2. pnpm verify（typecheck + vitest + 五道门禁）'
$verifyLog = Save-Log 'verify'
& pnpm verify 2>&1 | Tee-Object -FilePath $verifyLog
$verifyExit = $LASTEXITCODE
Write-Host "verify 退出码 = $verifyExit（日志：$verifyLog）"

if ($verifyExit -ne 0) {
  Write-Host ''
  Write-Host 'verify 有红项。请把日志里每条 "[失败] ... 文件:行 + 消息" 原文发回对应领域：' -ForegroundColor Yellow
  Write-Host '  核心契约 / 部件几何 / 固定翼布局 / 界面交互 / AI接入 / 交换校验 / 工程交付'
  Write-Host '规则：一律改实现，不改期望；降断言等于删检查。'
  if ($Build -or $PruneDeadIoCode) {
    throw 'verify 未通过，已跳过 -Build / -PruneDeadIoCode。'
  }
  exit 1
}

Write-Host 'verify 全绿。注意：绿 ≠ 对（docs/ENGINEERING.md §9.1）。' -ForegroundColor Green

# ------------------------------------------------------------------- 3. build
if ($Build) {
  Write-Step '3. pnpm build'
  $buildLog = Save-Log 'build'
  & pnpm build 2>&1 | Tee-Object -FilePath $buildLog
  $buildExit = $LASTEXITCODE
  Write-Host "build 退出码 = $buildExit（日志：$buildLog）"
  if ($buildExit -ne 0) { throw "构建失败；日志见 $buildLog" }
}

# ------------------------------------------------- 4. 死代码裁剪（默认关闭）
if ($PruneDeadIoCode) {
  Write-Step '4. 裁剪 packages/io/src 死代码'
  $dead = @(
    'hash.ts', 'json.ts', 'math.ts', 'types.ts', 'document.ts', 'units.ts'
  ) | ForEach-Object { Join-Path $repo "packages/io/src/$_" }

  $existing = @($dead | Where-Object { Test-Path -LiteralPath $_ })
  if ($existing.Count -eq 0) {
    Write-Host '六个文件都不存在，无需裁剪。'
  } else {
    Write-Host "将删除 $($existing.Count) 个文件（public 面 index.ts 不动）："
    $existing | ForEach-Object { Write-Host "  - $_" }
    $existing | ForEach-Object { Remove-Item -LiteralPath $_ -Verbose }

    $ioTypecheck = Save-Log 'io-typecheck'
    & pnpm --filter '@fastlda/io' typecheck 2>&1 | Tee-Object -FilePath $ioTypecheck
    $ioTc = $LASTEXITCODE
    $ioTest = Save-Log 'io-test'
    & pnpm --filter '@fastlda/io' test 2>&1 | Tee-Object -FilePath $ioTest
    $ioTs = $LASTEXITCODE
    Write-Host "io typecheck=$ioTc test=$ioTs"

    if ($ioTc -ne 0 -or $ioTs -ne 0) {
      Write-Host ''
      Write-Host '删除后有引用断裂 —— 这不是"应改期望"，而是这些文件其实被用着。' -ForegroundColor Red
      Write-Host '回滚：' -ForegroundColor Yellow
      Write-Host "  git -C `"$repo`" checkout -- packages/io/src" -ForegroundColor Yellow
      Write-Host '然后把上面的红项（文件:行 + 消息）发给 交换校验，走"先把符号搬进公共面、再删"。'
      throw '死代码裁剪复核未通过，已提示回滚。'
    }
    Write-Host '裁剪并复核通过。请让 交换校验 把 public-surface.test.ts 升级为存在性断言。' -ForegroundColor Green
  }
}

# ------------------------------------------------------------------ 5. 收尾
Write-Step '5. 收尾'
Write-Host "日志目录：$logDir"
Write-Host '仍需在真机上做的（本脚本不覆盖）：'
Write-Host '  · 启动应用看界面是否真的渲染（此前从未渲染过）'
Write-Host '  · 导出 GLB/STL 的成功 + 失败两条路径（含磁盘满 / 文件占用）'
Write-Host '  · 崩溃恢复、打包 NSIS、产物冒烟 pnpm smoke:product'
Write-Host '这些做完之前，仓库状态是"骨架就绪、证据未采集"，不得对外称可发布。'
