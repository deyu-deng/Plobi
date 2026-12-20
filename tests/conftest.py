"""Shared fixtures for the plobi-agent test suite.

Hermetic-test invariants enforced here (see AGENTS.md for rationale):

1. **No credential env vars.** All provider/credential-shaped env vars
   (ending in _API_KEY, _TOKEN, _SECRET, _PASSWORD, _CREDENTIALS, etc.)
   are unset before every test. Local developer keys cannot leak in.
2. **Isolated PLOBI_HOME.** PLOBI_HOME points to a per-test tempdir so
   code reading ``~/.plobi/*`` via ``get_plobi_home()`` can't see the
   real one. (We do NOT also redirect HOME — that broke subprocesses in
   CI. Code using ``Path.home() / ".plobi"`` instead of the canonical
   ``get_plobi_home()`` is a bug to fix at the callsite.)
3. **Deterministic runtime.** TZ=UTC, LANG=C.UTF-8, PYTHONHASHSEED=0.
4. **No PLOBI_SESSION_* inheritance** — the agent's current gateway
   session must not leak into tests.
5. **No writes into the real ``logs/`` dir.** ``setup_logging()`` is pinned
   to a session temp dir, so failure-path WARNINGs don't pile up in the
   developer's own ``~/.plobi/logs/errors.log``.

These invariants make the local test run match CI closely. Gaps that
remain (CPU count, xdist worker count) are addressed by the canonical
test runner at ``scripts/run_tests.sh``.
"""

import asyncio
import atexit
import os
import shutil
import sys
import tempfile
from pathlib import Path
from unittest.mock import MagicMock

import pytest

try:  # pragma: no cover - the Python backend now lives in the native workspace
    import plobi_logging
except ImportError:  # pragma: no cover - legacy checkouts only
    plobi_logging = None  # type: ignore[assignment]

# --- 5. **No writes into the developer's real logs directory.** -------------
# File logging is the one side effect the PLOBI_HOME isolation above cannot
# catch: production code calls ``plobi_logging.setup_logging(plobi_home=...)``
# with the *real* home (``agent/agent_init.py`` does exactly that), so every
# WARNING a test emits along a failure path used to land in the developer's own
# ``~/.plobi/logs/errors.log`` — 2225 lines of pytest noise by 11-16, which
# buries real incidents and makes ``plobi logs errors`` useless after a test
# run. Pin the file side of logging to a session temp dir instead.
_TEST_LOG_HOME = Path(tempfile.mkdtemp(prefix="plobi-test-logs-"))
atexit.register(shutil.rmtree, _TEST_LOG_HOME, True)
if plobi_logging is not None:
    _real_setup_logging = plobi_logging.setup_logging


    def _isolated_setup_logging(*args: object, **kwargs: object) -> Path:
        """``setup_logging`` with the log directory pinned to a temp dir."""

        kwargs["plobi_home"] = _TEST_LOG_HOME
        return _real_setup_logging(*args, **kwargs)


    _isolated_setup_logging.__name__ = _real_setup_logging.__name__
    _isolated_setup_logging.__qualname__ = _real_setup_logging.__qualname__
    _isolated_setup_logging.__doc__ = _real_setup_logging.__doc__
    plobi_logging.setup_logging = _isolated_setup_logging  # type: ignore[assignment]

# Ensure project root is importable
PROJECT_ROOT = Path(__file__).parent.parent
if str(PROJECT_ROOT) not in sys.path:
    sys.path.insert(0, str(PROJECT_ROOT))


# ── Per-file process isolation ──────────────────────────────────────────────
# Tests run via ``scripts/run_tests_parallel.py``, which spawns a fresh
# ``python -m pytest <file>`` subprocess per test file. Cross-file state
# leakage (module-level dicts, ContextVars, caches) is impossible: each
# file gets a clean Python interpreter. Intra-file ordering is the test
# author's responsibility — if test A in foo.py mutates state that test B
# in foo.py reads, that's a real bug to fix in the file (it would also
# bite anyone running ``pytest tests/foo.py`` directly).
#
# This replaces the historic _reset_module_state autouse fixture (manual
# state clearing) and the brief experiment with subprocess-per-test
# isolation (too slow at ~17k tests).
#
# See ``scripts/run_tests_parallel.py`` for the runner.


# ── Credential env-var filter ──────────────────────────────────────────────
#
# Any env var in the current process matching ONE of these patterns is
# unset for every test. Developers' local keys cannot leak into assertions
# about "auto-detect provider when key present".

_CREDENTIAL_SUFFIXES = (
    "_API_KEY",
    "_TOKEN",
    "_SECRET",
    "_PASSWORD",
    "_CREDENTIALS",
    "_ACCESS_KEY",
    "_SECRET_ACCESS_KEY",
    "_PRIVATE_KEY",
    "_OAUTH_TOKEN",
    "_WEBHOOK_SECRET",
    "_ENCRYPT_KEY",
    "_APP_SECRET",
    "_CLIENT_SECRET",
    "_CORP_SECRET",
    "_AES_KEY",
)

# Explicit names (for ones that don't fit the suffix pattern)
_CREDENTIAL_NAMES = frozenset({
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "ANTHROPIC_TOKEN",
    "FAL_KEY",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "OPENAI_API_KEY",
    "OPENROUTER_API_KEY",
    "NOUS_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "GROQ_API_KEY",
    "XAI_API_KEY",
    "MISTRAL_API_KEY",
    "DEEPSEEK_API_KEY",
    "KIMI_API_KEY",
    "MOONSHOT_API_KEY",
    "GLM_API_KEY",
    "ZAI_API_KEY",
    "MINIMAX_API_KEY",
    "OLLAMA_API_KEY",
    "OPENVIKING_API_KEY",
    "COPILOT_API_KEY",
    "CLAUDE_CODE_OAUTH_TOKEN",
    "BROWSERBASE_API_KEY",
    "FIRECRAWL_API_KEY",
    "PARALLEL_API_KEY",
    "EXA_API_KEY",
    "TAVILY_API_KEY",
    "WANDB_API_KEY",
    "ELEVENLABS_API_KEY",
    "HONCHO_API_KEY",
    "MEM0_API_KEY",
    "SUPERMEMORY_API_KEY",
    "RETAINDB_API_KEY",
    "HINDSIGHT_API_KEY",
    "HINDSIGHT_LLM_API_KEY",
    "DAYTONA_API_KEY",
    "TWILIO_AUTH_TOKEN",
    "TELEGRAM_BOT_TOKEN",
    "DISCORD_BOT_TOKEN",
    "SLACK_BOT_TOKEN",
    "SLACK_APP_TOKEN",
    "MATTERMOST_TOKEN",
    "MATRIX_ACCESS_TOKEN",
    "MATRIX_PASSWORD",
    "MATRIX_RECOVERY_KEY",
    "HASS_TOKEN",
    "EMAIL_PASSWORD",
    "BLUEBUBBLES_PASSWORD",
    "FEISHU_APP_SECRET",
    "FEISHU_ENCRYPT_KEY",
    "FEISHU_VERIFICATION_TOKEN",
    "DINGTALK_CLIENT_SECRET",
    "QQ_CLIENT_SECRET",
    "QQ_STT_API_KEY",
    "WECOM_SECRET",
    "WECOM_CALLBACK_CORP_SECRET",
    "WECOM_CALLBACK_TOKEN",
    "WECOM_CALLBACK_ENCODING_AES_KEY",
    "WEIXIN_TOKEN",
    "MODAL_TOKEN_ID",
    "MODAL_TOKEN_SECRET",
    "TERMINAL_SSH_KEY",
    "SUDO_PASSWORD",
    "GATEWAY_PROXY_KEY",
    "API_SERVER_KEY",
    "TOOL_GATEWAY_USER_TOKEN",
    "TELEGRAM_WEBHOOK_SECRET",
    "WEBHOOK_SECRET",
    "VOICE_TOOLS_OPENAI_KEY",
    "BROWSER_USE_API_KEY",
    "CUSTOM_API_KEY",
    "GATEWAY_PROXY_URL",
    "GEMINI_BASE_URL",
    "OPENAI_BASE_URL",
    "OPENROUTER_BASE_URL",
    "OLLAMA_BASE_URL",
    "GROQ_BASE_URL",
    "XAI_BASE_URL",
    "ANTHROPIC_BASE_URL",
})


def _looks_like_credential(name: str) -> bool:
    """True if env var name matches a credential-shaped pattern."""
    if name in _CREDENTIAL_NAMES:
        return True
    return any(name.endswith(suf) for suf in _CREDENTIAL_SUFFIXES)


# PLOBI_* vars that change test behavior by being set. Unset all of these
# unconditionally — individual tests that need them set do so explicitly.
_PLOBI_BEHAVIORAL_VARS = frozenset({
    "PLOBI_YOLO_MODE",
    "PLOBI_INTERACTIVE",
    "PLOBI_QUIET",
    "PLOBI_TOOL_PROGRESS",
    "PLOBI_TOOL_PROGRESS_MODE",
    "PLOBI_MAX_ITERATIONS",
    "PLOBI_SESSION_PLATFORM",
    "PLOBI_SESSION_CHAT_ID",
    "PLOBI_SESSION_CHAT_NAME",
    "PLOBI_SESSION_THREAD_ID",
    "PLOBI_SESSION_SOURCE",
    "PLOBI_SESSION_KEY",
    "PLOBI_GATEWAY_SESSION",
    "PLOBI_CRON_SESSION",
    "_PLOBI_GATEWAY",
    "PLOBI_PLATFORM",
    "PLOBI_MODEL",
    "PLOBI_INFERENCE_MODEL",
    "PLOBI_INFERENCE_PROVIDER",
    "PLOBI_TUI_PROVIDER",
    "PLOBI_MANAGED",
    "PLOBI_MANAGED_DIR",
    "PLOBI_DEV",
    "PLOBI_CONTAINER",
    "PLOBI_EPHEMERAL_SYSTEM_PROMPT",
    "PLOBI_TIMEZONE",
    "PLOBI_REDACT_SECRETS",
    "PLOBI_BACKGROUND_NOTIFICATIONS",
    "PLOBI_EXEC_ASK",
    "PLOBI_HOME_MODE",
    "PLOBI_AGENT_USE_LEGACY_SESSION_KEYS",
    # Kanban path/board pins must never leak from a developer shell or
    # dispatched worker into tests; otherwise tests can write fake tasks to
    # the real ~/.plobi/kanban.db instead of the per-test PLOBI_HOME.
    "PLOBI_KANBAN_DB",
    "PLOBI_KANBAN_BOARD",
    "PLOBI_KANBAN_HOME",
    "PLOBI_KANBAN_WORKSPACES_ROOT",
    "PLOBI_KANBAN_LOGS_ROOT",
    "PLOBI_KANBAN_TASK",
    "PLOBI_KANBAN_WORKSPACE",
    "PLOBI_KANBAN_RUN_ID",
    "PLOBI_KANBAN_CLAIM_LOCK",
    "PLOBI_KANBAN_DISPATCH_IN_GATEWAY",
    "PLOBI_TENANT",
    # Dashboard OAuth auth gate (PR #30156). When set, the bundled
    # dashboard-auth `nous` plugin auto-registers itself on plugin discovery,
    # which is triggered by any `/api/status` call. That leaks a provider
    # into the dashboard_auth registry across tests in the same worker and
    # makes assertions like `auth_providers == []` flaky. CI never sets
    # these, so production tests must not see them either.
    "PLOBI_DASHBOARD_OAUTH_CLIENT_ID",
    "PLOBI_DASHBOARD_PORTAL_URL",
    "TERMINAL_CWD",
    "TERMINAL_ENV",
    "TERMINAL_CONTAINER_CPU",
    "TERMINAL_CONTAINER_DISK",
    "TERMINAL_CONTAINER_MEMORY",
    "TERMINAL_CONTAINER_PERSISTENT",
    "TERMINAL_DOCKER_PERSIST_ACROSS_PROCESSES",
    "TERMINAL_DOCKER_ORPHAN_REAPER",
    "TERMINAL_DOCKER_RUN_AS_HOST_USER",
    "BROWSER_CDP_URL",
    "CAMOFOX_URL",
    # Platform allowlists — not credentials, but if set from any source
    # (user shell, earlier leaky test, CI env), they change gateway auth
    # behavior and flake button-authorization tests.
    "TELEGRAM_ALLOWED_USERS",
    "DISCORD_ALLOWED_USERS",
    "WHATSAPP_ALLOWED_USERS",
    "SLACK_ALLOWED_USERS",
    "SIGNAL_ALLOWED_USERS",
    "SIGNAL_GROUP_ALLOWED_USERS",
    "EMAIL_ALLOWED_USERS",
    "SMS_ALLOWED_USERS",
    "MATTERMOST_ALLOWED_USERS",
    "MATRIX_ALLOWED_USERS",
    "DINGTALK_ALLOWED_USERS",
    "FEISHU_ALLOWED_USERS",
    "WECOM_ALLOWED_USERS",
    "GATEWAY_ALLOWED_USERS",
    "GATEWAY_ALLOW_ALL_USERS",
    "TELEGRAM_ALLOW_ALL_USERS",
    "DISCORD_ALLOW_ALL_USERS",
    "WHATSAPP_ALLOW_ALL_USERS",
    "SLACK_ALLOW_ALL_USERS",
    "SIGNAL_ALLOW_ALL_USERS",
    "EMAIL_ALLOW_ALL_USERS",
    "SMS_ALLOW_ALL_USERS",
    # Gateway home channels are set by /sethome in real profiles. Tests that
    # exercise dashboard notification toggles must opt in explicitly or they
    # can accidentally subscribe against a developer's real home channel.
    "TELEGRAM_HOME_CHANNEL",
    "TELEGRAM_HOME_CHANNEL_THREAD_ID",
    "TELEGRAM_HOME_CHANNEL_NAME",
    "TELEGRAM_CRON_THREAD_ID",
    "DISCORD_HOME_CHANNEL",
    "DISCORD_HOME_CHANNEL_THREAD_ID",
    "DISCORD_HOME_CHANNEL_NAME",
    "SLACK_HOME_CHANNEL",
    "SLACK_HOME_CHANNEL_THREAD_ID",
    "SLACK_HOME_CHANNEL_NAME",
    "WHATSAPP_HOME_CHANNEL",
    "WHATSAPP_HOME_CHANNEL_THREAD_ID",
    "WHATSAPP_HOME_CHANNEL_NAME",
    "SIGNAL_HOME_CHANNEL",
    "SIGNAL_HOME_CHANNEL_THREAD_ID",
    "SIGNAL_HOME_CHANNEL_NAME",
    "EMAIL_HOME_CHANNEL",
    "EMAIL_HOME_CHANNEL_THREAD_ID",
    "EMAIL_HOME_CHANNEL_NAME",
    "SMS_HOME_CHANNEL",
    "SMS_HOME_CHANNEL_THREAD_ID",
    "SMS_HOME_CHANNEL_NAME",
    "MATTERMOST_HOME_CHANNEL",
    "MATTERMOST_HOME_CHANNEL_THREAD_ID",
    "MATTERMOST_HOME_CHANNEL_NAME",
    "MATRIX_HOME_CHANNEL",
    "MATRIX_HOME_CHANNEL_THREAD_ID",
    "MATRIX_HOME_CHANNEL_NAME",
    "DINGTALK_HOME_CHANNEL",
    "DINGTALK_HOME_CHANNEL_THREAD_ID",
    "DINGTALK_HOME_CHANNEL_NAME",
    "FEISHU_HOME_CHANNEL",
    "FEISHU_HOME_CHANNEL_THREAD_ID",
    "FEISHU_HOME_CHANNEL_NAME",
    "WECOM_HOME_CHANNEL",
    "WECOM_HOME_CHANNEL_THREAD_ID",
    "WECOM_HOME_CHANNEL_NAME",
    # API server bind/auth settings are common in local gateway profiles and
    # change adapter defaults plus load_gateway_config() enablement. Tests that
    # need them set opt in explicitly with monkeypatch.
    "API_SERVER_ENABLED",
    "API_SERVER_HOST",
    "API_SERVER_PORT",
    "API_SERVER_KEY",
    "API_SERVER_CORS_ORIGINS",
    "API_SERVER_MODEL_NAME",
    # Platform gating — set by load_gateway_config() as a side effect when
    # a config.yaml is present, so individual test bodies that call the
    # loader leak these values into later tests in the same process.
    # Force-clear on every test setup so the leak can't happen.
    "SLACK_REQUIRE_MENTION",
    "SLACK_STRICT_MENTION",
    "SLACK_FREE_RESPONSE_CHANNELS",
    "SLACK_ALLOW_BOTS",
    "SLACK_REACTIONS",
    "DISCORD_REQUIRE_MENTION",
    "DISCORD_FREE_RESPONSE_CHANNELS",
    "TELEGRAM_REQUIRE_MENTION",
    "WHATSAPP_REQUIRE_MENTION",
    "DINGTALK_REQUIRE_MENTION",
    "MATRIX_REQUIRE_MENTION",
})


@pytest.fixture(autouse=True)
def _hermetic_environment(tmp_path, monkeypatch):
    """Blank out all credential/behavioral env vars so local and CI match.

    Also redirects HOME and PLOBI_HOME to per-test tempdirs so code that
    reads ``~/.plobi/*`` can't touch the real one, and pins TZ/LANG so
    datetime/locale-sensitive tests are deterministic.
    """
    # 1. Blank every credential-shaped env var that's currently set.
    for name in list(os.environ.keys()):
        if _looks_like_credential(name):
            monkeypatch.delenv(name, raising=False)

    # 2. Blank behavioral PLOBI_* vars that could change test semantics.
    for name in _PLOBI_BEHAVIORAL_VARS:
        monkeypatch.delenv(name, raising=False)

    # 3. Redirect PLOBI_HOME to a per-test tempdir. Code that reads
    #    ``~/.plobi/*`` via ``get_plobi_home()`` now gets the tempdir.
    #
    #    NOTE: We do NOT also redirect HOME. Doing so broke CI because
    #    some tests (and their transitive deps) spawn subprocesses that
    #    inherit HOME and expect it to be stable. If a test genuinely
    #    needs HOME isolated, it should set it explicitly in its own
    #    fixture. Any code in the codebase reading ``~/.plobi/*`` via
    #    ``Path.home() / ".plobi"`` instead of ``get_plobi_home()``
    #    is a bug to fix at the callsite.
    fake_plobi_home = tmp_path / "plobi_test"
    fake_plobi_home.mkdir()
    (fake_plobi_home / "sessions").mkdir()
    (fake_plobi_home / "cron").mkdir()
    (fake_plobi_home / "memories").mkdir()
    (fake_plobi_home / "skills").mkdir()
    monkeypatch.setenv("PLOBI_HOME", str(fake_plobi_home))

    # 3c. Redirect MIND_ROOT to a per-test fake surface. The brain is the one store
    #     that cannot be regenerated from code (ruling 72), so a test reaching the
    #     real one is an experiment on user data — same shape as the PLOBI_HOME
    #     leak (ruling 75 / WP-UNINSTALL-USERENV). Deliberately NOT a git repo:
    #     MindWriter's ``_git_toplevel`` guard then refuses to commit into it,
    #     which is exactly what we want in a test.
    fake_mind = tmp_path / "mind_vault"
    (fake_mind / "wiki").mkdir(parents=True)
    (fake_mind / "AGENTS.md").write_text("# Mind — fake surface for tests\n", encoding="utf-8")
    monkeypatch.setenv("MIND_ROOT", str(fake_mind))

    # 3d. Blank HUMAN_ROOT too. The human side is its own home (2026-11-13: it lives in
    #     the data home's top level and never inside the brain), so a test inheriting
    #     the pin would resolve ``Notes/…`` to the user's REAL notes and write fake
    #     trees into it. Unset, the resolver has no human side at all — tests that need
    #     one pin it to their own tmp_path.
    monkeypatch.delenv("HUMAN_ROOT", raising=False)

    # 3e. …and blind the **registry** copy of that pin, for the same reason.
    #     The resolver reads HKCU\Environment when the env var is absent or stale
    #     (2026-11-03: long-lived processes started before the re-pin were still
    #     resolving the old home). If that read stayed live here, every test on
    #     this machine would resolve ``Surface/…`` to the user's REAL surface — the
    #     exact hazard 3d exists to prevent, one layer deeper.
    try:
        from plobi.mind import paths as _mind_paths

        monkeypatch.setattr(_mind_paths, "_pinned_human_root", lambda: None)
    except Exception:  # pragma: no cover - the import must never break the suite
        pass

    # 3f. …and the **registry / installer-record** copies of the home pin, same reason.
    #     `plobi_constants.get_plobi_home()` 的阶梯有两档读本机注册表：
    #       · `HKCU\Environment\PLOBI_HOME`（老安装器的残留值，`_pinned_home_from_registry`）
    #       · `HKCU\Software\Plobi\DataDir`（2026-11-08 起安装器唯一记录"用户选的数据目录"，
    #         `_install_recorded_data_dir`）
    #     两档都排在平台默认之前。若在本机真实注册表上保持活着，"PLOBI_HOME 未设 ⇒ 应回平台
    #     默认"的用例全部会被这台机器的真实安装记录带偏（本机实测：`C:\...\LocalAppData\plobi`
    #     会被解析成 `D:\Data\AppData\Plobi`）。⇒ 测试里把两档都钉成 None；要测这两档的用例
    #     在自己体内 monkeypatch（见 tests/plobi/test_plobi_home_registry_fallback.py）。
    try:
        import plobi_constants as _plobi_constants

        monkeypatch.setattr(_plobi_constants, "_install_recorded_data_dir", lambda: None)
        monkeypatch.setattr(_plobi_constants, "_pinned_home_from_registry", lambda: None)
    except Exception:  # pragma: no cover - the import must never break the suite
        pass

    # 4. Deterministic locale / timezone / hashseed. CI runs in UTC with
    #    C.UTF-8 locale; local dev often doesn't. Pin everything.
    monkeypatch.setenv("TZ", "UTC")
    monkeypatch.setenv("LANG", "C.UTF-8")
    monkeypatch.setenv("LC_ALL", "C.UTF-8")
    monkeypatch.setenv("PYTHONHASHSEED", "0")

    # 4b. Disable AWS IMDS lookups. Without this, any test that ends up
    #     calling has_aws_credentials() / resolve_aws_auth_env_var()
    #     (e.g. provider auto-detect, status command, cron run_job) burns
    #     ~2s waiting for the metadata service at 169.254.169.254 to time
    #     out. Tests don't run on EC2 — IMDS is always unreachable here.
    monkeypatch.setenv("AWS_EC2_METADATA_DISABLED", "true")
    monkeypatch.setenv("AWS_METADATA_SERVICE_TIMEOUT", "1")
    monkeypatch.setenv("AWS_METADATA_SERVICE_NUM_ATTEMPTS", "1")
    # Tirith auto-installs from GitHub when enabled and missing. Unit tests
    # should never perform that implicit network/bootstrap path; Tirith-specific
    # tests opt back in by patching the security config directly.
    monkeypatch.setenv("TIRITH_ENABLED", "false")

    # 5. Reset plugin singleton so tests don't leak plugins from
    #    ~/.plobi/plugins/ (which, per step 3, is now empty — but the
    #    singleton might still be cached from a previous test).
    try:
        import plobi_cli.plugins as _plugins_mod
        monkeypatch.setattr(_plugins_mod, "_plugin_manager", None)
    except Exception:
        pass
    # Explicitly clear provider-specific base URL overrides that don't match
    # the generic credential-shaped env-var filter above.
    monkeypatch.delenv("GMI_API_KEY", raising=False)
    monkeypatch.delenv("GMI_BASE_URL", raising=False)


# Backward-compat alias — old tests reference this fixture name. Keep it
# as a no-op wrapper so imports don't break.
@pytest.fixture(autouse=True)
def _isolate_plobi_home(_hermetic_environment):
    """Alias preserved for any test that yields this name explicitly."""
    return None


# ── Module-level state reset — replaced by per-file process isolation ──────
#
# Each test FILE runs in a freshly-spawned ``python -m pytest <file>``
# subprocess via ``scripts/run_tests_parallel.py``, so module-level dicts /
# sets / ContextVars from tests in one file cannot leak into tests in
# another file. No manual per-module clearing needed.
#
# Within a single file, ordering is the author's responsibility. If your
# tests in the same file share mutable state, either reset it explicitly
# in a fixture or split them across files.
#
# The skill ``test-suite-cascade-diagnosis`` documents the cascade patterns
# this replaces; the running example was ``test_command_guards`` failing
# 12/15 CI runs because ``tools.approval._session_approved`` carried
# approvals from one test's session into another's.


@pytest.fixture()
def tmp_dir(tmp_path):
    """Provide a temporary directory that is cleaned up automatically."""
    return tmp_path


@pytest.fixture()
def mock_config():
    """Return a minimal plobi config dict suitable for unit tests."""
    return {
        "model": "test/mock-model",
        "toolsets": ["terminal", "file"],
        "max_turns": 10,
        "terminal": {
            "backend": "local",
            "cwd": "/tmp",
            "timeout": 30,
        },
        "compression": {"enabled": False},
        "memory": {"memory_enabled": False, "user_profile_enabled": False},
        "command_allowlist": [],
    }


# ── Per-test timeout — handled by the isolation plugin ─────────────────────
#
# The subprocess-per-test plugin enforces the configured ``isolate_timeout``
# ini key by terminating the child if it overruns. The old SIGALRM-based
# fixture (POSIX-only, didn't work on Windows) is gone.


@pytest.fixture(autouse=True)
def _ensure_current_event_loop(request):
    """Provide a default event loop for sync tests that call get_event_loop().

    Python 3.11+ no longer guarantees a current loop for plain synchronous tests.
    A number of gateway tests still use asyncio.get_event_loop().run_until_complete(...).
    Ensure they always have a usable loop without interfering with pytest-asyncio's
    own loop management for @pytest.mark.asyncio tests.

    On Python 3.12+, ``asyncio.get_event_loop_policy().get_event_loop()`` with no
    *running* loop emits DeprecationWarning; skip that path and install a fresh
    loop via ``new_event_loop()`` instead.
    """
    if request.node.get_closest_marker("asyncio") is not None:
        yield
        return

    loop = None
    try:
        loop = asyncio.get_running_loop()
    except RuntimeError:
        pass

    if loop is None and sys.version_info < (3, 12):
        try:
            loop = asyncio.get_event_loop_policy().get_event_loop()
        except RuntimeError:
            loop = None

    created = loop is None or loop.is_closed()
    if created:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)

    try:
        yield
    finally:
        if created and loop is not None:
            try:
                loop.close()
            finally:
                asyncio.set_event_loop(None)


# ── Live-system guard ──────────────────────────────────────────────────────
#
# Several test files exercise the gateway-restart / kill code paths
# (``cmd_update``, ``kill_gateway_processes``, ``stop_profile_gateway``).
# When a single test forgets to mock either ``os.kill`` or the global
# ``find_gateway_pids`` helper, the real call leaks out of the hermetic
# environment and finds the developer's live ``plobi-gateway`` process
# via ``psutil`` — sending it SIGTERM mid-test. The shutdown forensics in
# PR #23285 caught this happening 5+ times in 3 days, every time
# correlated with a ``tests/plobi_cli/`` pytest run starting up.
#
# This fixture makes the leak impossible by intercepting the two
# primitives that actually do damage:
#
#  • ``os.kill`` rejects any PID outside the test process subtree with
#    a hard ``RuntimeError`` so the offending test gets a stack trace
#    instead of silently murdering the real gateway.
#  • ``subprocess.run`` / ``subprocess.Popen`` / ``call`` / ``check_call`` /
#    ``check_output`` reject any ``systemctl ... <verb> plobi-gateway``
#    invocation that would mutate the live unit. Read-only systemctl
#    calls (``status``, ``show``, ``list-units``) still pass through.
#
# We intentionally do NOT stub ``find_gateway_pids`` / ``_scan_gateway_pids``
# here — tests of those functions themselves need the real implementation.
# Even if a test gets the live gateway PID back from a real scan, the
# ``os.kill`` guard above catches the actual signal call, and the
# ``systemctl`` guard catches the systemd path. Discovery without
# delivery is harmless.

_LIVE_SYSTEM_GUARD_BYPASS_MARK = "live_system_guard_bypass"


def _win_liveness_probe(pid: int) -> None:
    """Windows 上 ``os.kill(pid, 0)`` 的等价物：**只问，不发信号**。

    POSIX 的 ``os.kill(pid, 0)`` 是纯探活：进程还在就成功返回，不在就抛
    ``ProcessLookupError``。Windows 上不是这么回事——CPython 把 ``sig=0``
    与 ``CTRL_C_EVENT`` 在 C 层撞成同一个值，走 ``GenerateConsoleCtrlEvent``，
    等于**给共享控制台的每个进程发 Ctrl+C**（bpo-14484）。

    这个函数的契约与 POSIX 那一支逐字对齐，让调用方的
    ``except ProcessLookupError`` / ``except PermissionError`` 继续成立：

    * 进程还在 → 返回 ``None``（与 POSIX 成功返回同形）；
    * 进程没了 → 抛 ``ProcessLookupError``；
    * 进程还在但我们碰不着 → 抛 ``PermissionError``。

    判据用 ``OpenProcess`` + ``WaitForSingleObject``（``psutil.pid_exists``
    在 Windows 上底层也是这一对），**不发任何信号**。
    """
    import ctypes

    kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
    # 钉住返回类型：ctypes 默认 restype 是有符号 c_int，会把句柄弄成负数。
    kernel32.OpenProcess.restype = ctypes.c_void_p
    kernel32.OpenProcess.argtypes = (ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32)
    kernel32.WaitForSingleObject.restype = ctypes.c_uint32
    kernel32.WaitForSingleObject.argtypes = (ctypes.c_void_p, ctypes.c_uint32)
    kernel32.GetLastError.restype = ctypes.c_uint32
    kernel32.CloseHandle.restype = ctypes.c_int
    kernel32.CloseHandle.argtypes = (ctypes.c_void_p,)

    PROCESS_QUERY_LIMITED_INFORMATION = 0x1000
    SYNCHRONIZE = 0x00100000
    ERROR_ACCESS_DENIED = 5
    ERROR_INVALID_PARAMETER = 87

    handle = kernel32.OpenProcess(
        PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE, False, int(pid)
    )
    if not handle:
        err = int(kernel32.GetLastError())
        if err == ERROR_ACCESS_DENIED:
            # 进程在，但不属于我们 —— POSIX 那边是 PermissionError。
            raise PermissionError(pid)
        # 其余（含 87＝这个 pid 不存在）一律按「没了」算。
        raise ProcessLookupError(pid)
    try:
        # 句柄拿到手就已经证明「这个 pid 存在」；它是不是僵尸 POSIX 那边也
        # 算「还在」（僵尸仍占着 pid），所以这里不再区分。
        kernel32.WaitForSingleObject(handle, 0)
        return None
    finally:
        kernel32.CloseHandle(handle)


def pytest_configure(config):  # noqa: D401 — pytest hook
    """Register markers used by hermetic conftest."""
    config.addinivalue_line(
        "markers",
        f"{_LIVE_SYSTEM_GUARD_BYPASS_MARK}: bypass the live-system guard "
        "(only for tests that genuinely need real os.kill / subprocess "
        "behaviour — e.g. PTY tests that signal their own child).",
    )

    # The pyproject addopts pin ``--timeout-method=signal`` relies on
    # ``signal.SIGALRM``, which does not exist on Windows — pytest-timeout
    # raises AttributeError at timer setup and the whole run aborts before any
    # test executes. Fall back to the thread-based timer on Windows so the
    # suite runs natively there (POSIX keeps the more reliable signal method).
    if sys.platform == "win32" and getattr(config.option, "timeout_method", None) == "signal":
        config.option.timeout_method = "thread"


@pytest.fixture(autouse=True)
def _live_system_guard(request, monkeypatch):
    """Block real os.kill / systemctl / gateway-pid scans during tests.

    See block comment above for the why. Tests that genuinely need
    real signal delivery (e.g. PTY tests that SIGINT their own child)
    can opt out with ``@pytest.mark.live_system_guard_bypass``.

    Coverage (every primitive that can deliver a signal to or otherwise
    terminate a foreign process):
      • os.kill, os.killpg (POSIX)
      • subprocess.run / Popen / call / check_call / check_output
      • subprocess.getoutput / getstatusoutput
      • os.system / os.popen
      • pty.spawn
      • asyncio.create_subprocess_exec / create_subprocess_shell
    Subprocess inspection looks at the WHOLE command string (not just
    tokens[0]), so ``bash -c "systemctl restart plobi-gateway"``,
    ``sudo systemctl ...``, ``env systemctl ...``, ``setsid systemctl ...``
    are all caught. ``pkill``/``killall``/``taskkill`` invocations
    targeting plobi/python patterns are also blocked.
    """
    if request.node.get_closest_marker(_LIVE_SYSTEM_GUARD_BYPASS_MARK):
        yield
        return

    import os as _os
    import shlex as _shlex
    import subprocess as _subprocess

    test_pid = _os.getpid()
    # Capture the test process's existing children at fixture start —
    # any *new* children spawned by the test are also allowlisted via
    # the live psutil walk below. Static set keeps the fast path cheap.
    try:
        import psutil as _psutil
        _initial_children = {
            c.pid for c in _psutil.Process(test_pid).children(recursive=True)
        }
    except Exception:
        _psutil = None
        _initial_children = set()

    def _is_own_subtree(pid: int) -> bool:
        # PID 0 means "our own process group"; -1 means "every process we
        # can signal". Both are dangerous when paired with SIGTERM/SIGKILL,
        # but pid 0 is technically scoped to our group so allow it; pid -1
        # is treated as foreign (refuse).
        if pid == 0:
            return True
        if pid < 0:
            return False
        if pid == test_pid or pid in _initial_children:
            return True
        if _psutil is None:
            return False
        try:
            walker = _psutil.Process(pid)
        except Exception:
            # Stale PID — kill would be a no-op anyway, allow it.
            return True
        try:
            for parent in walker.parents():
                if parent.pid == test_pid:
                    return True
        except Exception:
            return False
        return False

    real_kill = _os.kill

    def _guarded_kill(pid, sig, *args, **kwargs):
        # Signal 0 is a pure liveness probe on POSIX — it cannot terminate
        # anything. psutil.pid_exists() uses os.kill(pid, 0) on POSIX, and
        # probing a just-killed grandchild that was reparented to init
        # (zombie with a foreign parent chain) must not trip the guard.
        # Flaked in CI on test_entire_tree_is_sigkilled_not_just_parent.
        if int(sig) == 0:
            # On Windows it is NOT a pure probe: sig=0 collides with
            # CTRL_C_EVENT (bpo-14484) and GenerateConsoleCtrlEvent hands
            # a Ctrl+C to EVERY process sharing the console — the pytest
            # runner, the shell that launched it, and whatever else is
            # attached. A test that "just checks whether a pid is alive"
            # would therefore kill the whole suite mid-run.
            #
            # That is not hypothetical: it killed three full-suite runs on
            # this machine. The runner died in
            # ThreadPoolExecutor.shutdown → t.join() with a
            # KeyboardInterrupt (exit 130) and every result collected so
            # far was lost with it.
            #
            # So on Windows we answer the question the caller actually
            # asked ("is this pid alive?") WITHOUT sending anything. The
            # exception shape stays POSIX-shaped, so callers that branch
            # on ProcessLookupError / PermissionError keep working.
            if sys.platform == "win32":
                return _win_liveness_probe(int(pid))
            return real_kill(pid, sig, *args, **kwargs)
        if _is_own_subtree(int(pid)):
            return real_kill(pid, sig, *args, **kwargs)
        raise RuntimeError(
            f"tests/conftest.py live-system guard: blocked os.kill("
            f"{pid}, {sig}) — PID is outside the test process subtree. "
            "If this fired in CI it means the test reached a real "
            "kill_gateway_processes / stop_profile_gateway / cmd_update "
            "code path without mocking find_gateway_pids and os.kill. "
            "Mock both, or mark the test with "
            "@pytest.mark.live_system_guard_bypass if real signal "
            "delivery is genuinely required."
        )

    monkeypatch.setattr(_os, "kill", _guarded_kill)

    # ``os.killpg`` is the same risk class — sends a signal to every
    # process in a group. The gateway is a session leader (its own
    # PGID == its PID), so killpg(gateway_pid, SIGTERM) is a one-shot
    # kill of the live process. Allow it only when the target PGID is
    # the test process's own group.
    if hasattr(_os, "killpg"):
        real_killpg = _os.killpg
        own_pgid = _os.getpgrp()

        def _guarded_killpg(pgid, sig, *args, **kwargs):
            # Signal 0 is a pure liveness probe — never destructive.
            if int(sig) == 0:
                return real_killpg(pgid, sig, *args, **kwargs)
            if int(pgid) == own_pgid or _is_own_subtree(int(pgid)):
                return real_killpg(pgid, sig, *args, **kwargs)
            raise RuntimeError(
                f"tests/conftest.py live-system guard: blocked "
                f"os.killpg({pgid}, {sig}) — PGID is outside the test "
                "process group. See _live_system_guard for the why."
            )

        monkeypatch.setattr(_os, "killpg", _guarded_killpg)

    # ── Subprocess command-string inspection (whole-line) ──────────
    _PLOBI_TOKENS = (
        "plobi-gateway",
        "plobi.service",
        "plobi_cli.main gateway",
        "plobi_cli/main.py gateway",
        "gateway/run.py",
        "plobi gateway",
    )
    _MUTATING_VERBS = (
        "restart", "start", "stop", "kill", "reload",
        "reset-failed", "enable", "disable", "mask", "unmask",
        "daemon-reload", "try-restart", "reload-or-restart",
    )
    _PROCESS_KILLERS = ("pkill", "killall", "taskkill", "skill", "fuser")

    def _cmd_to_string(cmd) -> str:
        if cmd is None:
            return ""
        if isinstance(cmd, (bytes, bytearray)):
            try:
                return bytes(cmd).decode(errors="replace")
            except Exception:
                return ""
        if isinstance(cmd, str):
            return cmd
        if isinstance(cmd, (list, tuple)):
            try:
                return " ".join(str(t) for t in cmd)
            except Exception:
                return ""
        return str(cmd)

    def _matches_plobi_gateway(cmd_str: str) -> bool:
        low = cmd_str.lower()
        return any(tok in low for tok in _PLOBI_TOKENS)

    def _is_blocked_systemctl(cmd) -> bool:
        cmd_str = _cmd_to_string(cmd)
        if "systemctl" not in cmd_str:
            return False
        if not _matches_plobi_gateway(cmd_str):
            return False
        try:
            tokens = _shlex.split(cmd_str)
        except ValueError:
            tokens = cmd_str.split()
        return any(verb in tokens for verb in _MUTATING_VERBS)

    def _is_process_killer(cmd) -> bool:
        # Judge on the real argv boundary. The old path joined the argv list
        # with spaces and re-split it, which is where the quoting went away:
        # an argument "real skill" came back as a bare `skill` token (a killer
        # on Linux), and a wrapper payload `bash -c "pkill -f plobi"` came back
        # already flattened so the payload could no longer be unwrapped at all.
        if isinstance(cmd, (list, tuple)):
            tokens = [str(t) for t in cmd]
        else:
            cmd_str = _cmd_to_string(cmd)
            try:
                tokens = _shlex.split(cmd_str)
            except ValueError:
                tokens = cmd_str.split()
        return _looks_like_process_killer(tokens)

    # A killer is the program being executed -- argv[0] -- never a word that
    # happens to appear later. Scanning every token meant a search term like
    # `rg --no-heading "real skill" <path>` was read as "skill" (a killer on
    # Linux) and then condemned by the scratch home's own name containing
    # "plobi" -- the guard blocking a test for the shape of its arguments
    # (WP-TEST-HERMETIC-LIVE, C 类). Shell wrappers are unwrapped one level,
    # because `bash -c "pkill -f plobi"` really does kill the live gateway and
    # the guard's own self-test pins that.
    _SHELL_WRAPPERS = ("sh", "bash", "dash", "zsh", "cmd", "powershell", "pwsh")
    # Narrowing to argv[0] must not become a hole: `sudo pkill -f plobi` and
    # `env FOO=1 pkill -f plobi` still execute a killer, so these prefixes are
    # stepped over before the program name is read.
    _COMMAND_PREFIXES = ("sudo", "doas", "env", "nohup", "time", "command")

    def _program_name(token) -> str:
        return str(token).rsplit("/", 1)[-1].rsplit("\\", 1)[-1].lower()

    # Chromium-family binaries that open a *visible* browser window.
    # ``plobi_cli.browser_connect.launch_chrome_debug`` deliberately spawns the
    # real system Chrome (it is a developer convenience for actual users) and
    # detaches it with ``start_new_session=True``. A test that reaches that code
    # path therefore pops a GUI window + Keychain prompt on the developer's
    # desktop and leaves an orphan Chrome reparented to PPID=1 holding the debug
    # port, invisible to pytest's process tree and reclaimed by nobody.
    # Headless launches stay allowed — that is how the supervisor e2e tests
    # drive real CDP — so only the windowed form is blocked.
    _browser_programs = {
        "chrome",
        "chrome.exe",
        "google-chrome",
        "google-chrome-stable",
        "chromium",
        "chromium-browser",
        "brave",
        "brave-browser",
        "msedge",
        "msedge.exe",
        "microsoft-edge",
        "microsoft-edge-stable",
    }

    # macOS GUI launches run through the app bundle, whose path contains a
    # space (".../Google Chrome.app/Contents/MacOS/Google Chrome"), so a naive
    # whitespace split of the command line never sees the real binary name.
    _browser_bundle_markers = (
        "/google chrome.app/contents/macos/google chrome",
        "/google chrome canary.app/contents/macos/google chrome canary",
        "/chromium.app/contents/macos/chromium",
        "/microsoft edge.app/contents/macos/microsoft edge",
        "/brave browser.app/contents/macos/brave browser",
    )

    def _browser_exe_name(raw) -> str:
        """Best-effort program name of one argv element / command word."""
        exe = str(raw).strip().strip("\"'").lower().replace("\\", "/")
        if ".app/contents/macos/" in exe:  # macOS bundle -> real binary name
            exe = exe.split(".app/contents/macos/", 1)[1]
        return exe.rsplit("/", 1)[-1].replace(" ", "-").strip()

    def _is_gui_browser_launch(cmd) -> bool:
        text = _cmd_to_string(cmd).strip()
        if not text:
            return False
        low = text.lower()
        if "--headless" in low or "-headless" in low:
            return False
        if any(marker in low for marker in _browser_bundle_markers):
            return True
        # Only the program in command position counts; a path or argument that
        # merely mentions a browser name must not trip this.
        if isinstance(cmd, (list, tuple)):
            return bool(cmd) and _browser_exe_name(cmd[0]) in _browser_programs
        head = text
        for sep in ("&&", "||", ";", "|", "\n"):
            head = head.split(sep, 1)[0]
        words = head.split()
        if not words:
            return False
        return _browser_exe_name(words[0]) in _browser_programs

    def _skip_prefixes(tokens):
        i = 0
        while i < len(tokens):
            head = _program_name(tokens[i])
            if head in _COMMAND_PREFIXES:
                i += 1
                continue
            if head and "=" in tokens[i] and not str(tokens[i]).startswith("-"):
                i += 1  # `env FOO=1 ...` assignments
                continue
            break
        return tokens[i:]

    def _targets_live_plobi(args) -> bool:
        low = " ".join(str(a) for a in args).lower()
        if "plobi" in low or "gateway" in low:
            return True
        return "python" in low and any(str(a) == "-f" for a in args)

    def _looks_like_process_killer(tokens, depth=0) -> bool:
        tokens = _skip_prefixes(list(tokens))
        if not tokens:
            return False
        head = _program_name(tokens[0])
        if head in _PROCESS_KILLERS:
            return _targets_live_plobi(tokens[1:])
        if head in _SHELL_WRAPPERS and depth < 2:
            for payload in tokens[1:]:
                text = str(payload).strip()
                if not text or text.startswith("-"):
                    continue
                try:
                    inner = _shlex.split(text)
                except ValueError:
                    inner = text.split()
                if _looks_like_process_killer(inner, depth + 1):
                    return True
        return False

    def _check_subprocess_cmd(name, cmd):
        if _is_blocked_systemctl(cmd):
            raise RuntimeError(
                f"tests/conftest.py live-system guard: blocked "
                f"subprocess.{name}({cmd!r}) — would mutate the "
                "live plobi-gateway systemd unit. Mock "
                "subprocess.run / _run_systemctl in the test, or "
                "mark with @pytest.mark.live_system_guard_bypass."
            )
        if _is_process_killer(cmd):
            raise RuntimeError(
                f"tests/conftest.py live-system guard: blocked "
                f"subprocess.{name}({cmd!r}) — process-killer command "
                "targeting plobi/python could hit the live gateway. "
                "Mark with @pytest.mark.live_system_guard_bypass if "
                "intentional."
            )
        if _is_gui_browser_launch(cmd):
            raise RuntimeError(
                f"tests/conftest.py live-system guard: blocked "
                f"subprocess.{name}({cmd!r}) — launching a windowed "
                "Chromium-family browser from a test opens a real browser "
                "window (with a Keychain prompt on macOS) on the developer's "
                "desktop and detaches an orphan that keeps holding the debug "
                "port after pytest exits. Mock "
                "``plobi_cli.browser_connect.launch_chrome_debug`` — the "
                "gateway imports it lazily, so patching "
                "``try_launch_chrome_debug`` is a no-op and the real launcher "
                "still runs. If a test genuinely needs a live browser, launch "
                "it with ``--headless=new`` plus a throwaway "
                "``--user-data-dir`` and reap it in a finally block."
            )
        # Block any subprocess that would run `plobi update` (or the
        # equivalent `python -m plobi_cli.main update`).  These commands
        # run `git fetch origin + git pull` against the REAL checkout,
        # overwriting files like pyproject.toml mid-test-run and corrupting
        # every subsequent subprocess that reads them.  The corruption is
        # especially insidious because the spawned process uses setsid/
        # start_new_session=True, making it invisible to pytest's process
        # tree (PPid=1) and nearly impossible to trace without explicit
        # inotify/SHA watchdogs.  Any test that legitimately needs to exercise
        # the update-spawn path must mock subprocess.Popen explicitly.
        cmd_str = _cmd_to_string(cmd)
        low = cmd_str.lower()
        # The CLI has to appear in *command position*, not merely somewhere in
        # the string. Before the rename this branch only fired on the upstream
        # brand word, which never showed up in a commit subject; after the sweep
        # a message like "chore(plobi): update 1 file(s)" made a substring test
        # flag an ordinary `git commit` as an update spawn. Match tokens
        # (basename of each) so argument text can never trigger this.
        words = [tok.strip("\"'") for tok in low.split()]
        command_words = {w.rsplit("/", 1)[-1] for w in words}
        invokes_cli = bool(
            {"plobi", "plobi.exe", "plobi.exe.cmd"} & command_words
            or any(w.startswith("plobi_cli") for w in command_words)
            or ".venv/bin/plobi" in low
        )
        if "update" in low.split() and invokes_cli:
            raise RuntimeError(
                f"tests/conftest.py live-system guard: blocked "
                f"subprocess.{name}({cmd!r}) — this command would run "
                "`plobi update` against the real checkout, fetching "
                "from origin and overwriting repo files (e.g. "
                "pyproject.toml) mid-test-run. This corrupts every "
                "subsequent subprocess in the same runner. "
                "Mock subprocess.Popen (and subprocess.run if used) "
                "in the test instead, or mark with "
                "@pytest.mark.live_system_guard_bypass if genuinely "
                "needed (e.g. an integration test testing the update "
                "flow against a dedicated throwaway repo)."
            )

    def _wrap_subprocess(name, real):
        def _guarded(cmd, *args, **kwargs):
            _check_subprocess_cmd(name, cmd)
            return real(cmd, *args, **kwargs)
        _guarded.__name__ = f"_guarded_{name}"
        # Make the wrapper subscriptable like the wrapped callable when
        # the wrapped object is. ``subprocess.Popen[bytes]`` is used as
        # a type annotation in third-party packages (mcp, etc.); replacing
        # ``Popen`` with a plain function breaks ``Popen[bytes]`` at
        # import time. Defer ``__class_getitem__`` to the original.
        if hasattr(real, "__class_getitem__"):
            _guarded.__class_getitem__ = real.__class_getitem__
        return _guarded

    def _wrap_popen():
        """Subclass Popen so isinstance checks AND Popen[bytes] still work."""
        real = _subprocess.Popen

        class _GuardedPopen(real):  # type: ignore[misc, valid-type]
            def __init__(self, cmd, *args, **kwargs):
                _check_subprocess_cmd("Popen", cmd)
                super().__init__(cmd, *args, **kwargs)

        _GuardedPopen.__name__ = "Popen"
        _GuardedPopen.__qualname__ = "Popen"
        return _GuardedPopen

    real_run = _subprocess.run
    real_popen = _subprocess.Popen
    real_call = _subprocess.call
    real_check_call = _subprocess.check_call
    real_check_output = _subprocess.check_output
    real_getoutput = _subprocess.getoutput
    real_getstatusoutput = _subprocess.getstatusoutput

    monkeypatch.setattr(_subprocess, "run", _wrap_subprocess("run", real_run))
    monkeypatch.setattr(_subprocess, "Popen", _wrap_popen())
    monkeypatch.setattr(_subprocess, "call", _wrap_subprocess("call", real_call))
    monkeypatch.setattr(
        _subprocess, "check_call", _wrap_subprocess("check_call", real_check_call)
    )
    monkeypatch.setattr(
        _subprocess,
        "check_output",
        _wrap_subprocess("check_output", real_check_output),
    )
    monkeypatch.setattr(
        _subprocess, "getoutput", _wrap_subprocess("getoutput", real_getoutput)
    )
    monkeypatch.setattr(
        _subprocess,
        "getstatusoutput",
        _wrap_subprocess("getstatusoutput", real_getstatusoutput),
    )

    # os.system / os.popen — same risk class, completely unwrapped before.
    real_os_system = _os.system
    real_os_popen = _os.popen

    def _guarded_os_system(command):
        _check_subprocess_cmd("os.system", command)
        return real_os_system(command)

    def _guarded_os_popen(cmd, *args, **kwargs):
        _check_subprocess_cmd("os.popen", cmd)
        return real_os_popen(cmd, *args, **kwargs)

    monkeypatch.setattr(_os, "system", _guarded_os_system)
    monkeypatch.setattr(_os, "popen", _guarded_os_popen)

    # pty.spawn — POSIX-only.
    try:
        import pty as _pty
        if hasattr(_pty, "spawn"):
            real_pty_spawn = _pty.spawn

            def _guarded_pty_spawn(argv, *args, **kwargs):
                _check_subprocess_cmd("pty.spawn", argv)
                return real_pty_spawn(argv, *args, **kwargs)

            monkeypatch.setattr(_pty, "spawn", _guarded_pty_spawn)
    except Exception:
        pass

    # asyncio.create_subprocess_* — bypasses subprocess module entirely.
    try:
        import asyncio as _asyncio
        real_async_exec = _asyncio.create_subprocess_exec
        real_async_shell = _asyncio.create_subprocess_shell

        async def _guarded_async_exec(program, *args, **kwargs):
            _check_subprocess_cmd(
                "asyncio.create_subprocess_exec", [program, *args]
            )
            return await real_async_exec(program, *args, **kwargs)

        async def _guarded_async_shell(cmd, *args, **kwargs):
            _check_subprocess_cmd("asyncio.create_subprocess_shell", cmd)
            return await real_async_shell(cmd, *args, **kwargs)

        monkeypatch.setattr(_asyncio, "create_subprocess_exec", _guarded_async_exec)
        monkeypatch.setattr(
            _asyncio, "create_subprocess_shell", _guarded_async_shell
        )
    except Exception:
        pass

    yield


# ── Mind writer: tests never create git commits ─────────────────────────────
#
# Why: ``MindWriter.__init__`` defaults to ``commit=True`` and ``_commit``
# runs ``git add`` + ``git commit`` in the Mind root. When a test's Mind root
# is a ``--basetemp`` nested inside the product checkout, git walks upward and
# finds the *product* repo — so every affected test appended a
# ``chore(plobi): update N file(s)`` commit to the real history (WP-P0-HYGIENE
# root cause). Two independent safety nets now exist:
#
#   1. ``plobi/mind/writer.py::MindWriter._commit`` refuses to commit unless
#      the Mind root is *itself* the git top-level (production guard).
#   2. This autouse fixture stubs ``_commit`` outright for every test, so even
#      a root that legitimately resolves as its own repo can't commit during a
#      test run. The file write still happens; only the git side-effect is gone.
#
# Tests that must exercise the real ``_commit`` (the top-level guard tests in
# ``tests/plobi/test_mind.py``) re-patch the captured original themselves.


@pytest.fixture(autouse=True)
def _mind_writer_never_commits(monkeypatch):
    """Disable ``MindWriter``'s git commit side-effect for every test."""
    try:
        from plobi.mind.writer import MindWriter
    except Exception:  # pragma: no cover — plobi import guarded elsewhere too
        return
    monkeypatch.setattr(
        MindWriter,
        "_commit",
        lambda self, root, paths: (True, "commit disabled in tests"),
    )


# ---------------------------------------------------------------------------
# plobi_constants 替身（裁定 80 测试卫生条款）
#
# 一批 tui_gateway 用例为了隔离，把整个 ``plobi_constants`` 换成 ``MagicMock()``，
# 只给 ``get_plobi_home`` 配了返回值。其余路径函数（``config_path_for_home`` /
# ``shared_root_for`` / ``get_config_path``）仍是裸 Mock，``Path(Mock)`` 因
# ``__fspath__`` 静默成相对路径，于是仓根长出 ``MagicMock/mock.config_path_for_home()/<id>``。
# 生产侧 ``_reject_mock_home`` 拦不到这一档——模块整个被替换了，守卫根本没被调用。
# 这里给出一个把这些函数都指向真实临时目录的替身，用例改用它即可。
# ---------------------------------------------------------------------------


@pytest.fixture()
def plobi_constants_stub():
    """工厂：造一个路径函数落到真实临时目录的 ``plobi_constants`` 替身。

    用法::

        with patch.dict("sys.modules", {"plobi_constants": plobi_constants_stub()}):
            ...

    传入的名字只作为临时目录末级名（``"/tmp/plobi_test"`` → ``<temp>/plobi_test``），
    避免 Windows 上 ``/tmp`` 被解释成盘根而写进 ``C:\\tmp``。
    """

    def _make(home: object = None):
        from pathlib import Path as _Path

        name = _Path(str(home)).name if home else "plobi_test"
        # 每个替身一份独立目录：多个用例文件原先共用 ``/tmp/plobi_test`` 这种同名目录，
        # 前一个文件写下的 config.yaml 会被后一个文件读到，造成跨文件串味（顺序依赖）。
        root = _Path(tempfile.mkdtemp(prefix=f"plobi_stub_{name}_"))

        def _shared_root_for(home: object):
            p = _Path(str(home))
            return p.parent.parent if p.parent.name == "profiles" else p

        def _config_path_for_home(home: object):
            p = _Path(str(home)) / "config.yaml"
            shared = _shared_root_for(p)
            if shared == p:
                return p
            candidate = shared / "config.yaml"
            return candidate if candidate.exists() else p

        stub = MagicMock()
        stub.get_plobi_home = lambda: root
        stub.get_plobi_dir = lambda: root
        stub.get_subprocess_home = lambda: root
        stub.get_config_path = lambda: _config_path_for_home(root)
        stub.config_path_for_home = _config_path_for_home
        stub.shared_root_for = _shared_root_for
        stub.display_plobi_home = lambda: str(root)
        stub.is_container = lambda: False
        return stub

    return _make


# ---------------------------------------------------------------------------
# 残留目录守卫（裁定 80 测试卫生条款的兜底）
#
# 2026-11-21 17:22 一次全量跑完，仓根多出 MagicMock/mock/<id>/config.yaml：
# 某个用例把 MagicMock() 当家目录了。Mock 实现了 __fspath__，于是
# Path(MagicMock()) 不报错、静默变成相对路径 MagicMock/mock/<id>，写盘就落在
# pytest 的 CWD 里。plobi_constants.config_path_for_home / shared_root_for 已加
# 类型守卫拦住主链，这里再兜一层：任何用例只要在 CWD 下造出 MagicMock/，整轮判红。
# ---------------------------------------------------------------------------


def pytest_sessionfinish(session, exitstatus):
    from pathlib import Path as _Path

    stray = _Path.cwd() / "MagicMock"
    if stray.exists():
        session.exitstatus = 1
        print(
            f"\n[残留目录守卫] CWD 下出现 {stray} —— 有用例把 Mock 当家目录写盘了。"
            " Mock 实现了 __fspath__，Path(MagicMock()) 会静默变成相对路径"
            " MagicMock/mock/<id>；请在该用例里改用 tmp_path 或真 PLOBI_HOME。"
        )
