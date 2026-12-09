"""Shared constants for Plobi Agent.

Import-safe module with no dependencies — can be imported from anywhere
without risk of circular imports.
"""

import os
import shutil
import stat
import sys
import sysconfig
from contextvars import ContextVar, Token
from pathlib import Path
from typing import Optional


_profile_fallback_warned: bool = False
_UNSET = object()
_PLOBI_HOME_OVERRIDE: ContextVar[str | object] = ContextVar(
    "_PLOBI_HOME_OVERRIDE", default=_UNSET
)


def set_plobi_home_override(path: str | Path | None) -> Token:
    """Set a context-local Plobi home override and return its reset token.

    This is for in-process, per-task scoping.  It deliberately does not mutate
    ``os.environ`` because that is shared by every thread in the process.
    """
    value: str | object = _UNSET if path is None else str(path)
    return _PLOBI_HOME_OVERRIDE.set(value)


def reset_plobi_home_override(token: Token) -> None:
    """Restore the previous context-local Plobi home override."""
    _PLOBI_HOME_OVERRIDE.reset(token)


def get_plobi_home_override() -> str | None:
    """Return the active context-local Plobi home override, if any."""
    override = _PLOBI_HOME_OVERRIDE.get()
    if override is _UNSET or not override:
        return None
    return str(override)


def _get_platform_default_plobi_home() -> Path:
    """Return the platform-native default Plobi home path."""
    if sys.platform == "win32":
        local_appdata = os.environ.get("LOCALAPPDATA", "").strip()
        base = Path(local_appdata) if local_appdata else Path.home() / "AppData" / "Local"
        return base / "plobi"
    return Path.home() / ".plobi"


def _pinned_home_from_registry() -> Optional[str]:
    """Windows: the ``PLOBI_HOME`` that ``install.ps1`` pins into the user env.

    ``setx`` 只对**之后登录**的进程生效。在它之前就起来的长驻进程（桌面、
    CodeBuddy、计划任务、旧 shell）env 里根本没有这一项，于是每一次解析都退回
    ``%LOCALAPPDATA%\\plobi``（C 盘）——profile 家自然"不存在"。

    桌面侧早就读了注册表兜底（``electron/main.ts::resolvePlobiHome()`` 的第 3
    条），**Python 侧一直没有**：同一个家在两种进程里解析到两个地方。
    2026-10-22 现核的后果：`say` 叫醒任何 Agent 都得到一句
    「还没在这台机器上落地，问不到它」（`resolve_profile_env` 在 C 盘找不到
    ``profiles/<name>``），而消息其实已经落库——留言躺在会话里没人看。

    非 Windows / 读不到 ⇒ ``None``（行为与改动前逐位相同）。
    """
    if sys.platform != "win32":
        return None
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as key:
            value, _ = winreg.QueryValueEx(key, "PLOBI_HOME")
    except (OSError, FileNotFoundError):
        return None
    text = str(value or "").strip()

    return text or None


def _install_recorded_data_dir() -> Optional[str]:
    """Windows: the data directory the **installer** recorded for this machine.

    ``install.ps1`` / ``installer.nsh`` 只往 ``HKCU\\Software\\Plobi`` 的
    ``DataDir`` 一格写"用户装的时候选的那个数据目录"，装机版桌面
    （``electron/main.ts::readInstallerRecordedDataDir()``）也读这一格。
    2026-11-08 起安装器**不再**往 ``HKCU\\Environment`` 写
    ``PLOBI_HOME`` / ``MIND_ROOT`` / ``HUMAN_ROOT``——那三个是两份身份共用
    的门牌，谁后装谁把对方带偏。于是命令行 ``plobi``（Path 里指向装机版
    ``bin``）在没有 ``PLOBI_HOME`` env 的干净 shell 里，得靠这一格找到家。

    读的是"安装记录"，不是"上一个进程钉的 env"：两者冲突时以记录为准
    （见 :func:`get_plobi_home` 的阶梯）。非 Windows / 读不到 ⇒ ``None``。
    """
    if sys.platform != "win32":
        return None
    try:
        import winreg

        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, r"Software\Plobi") as key:
            value, _ = winreg.QueryValueEx(key, "DataDir")
    except (OSError, FileNotFoundError):
        return None
    text = str(value or "").strip()
    if not text:
        return None
    # 安装器可能存的是 `%LOCALAPPDATA%\Plobi` 这种带引用的形态。
    return os.path.expandvars(text) or None


def _dev_home_from_env() -> Optional[str]:
    """Windows 开发机：``PLOBI_DEV_HOME`` 是**开发态专用**家门牌。

    2026-11-08 起两份身份分家：装机版只认 ``HKCU\\Software\\Plobi\\DataDir``，
    开发态认 ``PLOBI_DEV_HOME``。旧做法是让开发态借用 ``PLOBI_HOME``（同一个
    名字装机版也在用），谁后写谁把对方带偏——见 :func:`_install_recorded_data_dir`
    的注释。开发态改用独立变量名后，这条污染链就断了。

    这个档位**必须排在** :func:`get_plobi_home` 的 ``PLOBI_HOME`` 之后：装机版
    桌面起后端时会显式把解析好的 ``PLOBI_HOME`` 钉进子进程 env
    （``electron/main.ts`` 的 ``dedupeEnvKeys(...) + PLOBI_HOME``），因此装机版
    后端在第 2 档就命中、根本走不到这里。能走到这一档的只有"没人钉"的场景：
    命令行 ``plobi``、更新器、计划任务。

    污染自愈：值与 ``DataDir``（安装器记录）同址时判为装机版门牌串到了开发态
    变量，直接忽略——与 ``electron/data-root.ts`` 2.1 的判定逐位一致。
    """
    raw = os.environ.get("PLOBI_DEV_HOME", "").strip()
    if not raw:
        return None
    text = os.path.expandvars(raw)
    if not text:
        return None
    recorded = _install_recorded_data_dir()
    if recorded:
        try:
            same = os.path.normcase(os.path.abspath(text)) == os.path.normcase(
                os.path.abspath(recorded)
            )
        except (OSError, ValueError):
            same = False
        if same:
            return None
    return text


def get_plobi_home() -> Path:
    """Return the Plobi home directory (default: platform-native path).

    Reads PLOBI_HOME env var, falls back to the platform-native default.
    This is the single source of truth — all other copies should import this.

    When ``PLOBI_HOME`` is unset but an ``active_profile`` file indicates
    a non-default profile is active, logs a loud one-shot warning to
    ``errors.log`` so cross-profile data corruption is diagnosable instead
    of silent.  Behavior is unchanged otherwise — we still return
    the platform-native default — because raising here would brick 30+ module-level
    callers that import this at load time.  Subprocess spawners are
    expected to propagate ``PLOBI_HOME`` explicitly (see the systemd
    template in ``plobi_cli/gateway.py`` and the kanban dispatcher in
    ``plobi_cli/kanban_db.py``).  See https://github.com/NousResearch/hermes-agent/issues/18594.
    """
    override = get_plobi_home_override()
    if override:
        return Path(override)

    val = os.environ.get("PLOBI_HOME", "").strip()
    if val:
        return Path(val)

    # 开发态专用门牌（2026-11-08）。顺序是硬约束，不能提到 PLOBI_HOME 前面：
    # 装机版桌面起后端时会把解析好的 PLOBI_HOME 钉进子进程 env，装机版永远在
    # 上一档返回；能走到这里的只有"没人钉"的场景（手敲 plobi 的命令行、更新器、
    # 计划任务），这里认 PLOBI_DEV_HOME 才不会落进装机版 DataDir。
    dev = _dev_home_from_env()
    if dev:
        return Path(dev)

    # 安装器记下的那一格（`HKCU\Software\Plobi\DataDir`）：干净的 shell 里
    # 没有 env 时，这是"用户装在哪"的唯一事实来源。
    recorded = _install_recorded_data_dir()
    if recorded:
        return Path(recorded)

    # `setx` 之前起的长驻进程 env 里没有它 ⇒ 读注册表那份钉的（见
    # :func:`_pinned_home_from_registry`）。桌面 spawn 子进程时也是这么兜的。
    # 2026-11-08 起安装器不再写这一格，此档只为兼容老机器上的残留值。
    pinned = _pinned_home_from_registry()
    if pinned:
        return Path(pinned)

    # Guard: if a non-default profile is sticky-active, warn once that
    # the fallback to the default profile is almost certainly wrong.
    global _profile_fallback_warned
    if not _profile_fallback_warned:
        try:
            fallback_home = Path(_pinned_home_from_registry() or _get_platform_default_plobi_home())
            active_path = fallback_home / "active_profile"
            active = active_path.read_text().strip() if active_path.exists() else ""
        except (UnicodeDecodeError, OSError):
            active = ""
        if active and active != "default":
            _profile_fallback_warned = True
            # Write directly to stderr.  We intentionally do NOT route this
            # through ``logging`` because (a) this function is called at
            # module-import time from 30+ sites, often before logging is
            # configured, and (b) root-logger propagation would double-emit
            # on consoles where a StreamHandler is already attached.
            msg = (
                f"[PLOBI_HOME fallback] PLOBI_HOME is unset but active "
                f"profile is {active!r}. Falling back to {fallback_home}, which "
                f"is the DEFAULT profile — not {active!r}. Any data this "
                f"process writes will land in the wrong profile. The "
                f"subprocess spawner should pass PLOBI_HOME explicitly "
                f"(see issue #18594)."
            )
            try:
                sys.stderr.write(msg + "\n")
                sys.stderr.flush()
            except Exception:
                pass

    return Path(_pinned_home_from_registry() or _get_platform_default_plobi_home())


def get_plobi_state_home() -> Path:
    """Return the session-ledger home — where ``state.db`` lives.

    WP-AGENT-SESSION-ATTRIBUTION 缺口 A：把「身份的家的两面」拆开——
    配置/技能/记忆继续跟 ``PLOBI_HOME``（裁定 179，按家分持是设计不是债），
    会话总账单独跟 ``PLOBI_STATE_HOME``。CLI 子进程因此可以「配置用分身家、
    流水账写顶层库」：agent_ask 的子进程拿着分身的 PLOBI_HOME 进来，
    会话却落在与指挥/桌面同一个单库里、按行级 ``agent_id`` 归属。

    未设时回落 ``get_plobi_home()``——所有不感知这个变量的调用方（以及
    没被派活的普通进程）行为逐位不变。
    """
    val = os.environ.get("PLOBI_STATE_HOME", "").strip()
    return Path(val) if val else get_plobi_home()


def get_default_plobi_root() -> Path:
    """Return the root Plobi directory for profile-level operations.

    In standard deployments this is the platform-native Plobi home
    (``~/.plobi`` on POSIX, ``%LOCALAPPDATA%\\plobi`` on native Windows).

    In Docker or custom deployments where ``PLOBI_HOME`` points outside
    ``~/.plobi`` (e.g. ``/opt/data``), returns ``PLOBI_HOME`` directly
    — that IS the root.

    In profile mode where ``PLOBI_HOME`` is ``<root>/profiles/<name>``,
    returns ``<root>`` so that ``profile list`` can see all profiles.
    Works both for standard (``~/.plobi/profiles/coder``) and Docker
    (``/opt/data/profiles/coder``) layouts.

    Import-safe — no dependencies beyond stdlib.
    """
    native_home = _get_platform_default_plobi_home()
    env_home = os.environ.get("PLOBI_HOME", "").strip()
    if not env_home:
        # 开发态门牌（2026-11-08）：与 :func:`get_plobi_home` 同一阶梯。PLOBI_HOME
        # 只有"被人钉住"时才有值，装机版后端因此永远走不到这一行。
        env_home = _dev_home_from_env() or ""
    if not env_home:
        # 安装器记下的那一格（`HKCU\Software\Plobi\DataDir`）优先于"上一任门牌"：
        # 2026-11-08 起安装器不再写 `HKCU\Environment\PLOBI_HOME`，装机版的真实
        # 数据根只在这一格。与 :func:`get_plobi_home` 同一阶梯，两个入口不许分家。
        env_home = _install_recorded_data_dir() or ""
    if not env_home:
        # env 没继承到（`setx` 之前起的长驻进程）⇒ 读注册表那份钉的。
        # 少了这一步，`profiles/<name>` 会被解析到 C 盘的 native home 下，
        # 「家还没落地」这种**假否定**会把 say/ask 全拦下（2026-10-22 现核：
        # 消息落库了、woke=false、wakeNote 说 agenda 没落地——而家明明在）。
        env_home = _pinned_home_from_registry() or ""
    if not env_home:
        return native_home
    env_path = Path(env_home)
    try:
        env_path.resolve().relative_to(native_home.resolve())
        # PLOBI_HOME is under ~/.plobi (normal or profile mode)
        return native_home
    except ValueError:
        pass

    # Docker / custom deployment.
    # Check if this is a profile path: <root>/profiles/<name>
    # If the immediate parent dir is named "profiles", the root is
    # the grandparent — this covers Docker profiles correctly.
    if env_path.parent.name == "profiles":
        return env_path.parent.parent

    # Not a profile path — PLOBI_HOME itself is the root
    return env_path


def get_shared_plobi_root() -> Path:
    """Return the root that owns the SHARED artifacts — one copy for every profile.

    裁定 42（砍 Profile 当分身单位：首席降为一条项目记录，重东西只留一份）与
    WP-PROFILE-SHARED-LAYER（R-096）：注册表 / 日程库这类共享件在 profile 活跃时
    （spawner 把 ``PLOBI_HOME`` 指到 ``<root>/profiles/<name>``）也必须解析到
    ``<root>`` 那一份，否则每个分身各带一份、互相漂移（R-095「改名改不干净」与
    「课程分身读到自己那个空 agenda.db」的根因）。

    与 :func:`get_default_plobi_root` 的分工：那个直读 ``os.environ``，服务
    ``profile list`` 这类 CLI；这个走 :func:`get_plobi_home` 的同一套覆盖链
    （contextvar override → PLOBI_HOME → 平台默认），进程内按任务切家的调用方
    行为不变。活跃家自己不是 profile 时，它自己就是 root；手里已经有一个**具体目录**
    要问同一件事时用 :func:`shared_root_for`。
    """
    return shared_root_for(get_plobi_home())


def _reject_mock_home(home: object, where: str) -> None:
    """把「Mock 被当成家目录」当场打回去（裁定 80 的测试卫生条款）。

    病理：``unittest.mock.MagicMock`` 实现了 ``__fspath__``，所以
    ``Path(MagicMock())`` 不报错，静默变成相对路径 ``MagicMock/mock/<id>``。
    测试里 ``patch("plobi_constants.get_plobi_home", return_value=MagicMock())``
    又接着写盘，就会在 pytest 的 CWD（仓根）下造出 ``MagicMock/mock/<id>/config.yaml``
    这种垃圾目录——2026-11-21 17:22 仓根那份 ``MagicMock/`` 就是这么来的。

    这里只拦 Mock（含 ``MagicMock`` / ``AsyncMock`` / ``NonCallableMock`` 子类，
    它们同属 ``unittest.mock`` 模块），正常的 ``str`` / ``Path`` / ``os.PathLike``
    一律放行，不改变生产调用方的行为。

    Args:
        home: 待检查的家目录值。
        where: 调用点函数名，用于报错定位。

    Raises:
        TypeError: 传入的是 Mock 对象时。
    """
    module = getattr(type(home), "__module__", "") or ""
    is_mock = module == "unittest.mock" or module.startswith("unittest.mock.")
    if not is_mock:
        # 自定义 Mock 子类会把 __module__ 改成自己的模块，补一道鸭子类型判据：
        # 同时带 mock_calls 与 __fspath__、又不是 os.PathLike 的正经实现。
        is_mock = hasattr(home, "mock_calls") and hasattr(home, "__fspath__")
    if is_mock:
        raise TypeError(
            f"{where}() 收到 Mock 当家目录（{type(home).__name__}）；"
            "Mock 实现了 __fspath__，会被静默当成相对路径 "
            "'MagicMock/mock/<id>' 并在 CWD 下写盘。测试请改用 tmp_path。"
        )


def shared_root_for(home: Path | str) -> Path:
    """``home`` 那个家所属的**共享根**：``<root>/profiles/<name>`` → ``<root>``，其余 = 自己。"""
    _reject_mock_home(home, "shared_root_for")
    h = Path(home)
    if h.parent.name == "profiles":
        return h.parent.parent
    return h


def config_path_for_home(home: Path | str) -> Path:
    """``home`` 那个家**该读的那一份** ``config.yaml``。

    裁 166 / ADR-0013 的读链：分身家不再读自家那份复印件，只读共享根那一份；共享根
    那一份还没落地（新装机）时才回落到这个家自己那里，让 ``load_config`` 拿到
    ``DEFAULT_CONFIG``。活跃家走 :func:`get_config_path`（就是这一格配上活跃家），
    手里已经有一个具体目录的调用方（``gateway`` 那一带的测试夹具、桌面按 profile
    解析路径的几处）走这一格——同一条规则只写一处，不给人留第二个答案。
    """
    _reject_mock_home(home, "config_path_for_home")
    h = Path(home)
    path = h / "config.yaml"
    root = shared_root_for(h)
    if root == h:
        return path
    shared = root / "config.yaml"
    return shared if shared.exists() else path


def _get_packaged_data_dir(name: str) -> Path | None:
    """Return an installed data-files directory if one exists.

    Used to discover bundled skills/optional-skills when Plobi is installed
    from a wheel that emitted them via setuptools data_files.
    """
    candidates = []
    for scheme in ("data", "purelib", "platlib"):
        raw = sysconfig.get_path(scheme)
        if raw:
            candidates.append(Path(raw) / name)
    for candidate in candidates:
        if candidate.exists():
            return candidate
    return None


def get_optional_skills_dir(default: Path | None = None) -> Path:
    """Return the optional-skills directory, honoring package-manager wrappers.

    Packaged installs may ship ``optional-skills`` outside the Python package
    tree and expose it via ``PLOBI_OPTIONAL_SKILLS``.
    """
    override = os.getenv("PLOBI_OPTIONAL_SKILLS", "").strip()
    if override:
        return Path(override)
    packaged = _get_packaged_data_dir("optional-skills")
    if packaged is not None:
        return packaged
    if default is not None:
        return default
    return get_plobi_home() / "optional-skills"


def get_optional_mcps_dir(default: Path | None = None) -> Path:
    """Return the optional-mcps directory, honoring package-manager wrappers.

    Mirrors :func:`get_optional_skills_dir` for the MCP catalog (Nous-approved
    Model Context Protocol servers shipped with the repo but disabled by
    default). Packaged installs may ship ``optional-mcps`` outside the Python
    package tree and expose it via ``PLOBI_OPTIONAL_MCPS``.
    """
    override = os.getenv("PLOBI_OPTIONAL_MCPS", "").strip()
    if override:
        return Path(override)
    packaged = _get_packaged_data_dir("optional-mcps")
    if packaged is not None:
        return packaged
    if default is not None:
        return default
    return get_plobi_home() / "optional-mcps"


def get_bundled_skills_dir(default: Path | None = None) -> Path:
    """Return the bundled skills directory for source and packaged installs.

    Resolution order:
        1. ``PLOBI_BUNDLED_SKILLS`` env var (Nix wrapper / explicit override)
        2. Wheel-installed ``<sysconfig data>/skills`` (pip install path)
        3. Caller-supplied ``default`` (typically the source-checkout path)
        4. ``<PLOBI_HOME>/skills`` last-resort
    """
    override = os.getenv("PLOBI_BUNDLED_SKILLS", "").strip()
    if override:
        return Path(override)
    packaged = _get_packaged_data_dir("skills")
    if packaged is not None:
        return packaged
    if default is not None:
        return default
    return get_plobi_home() / "skills"


def get_plobi_dir(new_subpath: str, old_name: str) -> Path:
    """Resolve a Plobi subdirectory with backward compatibility.

    New installs get the consolidated layout (e.g. ``cache/images``).
    Existing installs that already have the old path (e.g. ``image_cache``)
    keep using it — no migration required.

    A bare empty ``<old_name>/`` directory does **not** count as "the
    legacy install is in use" — install scaffolds, manual ``mkdir`` work,
    and cleared-then-abandoned locations all create empty stubs that
    would otherwise silently shadow real data populated at
    ``<new_subpath>/``. See #27602 for the pairing-store regression where
    a dormant empty ``pairing/`` orphaned approved-user data in
    ``platforms/pairing/``.

    Args:
        new_subpath: Preferred path relative to PLOBI_HOME (e.g. ``"cache/images"``).
        old_name: Legacy path relative to PLOBI_HOME (e.g. ``"image_cache"``).

    Returns:
        Absolute ``Path`` — legacy location if it exists with content,
        otherwise the new location.
    """
    home = get_plobi_home()
    old_path = home / old_name
    if _legacy_path_has_content(old_path):
        return old_path
    return home / new_subpath


def iter_plobi_node_dirs(home: Path | None = None) -> list[Path]:
    """Return Plobi-managed Node.js directories in preferred lookup order.

    Windows installs from ``scripts/install.ps1`` unpack portable Node directly
    into ``%LOCALAPPDATA%\\plobi\\node``. POSIX installs use
    ``$PLOBI_HOME/node/bin``. Include both shapes on every platform so mixed
    or migrated installs still work.
    """
    root = home or get_plobi_home()
    dirs = [root / "node"]
    bin_dir = root / "node" / "bin"
    # NOTE: keep this ordering in sync with plobiManagedNodePathEntries() in
    # apps/desktop/electron/main.cjs — the Electron main process is Node and
    # cannot import this module, so the platform-ordering rule is mirrored there.
    if sys.platform == "win32":
        return dirs + [bin_dir]
    return [bin_dir] + dirs


def _candidate_node_command_names(command: str) -> list[str]:
    base = Path(command).name
    if sys.platform != "win32" or "." in base:
        return [base]
    if base.lower() == "npm":
        # Prefer npm.cmd. PowerShell may block npm.ps1 by execution policy, and
        # CreateProcess cannot launch a bare .ps1 the way it can launch .cmd.
        return ["npm.cmd", "npm.exe", "npm"]
    if base.lower() == "npx":
        return ["npx.cmd", "npx.exe", "npx"]
    if base.lower() == "node":
        return ["node.exe", "node"]
    return [f"{base}.cmd", f"{base}.exe", base]


_PLOBI_NODE_TARGET_MAJOR = int(os.environ.get("PLOBI_NODE_TARGET_MAJOR", "22"))
_managed_node_heal_attempted = False
_NODE_BOOTSTRAP_SCRIPT = Path(__file__).resolve().parent / "scripts" / "lib" / "node-bootstrap.sh"


def node_tool_runnable(path: str | None) -> bool:
    """Return True only when *path* is a Node/npm/npx binary that actually runs.

    Plobi-managed Node trees live under ``$PLOBI_HOME/node`` (or a profile's
    ``PLOBI_HOME``). A partial upgrade or interrupted install can leave
    ``bin/npm`` behind while ``lib/cli.js`` is missing — the wrapper exists but
    immediately throws ``MODULE_NOT_FOUND``. ``find_plobi_node_executable``
    used to trust file presence alone, so ``plobi update`` would pick that
    broken npm and fail the Node refresh / web UI build.

    Probe with ``--version`` (same pattern as :func:`agent_browser_runnable`) so
    broken managed wrappers are detected before use.
    """
    if not path:
        return False
    candidate = Path(path)
    if sys.platform == "win32":
        if not candidate.is_file():
            return False
    elif not os.path.exists(path) or not os.access(path, os.X_OK):
        return False

    import subprocess

    try:
        from plobi_cli._subprocess_compat import windows_hide_flags

        result = subprocess.run(
            [path, "--version"],
            capture_output=True,
            timeout=10,
            env=with_plobi_node_path(),
            creationflags=windows_hide_flags(),
        )
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return False
    return result.returncode == 0


def plobi_managed_node_tree_present(home: Path | None = None) -> bool:
    """Return True when any Plobi-managed node/npm/npx shim exists on disk."""
    names = set()
    for command in ("node", "npm", "npx"):
        names.update(_candidate_node_command_names(command))
    for directory in iter_plobi_node_dirs(home):
        for name in names:
            candidate = directory / name
            if candidate.is_file() and (
                sys.platform == "win32" or os.access(candidate, os.X_OK)
            ):
                return True
    return False


def _heal_managed_node_windows() -> bool:
    """Redownload the portable Node zip into ``%PLOBI_HOME%\\node`` on Windows."""
    import re
    import tempfile
    import urllib.request
    import zipfile

    arch = (os.environ.get("PROCESSOR_ARCHITEW6432") or os.environ.get("PROCESSOR_ARCHITECTURE", "")).lower()
    if arch in ("amd64", "x86_64"):
        node_arch = "x64"
    elif arch == "arm64":
        node_arch = "arm64"
    elif arch in ("x86",):
        node_arch = "x86"
    else:
        return False

    home = get_plobi_home()
    index_url = f"https://nodejs.org/dist/latest-v{_PLOBI_NODE_TARGET_MAJOR}.x/"
    try:
        with urllib.request.urlopen(index_url, timeout=60) as response:
            index_html = response.read().decode("utf-8", errors="replace")
    except OSError:
        return False

    match = re.search(
        rf"node-v{_PLOBI_NODE_TARGET_MAJOR}\.\d+\.\d+-win-{node_arch}\.zip",
        index_html,
    )
    if not match:
        return False

    zip_name = match.group(0)
    download_url = f"{index_url}{zip_name}"
    try:
        with urllib.request.urlopen(download_url, timeout=300) as response:
            zip_bytes = response.read()
    except OSError:
        return False

    try:
        with tempfile.TemporaryDirectory() as tmp_dir:
            tmp_path = Path(tmp_dir)
            zip_path = tmp_path / zip_name
            zip_path.write_bytes(zip_bytes)
            extract_dir = tmp_path / "extract"
            extract_dir.mkdir()
            with zipfile.ZipFile(zip_path) as archive:
                archive.extractall(extract_dir)
            extracted = next(extract_dir.glob("node-v*"), None)
            if extracted is None or not extracted.is_dir():
                return False
            target = home / "node"
            if target.exists():
                shutil.rmtree(target)
            shutil.move(str(extracted), str(target))
    except OSError:
        return False

    return node_tool_runnable(str(target / "node.exe"))


def heal_plobi_managed_node() -> bool:
    """Redownload Plobi-managed Node when the tree exists but is broken.

    Runs at most once per process. POSIX installs shell out to
    ``heal_managed_node`` in ``scripts/lib/node-bootstrap.sh``; Windows
    downloads the portable zip directly (same source as ``install.ps1``).
    """
    global _managed_node_heal_attempted
    if _managed_node_heal_attempted:
        return False
    if not plobi_managed_node_tree_present():
        return False
    _managed_node_heal_attempted = True

    if sys.platform == "win32":
        return _heal_managed_node_windows()

    if not _NODE_BOOTSTRAP_SCRIPT.is_file():
        return False

    import subprocess

    try:
        result = subprocess.run(
            [
                "bash",
                "-c",
                f'source "{_NODE_BOOTSTRAP_SCRIPT}" && heal_managed_node',
            ],
            env={**os.environ, "PLOBI_HOME": str(get_plobi_home())},
            capture_output=True,
            timeout=300,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return False
    return result.returncode == 0


def find_plobi_node_executable(command: str) -> str | None:
    """Return a Plobi-managed Node/npm executable path, healing broken trees."""
    names = _candidate_node_command_names(command)
    broken_present = False
    for directory in iter_plobi_node_dirs():
        for name in names:
            candidate = directory / name
            if candidate.is_file() and (
                sys.platform == "win32" or os.access(candidate, os.X_OK)
            ):
                resolved = str(candidate)
                if node_tool_runnable(resolved):
                    return resolved
                broken_present = True
    if broken_present and heal_plobi_managed_node():
        for directory in iter_plobi_node_dirs():
            for name in names:
                candidate = directory / name
                if candidate.is_file() and (
                    sys.platform == "win32" or os.access(candidate, os.X_OK)
                ):
                    resolved = str(candidate)
                    if node_tool_runnable(resolved):
                        return resolved
    return None


def find_node_executable_on_path(command: str) -> str | None:
    """Return a Node/npm executable from PATH with Windows shim ordering.

    ``shutil.which("npm")`` can resolve an extensionless npm shim before the
    ``.cmd`` shim on Windows. Python's CreateProcess cannot execute that shim
    directly, so prefer the launchable variants explicitly for Plobi-owned
    subprocesses.
    """
    if sys.platform != "win32":
        return shutil.which(command)

    command_str = str(command)
    has_path_separator = any(
        sep and sep in command_str for sep in (os.sep, os.altsep, "/", "\\")
    )
    if has_path_separator:
        return command_str if Path(command_str).is_file() else None

    for name in _candidate_node_command_names(command_str):
        for directory in os.environ.get("PATH", "").split(os.pathsep):
            if not directory:
                continue
            candidate = Path(directory) / name
            if candidate.is_file():
                return str(candidate)
    return None


def find_node_executable(command: str) -> str | None:
    """Resolve a Node.js command, preferring healthy Plobi-managed installs.

    This is for Plobi-owned subprocesses that should not be broken by a bad,
    missing, or elevation-triggering system Node/npm on PATH. When a managed
    tree exists but cannot be healed, returns ``None`` instead of falling back
    to system npm on PATH.
    """
    managed = find_plobi_node_executable(command)
    if managed:
        return managed
    if plobi_managed_node_tree_present():
        return None
    return find_node_executable_on_path(command)


def with_plobi_node_path(env: dict[str, str] | None = None) -> dict[str, str]:
    """Return *env* with Plobi-managed Node directories prepended to PATH."""
    merged = dict(os.environ if env is None else env)
    existing = merged.get("PATH", "")
    parts = [p for p in existing.split(os.pathsep) if p]
    managed = [str(path) for path in iter_plobi_node_dirs() if path.is_dir()]
    for entry in reversed(managed):
        if entry not in parts:
            parts.insert(0, entry)
    merged["PATH"] = os.pathsep.join(parts)
    return merged


def agent_browser_runnable(path: str | None) -> bool:
    """Return True only when *path* is an agent-browser CLI that actually runs.

    A bare presence check (``shutil.which`` / ``Path.exists``) is not enough:
    agent-browser's npm ``postinstall`` re-points a *global* install symlink
    (e.g. ``/opt/homebrew/bin/agent-browser``) at our local
    ``node_modules/agent-browser/bin/...`` binary, which then disappears on the
    next ``plobi update`` — leaving a **dangling symlink** that ``which`` still
    reports but exec fails on with exit 127 (issue #48521). Callers that trust
    such a path silently break every browser tool.

    This validates the candidate by resolving it to a real, executable file and
    running ``--version`` with a short timeout. Returns True only on a clean
    (exit 0) run, so a dead/wrong-arch/hung binary is rejected and the caller
    can fall through to the next resolution candidate.

    Special cases:
      * ``None`` / empty → False.
      * The ``"npx agent-browser"`` fallback form (contains a space, not a real
        file) → True; npx resolves and validates the package at run time, so
        there is nothing to stat here.
    """
    if not path:
        return False
    # The npx fallback is a two-token command string, not a filesystem path.
    if " " in path and path.split()[0].endswith("npx"):
        return True
    # exists() follows symlinks — a dangling link returns False here, so we
    # never even spawn a subprocess for the broken-link case.
    if not os.path.exists(path) or not os.access(path, os.X_OK):
        return False
    import subprocess

    try:
        from plobi_cli._subprocess_compat import windows_hide_flags

        result = subprocess.run(
            [path, "--version"],
            capture_output=True,
            timeout=10,
            env=with_plobi_node_path(),
            creationflags=windows_hide_flags(),
        )
    except (OSError, subprocess.TimeoutExpired, ValueError):
        return False
    return result.returncode == 0


def _legacy_path_has_content(path: Path) -> bool:
    """Return ``True`` iff ``path`` exists and has content worth honouring.

    A populated *directory* (any entry inside) counts. A non-directory
    file at ``path`` also counts — the consumer presumably wrote it.
    An empty directory does **not** count, so a stale empty
    legacy stub falls through to the new layout. If the path cannot be
    inspected (``PermissionError`` on ``stat``/``iterdir``, or any other
    ``OSError`` short of "not found"), assume occupied so we don't
    accidentally orphan legacy data. Only a genuine
    ``FileNotFoundError`` counts as absent.

    Symlinks are resolved before judging content: a symlink pointing at a
    populated directory (or any existing non-directory target) counts, but
    a **dangling** symlink (broken target) does **not** — it must not be
    allowed to shadow populated new-layout data, matching the old
    ``exists()`` gate's behaviour for broken links.
    """
    try:
        st = path.lstat()
    except FileNotFoundError:
        return False
    except OSError:
        # PermissionError on a parent, or any other inspection failure:
        # treat as occupied rather than silently orphaning legacy data.
        return True
    if stat.S_ISLNK(st.st_mode):
        # Resolve the link's target. A dangling symlink has no content and
        # must not shadow the new layout; a valid one is judged on its target.
        try:
            target_st = path.stat()  # follows the link
        except FileNotFoundError:
            return False  # dangling symlink → fall through to new layout
        except OSError:
            return True  # can't resolve → assume occupied, don't orphan data
        if not stat.S_ISDIR(target_st.st_mode):
            return True
        # target is a directory — fall through to the iterdir() emptiness check
    elif not stat.S_ISDIR(st.st_mode):
        return True
    try:
        next(path.iterdir())
    except StopIteration:
        return False
    except OSError:
        return True
    return True


def display_plobi_home() -> str:
    """Return a user-friendly display string for the current PLOBI_HOME.

    Uses ``~/`` shorthand for readability::

        default:  ``~/.plobi``
        profile:  ``~/.plobi/profiles/coder``
        custom:   ``/opt/plobi-custom``

    Use this in **user-facing** print/log messages instead of hardcoding
    ``~/.plobi``.  For code that needs a real ``Path``, use
    :func:`get_plobi_home` instead.
    """
    home = get_plobi_home()
    try:
        return "~/" + str(home.relative_to(Path.home()))
    except ValueError:
        return str(home)


def secure_parent_dir(path: Path) -> None:
    """Chmod ``0o700`` on the parent directory of *path*, but only if safe.

    Refuses to chmod ``/`` or any top-level directory (resolved parent with
    fewer than 3 parts, i.e. ``/`` or any direct child like ``/usr``) to
    prevent catastrophic host bricking when ``PLOBI_HOME`` or other path
    env vars resolve to an unexpected location.

    See https://github.com/NousResearch/hermes-agent/issues/25821.
    """
    parent = path.parent.resolve()
    # Refuse root and its direct children (/usr, /home, /var, /tmp, …).
    if parent == Path("/") or len(parent.parts) < 3:
        return
    try:
        os.chmod(parent, 0o700)
    except OSError:
        pass


def _norm_home_path(path: str | None) -> str:
    """Return a comparable absolute path string, or ``""`` for empty input."""
    raw = (path or "").strip()
    if not raw:
        return ""
    try:
        return os.path.normcase(os.path.abspath(os.path.expanduser(raw)))
    except Exception:
        return os.path.normcase(raw)


def _profile_home_path(env: dict[str, str] | None = None) -> str | None:
    """Return ``{PLOBI_HOME}/home`` when the profile-home directory exists."""
    plobi_home = get_plobi_home_override() or (env or {}).get("PLOBI_HOME") or os.getenv("PLOBI_HOME")
    if not plobi_home:
        return None
    profile_home = os.path.join(plobi_home, "home")
    if os.path.isdir(profile_home):
        return profile_home
    return None


def _is_profile_home(candidate: str | None, profile_home: str | None) -> bool:
    return bool(candidate and profile_home and _norm_home_path(candidate) == _norm_home_path(profile_home))


def _iter_real_home_candidates(env: dict[str, str] | None = None) -> list[str]:
    """Return likely OS-user home candidates in trust order."""
    env = env or {}
    candidates: list[str] = []
    explicit = str(env.get("PLOBI_REAL_HOME") or os.getenv("PLOBI_REAL_HOME", "")).strip()
    if explicit:
        candidates.append(explicit)
    home = str(env.get("HOME") or os.getenv("HOME", "")).strip()
    if home:
        candidates.append(home)
    try:
        import pwd

        pw_home = pwd.getpwuid(os.getuid()).pw_dir.strip()  # windows-footgun: ok — POSIX-only module inside try/except
        if pw_home:
            candidates.append(pw_home)
    except Exception:
        pass
    userprofile = str(env.get("USERPROFILE") or os.getenv("USERPROFILE", "")).strip()
    if userprofile:
        candidates.append(userprofile)
    drive = str(env.get("HOMEDRIVE") or os.getenv("HOMEDRIVE", "")).strip()
    path = str(env.get("HOMEPATH") or os.getenv("HOMEPATH", "")).strip()
    if drive and path:
        candidates.append(f"{drive}{path}" if path.startswith(("\\", "/")) else os.path.join(drive, path))
    expanded = os.path.expanduser("~")
    if expanded and expanded != "~":
        candidates.append(expanded)
    return candidates


def _is_usable_temp_root(raw: str) -> bool:
    """Return True when *raw* names a directory that is safe to use as a temp root.

    "Safe" rules out the two shapes that put files where they must not be
    (WP-D-ROOT-RESIDUE, 裁定 79):

    * a POSIX literal on Windows — ``/tmp`` is *not* a path there, Python
      resolves it against the **current drive**, so a machine sitting on ``D:\\``
      gets ``D:\\tmp`` on the drive root;
    * a bare filesystem or drive root (``/``, ``D:\\``), which would spray
      everything across the root of a volume.

    Anything else has to exist, be a directory and be writable, so a stale
    ``TMP=`` pointer is skipped instead of handed to a caller that would then
    have to create it somewhere unexpected.
    """
    raw = (raw or "").strip()
    if not raw:
        return False
    if os.name == "nt" and raw.startswith("/") and not raw.startswith("//"):
        # Not UNC — a drive-relative POSIX literal, the bug this helper exists for.
        return False
    try:
        absolute = os.path.abspath(os.path.expandvars(os.path.expanduser(raw)))
    except (OSError, ValueError):
        return False
    if absolute == os.path.dirname(absolute):
        return False  # filesystem root or drive root
    return os.path.isdir(absolute) and os.access(absolute, os.W_OK)


def get_temp_root() -> str:
    """Return the platform's temp directory, resolved the same way everywhere.

    This is the **one** temp root shared by the product runtime (the last-resort
    answer of :func:`get_real_home`) and the test runner
    (``scripts/run_tests.sh`` asks this function instead of guessing), so the
    two cannot drift apart.

    ``"/tmp"`` must never be hardcoded as a fallback: on Windows it resolves
    against the current drive, and a process whose cwd is on ``D:\\`` then
    creates ``D:\\tmp`` on the drive root and writes user data into it.
    Resolution order mirrors what the platform's own temp handling honours —
    ``TMPDIR`` → ``TEMP`` → ``TMP``, then :func:`tempfile.gettempdir`. On Windows
    that last one is **not** safe to take on faith: it walks the same env vars and
    normalises them, so a POSIX literal pointer yields a child of the current
    drive's root. Any answer that resolves to a directory we refused above is
    discarded in favour of the OS's own temp area (then the account home). On
    POSIX the semantics are unchanged — ``/tmp`` stays ``/tmp``.

    Read-only: it never creates a directory.
    """
    refused: set[str] = set()
    for var in ("TMPDIR", "TEMP", "TMP"):
        raw = (os.environ.get(var) or "").strip()
        if _is_usable_temp_root(raw):
            return os.path.abspath(os.path.expandvars(os.path.expanduser(raw)))
        if raw:
            # Remember where the literal we just refused actually lands, so the
            # stdlib walk below can't hand the same directory back already-absolutised.
            try:
                refused.add(os.path.normcase(os.path.abspath(raw)))
            except (OSError, ValueError):
                pass

    # ``import tempfile`` pulls in random/functools/collections; kept local so
    # this module stays as import-light as its docstring promises.
    import tempfile

    # CPython's walk reads the very env vars refused above and normalises them,
    # so on Windows ``TMP=/tmp`` comes back as ``D:\tmp`` — a child of the current
    # drive's root, the exact shape 裁定 79 is about. Trust it only when it is not
    # one of those refused resolutions.
    derived = tempfile.gettempdir()
    # them, so on Windows ``TMP=/tmp`` comes back as ``D:\tmp`` — the current
    # drive's root child, which is the exact shape 裁定 79 is about. Trust it only
    # when it is not one of those refused resolutions.
    if _is_usable_temp_root(derived) and os.path.normcase(os.path.abspath(derived)) not in refused:
        return os.path.abspath(derived)

    for candidate in _last_resort_temp_candidates():
        if _is_usable_temp_root(candidate):
            return os.path.abspath(candidate)
    return derived


def _last_resort_temp_candidates() -> list[str]:
    """Directories to try when every env-derived answer was refused or unusable.

    Ordered deliberately: the OS's own temp area first, then the account home.
    ``SYSTEMROOT`` is read from the environment rather than guessed, so nothing
    here bakes in a drive letter (裁定 48.1).
    """
    candidates: list[str] = []
    systemroot = (os.environ.get("SYSTEMROOT") or os.environ.get("WINDIR") or "").strip()
    if systemroot:
        candidates.append(os.path.join(systemroot, "Temp"))
    expanded = os.path.expanduser("~")
    if expanded and expanded != "~":
        candidates.append(expanded)
    return candidates


def get_real_home(env: dict[str, str] | None = None) -> str:
    """Return the OS user's real home directory, avoiding Plobi profile HOME.

    ``PLOBI_HOME`` scopes Plobi state. ``HOME`` is reserved for the OS/user
    account and the many external CLIs that store credentials under ``~``.
    If a parent process is already running with ``HOME={PLOBI_HOME}/home``,
    this helper repairs back to the account home when possible.
    """
    profile_home = _profile_home_path(env)
    seen: set[str] = set()
    for candidate in _iter_real_home_candidates(env):
        key = _norm_home_path(candidate)
        if not key or key in seen:
            continue
        seen.add(key)
        if not _is_profile_home(candidate, profile_home):
            return candidate
    # Last resort: a real, existing directory. A hardcoded "/tmp" here became
    # "D:\\tmp" on Windows (drive-relative), i.e. a service with no resolvable
    # account home wrote its runtime state onto the drive root.
    return get_temp_root()


def get_subprocess_home(env: dict[str, str] | None = None) -> str | None:
    """Return a subprocess ``HOME`` override, if one should be applied.

    Policy is controlled by ``terminal.home_mode`` (bridged to
    ``TERMINAL_HOME_MODE``):

    * ``auto`` (default): host installs keep the real user HOME; containers use
      ``{PLOBI_HOME}/home`` for persistent state. If a host parent already has
      HOME pointed at the profile home, repair subprocesses back to real HOME.
    * ``real``: always prefer the real OS-user HOME.
    * ``profile``: use ``{PLOBI_HOME}/home`` when it exists, preserving the
      older strict per-profile tool-config isolation.
    """
    env = env or {}
    profile_home = _profile_home_path(env)
    mode = str(env.get("TERMINAL_HOME_MODE") or os.getenv("TERMINAL_HOME_MODE", "auto")).strip().lower() or "auto"
    if mode in {"isolated", "profile_home", "profile-home"}:
        mode = "profile"
    if mode in {"host", "user", "real_home", "real-home"}:
        mode = "real"

    if mode == "profile":
        return profile_home

    real_home = get_real_home(env)
    current_home = str(env.get("HOME") or os.getenv("HOME", "")).strip()
    if mode == "real":
        return real_home if _norm_home_path(real_home) != _norm_home_path(current_home) else None

    if profile_home and is_container():
        return profile_home
    if _is_profile_home(current_home, profile_home):
        return real_home if _norm_home_path(real_home) != _norm_home_path(current_home) else None
    return None


def apply_subprocess_home_env(env: dict[str, str]) -> None:
    """Apply Plobi' subprocess HOME contract to *env* in-place."""
    real_home = get_real_home(env)
    if real_home:
        env["PLOBI_REAL_HOME"] = real_home
    home = get_subprocess_home(env)
    if home:
        env["HOME"] = home


VALID_REASONING_EFFORTS = ("minimal", "low", "medium", "high", "xhigh", "max")


def parse_reasoning_effort(effort) -> dict | None:
    """Parse a reasoning effort level into a config dict.

    Valid levels: "none", "minimal", "low", "medium", "high", "xhigh", "max".
    Returns None when the input is empty or unrecognized (caller uses default).
    Returns {"enabled": False} for "none" (aliases: "false", "disabled", and
    YAML boolean False — users write ``reasoning_effort: false``/``off``/``no``
    in config.yaml and YAML hands us a bool, which must mean disabled, not
    "fall back to the default and keep thinking").
    Returns {"enabled": True, "effort": <level>} for valid effort levels.
    """
    if effort is False:
        return {"enabled": False}
    if effort is None or effort is True:
        return None
    effort = str(effort)
    if not effort.strip():
        return None
    effort = effort.strip().lower()
    if effort in {"none", "false", "disabled"}:
        return {"enabled": False}
    if effort in VALID_REASONING_EFFORTS:
        return {"enabled": True, "effort": effort}
    return None


def is_termux() -> bool:
    """Return True when running inside a Termux (Android) environment.

    Checks ``TERMUX_VERSION`` (set by Termux) or the Termux-specific
    ``PREFIX`` path.  Import-safe — no heavy deps.
    """
    prefix = os.getenv("PREFIX", "")
    return bool(os.getenv("TERMUX_VERSION") or "com.termux/files/usr" in prefix)


_wsl_detected: bool | None = None


def is_wsl() -> bool:
    """Return True when running inside WSL (Windows Subsystem for Linux).

    Checks ``/proc/version`` for the ``microsoft`` marker that both WSL1
    and WSL2 inject.  Result is cached for the process lifetime.
    Import-safe — no heavy deps.
    """
    global _wsl_detected
    if _wsl_detected is not None:
        return _wsl_detected
    try:
        with open("/proc/version", "r", encoding="utf-8") as f:
            _wsl_detected = "microsoft" in f.read().lower()
    except Exception:
        _wsl_detected = False
    return _wsl_detected


_container_detected: bool | None = None


def is_container() -> bool:
    """Return True when running inside a container.

    Recognizes Docker (``/.dockerenv``), Podman (``/run/.containerenv``),
    and — via ``/proc/1/cgroup`` — the docker/podman/lxc cgroup-v1 markers.

    cgroup v2 collapses ``/proc/1/cgroup`` to a single ``0::/`` line with no
    runtime marker, so containerd/CRI-O runtimes (the common case on
    Kubernetes/k3s) were previously missed. To cover those, also check:
      * ``KUBERNETES_SERVICE_HOST`` env var — set in every Kubernetes pod.
      * ``kubepods`` / ``containerd`` / ``crio`` markers in ``/proc/1/cgroup``.
      * the same markers in ``/proc/self/mountinfo`` (cgroup-v2 fallback).

    Result is cached for the process lifetime.  Import-safe — no heavy deps.

    See: NousResearch/hermes-agent#47111
    """
    global _container_detected
    if _container_detected is not None:
        return _container_detected
    if os.path.exists("/.dockerenv"):
        _container_detected = True
        return True
    if os.path.exists("/run/.containerenv"):
        _container_detected = True
        return True
    # Kubernetes always injects this into pod containers; absent on hosts.
    if os.environ.get("KUBERNETES_SERVICE_HOST"):
        _container_detected = True
        return True
    _CGROUP_MARKERS = ("docker", "podman", "/lxc/", "kubepods", "containerd", "crio")
    try:
        with open("/proc/1/cgroup", "r", encoding="utf-8") as f:
            cgroup = f.read()
            if any(marker in cgroup for marker in _CGROUP_MARKERS):
                _container_detected = True
                return True
    except OSError:
        pass
    # cgroup v2: /proc/1/cgroup is just "0::/" with no marker. The container
    # runtime still shows up in the mount table (overlay rootfs, runtime mount
    # paths), so scan mountinfo as a last resort.
    try:
        with open("/proc/self/mountinfo", "r", encoding="utf-8") as f:
            mountinfo = f.read()
            if any(marker in mountinfo for marker in ("kubepods", "containerd", "crio")):
                _container_detected = True
                return True
    except OSError:
        pass
    _container_detected = False
    return False


# ─── Well-Known Paths ─────────────────────────────────────────────────────────


def get_config_path() -> Path:
    """生效配置那一份文件：**分身家不再读自家**那份复印件。

    ``Replaces the ``get_plobi_home() / "config.yaml"`` pattern repeated
    in 7+ files (skill_utils.py, plobi_logging.py, plobi_time.py, etc.).``
    这句原话现在有了第二层意思：**这一格就是那 7+ 个文件的唯一答案**，所以裁 166 /
    ADR-0013 的读链改在这里落，不在 :func:`plobi_cli.config.get_config_path` 里另写一份。
    链条＝**名册行覆盖 → 顶层那一份 → 出厂默认**，本函数只管中间那层（名册行那一半在
    ``plobi_cli.config.agent_config_overlay`` 里读时叠）。

    以前这里是裸的 ``get_plobi_home() / "config.yaml"``。10-18 现核出的后果很具体：
    ``agent/skill_utils.py`` 走的正是这一格，所以分身一旦不再自带 ``config.yaml``，
    它连 ``skills.external_dirs`` 都读不到 = **技能整个看不见**（裁 42.3 第 2 条刚接上的那根线）。
    规则本身写在 :func:`config_path_for_home`，这里只是配上活跃家。
    """
    return config_path_for_home(get_plobi_home())


def get_skills_dir() -> Path:
    """Return the path to the skills directory under PLOBI_HOME."""
    return get_plobi_home() / "skills"



def get_env_path() -> Path:
    """Return the path to the ``.env`` file under PLOBI_HOME."""
    return get_plobi_home() / ".env"


# ─── Network Preferences ─────────────────────────────────────────────────────


def apply_ipv4_preference(force: bool = False) -> None:
    """Monkey-patch ``socket.getaddrinfo`` to prefer IPv4 connections.

    On servers with broken or unreachable IPv6, Python tries AAAA records
    first and hangs for the full TCP timeout before falling back to IPv4.
    This affects httpx, requests, urllib, the OpenAI SDK — everything that
    uses ``socket.getaddrinfo``.

    When *force* is True, patches ``getaddrinfo`` so that calls with
    ``family=AF_UNSPEC`` (the default) resolve as ``AF_INET`` instead,
    skipping IPv6 entirely.  If no A record exists, falls back to the
    original unfiltered resolution so pure-IPv6 hosts still work.

    Safe to call multiple times — only patches once.
    Set ``network.force_ipv4: true`` in ``config.yaml`` to enable.
    """
    if not force:
        return

    import socket

    # Guard against double-patching
    if getattr(socket.getaddrinfo, "_plobi_ipv4_patched", False):
        return

    _original_getaddrinfo = socket.getaddrinfo

    def _ipv4_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        if family == 0:  # AF_UNSPEC — caller didn't request a specific family
            try:
                return _original_getaddrinfo(
                    host, port, socket.AF_INET, type, proto, flags
                )
            except socket.gaierror:
                # No A record — fall back to full resolution (pure-IPv6 hosts)
                return _original_getaddrinfo(host, port, family, type, proto, flags)
        return _original_getaddrinfo(host, port, family, type, proto, flags)

    _ipv4_getaddrinfo._plobi_ipv4_patched = True  # type: ignore[attr-defined]
    socket.getaddrinfo = _ipv4_getaddrinfo  # type: ignore[assignment]


# ─── Cross-process Notice Keys ───────────────────────────────────────────────

# Keys of ``notification.show`` payloads whose rendering lives on the client.
# A notice carries free-form ``text`` that is not localised, so the *key* is the
# contract: the emitter and every client must agree on it byte for byte.
#
# Single source of truth: the desktop constant is generated from this block by
# ``apps/desktop/scripts/gen-gateway-notices.mjs`` (``npm run gen:notices``), and
# ``tests/test_gateway_notices_single_source.py`` fails if the two drift. Add a
# key here, re-run the generator, and never hand-edit the generated TS.
LEASE_LOST_NOTICE_KEY = "session.lease_lost"


# ─── Streaming Response Constants ────────────────────────────────────────────

# Response ID for partial stream stubs used during error recovery
PARTIAL_STREAM_STUB_ID = "partial-stream-stub"

FINISH_REASON_LENGTH = "length"


OPENROUTER_BASE_URL = "https://openrouter.ai/api/v1"
OPENROUTER_MODELS_URL = f"{OPENROUTER_BASE_URL}/models"
