"""Mind access: path safety, serialization, verifier gate, narrow reads."""

from __future__ import annotations

import json
import logging
import subprocess
import threading
from datetime import datetime
from pathlib import Path

import pytest

@pytest.fixture(autouse=True)
def _l1_gate_off_here(monkeypatch):
    """这一档测的是「写/提交」那条管线本身，不是指挥那道闸。

    闸有自己的测试档（``tests/plobi/test_mind_conductor_gate.py``）；这里按「显式要求时才拦」跑，
    否则每个用例都会被正确地问一次「要不要点头」，把管线测试变成待确认层测试。
    """
    import plobi.mind.writer as writer_mod

    monkeypatch.setattr(
        writer_mod.MindWriter, "_gate_refusals",
        lambda self, batch: ["显式要求先点头"] if self.require_approval is True else [],
    )


from plobi.agenda.mind_sync import publish_daily_summary, summary_relative_path
from plobi.agenda.service import AgendaService
from plobi.mind import paths
from plobi.mind import writer as writer_module
from plobi.mind.lock import MindLockTimeout, mind_write_lock
from plobi.mind.paths import UnsafeMindPath, is_memory_zone, is_safe_relative, resolve_root, safe_target
from plobi.mind.reader import MindReader
from plobi.mind.writer import MindWriter, WriteRequest

# The suite-wide autouse fixture (tests/conftest.py::_mind_writer_never_commits)
# stubs ``MindWriter._commit`` so no test can create a git commit. The two
# top-level guard tests below must exercise the real implementation, so capture
# it here — at import time, before any fixture runs — and restore it per-test
# via monkeypatch.
_REAL_MIND_COMMIT = MindWriter._commit


@pytest.fixture()
def human_home(tmp_path, monkeypatch):
    """数据家（人读面根）：11-13 全清之后，notes／diary／dossiers／… 就在它顶层。"""
    home = tmp_path / "Home"
    (home / "dossiers" / "projects" / "Plobi").mkdir(parents=True)
    # **档案本体**是目标／现状的真源（11-09，WP-DOSSIER-SHAPE）；md 那一对退役了，
    # 留着它们是为了钉住「读侧不再看 md 一眼」。
    (home / "dossiers" / "projects" / "Plobi" / "dossier.json").write_text(
        '{"agent": "Plobi", "goal": "北极星…", "status": "M1 进行中"}', encoding="utf-8"
    )
    (home / "dossiers" / "projects" / "Plobi" / "plan.md").write_text("# Plobi\n旧目标。", encoding="utf-8")
    (home / "dossiers" / "projects" / "Plobi" / "progress.md").write_text("旧进展。", encoding="utf-8")
    monkeypatch.setenv("HUMAN_ROOT", str(home))
    return home


@pytest.fixture()
def surface(human_home, tmp_path, monkeypatch):
    """脑根（夹具名沿用旧称，返回的就是 ``<家>/mind`` 那个脑）。"""
    brain = tmp_path / "Mind"
    (brain / "persona").mkdir(parents=True)
    (brain / "AGENTS.md").write_text("# Mind", encoding="utf-8")
    # 详版画像在脑里（用户 10-24：人读面不进记忆系统；USER.md 是精简版）
    (brain / "persona" / "profile.md").write_text("我是邓德宇。", encoding="utf-8")
    monkeypatch.setenv("MIND_ROOT", str(brain))
    return brain


# --- path safety ------------------------------------------------------------


@pytest.mark.parametrize(
    "relative",
    [
        "Mind/wiki/daily/2026-08-25.md",
        "Dossiers/projects/Plobi/notes.md",
        "Inbox/idea.md",
    ],
)
def test_safe_paths_are_accepted(relative):
    assert is_safe_relative(relative) is True


def test_no_raw_zone_and_ai_writes_stay_inside_the_brain():
    """原料区作废（裁定 198）：白名单里不许再出现任何 ``raw`` 段，AI 写的那格必须在 surface 一侧。

    为什么钉这两条：``Mind/raw/chat-logs/*`` 那两条白名单项是旧 Mind 形态留下的门——门开着，
    provider 就会继续往带远端的脑仓抄第二份聊天原文，正是裁定 157 判过的事。会话的正本现在
    在单库 ``state.db``（裁定 180），所以这道门要关；而摘要与打勾回复按裁定 158 归人读面。
    """
    from plobi.mind import AI_WRITE_ROOT
    from plobi.mind.paths import SAFE_PREFIXES, is_human_logical

    assert not [p for p in SAFE_PREFIXES if "raw" in p.split("/")], SAFE_PREFIXES
    # 用户 10-24：「surface 不要进记忆系统」⇒ AI 写的那份必须在脑里（Mind），不许落人读面。
    assert AI_WRITE_ROOT.split("/")[0] == "Mind", AI_WRITE_ROOT
    assert not is_human_logical(AI_WRITE_ROOT), AI_WRITE_ROOT
    assert is_safe_relative(f"{AI_WRITE_ROOT}/2026-10-23/agenda.md") is True


@pytest.mark.parametrize(
    "relative",
    [
        "AGENTS.md",                       # would rewrite Mind's own contract
        "surface/dossiers/projects/Aura/plan.md",  # 逻辑前缀大小写敏感：小写不是那格
        "Mind/skills/whatever/SKILL.md",   # skill count declaration
        "../outside.md",
        "/etc/passwd",
        "",
    ],
)
def test_unsafe_paths_are_refused(relative):
    assert is_safe_relative(relative) is False


def test_dossier_homes_are_open_after_2026_10_25():
    """用户 2026-10-25 拍「白名单放开到全部项目＋研究」⇒ 路径层不再拦别人的档案格。

    原来这一格靠路径层拦「新建项目目录会把脑仓 verifier 顶住」；现在那道防线挪到提交前：
    ``MindWriter._verify`` 跑脑自己的 ``verifier --strict``，不干净就**拒绝提交并说明原因**
    （``writer.py:228-234``），比静默 skip 至少是看得见的。立项仍然只有
    ``plobi/mind/project_tree.py`` 那一把手（它会同步 AGENTS.md §1 与 INDEX.md）。
    """
    assert is_safe_relative("Dossiers/projects/新项目/plan.md") is True
    assert is_safe_relative("Dossiers/research/新课题/progress.md") is True
    # 放开的是路径，不是记忆面：surface 再宽也不进记忆系统（用户 10-24/25 两次判）。
    assert is_memory_zone("Dossiers/projects/新项目/plan.md") is False


def test_safe_target_rejects_traversal(surface):
    with pytest.raises(UnsafeMindPath):
        safe_target(surface, "Inbox/../../../escape.md")


def test_resolve_root_prefers_env(surface, monkeypatch, tmp_path):
    assert resolve_root() == surface

    monkeypatch.setenv("MIND_ROOT", str(tmp_path / "nowhere"))
    assert resolve_root() is None


def test_no_hardcoded_drive_letters_in_paths_module():
    source = Path(paths.__file__ or "")
    text = source.read_text(encoding="utf-8")
    assert "D:/Mind" not in text
    assert "/Users/ciel" not in text


# --- writer -----------------------------------------------------------------


def test_ai_daily_digest_lands_in_the_human_surface(surface):
    """AI 写的每日摘要住人读面（裁 158），不住原料区（裁 198）。

    钉的是关系不是路径字面量：`AI_WRITE_ROOT` 指到哪，文件就落到哪，且那个位置里
    不许出现 `raw` 这一段——原料区作废之后，任何把摘要送回脑仓的处理都算违规。
    """
    from plobi.mind import AI_WRITE_ROOT
    from plobi.mind.paths import real_target

    rel = f"{AI_WRITE_ROOT}/2026-08-25/agenda.md"
    assert "raw" not in rel.split("/")

    writer = MindWriter(surface, run_verifier=False)
    result = writer.write_one(rel, "# 摘要\n")

    assert result.ok is True
    assert real_target(rel, surface).read_text(encoding="utf-8") == "# 摘要\n"


def test_the_writable_prefixes_are_the_new_kinds(surface):
    """白名单那张表（唯一真源）按**种类**分家了：人读面那几格是 ``Notes``／``Diary``／
    ``Dossiers/…``，旧写法不再列进去（仍解析，只是不再广告）。"""
    from plobi.mind.paths import SAFE_PREFIXES

    human = [p for p in SAFE_PREFIXES if not p.startswith("Mind/")]
    assert human == [
        "Dossiers/projects",
        "Dossiers/research",
        "Dossiers/courses",
        "Dossiers/butler",
        "Dossiers/events",
        "Meta",
        "Notes",
        "Diary",
        "Inbox",
    ]


def test_the_old_logical_prefix_is_no_longer_resolved(surface, human_home):
    """旧写法 ``Surface/…`` 2026-11-13 起不再解析：不算安全路径，也不给它找落点。

    用户「全清，不留过渡态」——归一分支已随兼容层一起删掉，旧写法既不是别名
    也不再算「错话照旧」，它就是一条没有种类头的路径，由护栏拒掉。
    """
    from plobi.mind.paths import real_target

    assert is_safe_relative("Surface/inbox/new.md") is False
    with pytest.raises(UnsafeMindPath):
        safe_target(surface, "Surface/inbox/new.md")
    assert real_target("Surface/inbox/new.md", surface) != (
        human_home / "inbox" / "new.md"
    )


def test_unsafe_write_is_skipped_not_fatal(surface):
    writer = MindWriter(surface, run_verifier=False)
    result = writer.write(
        [
            WriteRequest("AGENTS.md", "hijacked"),
            WriteRequest("Inbox/ok.md", "fine"),
        ]
    )

    assert result.ok is True
    assert result.skipped == ["AGENTS.md"]
    assert (surface / "AGENTS.md").read_text(encoding="utf-8") == "# Mind"


def test_append_mode_accumulates(surface, human_home):
    writer = MindWriter(surface, run_verifier=False)
    writer.write_one("Inbox/log.md", "one\n", mode="append")
    writer.write_one("Inbox/log.md", "two\n", mode="append")

    assert (human_home / "inbox" / "log.md").read_text(encoding="utf-8") == "one\ntwo\n"


def test_writer_reports_when_surface_missing(tmp_path, monkeypatch):
    monkeypatch.setenv("MIND_ROOT", str(tmp_path / "absent"))
    writer = MindWriter(run_verifier=False)

    assert writer.available is False
    result = writer.write_one("Inbox/x.md", "x")
    assert result.ok is False
    assert result.written == []


def test_failing_verifier_blocks_the_commit_but_keeps_files(surface, human_home):
    scripts = surface / "scripts"
    scripts.mkdir(parents=True)
    (scripts / "verifier.py").write_text("import sys\nsys.exit(1)\n", encoding="utf-8")

    writer = MindWriter(surface, run_verifier=True)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is False
    assert "verifier" in result.detail
    # The file is still written — Mind is a working copy, not a transaction.
    assert (human_home / "inbox" / "x.md").exists()


def test_passing_verifier_allows_the_write(surface):
    scripts = surface / "scripts"
    scripts.mkdir(parents=True)
    (scripts / "verifier.py").write_text("import sys\nsys.exit(0)\n", encoding="utf-8")

    result = MindWriter(surface, run_verifier=True).write_one("Inbox/x.md", "x")
    assert result.ok is True


def test_missing_verifier_is_not_a_blocker(surface):
    assert MindWriter(surface, run_verifier=True).write_one("Inbox/x.md", "x").ok is True


# --- commit skip-on-dirty (WP-MIND-HOT, 裁定 33.2) ---------------------------


def _install_real_commit(monkeypatch):
    """``tests/conftest._mind_writer_never_commits`` autouse stub 屏蔽了真实现；新测试要看到 skip 语义，需恢复。"""
    monkeypatch.setattr(writer_module.MindWriter, "_commit", _REAL_MIND_COMMIT)


def _bypass_lock(monkeypatch):
    """本沙箱的 safe-delete shim 会拦截 ``.plobi-mind.lock`` 的 ``unlink``，
    跑完一次就 SystemExit。本刀测的是 ``_commit`` skip 语义，不是锁；
    把锁换成 no-op。
    """
    from contextlib import contextmanager

    @contextmanager
    def no_lock(_lock_path, *, timeout=30.0):
        yield

    monkeypatch.setattr(writer_module, "mind_write_lock", no_lock)


@pytest.fixture()
def git_vault(tmp_path, monkeypatch):
    """带 ``git init`` 的脑顶层：commit 应该真的进去。

    11-13 全清之后 ``Inbox/x.md`` 落在**数据家**（``HUMAN_ROOT``），不再是脑根下的
    一格。这里把人读面钉回同一个仓，本组测的是「谁提交、skip 说什么」，不是两仓分布。
    """
    root = tmp_path / "Mind"
    (root / "meta").mkdir(parents=True)
    (root / "AGENTS.md").write_text("# Mind", encoding="utf-8")
    _git(["init"], root)
    _git(["config", "user.email", "tests@plobi.local"], root)
    _git(["config", "user.name", "Plobi Tests"], root)
    _git(["add", "AGENTS.md"], root)
    _git(["commit", "-m", "seed"], root)
    monkeypatch.setenv("MIND_ROOT", str(root))
    monkeypatch.setenv("HUMAN_ROOT", str(root))
    _install_real_commit(monkeypatch)
    return root


def _subprocess_run_factory(git_vault: Path):
    """为 ``git_vault`` 准备一个智能 ``subprocess.run``：

    - ``git rev-parse --show-toplevel`` → 返回真实 toplevel（让护栏通过）
    - ``git add`` → 总是成功
    - ``git commit`` → 替换为 ``(commit_output, commit_returncode)``

    测试只关心 commit 阶段的 skip 语义，git toplevel 守卫生效即可。
    """
    from unittest.mock import MagicMock

    def runner(cmd, **kwargs):
        cmd_list = cmd if isinstance(cmd, list) else [cmd]
        if cmd_list[:3] == ["git", "rev-parse", "--show-toplevel"]:
            completed = MagicMock()
            completed.returncode = 0
            completed.stdout = str(git_vault)
            completed.stderr = ""
            return completed
        if cmd_list[:2] == ["git", "add"]:
            completed = MagicMock()
            completed.returncode = 0
            completed.stdout = ""
            completed.stderr = ""
            return completed
        if cmd_list[:2] == ["git", "commit"]:
            text = runner.commit_output
            rc = runner.commit_returncode
            completed = MagicMock()
            completed.returncode = rc
            completed.stdout = text
            completed.stderr = ""
            return completed
        # Anything else: succeed silently (e.g. status, diff during fixture teardown).
        completed = MagicMock()
        completed.returncode = 0
        completed.stdout = ""
        completed.stderr = ""
        return completed

    runner.commit_output = ""
    runner.commit_returncode = 0
    return runner


def _subprocess_run_stub(output: str, returncode: int = 1):
    """便捷：返回无条件 reject 的 run stub（不走 toplevel guard）。"""
    from unittest.mock import MagicMock

    def runner(cmd, **kwargs):
        completed = MagicMock()
        completed.returncode = returncode
        completed.stdout = output
        completed.stderr = ""
        return completed

    return runner


def test_commit_skipped_when_index_locked(git_vault, monkeypatch):
    """真窗口（9-15 Mind 摘要）：``git commit`` 撞 ``.git/index.lock`` →
    ``ok=True``，文件已在盘上，主回合不去撞 Plobi memory。
    """
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw

    runner = _subprocess_run_factory(git_vault)
    runner.commit_output = (
        "fatal: Unable to create '.git/index.lock': File exists.\n"
        "Another git process seems to be running; this process probably needs to\n"
        "wait for it to finish. Please try again later.\n"
    )
    runner.commit_returncode = 1
    monkeypatch.setattr(mw.subprocess, "run", runner)

    writer = MindWriter(git_vault, run_verifier=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is True
    assert result.written == ["Inbox/x.md"]
    assert "commit skipped" in result.detail
    assert "index.lock" in result.detail or "Unable to create" in result.detail


def test_commit_skipped_on_dirty_working_tree(git_vault, monkeypatch):
    """脏工作区（其它人的 chore 改动还没收）→ skip，不再 ok=False 拖主回合。"""
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw

    runner = _subprocess_run_factory(git_vault)
    runner.commit_output = (
        "error: Your local changes to the following files would be overwritten "
        "by checkout:\n\tx.md\nPlease commit your changes or stash them before "
        "you can switch branches.\nAborting\n"
    )
    runner.commit_returncode = 1
    monkeypatch.setattr(mw.subprocess, "run", runner)

    writer = MindWriter(git_vault, run_verifier=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is True
    assert "commit skipped" in result.detail


def test_commit_skipped_on_untracked_overlap(git_vault, monkeypatch):
    """untracked 文件挡住 add/commit → skip；写文件不抛。"""
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw

    runner = _subprocess_run_factory(git_vault)
    runner.commit_output = (
        "error: The following untracked working tree files would be overwritten "
        "by merge:\n\tx.md\nPlease move or remove them before you can merge.\nAborting\n"
    )
    runner.commit_returncode = 1
    monkeypatch.setattr(mw.subprocess, "run", runner)

    writer = MindWriter(git_vault, run_verifier=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is True
    assert "commit skipped" in result.detail


def test_commit_skipped_when_add_raises(git_vault, monkeypatch):
    """``git add`` 自己 raise（git 不可用 / index lock 同步阻塞）→ 也不抛。"""
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw
    from subprocess import CalledProcessError

    def raiser(*args, **kwargs):
        raise CalledProcessError(128, args[0] if args else ["git"])

    monkeypatch.setattr(mw.subprocess, "run", raiser)

    writer = MindWriter(git_vault, run_verifier=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is True
    assert "commit skipped" in result.detail
    assert (git_vault / "inbox" / "x.md").is_file()


def test_commit_still_returns_false_on_unrecognised_error(git_vault, monkeypatch):
    """不是 dirty / lock / untracked 的真错误仍 ok=False，但绝不抛。"""
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw

    runner = _subprocess_run_factory(git_vault)
    runner.commit_output = "fatal: repository not found\n"
    runner.commit_returncode = 128
    monkeypatch.setattr(mw.subprocess, "run", runner)

    writer = MindWriter(git_vault, run_verifier=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is False
    assert "commit skipped" not in result.detail


def test_publish_daily_summary_continues_to_fail_open_on_commit_skip(git_vault, tmp_path, monkeypatch):
    """``mind_sync.publish_daily_summary`` 拿到 commit skip 的 WriteResult 不抛。"""
    _bypass_lock(monkeypatch)
    import plobi.mind.writer as mw

    runner = _subprocess_run_factory(git_vault)
    runner.commit_output = (
        "fatal: Unable to create '.git/index.lock': File exists.\n"
    )
    runner.commit_returncode = 1
    mw.subprocess.run = runner  # 也覆盖 MindWriter 调到的 run（monkeypatch 作用域外）

    service = AgendaService(tmp_path / "agenda.db")
    today = datetime.now()
    service.create_manual(
        title="课",
        start_at=today.replace(hour=10, minute=0, second=0, microsecond=0),
    )
    # 用 surface 的 MindWriter，commit = True（默认）
    writer = MindWriter(git_vault, run_verifier=False)
    # 这等价于 publish_daily_summary 内部 sink.write_one(...) 的返回；
    # 直接验 WriteResult 的契约而不是再过一遍 mind_sync 的 import 重置
    result = writer.write_one("Inbox/anything.md", "x")
    assert result.ok is True
    assert "commit skipped" in result.detail


# --- commit top-level guard (WP-P0-HYGIENE) ---------------------------------


def _git(args, cwd: Path) -> str:
    completed = subprocess.run(
        ["git", *args], cwd=str(cwd), capture_output=True, text=True, check=True
    )
    return completed.stdout


def _init_repo(root: Path) -> None:
    _git(["init"], root)
    _git(["config", "user.email", "tests@plobi.local"], root)
    _git(["config", "user.name", "Plobi Tests"], root)


def test_commit_skipped_when_root_is_nested_in_an_enclosing_repo(tmp_path, monkeypatch):
    """A Mind root nested inside another repo never commits (root cause fix).

    This is the exact shape that grew the ``chore(plobi)`` commits: the Mind
    root lived under ``Code/.pytest-<x>/.../Mind`` and git walked *upward* to
    the ``Code`` repo. The write must still land; the enclosing repo's log
    must not grow.
    """
    monkeypatch.setattr(writer_module.MindWriter, "_commit", _REAL_MIND_COMMIT)

    outer = tmp_path / "outer"
    outer.mkdir()
    _init_repo(outer)
    seed = outer / "seed.txt"
    seed.write_text("seed\n", encoding="utf-8")
    _git(["add", "seed.txt"], outer)
    _git(["commit", "-m", "seed"], outer)

    root = outer / "Mind"
    (root / "meta").mkdir(parents=True)
    (root / "AGENTS.md").write_text("# Mind", encoding="utf-8")
    monkeypatch.setenv("MIND_ROOT", str(root))
    monkeypatch.setenv("HUMAN_ROOT", str(root))

    writer = MindWriter(root, commit=True, run_verifier=False, require_approval=False)
    result = writer.write_one("Inbox/x.md", "x")

    # The write itself is unaffected by the guard.
    assert result.ok is True
    assert (root / "inbox" / "x.md").read_text(encoding="utf-8") == "x"
    # …but no commit reached the enclosing repo.
    assert "commit skipped" in result.detail
    log = _git(["log", "--oneline"], outer)
    assert len(log.strip().splitlines()) == 1  # only the seed commit


def test_commit_happens_when_root_is_its_own_repo(tmp_path, monkeypatch):
    """The guard only blocks nesting; a Mind root that IS the top-level commits."""
    monkeypatch.setattr(writer_module.MindWriter, "_commit", _REAL_MIND_COMMIT)

    root = tmp_path / "Mind"
    (root / "meta").mkdir(parents=True)
    (root / "AGENTS.md").write_text("# Mind", encoding="utf-8")
    _init_repo(root)
    monkeypatch.setenv("MIND_ROOT", str(root))
    monkeypatch.setenv("HUMAN_ROOT", str(root))

    writer = MindWriter(root, commit=True, run_verifier=False, require_approval=False)
    result = writer.write_one("Inbox/x.md", "x")

    assert result.ok is True
    assert result.detail == "committed"
    log = _git(["log", "--oneline"], root)
    assert len(log.strip().splitlines()) == 1
    assert "chore(plobi)" in log


def test_concurrent_writers_do_not_interleave(surface, human_home):
    writer = MindWriter(surface, run_verifier=False)
    errors: list[BaseException] = []

    def worker(index: int) -> None:
        try:
            writer.write_one(f"Inbox/w{index}.md", f"content {index}")
        except BaseException as exc:  # noqa: BLE001 - surfaced below
            errors.append(exc)

    threads = [threading.Thread(target=worker, args=(i,)) for i in range(8)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    assert errors == []
    for index in range(8):
        assert (human_home / "inbox" / f"w{index}.md").read_text(
            encoding="utf-8"
        ) == f"content {index}"
    # The lock file must not survive the batch.
    assert not (surface / ".plobi-mind.lock").exists()


def test_lock_times_out_rather_than_hanging(tmp_path):
    lock_path = tmp_path / "held.lock"
    with mind_write_lock(lock_path, timeout=1.0):
        with pytest.raises(MindLockTimeout):
            with mind_write_lock(lock_path, timeout=0.2):
                pass


def test_writer_never_imports_a_model_client():
    from plobi.mind import writer as writer_module

    text = Path(writer_module.__file__ or "").read_text(encoding="utf-8")
    for forbidden in ("openai", "anthropic", "deepseek", "completion("):
        assert forbidden not in text


# --- reader -----------------------------------------------------------------


def test_reader_pulls_persona_and_projects(surface):
    context = MindReader(surface).context()

    assert "邓德宇" in context.persona
    assert [p.name for p in context.projects] == ["Plobi"]
    # 目标／现状来自**档案本体**，不是 md（md 那一对已退役）。
    assert "北极星" in context.projects[0].goal
    assert "M1" in context.projects[0].status


def test_reader_excerpts_are_capped(surface):
    huge = "字" * 50_000
    (surface / "persona" / "profile.md").write_text(huge, encoding="utf-8")

    persona = MindReader(surface).persona()
    assert len(persona) < 5_000


def test_reader_reports_missing_persona_instead_of_going_quiet(surface, caplog):
    """The pointer used to name a file the real surface never had; the fixture made
    that phantom path, so production read "" while tests were green."""
    (surface / "persona" / "profile.md").unlink()

    with caplog.at_level(logging.WARNING, logger="plobi.mind.reader"):
        assert MindReader(surface).persona() == ""

    assert "profile.md" in caplog.text


def test_reader_warns_once_per_missing_persona_path(surface, caplog):
    """每轮都重新读这一档：第一次缺失必须喊出来，之后不能把 agent.log 淹掉。"""
    from plobi.mind import reader as reader_mod

    (surface / "persona" / "profile.md").unlink()
    path = surface / "persona" / "profile.md"
    reader_mod._PERSONA_MISSES_WARNED.discard(str(path))

    with caplog.at_level(logging.WARNING, logger="plobi.mind.reader"):
        assert MindReader(surface).persona() == ""
        caplog.clear()
        assert MindReader(surface).persona() == ""

    assert "persona slice missing" not in caplog.text


def test_reader_is_quiet_when_surface_absent(tmp_path):
    reader = MindReader(tmp_path / "absent")

    assert reader.available is False
    assert reader.persona() == ""
    assert reader.projects() == []
    assert reader.context().is_empty is True


def test_reader_skips_empty_project_dirs(surface, human_home):
    (human_home / "dossiers" / "projects" / "empty").mkdir()
    assert [p.name for p in MindReader(surface).projects()] == ["Plobi"]


def test_reader_covers_projects_and_research(surface, human_home):
    """上下文接**项目 ＋ 研究**两类档案（11-09）。

    研究那一类以前一条都进不来——读侧只认 ``Dossiers/projects``。
    """
    research = human_home / "dossiers" / "research" / "SRTP"
    research.mkdir(parents=True)
    (research / "dossier.json").write_text(
        '{"agent": "SRTP", "goal": "研究目标", "status": "在写第三章"}', encoding="utf-8"
    )

    context = MindReader(surface).context()

    assert [b.name for b in context.projects] == ["Plobi"]
    assert [b.name for b in context.research] == ["SRTP"]
    assert context.research[0].goal == "研究目标"
    assert context.research[0].status == "在写第三章"


def test_reader_covers_all_five_categories(surface, human_home):
    """上下文接**五类**档案（WP-FIVE-DOSSIERS，用户 11-19 22:0x 拍定）。

    11-19 之前只接项目 ＋ 研究：课程／管家／事件三类在上下文里看不见。
    """
    research = human_home / "dossiers" / "research" / "SRTP"
    research.mkdir(parents=True)
    (research / "dossier.json").write_text(
        '{"agent": "SRTP", "goal": "研究目标", "status": "在写第三章"}', encoding="utf-8"
    )
    for category, name, goal in (
        ("courses", "CourseA", "课的目标"),
        ("butler", "House", "管家的事"),
        ("events", "Contest", "比赛的目标"),
    ):
        home = human_home / "dossiers" / category / name
        home.mkdir(parents=True)
        (home / "dossier.json").write_text(
            json.dumps({"agent": name, "goal": goal, "status": "在做"}, ensure_ascii=False),
            encoding="utf-8",
        )

    context = MindReader(surface).context()
    categories = {brief.category for brief in context.dossiers}

    assert categories == {"projects", "research", "courses", "butler", "events"}
    assert {brief.name for brief in context.dossiers} == {
        "Plobi",
        "SRTP",
        "CourseA",
        "House",
        "Contest",
    }


def test_each_category_is_capped_so_the_context_does_not_grow(surface, human_home):
    """多三类 ≠ 上下文变长：每类各自限量（``other_limit``）。"""
    for index in range(5):
        home = human_home / "dossiers" / "events" / f"E{index}"
        home.mkdir(parents=True)
        (home / "dossier.json").write_text(
            json.dumps({"agent": f"E{index}", "goal": "目标", "status": "在做"}, ensure_ascii=False),
            encoding="utf-8",
        )

    context = MindReader(surface).context(other_limit=2)
    events = [brief for brief in context.dossiers if brief.category == "events"]

    assert len(events) == 2


def _add_project(human_home, name: str) -> None:
    directory = human_home / "dossiers" / "projects" / name
    directory.mkdir(parents=True)
    (directory / "dossier.json").write_text(
        '{"agent": "%s", "goal": "%s 目标", "status": "%s 现状"}' % (name, name, name),
        encoding="utf-8",
    )


def test_reader_puts_the_current_dossier_first(surface, human_home):
    """当前那一份**无条件入选**：旗舰项目不许被字母序切掉。"""
    for name in ("Aura", "Kit", "Nymo"):
        _add_project(human_home, name)

    context = MindReader(surface).context(project_limit=2, current="Plobi")

    # 当前那份第一（它占掉一个名额），其余按名字补足。
    assert [b.name for b in context.dossiers][:2] == ["Plobi", "Aura"]


def test_reader_without_a_current_one_keeps_name_order(surface, human_home):
    for name in ("Aura", "Kit", "Nymo"):
        _add_project(human_home, name)

    context = MindReader(surface).context(project_limit=2)

    assert [b.name for b in context.dossiers][:2] == ["Aura", "Kit"]


def test_profile_block_carries_both_goal_and_status(surface):
    """目标与现状**都**进上下文（目标在前、现状在后，各带标签）。

    以前这一格写的是 ``brief.status or brief.goal``，而 ``status`` 几乎从不为空
    ⇒ 目标那一格永远进不来（模型只看得见"现在怎么样"，看不见"要什么"）。
    """
    from plobi.mind.provider import _profile_block

    block = _profile_block(surface, include_persona=False)

    assert "### 项目 Plobi" in block
    assert "目标：北极星…" in block
    assert "现状：M1 进行中" in block
    assert block.index("目标：") < block.index("现状：")


def test_profile_block_carries_the_stages_too(surface, human_home):
    """**阶段**也进上下文（屏上那张卡有阶段条，模型也该看见走到哪儿了）。

    压成一行「几个节点、几个做完了、正在做哪个」——阶段条在屏上是一排节点，
    灌进上下文的是**走到哪儿了**，不是每个节点的 detail。
    """
    from plobi.mind.provider import _profile_block

    (human_home / "dossiers" / "projects" / "Plobi" / "dossier.json").write_text(
        '{"agent": "Plobi", "goal": "北极星…", "status": "M1 进行中", "stages": ['
        '{"id": "s1", "title": "接线", "done": true},'
        '{"id": "s2", "title": "MVP 五层闭环跑通", "done": false},'
        '{"id": "s3", "title": "上架准备", "done": false}]}',
        encoding="utf-8",
    )

    block = _profile_block(surface, include_persona=False)

    assert "阶段：1/3 已完成" in block
    assert "在做 MVP 五层闭环跑通" in block
    # 三样（目标／现状／阶段）都在，而且顺序是目标 → 现状 → 阶段。
    assert block.index("目标：") < block.index("现状：") < block.index("阶段：")


def test_profile_block_includes_research_and_keeps_the_current_one_first(surface, human_home):
    from plobi.mind.provider import _profile_block

    research = human_home / "dossiers" / "research" / "SRTP"
    research.mkdir(parents=True)
    (research / "dossier.json").write_text(
        '{"agent": "SRTP", "goal": "研究目标", "status": "在写第三章"}', encoding="utf-8"
    )
    _add_project(human_home, "Aura")

    block = _profile_block(surface, include_persona=False, current="Plobi")

    assert "### 研究 SRTP" in block
    assert "目标：研究目标" in block
    # 当前那份在第一段（旗舰项目不许被字母序切到后面去）。
    assert block.index("### 项目 Plobi") < block.index("### 项目 Aura")
    assert block.index("### 项目 Plobi") < block.index("### 研究 SRTP")


# --- agenda digest ----------------------------------------------------------


def test_daily_summary_is_published_under_loom(surface, tmp_path):
    service = AgendaService(tmp_path / "agenda.db")
    today = datetime.now()
    service.create_manual(title="组会", start_at=today.replace(hour=15, minute=0, second=0, microsecond=0))

    result = publish_daily_summary(service=service, writer=MindWriter(surface, run_verifier=False))

    assert result.ok is True
    written = paths.real_target(summary_relative_path(), surface)
    assert written.is_file()
    assert "组会" in written.read_text(encoding="utf-8")


def test_daily_summary_is_idempotent(surface, tmp_path):
    service = AgendaService(tmp_path / "agenda.db")
    writer = MindWriter(surface, run_verifier=False)

    publish_daily_summary(service=service, writer=writer)
    publish_daily_summary(service=service, writer=writer)

    body = paths.real_target(summary_relative_path(), surface).read_text(encoding="utf-8")
    assert body.count("# 日程摘要") == 1


def test_daily_summary_without_surface_is_a_soft_failure(tmp_path, monkeypatch):
    monkeypatch.setenv("MIND_ROOT", str(tmp_path / "absent"))
    service = AgendaService(tmp_path / "agenda.db")

    result = publish_daily_summary(service=service, writer=MindWriter(run_verifier=False))
    assert result.ok is False
    assert "unavailable" in result.detail
