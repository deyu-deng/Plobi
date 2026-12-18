#!/usr/bin/env python3
"""Run ARCH-UI-MASTER §3.5 architecture gates. Exit 1 on failure.

Used by git pre-commit and CI. Does not need the full plobi-agent install —
the pytest file only inspects the filesystem.

Skip (last resort, never for Agents): SKIP_ARCH_GATES=1
"""

from __future__ import annotations

import os
import shutil
import stat
import subprocess
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DESKTOP = ROOT / "apps" / "desktop"


def _python() -> str:
    win = ROOT / ".venv" / "Scripts" / "python.exe"
    posix = ROOT / ".venv" / "bin" / "python"
    if win.is_file():
        return str(win)
    if posix.is_file():
        return str(posix)
    return sys.executable


def _npm() -> str:
    if os.name == "nt":
        return shutil.which("npm.cmd") or shutil.which("npm") or "npm.cmd"
    return shutil.which("npm") or "npm"


def _tsc() -> str:
    """仓库根那把 tsc（web 工程的类型检查用它）。"""
    if os.name == "nt":
        return str(ROOT / "node_modules" / ".bin" / "tsc.cmd")
    return str(ROOT / "node_modules" / ".bin" / "tsc")


def _run(cmd: list[str], cwd: Path) -> int:
    print("+", " ".join(cmd), f"(cwd={cwd})", flush=True)
    return subprocess.call(cmd, cwd=str(cwd))


# 指令文件（AGENTS.md / CLAUDE.md）会整份进模型上下文，涨一份就等于每轮都贵一点。
# 做成棘轮而不是硬上限：已跟踪的只许缩不许涨，新建的从 300 行 / 20 KB 起算。
# 第一天就红的门和坏了的门看起来一模一样，所以压力要往后加，不挡今天的线。
NEW_INSTRUCTION_MAX_LINES = 300
NEW_INSTRUCTION_MAX_BYTES = 20_000
INSTRUCTION_GLOBS = ("*AGENTS.md", "*CLAUDE.md")


def _git(root: Path, *args: str) -> subprocess.CompletedProcess:
    return subprocess.run(["git", *args], cwd=str(root), capture_output=True)


def _sizes(blob: bytes) -> tuple[int, int]:
    return len(blob), (blob.count(b"\n") + 1 if blob else 0)


def _instruction_budget_findings(root: Path) -> list[str]:
    """Return violations of the instruction-file size ratchet for `root`."""
    listed = _git(root, "ls-files", "-z", "--", *INSTRUCTION_GLOBS)
    if listed.returncode != 0:
        return [f"git ls-files 失败，棘轮无法执行：{listed.stderr.decode(errors='replace').strip()}"]
    tracked = [p.decode(errors="replace") for p in listed.stdout.split(b"\0") if p]

    added = _git(root, "diff", "--cached", "--name-only", "--diff-filter=A", "--", *INSTRUCTION_GLOBS)
    new_files = {p for p in added.stdout.decode(errors="replace").splitlines() if p}

    findings: list[str] = []
    for rel in tracked:
        # Compare the *index* blob, not the working tree: that is what the commit
        # will contain. On Windows `core.autocrlf` stores LF while the working tree
        # is CRLF, so judging the working tree would false-red on an untouched file.
        idx = _git(root, "show", f":{rel}")
        if idx.returncode != 0:
            continue  # removed from the index — shrinking is always allowed
        new = idx.stdout
        head = _git(root, "show", f"HEAD:{rel}")
        if head.returncode != 0:
            if rel in new_files:
                nb, nl = _sizes(new)
                if nl > NEW_INSTRUCTION_MAX_LINES or nb > NEW_INSTRUCTION_MAX_BYTES:
                    findings.append(
                        f"{rel}: 新建指令文件 {nl} 行 / {nb:,} B，超过上限 "
                        f"{NEW_INSTRUCTION_MAX_LINES} 行 / {NEW_INSTRUCTION_MAX_BYTES:,} B"
                    )
            continue  # no HEAD blob to shrink against
        old = head.stdout
        ob, ol = _sizes(old)
        nb, nl = _sizes(new)
        if nb > ob or nl > ol:
            findings.append(
                f"{rel}: 指令文件只许缩不许涨（{ol} 行 / {ob:,} B → {nl} 行 / {nb:,} B）。"
                f"要加内容先在这里删掉等量篇幅，或把它写成按需检索的 spec 而不是指令。"
            )
    return findings


# Tauri Cargo Workspace 架构红线（防止重演 electron/main.ts 1.4 万行膨胀与依赖分裂）。
TAURI_SHELL_MAX_LINES = 400


def _tauri_arch_findings(root: Path) -> list[str]:
    """Validate structural invariants of the root Rust workspace (`crates/`)."""
    crates_dir = root / "crates"
    if not crates_dir.is_dir():
        return []

    findings: list[str] = []
    for crate_dir in sorted(p for p in crates_dir.iterdir() if p.is_dir()):
        name = crate_dir.name
        if name.startswith("plobi-"):
            findings.append(
                f"crates/{name}: 内部私有 crate 目录禁止带 `plobi-` 前缀，请使用职责短名。"
            )

        cargo_toml = crate_dir / "Cargo.toml"
        if not cargo_toml.is_file():
            continue
        text = cargo_toml.read_text(encoding="utf-8")
        in_deps = False
        for lineno, raw in enumerate(text.splitlines(), 1):
            line = raw.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("[") and line.endswith("]"):
                section = line[1:-1].strip()
                in_deps = section in {"dependencies", "build-dependencies", "dev-dependencies"}
                continue
            if not in_deps:
                continue
            if "=" not in line:
                continue
            dep_key, dep_val = [part.strip() for part in line.split("=", 1)]
            if name != "shell" and dep_key.startswith("tauri"):
                findings.append(
                    f"crates/{name}/Cargo.toml:{lineno}: 非 shell crate 禁止依赖 `{dep_key}`。"
                )
            if ".workspace" not in dep_key and "workspace = true" not in dep_val:
                findings.append(
                    f"crates/{name}/Cargo.toml:{lineno}: 依赖 `{dep_key}` 必须引用根 Cargo.toml 的 workspace 声明。"
                )

    shell_lib = crates_dir / "shell" / "src" / "lib.rs"
    if shell_lib.is_file():
        line_count = len(shell_lib.read_text(encoding="utf-8").splitlines())
        if line_count > TAURI_SHELL_MAX_LINES:
            findings.append(
                f"crates/shell/src/lib.rs: {line_count} 行超过薄壳上限 {TAURI_SHELL_MAX_LINES} 行，请把业务逻辑拆进对应 crate。"
            )

    sidecar_lib = crates_dir / "sidecar" / "src" / "lib.rs"
    if sidecar_lib.is_file():
        for lineno, raw in enumerate(sidecar_lib.read_text(encoding="utf-8").splitlines(), 1):
            code = raw.split("//", 1)[0]
            if '"--profile"' in code:
                findings.append(
                    f"crates/sidecar/src/lib.rs:{lineno}: 单后端契约禁止向 serve 传入 `--profile`。"
                )

    return findings


_BASETEMP_PREFIX = "plobi-arch-gate"


def _drop_tree(path: Path) -> None:
    """best-effort 拆掉 scratch 树：联接只拆链接本身，绝不追进目标，拆不动就留着。

    pytest 给每个用例挂的 `xxxcurrent` 是目录联接，`shutil.rmtree` 撞上它只会报
    WinError 145 —— 删不掉，就留一颗全是死链的桩，下一次 gate 再撞一次。⇒ 先把顶层
    联接当文件拆掉，剩下的才交给 rmtree。这道门不该被自己的临时档挡死。
    """
    if not (path.exists() or path.is_symlink()):
        return
    try:
        entries = list(os.scandir(path))
    except OSError:
        entries = []
    for entry in entries:
        try:
            is_link = entry.is_symlink() or bool(
                entry.stat(follow_symlinks=False).st_file_attributes & stat.FILE_ATTRIBUTE_REPARSE_POINT
            )
        except OSError:
            continue
        if not is_link:
            continue
        try:
            if entry.is_dir(follow_symlinks=False):
                os.rmdir(entry.path)
            else:
                os.unlink(entry.path)
        except OSError:
            pass
    shutil.rmtree(path, ignore_errors=True)
    if path.exists() or path.is_symlink():
        try:
            os.rmdir(path)
        except OSError:
            pass


def _reset_basetemp() -> Path:
    """给这次 gate 一个独有 basetemp，顺手收掉半小时前的旧档。

    pytest 在 basetemp 下为每个用例造 `xxx0` 目录，再挂一条 `xxxcurrent` 的目录联接指过去。
    这条联接留给下一次 `rm_rf` 的是 WinError 5/145 —— 清不掉，于是下一次 mkdir 撞
    FileExistsError：前八条 setup 直接 error，pytest 还要在 rmtree 上耗到 10 分钟才吐
    一整屏红。固定一个目录还让并发跑门的两方互相污染。⇒ 每次独有，跑完自己收。
    """
    root = Path(tempfile.gettempdir())
    cutoff = time.time() - 30 * 60
    for stale in root.glob(f"{_BASETEMP_PREFIX}-*"):
        try:
            if stale.stat().st_mtime < cutoff:
                _drop_tree(stale)
        except OSError:
            continue
    fresh = root / f"{_BASETEMP_PREFIX}-{os.getpid()}"
    _drop_tree(fresh)
    return fresh


def main() -> int:
    if os.environ.get("SKIP_ARCH_GATES", "").strip() in {"1", "true", "yes"}:
        print("SKIP_ARCH_GATES set — architecture gates skipped (do not use this as an Agent).")
        return 0

    py = _python()

    budget = _instruction_budget_findings(ROOT)
    if budget:
        print("Instruction budget gate FAILED — 指令文件体积棘轮：")
        for line in budget:
            print("  -", line)
        return 1

    tauri_findings = _tauri_arch_findings(ROOT)
    if tauri_findings:
        print("Tauri workspace gate FAILED — Rust 架构红线：")
        for line in tauri_findings:
            print("  -", line)
        return 1

    basetemp = _reset_basetemp()
    be = _run(
        [
            py,
            "-m",
            "pytest",
            "tests/plobi/test_console_arch_guard.py",
            # 概念退役那两道牙（WP-PROFILE-CANCEL 第六轮＋11-06 收尾）：命令行那句说明书
            # 不许再教「profile」，人读面与两个建家入口必须关着。原来它们只在常规套件里
            # 跑（跑套件就咬），但 pre-commit 是**最后一道**——今天这一笔不该是绕过牙的那
            # 一步（2026-11-06 用户令接手这刀时补上；那格原属 WP-REPO-MAP，见登记册那一行）。
            "tests/plobi_cli/test_cli_help_says_agent_not_profile.py",
            "tests/plobi/test_identity_surfaces_readable.py",
            "-q",
            # basetemp **搬出仓根**（11-14）：仓根里那一档（11-13 起是 `.pytest-arch-gate`）
            # 在这台机器上被 pytest 用 `mkdir(mode=0o700)` 造出来之后，**连创建者自己都读不到**
            # （WinError 5；`icacls` 与 `takeown` 都回 Access is denied）⇒ pytest 在 setup 阶段
            # 就 22 条 ERROR ⇒ 这道门必红 ⇒ pre-commit 挡住**全仓所有** Code 提交（不止这一刀）。
            # 同一档在**系统临时区**里造得出来（仓内测试跑的 scratch 就在那儿）⇒ 落到
            # `tempfile.gettempdir()`（裁定 48.1：不许写死盘符；TMPDIR/TEMP/TMP 谁在算就用谁）。
            # 仓根那一档的残留（`.pytest-*/` 在 `.gitignore` 第 175 行）**没有管理员权限清不掉**，
            # 它不进仓、不碍事 —— 别再拿 `rm --` 去清它（11-13 那次正是那样把 ACL 改坏的）。
            f"--basetemp={basetemp}",
        ],
        ROOT,
    )
    _drop_tree(basetemp)
    if be != 0:
        print("\nArchitecture gate FAILED (backend). Restore plobi/console to __init__.py + router.py only.")
        return be

    # 依赖装在哪取决于**安装器怎么提升**（npm workspace 提升布局通常落在仓库根的
    # node_modules/，但 apps/desktop 自己那份也可能带着 vitest）。旧判据只查仓根，
    # 安装布局一变就永远不成立 —— 前端闸门被静默跳过，末尾却照样打印
    # "frontend + backend passed"。缺依赖是 RED 不是黄灯：没跑过的闸门
    # 不能声称自己跑过了（R-053）。⇒ 两处都认。
    vitest_locations = (
        ROOT / "node_modules" / "vitest",
        ROOT / "apps" / "desktop" / "node_modules" / "vitest",
    )
    if not any(location.is_dir() for location in vitest_locations):
        print(
            "ERROR: 前端架构闸门无法执行 —— node_modules/vitest 缺失"
            "（仓库根与 apps/desktop 两处都没有）。在仓库根跑 `npm ci` 装依赖。",
            file=sys.stderr,
        )
        return 1

    # 编译产物 .js 躲在源码旁边时，vitest 读的是上一版 —— 症状是"刚导出的函数不存在"
    # 或整页白屏，而 `git status` 干净（.gitignore 整类忽略它们）。10-13 一天两次，
    # 所以这道闸门先看容器再看测试：影子在，就直接红，并把清理命令写给人。
    shadow = _run(
        [py, "scripts/check-windows-footguns.py", "--assert-no-js-shadows"],
        ROOT,
    )
    if shadow != 0:
        print(
            "\nArchitecture gate FAILED (js shadow): clean the build products first — "
            "`cd apps/desktop && npx tsc -b . --clean` — then re-run. "
            "Do not 'fix' the code or the test that the stale .js is contradicting."
        )
        return shadow

    fe = _run(
        [_npm(), "run", "test:arch"],
        DESKTOP,
    )
    if fe != 0:
        print(
            "\nArchitecture gate FAILED (frontend). "
            "Do not resurrect left-rail/right-rail/workbench or add a second ChatSurface."
        )
        return fe

    # web 仪表盘（另一个前端工程，在 `web/`）：它的**类型真源**是 `web/src/i18n/types.ts`，
    # 16 份语言文件必须与它对得上——键名一改就对不上（11-06 出过一次事故：四份语言文件把
    # i18n 的键名也一起改了，西班牙语 `agentes`、土耳其语 `ajanes`…，而类型定义没跟着改
    # ⇒ CI 的 web 构建当场炸）。
    #
    # ⚠️ 跑的是**真那条**：`web/tsconfig.json` 是 solution 文件（`files: []`），所以
    # `tsc -p . --noEmit` **什么都查**（本地那正是它当时的假绿）；真检查在
    # `tsconfig.app.json` 里，那才是应用代码。
    wt = ROOT / "web"
    if not (ROOT / "node_modules" / ".bin" / ("tsc.cmd" if os.name == "nt" else "tsc")).is_file():
        print(
            "ERROR: web 工程的类型检查无法执行 —— 仓库根 node_modules/.bin/tsc 缺失。"
            "在仓库根跑 `npm ci`（workspace 依赖提升到根目录）。",
            file=sys.stderr,
        )
        return 1
    we = _run([_tsc(), "-p", "tsconfig.app.json", "--noEmit"], wt)
    if we != 0:
        print(
            "\nArchitecture gate FAILED (web typecheck). "
            "The locale files must match the `Translations` interface in web/src/i18n/types.ts "
            "— if you renamed a key, rename it in every locale AND in that interface."
        )
        return we

    print("Architecture gates passed (frontend + backend + web).")
    return 0


if __name__ == "__main__":
    sys.exit(main())
