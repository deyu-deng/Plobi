# Regression tests for Copy-BundledBackend (install.ps1).
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File scripts/tests/test-install-ps1-bundled-copy.ps1
#
# 0.3.6 incident: Copy-BundledBackend deleted the destination with
# -ErrorAction SilentlyContinue and then copied regardless. On a machine where
# the destination was locked (the desktop's own backend still running), the
# delete failed silently, `Copy-Item -Recurse` dropped the source tree INSIDE
# the stale directory (<dest>\<name>), the installer still reported ok:true,
# and the desktop sat on "Connecting" forever while the version string said
# 0.3.6. These tests pin the three things that make that impossible now:
#   1. a clean align really replaces every shipped source file (hash match),
#      keeps venv/.git, and leaves no nested duplicates;
#   2. a locked destination makes the function THROW instead of reporting a
#      bogus success;
#   3. the function is loaded from install.ps1 itself, so the test cannot
#      drift away from the shipped implementation.
#
# No install stage, no network, no writes outside a temp directory.

$ErrorActionPreference = "Stop"
$repoRoot = Split-Path -Parent (Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path))
$installScript = Join-Path $repoRoot "scripts\install.ps1"

if (-not (Test-Path $installScript)) {
    throw "Could not locate install.ps1 at $installScript"
}

$failures = 0

function Assert-True {
    param([Parameter(Mandatory = $true)] $Condition,
        [Parameter(Mandatory = $true)] [string]$Label)
    if (-not $Condition) {
        Write-Host "FAIL: $Label" -ForegroundColor Red
        $script:failures++
    } else {
        Write-Host "OK: $Label" -ForegroundColor Green
    }
}

# The logging helpers live in install.ps1's own scope; stub them so the
# extracted function body can run standalone.
function Write-Info { param([string]$Message) }
function Write-Warn { param([string]$Message) }
function Write-Success { param([string]$Message) }

# Extract `function Copy-BundledBackend { ... }` verbatim from install.ps1.
$text = Get-Content -LiteralPath $installScript -Raw
$start = $text.IndexOf("function Copy-BundledBackend")
if ($start -lt 0) { throw "Copy-BundledBackend not found in $installScript" }

$end = $text.IndexOf("`nfunction ", $start + 10)
if ($end -lt 0) { throw "Could not find the end of Copy-BundledBackend" }

Invoke-Expression ($text.Substring($start, $end - $start))

$root = Join-Path $env:TEMP ("cbb-test-" + [guid]::NewGuid().ToString("N"))
$src = Join-Path $root "bundle"
$dst = Join-Path $root "install"

function New-BackendTree {
    param([string]$Dir, [string]$Tag)

    foreach ($sub in @("plobi_cli", "tui_gateway", "venv")) {
        New-Item -ItemType Directory -Force -Path (Join-Path $Dir $sub) | Out-Null
    }

    Set-Content -LiteralPath (Join-Path $Dir "pyproject.toml") -Value "version = `"$Tag`"" -NoNewline
    Set-Content -LiteralPath (Join-Path $Dir "plobi_cli\main.py") -Value "# $Tag main" -NoNewline
    Set-Content -LiteralPath (Join-Path $Dir "plobi_cli\web_server.py") -Value "# $Tag web" -NoNewline
    Set-Content -LiteralPath (Join-Path $Dir "tui_gateway\server.py") -Value "# $Tag server" -NoNewline
    Set-Content -LiteralPath (Join-Path $Dir "venv\keep.txt") -Value "venv-$Tag" -NoNewline
}

$verified = @("pyproject.toml", "plobi_cli\main.py", "plobi_cli\web_server.py", "tui_gateway\server.py")

try {
    New-BackendTree -Dir $src -Tag "BUNDLED"
    New-BackendTree -Dir $dst -Tag "STALE"
    Set-Content -LiteralPath (Join-Path $dst "leftover.txt") -Value "stale extra" -NoNewline

    # --- Case 1: a clean align replaces the shipped source and keeps venv ---
    Write-Host ""
    Write-Host "-- clean align over a stale tree --"

    Copy-BundledBackend -Source $src -Destination $dst

    $stale = @()
    foreach ($rel in $verified) {
        $a = (Get-FileHash -LiteralPath (Join-Path $src $rel) -Algorithm SHA256).Hash
        $b = (Get-FileHash -LiteralPath (Join-Path $dst $rel) -Algorithm SHA256).Hash

        if ($a -ne $b) { $stale += $rel }
    }

    Assert-True ($stale.Count -eq 0) -Label ("every shipped source file matches after the align (stale: {0})" -f ($stale -join ", "))
    Assert-True (-not (Test-Path (Join-Path $dst "plobi_cli\plobi_cli"))) -Label "plobi_cli was not nested inside itself"
    Assert-True (-not (Test-Path (Join-Path $dst "tui_gateway\tui_gateway"))) -Label "tui_gateway was not nested inside itself"
    # 契约：这是「按源码树镜像覆盖」，不是清空重铺。live 树里还有 venv / .git /
    # apps / web / 用户自己的工具目录，一次全清就是把整台机器上的 agent 家目录
    # 抹了 —— 所以只替换 bundle 里存在的同名项，包内没有的额外文件原样留着。
    Assert-True (Test-Path (Join-Path $dst "leftover.txt")) -Label "extra files the bundle never ships are left untouched (mirror, never a wipe)"
    Assert-True (Test-Path (Join-Path $dst "venv\keep.txt")) -Label "venv is preserved (never copied, never deleted)"

    # --- Case 2: a locked destination must throw, never report success ---
    Write-Host ""
    Write-Host "-- locked destination --"

    # Re-stale the tree so the copy has real work to do, then hold a handle on
    # one of the target files with FileShare.None -- the exact shape of the
    # desktop's backend keeping python.exe / .py open during startup.
    New-BackendTree -Dir $dst -Tag "STALE2"

    $handle = $null
    try {
        $handle = [System.IO.File]::Open(
            (Join-Path $dst "plobi_cli\main.py"),
            [System.IO.FileMode]::Open,
            [System.IO.FileAccess]::ReadWrite,
            [System.IO.FileShare]::None
        )

        $threw = $false
        $message = ""
        try {
            Copy-BundledBackend -Source $src -Destination $dst
        } catch {
            $threw = $true
            $message = "$($_.Exception.Message)"
        }

        Assert-True $threw -Label "a locked destination throws instead of copying into it"
        Assert-True ($message -match "locked|non-empty|Cannot clear") -Label ("the error names the real problem (got: {0})" -f $message)
        Assert-True (-not (Test-Path (Join-Path $dst "plobi_cli\plobi_cli"))) -Label "no nested duplicate was created on the locked path"
    } finally {
        if ($handle) { $handle.Dispose() }
    }
} finally {
    if (Test-Path -LiteralPath $root) {
        Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
    }
}

Write-Host ""
if ($failures -gt 0) {
    Write-Host "$failures assertion(s) failed" -ForegroundColor Red
    exit 1
}

Write-Host "All Copy-BundledBackend assertions passed" -ForegroundColor Green
exit 0
