"""外包工具的测（WP-L2-OUTSOURCE-ENTRY 判据 1/3/4 + 硬边界）。

全部离线：通道 `run_task` 一律注入假的，**不起真子进程、不花钱**。
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Dict, Tuple

import pytest

from plobi.delegation.offload import (
    ExternalAgent,
    FAIL_BLOCKED_BY_GATE,
    FAIL_NO_CHANNEL,
    FAIL_NOT_LOGGED_IN,
    FAIL_TIMEOUT,
    availability,
    selectable,
)
from tools import offload_tools as ot


@dataclass
class FakeChannelResult:
    agent: str = "codebuddy"
    cwd: str = "D:/Projects/Demo"
    permission_flags: Tuple[str, ...] = ("-y", "--permission-mode=bypassPermissions")
    sandboxed: bool = False
    exit_code: int | None = 0
    duration_s: float = 16.4
    argv: tuple = ()
    usage: Dict[str, Any] = field(default_factory=lambda: {"input_tokens": 56255, "output_tokens": 168})
    cost: float | None = None
    cost_status: str = "usage_reported_without_price"
    artifacts: tuple = ({"path": "D:/Projects/Demo/today.py"},)
    text: str = "done"
    ok: bool = True
    error: str = ""
    external_session: str = ""
    external_session_source: str = ""


@pytest.fixture
def roster_one_usable(monkeypatch):
    """一台"CodeBuddy 在、agy 没登录"的名册（这台 10-13 的真实形状）。"""
    real = ot._probe_logged_in

    def probe(name):
        return real(name) if name == "codebuddy" else False

    monkeypatch.setattr(ot, "_probe_logged_in", probe)
    return ot.agent_roster()


@pytest.fixture
def roster_agy_installed_but_not_logged_in(monkeypatch):
    """把名册钉成「agy 装着、但没登录」——**不随这台机器装没装漂**。

    名册里的两个事实各自有出处：``installed`` 来自 ``resolve_command()``
    （找不找得到那个命令），``logged_in`` 来自登录探针。这台 Windows 上 agy 装着，
    Linux CI 上没装 ⇒ 不钉住的话，同一句断言在两个平台上判的是两件不同的事。
    """
    import agent.external_offload as channel

    real_resolve = channel.resolve_command
    monkeypatch.setattr(
        channel,
        "resolve_command",
        lambda name: "agy-stub-binary" if name == "agy" else real_resolve(name),
    )
    monkeypatch.setattr(ot, "_probe_logged_in", lambda name: False)
    return ot.agent_roster()


class TestTheListNeverPretends:
    def test_unprobed_agent_is_listed_but_said_so(self, roster_agy_installed_but_not_logged_in):
        rows = {r["name"]: r for r in selectable(roster_agy_installed_but_not_logged_in)}

        assert rows["agy"]["can_use"] is False
        assert "没登录" in rows["agy"]["why_not"]

    def test_an_agent_that_is_not_installed_is_said_so(self, monkeypatch):
        """没装的那家：那句话是「没装」，不是「没登录」——两句不许混。

        （这一格按**当前环境**断言：这台机器上 agy 装着 ⇒ 上一格走「没登录」；
        没装 ⇒ 这一格走「没装」。判据都出自 ``availability()``，不许测试自己另判。）
        """
        import agent.external_offload as channel

        monkeypatch.setattr(channel, "resolve_command", lambda name: "")
        monkeypatch.setattr(ot, "_probe_logged_in", lambda name: False)

        rows = {r["name"]: r for r in selectable(ot.agent_roster())}

        assert rows["agy"]["can_use"] is False
        assert "没装" in rows["agy"]["why_not"]

    def test_status_and_availability_are_the_same_judgement(self, roster_one_usable):
        """判据 3：清单不许另造第二条判据——逐行对回 `availability()`。"""
        rows = {r["name"]: r for r in selectable(roster_one_usable)}

        for agent in roster_one_usable:
            usable, why = availability(agent)
            assert rows[agent.name]["can_use"] is usable
            assert rows[agent.name]["why_not"] == why

    def test_status_handler_agrees_with_the_roster(self, monkeypatch):
        monkeypatch.setattr(ot, "agent_roster", lambda: [])

        body = json.loads(ot._handle_status({}))

        assert body["agents"] == []
        assert "点了必失败" in body["note"]


class TestRefusalsAreSeparateSentences:
    @pytest.mark.parametrize("error, code", [
        ("agy did not finish within 900s", FAIL_TIMEOUT),
        ("external agent is not logged in", FAIL_NOT_LOGGED_IN),
        ("oauth2 token refresh failed", FAIL_NOT_LOGGED_IN),
        ("no drivable command on this machine", FAIL_NO_CHANNEL),
        ("cannot start agy.exe: refused", FAIL_NO_CHANNEL),
        ("refusing to offload inside the repository tree: Code", FAIL_BLOCKED_BY_GATE),
        ("cwd does not exist: D:/nope", FAIL_BLOCKED_BY_GATE),
    ])
    def test_each_failure_kind_maps_to_its_own_code(self, error, code):
        assert ot.classify_failure(error) == code

    def test_an_unknown_failure_is_not_forced_into_a_known_one(self):
        assert ot.classify_failure("exit 0 but no artifact was written") == ""

    def test_unusable_agent_is_refused_before_the_channel_is_touched(self, monkeypatch, roster_agy_installed_but_not_logged_in):
        def explode(*a, **k):
            raise AssertionError("不该起真子进程")

        monkeypatch.setattr(ot, "agent_roster", lambda: roster_agy_installed_but_not_logged_in)
        import agent.external_offload as channel
        monkeypatch.setattr(channel, "run_task", explode)

        body = json.loads(ot._handle_run({"task": "把这份报表整理成周报", "agent": "agy"}))

        assert body["ok"] is False and "没登录" in body["error"]
        assert body["asked"].startswith("把这份报表")


class TestASuccessfulOffloadReportsEverything:
    def _run(self, monkeypatch, tmp_path, result=None):
        captured: Dict[str, Any] = {}
        import agent.external_offload as channel

        def fake_run_task(task, *, cwd=None, agent=None, permission_mode=None, timeout=900.0,
                          reply_to="", session_id="", owners=(), title="", purpose="", session_title=""):
            captured.update({"task": task, "cwd": str(cwd), "agent": agent,
                             "permission_mode": permission_mode, "reply_to": reply_to})
            return result or FakeChannelResult()

        rows: list = []

        class FakeLedger:
            def append(self, row, *, brief):
                rows.append((row, brief))

        monkeypatch.setattr(channel, "run_task", fake_run_task)
        monkeypatch.setattr(channel, "default_workdir", lambda: tmp_path / "offload")
        monkeypatch.setattr(ot, "RoundLedger", FakeLedger)
        monkeypatch.setattr(ot, "agent_roster", _usable_roster)
        body = json.loads(ot._handle_run({"task": "把 demo 的 today.py 写完", "cwd": "D:/Projects/Demo"}))
        return body, captured, rows

    def test_payload_names_agent_directory_permission_and_product(self, monkeypatch, tmp_path):
        body, captured, _rows = self._run(monkeypatch, tmp_path)

        assert body["ok"] is True
        assert body["agent"] == "codebuddy"
        assert body["cwd"] == "D:/Projects/Demo"
        assert "bypassPermissions" in body["permission_flag"]
        assert body["artifacts"][0]["path"].endswith("today.py")
        assert len(body["artifacts"][0]["sha256_12"]) in (12, len("unreadable"))
        assert "交给 codebuddy" in body["report"] and "bypassPermissions" in body["report"]

    def test_the_dispatching_agent_becomes_the_reply_target(self, monkeypatch, tmp_path):
        """谁派的活，外包就回给谁（用户 2026-10-22：首席要真能开口）。

        身份只从运行时的 ``PLOBI_AGENT_ID`` 读——**工具参数里没有这一格**，那正是
        裁 185 要的：让模型填收件人身份等于让它替别人说话。
        """
        monkeypatch.setenv("PLOBI_AGENT_ID", "Sindri")
        _body, captured, _rows = self._run(monkeypatch, tmp_path)

        assert captured["reply_to"] == "Sindri"

    def test_no_identity_attaches_no_reply_target_and_says_nothing(self, monkeypatch, tmp_path):
        monkeypatch.delenv("PLOBI_AGENT_ID", raising=False)
        body, captured, _rows = self._run(monkeypatch, tmp_path)

        assert captured["reply_to"] == ""
        assert "reply_to" not in body, "没带把手时不提这一格，也不写「未知收件人」糊弄"

    def test_unmeasurable_money_stays_null_and_says_so(self, monkeypatch, tmp_path):
        body, _c, _r = self._run(monkeypatch, tmp_path)

        assert body["cost"] is None
        assert body["cost_status"] == "usage_reported_without_price"
        assert "未知" in body["report"], "算不出金额要写未知，不许写 0（R-073）"

    def test_every_run_writes_exactly_one_ledger_row(self, monkeypatch, tmp_path):
        _b, _c, rows = self._run(monkeypatch, tmp_path)

        assert len(rows) == 1
        row, brief = rows[0]
        assert row.agent == "codebuddy" and brief.startswith("把 demo")

    def test_a_zero_artifact_run_is_reported_with_the_channels_own_sentence(self, monkeypatch, tmp_path):
        bad = FakeChannelResult(ok=False, exit_code=0, artifacts=(),
                                error="exit 0 but no artifact was written — the agent did not actually do the work")
        body, _c, _r = self._run(monkeypatch, tmp_path, result=bad)

        assert body["ok"] is False
        assert "artifact" in body["raw_error"]
        assert body["error"], "失败必须有一句话，不能空着"

    def test_the_session_handle_rides_through_to_the_ledger_row(self, monkeypatch, tmp_path):
        """WP-OFFLOAD-SESSION-HANDLE 判据 4：通道读出来的那一个 id 要一路到台账行，
        中间不许有第二个解析处。"""
        good = FakeChannelResult(external_session="01a1248d-3b15-738e-977b-0b90cd206790",
                                 external_session_source="result.session_id")
        body, _c, rows = self._run(monkeypatch, tmp_path, result=good)

        assert body["external_session"] == good.external_session
        assert body["external_session_source"] == "result.session_id"
        row, _brief = rows[0]
        assert row.external_session == good.external_session
        assert row.external_session_source == good.external_session_source

    def test_a_run_without_a_handle_says_nothing_about_sessions(self, monkeypatch, tmp_path):
        """没值就不提：既不写"未知会话"，也不把空串塞回给模型当可跳的标识。"""
        body, _c, rows = self._run(monkeypatch, tmp_path)

        assert "external_session" not in body and "external_session_source" not in body
        assert rows[0][0].external_session == ""

    def test_an_old_shaped_channel_result_does_not_break_the_mapping(self):
        """契约：字段带默认值，旧形状（没有这两格）照样映射成空，不是抛异常。"""

        class LegacyResult:
            agent = "agy"
            cwd = "D:/Projects/Demo"
            permission_flags = ()
            artifacts = ()
            usage = {}
            cost = None
            cost_status = "no_usage_reported"
            duration_s = 1.0
            ok = True
            error = ""

        row = ot.to_ledger_result(LegacyResult())

        assert row.external_session == "" and row.external_session_source == ""


def _usable_roster():
    from plobi.delegation.offload import ExternalAgent

    return [ExternalAgent(name="codebuddy", installed=True, logged_in=True,
                          channel_ready=True, permission_flag="-y --permission-mode=bypassPermissions",
                          capabilities={"writes": True})]


class TestOptInAndPolicy:
    def test_offload_toolset_exists_and_is_not_reachable_by_default(self):
        from toolsets import TOOLSETS, _PLOBI_CORE_TOOLS

        assert "offload" in TOOLSETS
        assert set(TOOLSETS["offload"]["tools"]) == {
            "external_offload_status",
            "external_offload_run",
            "external_sessions_scan",
            "external_sessions_mark",
            "external_sessions_delete",
            "external_sessions_archive",
            "external_sessions_rename",
            # 11-08 补：三枚通用原子会话工具原先只挂在运行期注册表上，
            # 静态表漏了它们 ⇒ quiet 那种进程看不见（与上面那七枚同一个理由）。
            "external_session_send",
            "external_session_model",
            "external_session_permission",
        }
        for name in TOOLSETS["offload"]["tools"]:
            assert name not in _PLOBI_CORE_TOOLS, "进了核心包就等于默认开（裁定 78）"
        assert not [k for k, v in TOOLSETS.items() if "offload" in (v.get("includes") or [])], \
            "别的 toolset include 它 = 换个口子默认开"

    def test_missing_cwd_does_not_land_on_the_system_drive(self, monkeypatch, tmp_path):
        """不传 cwd 时落到 Plobi 家那一档（这台 D 盘），不许悄悄写进 C 盘临时区。"""
        captured = {}
        import agent.external_offload as channel

        monkeypatch.setattr(channel, "run_task",
                            lambda task, **kw: captured.update(cwd=str(kw.get("cwd"))) or FakeChannelResult())
        monkeypatch.setattr(channel, "default_workdir", lambda: tmp_path / "plobi-home-offload")
        monkeypatch.setattr(ot, "RoundLedger", lambda *a, **k: type("L", (), {"append": lambda s, r, *, brief: None})())
        monkeypatch.setattr(ot, "agent_roster", _usable_roster)

        ot._handle_run({"task": "x"})

        # 契约是"没给 cwd 就交给 default_workdir()"——那一格才是策略真源：
        # 它落 Plobi 家（这台 D 盘），不是 tempfile.gettempdir()（C 盘），
        # 见 agent/external_offload.py::default_workdir 的注释。
        assert captured["cwd"] == str(tmp_path / "plobi-home-offload")


def test_the_offload_toolset_lists_all_four_tools_statically():
    """只挂在运行期注册表上，quiet 那种没触发工具发现的进程就看不见它们（10-27 实测）。"""
    from toolsets import get_toolset

    tools = set(get_toolset("offload", include_registry=False)["tools"])

    assert {
        "external_offload_status",
        "external_offload_run",
        "external_sessions_scan",
        "external_sessions_mark",
    } <= tools


def test_the_offload_toolset_also_lists_the_three_atomic_session_tools():
    """11-08 补：三枚**通用原子**会话工具（说得上话／记模型／记权限档）同样只挂在运行期
    注册表上 ⇒ 静态表漏了它们，quiet 那种进程看不见（与上面那四枚同一个理由）。"""
    from toolsets import get_toolset

    tools = set(get_toolset("offload", include_registry=False)["tools"])

    assert {
        "external_session_send",
        "external_session_model",
        "external_session_permission",
    } <= tools


# ── 登录探针：三态（11-08）────────────────────────────────────────────────


def test_login_probe_has_three_states(monkeypatch, tmp_path):
    """True ／ False（真没登录）／ None（**探不到，不判成不能**）。

    第三态是 11-08 补的：以前没登记落点的那几家一律返回 False ⇒ cline／gemini／opencode
    被误判成「没登录」，三个已装好的目标白扔。
    """
    present = tmp_path / "token.json"
    present.write_text("{}", encoding="utf-8")
    missing = tmp_path / "absent.json"
    monkeypatch.setattr(ot, "_LOGIN_EVIDENCE", {
        "present": (str(present),),
        "missing": (str(missing),),
    })

    assert ot._probe_logged_in("present") is True
    assert ot._probe_logged_in("missing") is False
    assert ot._probe_logged_in("not-registered") is None


def test_the_login_evidence_table_points_at_the_real_paths():
    """agy 的 OAuth 不在 `~/.agy/`：它落在 `~/.gemini/antigravity-cli/antigravity-oauth-token`。

    旧表指的那两个路径这台没有 ⇒ agy 恒判「未登录」——一个已装好、已登录、能跑的目标被白扔。

    **11-08 21:5x 升级**：光有文件 ≠ 登上了（agy 的 OAuth 过期 ⇒ 真跑回
    `Authentication required`）⇒ 这一条要**带那一个过期字段**，
    于是落点写成 `json-expiry:<路径>#token.expiry`。
    """
    agy = ot._LOGIN_EVIDENCE["agy"]
    assert len(agy) == 1
    assert agy[0].startswith("json-expiry:"), "要带那一个过期字段"
    assert "antigravity-oauth-token" in agy[0], "落点仍是那个真实路径"
    assert agy[0].endswith("#token.expiry")
    assert "gemini" in ot._LOGIN_EVIDENCE
    assert "cline" in ot._LOGIN_EVIDENCE


def test_the_vendors_we_cannot_tell_are_none_not_false():
    """opencode ／ kiro：盘上找不到它们的凭据落点。

    「我们没核到」≠「它没登录」⇒ 判 None（`availability()` 只看 False 才拦），
    不判 False——那会把两个已装好的目标从清单里抹掉。
    """
    for name in ("opencode", "kiro"):
        assert name not in ot._LOGIN_EVIDENCE
        assert ot._probe_logged_in(name) is None


# ── 登录证据的两类新前缀：环境变量与系统凭据库（11-08）───────────────────────

def test_login_evidence_reads_environment_variables(monkeypatch):
    """`env:<变量名>`：官方 `copilot login --help` 写明这三条是它的登录途径之一。

    有值就是登上了；没有就是没走这条途径（这一条可判 ⇒ 判 False，不判 None）。
    """
    monkeypatch.setattr(ot, "_LOGIN_EVIDENCE", {"envonly": ("env:PLOBI_TEST_TOKEN",)})

    monkeypatch.delenv("PLOBI_TEST_TOKEN", raising=False)
    assert ot._probe_logged_in("envonly") is False

    monkeypatch.setenv("PLOBI_TEST_TOKEN", "x")
    assert ot._probe_logged_in("envonly") is True


def test_login_evidence_reads_the_windows_credential_store(monkeypatch):
    """`cred:<子串>`：OAuth token 落在系统凭据库里（这台是 Windows 凭据管理器）。

    **判不了就判 None**：把「这台判不了」说成「它没登录」，是把一个已登录的目标冤枉掉。
    """
    monkeypatch.setattr(ot, "_LOGIN_EVIDENCE", {"credonly": ("cred:copilot",)})

    monkeypatch.setattr(ot, "_windows_credential_hits", lambda needle: None)
    assert ot._probe_logged_in("credonly") is None

    monkeypatch.setattr(ot, "_windows_credential_hits", lambda needle: True)
    assert ot._probe_logged_in("credonly") is True

    monkeypatch.setattr(ot, "_windows_credential_hits", lambda needle: False)
    assert ot._probe_logged_in("credonly") is False


def test_a_non_empty_credentials_folder_is_not_logged_in():
    """目录里有过痕迹 ≠ 登上了（10-22 实测：qoder／codebuddy 的目录里有东西，
    同一刻 Qoder CLI 自己回的却是「Not logged in · Please run /login」）。

    所以「目录非空」只当**有过痕迹**，既不判 True 也不判 False ⇒ 探不到（None）。
    """
    import tempfile
    from pathlib import Path

    folder = Path(tempfile.mkdtemp()) / "local_storage"
    folder.mkdir()
    (folder / "something.json").write_text("{}", encoding="utf-8")

    monkey = {"codebuddy": (str(folder),)}
    original = ot._LOGIN_EVIDENCE
    ot._LOGIN_EVIDENCE = {**original, **monkey}
    try:
        assert ot._probe_logged_in("codebuddy") is None
    finally:
        ot._LOGIN_EVIDENCE = original


def test_copilot_is_judged_by_credential_and_token_while_kilo_is_judged_by_its_auth_file():
    """copilot 的登录痕迹**不在文件里**（凭据库 + 三个环境变量）⇒ 登记那四条。

    kilo 的痕迹在 `kilo auth list` 自己打印的那个文件上（`~/.local/share/kilo/auth.json`）。
    ⚠️ 11-08 真跑改过一次判：原先按「它有免费模型层」判成探不到（None），真派活时它回的是
    `PAID_MODEL_AUTH_REQUIRED`——**连免费层也要账号** ⇒ 它是「真没登录」，该判 False。
    """
    assert ot._LOGIN_EVIDENCE["copilot"] == (
        "env:COPILOT_GITHUB_TOKEN", "env:GH_TOKEN", "env:GITHUB_TOKEN", "cred:copilot",
    )
    assert ot._LOGIN_EVIDENCE["kilo"] == ("~/.local/share/kilo/auth.json",)


# ── 默认那家（WP-GUEST-CALL-ATOMIC，11-15） ─────────────────────────────────


class TestTheDefaultGuestIsTheOneThatActuallyWorks:
    """「留空＝用默认那家」＝**本机真正可用的那一家**，不是写死的一家。

    写死那家（原先是 CodeBuddy）的后果：本机装的不是它 ⇒ 必然失败，而且那句错把
    用户引向一个他**没装**的东西。
    """

    def test_the_default_is_the_first_guest_that_can_use(self, monkeypatch):
        from plobi.delegation.offload import ExternalAgent

        roster = [
            ExternalAgent(name="codebuddy", installed=False, channel_ready=False),
            ExternalAgent(name="qoder", installed=True, logged_in=True, channel_ready=True),
        ]
        monkeypatch.setattr(ot, "agent_roster", lambda: roster)

        name, why_not = ot.default_guest()

        assert name == "qoder"
        assert why_not == ""

    def test_a_guest_that_is_installed_but_not_logged_in_is_not_the_default(self, monkeypatch):
        from plobi.delegation.offload import ExternalAgent

        roster = [ExternalAgent(name="agy", installed=True, logged_in=False, channel_ready=True)]
        monkeypatch.setattr(ot, "agent_roster", lambda: roster)

        name, why_not = ot.default_guest()

        assert name == ""
        assert "agy" in why_not and "没登录" in why_not

    def test_with_nothing_installed_the_sentence_says_so(self, monkeypatch):
        monkeypatch.setattr(ot, "agent_roster", lambda: [])

        name, why_not = ot.default_guest()

        assert name == ""
        assert "没有装" in why_not

    def test_run_without_agent_hands_it_to_the_usable_guest(self, monkeypatch, tmp_path):
        """**判据 1**：不带 agent 参数调一次 ⇒ 交出去的是那台真能用的。"""
        import agent.external_offload as channel
        from plobi.delegation.offload import ExternalAgent

        captured: Dict[str, Any] = {}

        def fake_run_task(task, *, cwd=None, agent=None, permission_mode=None, timeout=900.0,
                          reply_to="", session_id="", owners=(), title="", purpose="", session_title=""):
            captured["agent"] = agent
            return FakeChannelResult(agent=agent or "")

        class FakeLedger:
            def append(self, row, *, brief):
                pass

        roster = [
            ExternalAgent(name="codebuddy", installed=False, channel_ready=False),
            ExternalAgent(name="qoder", installed=True, logged_in=True, channel_ready=True,
                          permission_flag="--permission-mode=bypass_permissions"),
        ]
        monkeypatch.setattr(channel, "run_task", fake_run_task)
        monkeypatch.setattr(channel, "default_workdir", lambda: tmp_path / "offload")
        monkeypatch.setattr(ot, "RoundLedger", FakeLedger)
        monkeypatch.setattr(ot, "agent_roster", lambda: roster)

        body = json.loads(ot._handle_run({"task": "把 demo 的 today.py 写完",
                                          "cwd": "D:/Projects/Demo"}))

        assert captured["agent"] == "qoder"
        assert body["agent"] == "qoder"

    def test_run_without_agent_and_without_any_guest_says_it_in_plain_words(self, monkeypatch):
        monkeypatch.setattr(ot, "agent_roster", lambda: [])

        body = json.loads(ot._handle_run({"task": "把 demo 的 today.py 写完"}))

        assert body["ok"] is False
        assert "没有装" in body["error"]
        assert "codebuddy" not in body["error"], "不许把用户引向一台他没装的软件"

    def test_a_named_guest_still_wins_over_the_default(self, monkeypatch, tmp_path):
        """点名的那家照旧优先（**别顺手把点名也改了**）。"""
        import agent.external_offload as channel
        from plobi.delegation.offload import ExternalAgent

        captured: Dict[str, Any] = {}

        def fake_run_task(task, *, cwd=None, agent=None, permission_mode=None, timeout=900.0,
                          reply_to="", session_id="", owners=(), title="", purpose="", session_title=""):
            captured["agent"] = agent
            return FakeChannelResult(agent=agent or "")

        class FakeLedger:
            def append(self, row, *, brief):
                pass

        roster = [ExternalAgent(name="codebuddy", installed=True, logged_in=True,
                                channel_ready=True)]
        monkeypatch.setattr(channel, "run_task", fake_run_task)
        monkeypatch.setattr(channel, "default_workdir", lambda: tmp_path / "offload")
        monkeypatch.setattr(ot, "RoundLedger", FakeLedger)
        monkeypatch.setattr(ot, "agent_roster", lambda: roster)

        body = json.loads(ot._handle_run({"task": "写完 today.py", "agent": "codebuddy"}))

        assert captured["agent"] == "codebuddy"
        assert body["agent"] == "codebuddy"


class TestTheChannelDoesNotGuessAGuest:
    """通道那侧：**认不出的家不许静默落到别家**（同一个口径，两处都要守）。"""

    def test_build_argv_refuses_an_unknown_guest(self):
        import agent.external_offload as channel

        with pytest.raises(ValueError) as excinfo:
            channel.build_argv("nope", "nope.exe", "干活", (), ())

        assert "nope" in str(excinfo.value)

    def test_the_cli_without_agent_uses_the_usable_guest(self, monkeypatch, capsys):
        import agent.external_offload as channel

        captured: Dict[str, Any] = {}

        class _Result(FakeChannelResult):
            def as_dict(self):
                return {"ok": True, "agent": captured.get("agent", "")}

        def fake_run_task(task, *, cwd=None, agent="", permission_mode=None, timeout=900.0,
                          reply_to="", session_id="", owners=(), title="", purpose="", session_title=""):
            captured["agent"] = agent
            return _Result(agent=agent or "")

        monkeypatch.setattr(channel, "run_task", fake_run_task)
        monkeypatch.setattr(ot, "default_guest", lambda: ("qoder", ""))

        code = channel.main(["--task", "干点活"])

        assert code == 0
        assert captured["agent"] == "qoder"

    def test_the_cli_without_any_guest_says_so_and_stops(self, monkeypatch, capsys):
        import agent.external_offload as channel

        monkeypatch.setattr(ot, "default_guest",
                            lambda: ("", "本机一台外部 AI 软件都没有装：先装一台再来派活。"))

        code = channel.main(["--task", "干点活"])

        assert code == 2
        assert "没有装" in capsys.readouterr().out


class TestTheRosterIsDecidable:
    """名册要能让 Principal **自己挑**：每家一行、格子齐、值可空但键必须在。

    以前 status 只回 `name / can_use / why_not / capabilities` —— 一串 id 摆在那儿，
    挑软件只能按名字眼熟程度猜，还猜不出"派完能不能接着说话"。下面几条钉住这件事。
    """

    #: 挑一家之前必须看到的格子。
    REQUIRED = ("label", "blurb", "blurb_source", "offloadable", "legs", "resumable", "session_source")

    def test_every_row_carries_the_same_keys(self, monkeypatch):
        agent = ExternalAgent(
            name="codebuddy", installed=True, logged_in=True, channel_ready=True,
            permission_flag="-y", capabilities={}, allowed=True,
        )
        monkeypatch.setattr(ot, "agent_roster", lambda: [agent])

        row = json.loads(ot._handle_status({}))["agents"][0]

        for key in self.REQUIRED:
            assert key in row, f"status 少了 {key}：Principal 没法判断这一家能干什么"
        # 写过的描述必须真递出去，不能只在表里躺着
        assert row["label"] == "CodeBuddy"
        assert row["blurb"]
        assert "cli" in row["legs"]

    def test_every_vendor_with_a_session_reader_says_what_it_is(self):
        """**能读会话的那几家，必须写过一句人话**——新接一家会话腿忘了写描述，这条红。"""
        facts = ot._vendor_facts()
        silent = [k for k, v in facts.items() if v["session_source"] and not v["blurb"]]

        assert silent == []

    def test_the_facts_cover_the_whole_source_table(self):
        """能力位从真源反射 ⇒ 真源几家就该有几家，一个都不许漏（漏了就是手抄名单）。"""
        from agent.vendor_registry import VENDOR_ROWS

        facts = ot._vendor_facts()

        assert set(facts) == {row.id for row in VENDOR_ROWS}
        for vendor, piece in facts.items():
            assert piece["label"], vendor
            assert isinstance(piece["legs"], list) and piece["legs"], vendor
            assert isinstance(piece["offloadable"], bool), vendor
            assert isinstance(piece["resumable"], bool), vendor

    def test_every_vendor_in_the_roster_says_what_it_is(self):
        """**一家都不许没描述**——名册要平行平等、Principal 自己挑，就不能让它按名字眼熟去猜。

        新加一家 provider 忘了写一句：这里红（不是让它在屏上悄悄空着）。
        """
        facts = ot._vendor_facts()
        silent = [vendor for vendor, piece in facts.items() if not piece["blurb"]]

        assert silent == [], silent

    def test_the_reader_can_tell_which_blurb_was_measured_here(self):
        """**实测的**与**照官方公开信息写的**必须分得开，且各自不许跑出真源那一格。

        实测那几家的词在 `external_capabilities.VENDORS[..].blurb`；
        其余照官方注册表／包元数据写的那几句在真源表 `VendorRow.blurb`。
        工具层夹带私货（自己另编一句、或把公开的冒充实测）⇒ 这条红。
        """
        from agent.vendor_registry import VENDOR_ROWS
        from plobi.delegation.external_capabilities import capabilities

        facts = ot._vendor_facts()
        rows = {row.id: row for row in VENDOR_ROWS}

        for vendor, piece in facts.items():
            assert piece["blurb_source"] in ("measured", "public"), vendor
            if piece["blurb_source"] == "measured":
                spec = capabilities(vendor)
                assert spec is not None and piece["blurb"] == spec.blurb, vendor
            else:
                assert piece["blurb"] == rows[vendor].blurb, vendor


class TestTheAcpLedgerGetsTheDispatch:
    """派进纯 ACP 客席的那趟，号得回到我们自己账上（不然会话面看不见它）。"""

    SID = "7f3c1a2e-9b44-4d0e-8a51-2c6f1d5e9a30"

    def _dispatch(self, monkeypatch, tmp_path, *, source="acp.sessionId", agent="goose",
                  session=None):
        import agent.external_offload as channel
        from plobi.delegation import acp_ledger
        from plobi.delegation.offload import ExternalAgent

        monkeypatch.setenv(acp_ledger.ENV_LEDGER, str(tmp_path / "acp_sessions.json"))

        def fake_run_task(task, *, cwd=None, agent=None, permission_mode=None, timeout=900.0,
                          reply_to="", session_id="", owners=(), title="", purpose="", session_title=""):
            result = FakeChannelResult(agent=agent or "", text="算完了",
                                       external_session=self.SID if session is None else session,
                                       external_session_source=source)
            result.reply = "算完了"
            result.resumed = False
            return result

        class FakeLedger:
            def append(self, row, *, brief):
                pass

        roster = [ExternalAgent(name=agent, installed=True, logged_in=True, channel_ready=True)]
        monkeypatch.setattr(channel, "run_task", fake_run_task)
        monkeypatch.setattr(channel, "default_workdir", lambda: tmp_path / "offload")
        monkeypatch.setattr(ot, "RoundLedger", FakeLedger)
        monkeypatch.setattr(ot, "agent_roster", lambda: roster)

        return acp_ledger, ot._handle_run({"task": "算一下这批", "agent": agent,
                                           "cwd": "D:/Projects/Demo"})

    def test_a_pure_acp_dispatch_leaves_a_line_we_can_show_and_reopen(self, monkeypatch, tmp_path):
        acp_ledger, _body = self._dispatch(monkeypatch, tmp_path)

        rows = acp_ledger.as_sessions()

        assert [(row["vendor"], row["id"]) for row in rows] == [("goose", self.SID)]
        assert rows[0]["project"] == "D:/Projects/Demo"
        assert rows[0]["turns"] == 1, "回来的那句话要落进这一行，不然下次接不上话头"
        assert rows[0]["resume_state"] == acp_ledger.RESUME_UNKNOWN, "还没试过续，不许先说能续"

    def test_a_vendor_whose_library_we_can_read_gets_no_ghost_line(self, monkeypatch, tmp_path):
        """codebuddy 的会话本来就落在人家库里，扫得到——**别在这儿再记一条重影**。"""
        acp_ledger, _body = self._dispatch(monkeypatch, tmp_path, source="", agent="codebuddy")

        assert acp_ledger.as_sessions() == []

    def test_a_cli_leg_that_hands_back_a_number_is_still_ours_to_keep(self, monkeypatch, tmp_path):
        """11-22 实测 qwen：走 CLI 腿、号从 `result.session_id` 回来——照样得进账。"""
        acp_ledger, _body = self._dispatch(monkeypatch, tmp_path,
                                          source="result.session_id", agent="goose")

        rows = acp_ledger.as_sessions()

        assert [(row["vendor"], row["id"]) for row in rows] == [("goose", self.SID)]

    def test_no_number_means_nothing_to_keep(self, monkeypatch, tmp_path):
        """它没交回会话号（空串是读数，不是失败）⇒ 账上没这一行，别编一个。"""
        acp_ledger, _body = self._dispatch(monkeypatch, tmp_path, source="", agent="goose",
                                          session="")

        assert acp_ledger.as_sessions() == []


class TestSpeakingToALedgerSession:
    """台账上有号 ⇒ 说话这条路放行；没号 ⇒ 照旧照实说这家不能发。"""

    SID = "7f3c1a2e-9b44-4d0e-8a51-2c6f1d5e9a30"

    def _prep(self, monkeypatch, tmp_path):
        from plobi.delegation import acp_ledger, external_sessions

        monkeypatch.setenv(acp_ledger.ENV_LEDGER, str(tmp_path / "acp_sessions.json"))
        monkeypatch.setattr(ot, "_agent_identity", lambda: "agent-a")
        monkeypatch.setattr(external_sessions, "send_for_agent",
                            lambda *a, **k: {"ok": True, "data": {"reply": "好"}})

        return acp_ledger

    def test_the_table_alone_would_have_blocked_it(self):
        """前提摆在这儿：能力表里 goose 本来没有 `send` 这一条腿。"""
        assert ot.supports("goose", "send") is False

    def test_a_ledger_session_can_be_spoken_to(self, monkeypatch, tmp_path):
        acp_ledger = self._prep(monkeypatch, tmp_path)
        acp_ledger.record("goose", self.SID, project="D:/Projects/Demo", title="算一下这批")

        body = json.loads(ot._handle_send({"vendor": "goose", "id": self.SID,
                                           "text": "接着说"}))

        assert body["ok"] is True

    def test_without_a_line_it_still_says_this_one_cannot_be_spoken_to(self, monkeypatch, tmp_path):
        self._prep(monkeypatch, tmp_path)

        body = json.loads(ot._handle_send({"vendor": "goose", "id": self.SID,
                                           "text": "接着说"}))

        assert body["ok"] is False
        assert "还没从 Plobi 派过活" in body["error"], "说清怎么才有的接，别糊一句不认识"
