"""瞬时读失败不能被当成「YAML 坏掉」（0.3.6 / A3）。

Regression 背景：``D:\\Data\\AppData\\Plobi\\logs`` 在 11-12 ~ 11-29 累计 43 次

    plobi config: Failed to parse ...\\config.yaml: [Errno 22] Invalid argument.
    Falling back to default config — every user override ... is being IGNORED.
    Fix the YAML and restart. A copy of the corrupted file was saved to
    config.yaml.corrupt.20261129-194403.bak.

现场核查：``config.yaml`` 本身能正常打开、YAML 合法、没有任何 traceback——
所谓「corrupted」的文件根本是好的。真实原因是另一条写路径（``config set`` /
会话落盘）在 replace 期间短暂持有文件，Windows 把读拿到 ``ERROR_INVALID_PARAMETER``
(87)，Python 映射成 ``OSError: [Errno 22]``。旧逻辑把它归到「解析失败」分支，
一次性造成两个错误后果：复制了一份完全正常的 ``.corrupt.bak``，并让用户去修
一段并不存在的语法错误。

这里钉住三件事：
1. 瞬时 errno 有界重试，读窗口过去就能正常拿到配置；
2. 真正的持续 I/O 失败也不快照文件、不喊「fix the YAML」；
3. 真正的 YAML 语法错误仍然照旧备份 + 告警（回归保护，别把闸门拆了）。
"""
import sys

import pytest

import plobi_cli.config as config_mod


@pytest.fixture(autouse=True)
def _clean_warn_cache():
    """每个用例从干净的告警去重集开始，用例之间不串味。"""
    config_mod._CONFIG_PARSE_WARNED.clear()
    yield
    config_mod._CONFIG_PARSE_WARNED.clear()


def _errno22() -> OSError:
    exc = OSError(22, "Invalid argument")
    exc.errno = 22
    return exc


def _fake_open(real_open, path, failures: list):
    """返回一个 open：对 ``path`` 前 N 次抛 ``failures`` 里的事，之后放行。"""
    target = str(path)

    def opener(file, *args, **kwargs):
        if str(file) == target and failures:
            raise failures.pop(0)
        return real_open(file, *args, **kwargs)

    return opener


class TestTransientClassification:
    @pytest.mark.parametrize(
        "exc",
        [
            _errno22(),
            OSError(13, "Permission denied"),
            OSError(32, "Broken pipe"),
        ],
        ids=["EINVAL-22", "EACCES-13", "EPIPE-32"],
    )
    def test_transient_errnos_recognized(self, exc):
        assert config_mod._is_transient_config_read_error(exc) is True

    def test_windows_error_87_recognized(self):
        exc = OSError(22, "Invalid argument")
        exc.errno = None
        exc.winerror = 87
        assert config_mod._is_transient_config_read_error(exc) is True

    @pytest.mark.parametrize(
        "exc",
        [
            FileNotFoundError(2, "No such file or directory"),
            ValueError("not an OSError at all"),
            OSError(28, "No space left on device"),
        ],
        ids=["ENOENT-2", "ValueError", "ENOSPC-28"],
    )
    def test_non_transient_left_alone(self, exc):
        """ENOENT / ENOSPC / 非 OSError 不该被无限重试掩盖。"""
        assert config_mod._is_transient_config_read_error(exc) is False


class TestReadConfigDocument:
    def test_retries_through_rename_window(self, tmp_path, monkeypatch):
        cfg = tmp_path / "config.yaml"
        cfg.write_text("model:\n  default: workbuddy/auto\n", encoding="utf-8")
        real_open = open
        monkeypatch.setattr(
            "builtins.open", _fake_open(real_open, cfg, [_errno22()])
        )

        doc = config_mod._read_config_document(cfg)

        assert doc == {"model": {"default": "workbuddy/auto"}}

    def test_persistent_failure_raises_after_bounded_retries(
        self, tmp_path, monkeypatch
    ):
        cfg = tmp_path / "config.yaml"
        cfg.write_text("model:\n  default: workbuddy/auto\n", encoding="utf-8")
        attempts = []

        def opener(file, *args, **kwargs):
            attempts.append(str(file))
            raise _errno22()

        monkeypatch.setattr("builtins.open", opener)

        with pytest.raises(OSError) as ei:
            config_mod._read_config_document(cfg)

        assert ei.value.errno == 22
        # 1 次首发 + len(delays) 次重试，不能变成死循环
        assert len(attempts) == len(config_mod._CONFIG_READ_RETRY_DELAYS_S) + 1

    def test_missing_file_propagates_without_retry(self, tmp_path, monkeypatch):
        missing = tmp_path / "nope.yaml"
        attempts = []

        def opener(file, *args, **kwargs):
            attempts.append(str(file))
            raise FileNotFoundError(2, "No such file or directory")

        monkeypatch.setattr("builtins.open", opener)

        with pytest.raises(FileNotFoundError):
            config_mod._read_config_document(missing)
        assert len(attempts) == 1


class TestWarnDoesNotBlameYaml:
    def test_io_error_skips_corrupt_backup(self, tmp_path, monkeypatch):
        cfg = tmp_path / "config.yaml"
        cfg.write_text("model: {}\n", encoding="utf-8")
        called = []
        monkeypatch.setattr(
            config_mod,
            "_backup_corrupt_config",
            lambda p: called.append(p),
        )
        monkeypatch.setattr(config_mod.logger, "warning", lambda *a, **k: None)
        monkeypatch.setattr(sys, "stderr", type("S", (), {"write": lambda *a: None, "flush": lambda *a: None})())

        config_mod._warn_config_parse_failure(cfg, _errno22())

        assert called == []
        assert not list(tmp_path.glob("config.yaml.corrupt.*.bak"))

    def test_io_error_message_mentions_read_not_yaml(self, tmp_path, monkeypatch):
        cfg = tmp_path / "config.yaml"
        cfg.write_text("model: {}\n", encoding="utf-8")
        logged = []
        monkeypatch.setattr(
            config_mod.logger, "warning", lambda msg, *a, **k: logged.append(msg)
        )
        monkeypatch.setattr(sys, "stderr", type("S", (), {"write": lambda *a: None, "flush": lambda *a: None})())

        config_mod._warn_config_parse_failure(cfg, _errno22())

        assert len(logged) == 1
        msg = logged[0]
        assert "Failed to read" in msg
        assert "not a YAML syntax error" in msg
        assert "config.yaml is left untouched" in msg
        assert "Fix the YAML" not in msg

    def test_real_yaml_error_still_backs_up(self, tmp_path, monkeypatch):
        """真语法错误的老行为不能丢：备份 + fix the YAML 文案。"""
        cfg = tmp_path / "config.yaml"
        cfg.write_text("model: [unclosed\n", encoding="utf-8")
        logged = []
        monkeypatch.setattr(
            config_mod.logger, "warning", lambda msg, *a, **k: logged.append(msg)
        )
        monkeypatch.setattr(sys, "stderr", type("S", (), {"write": lambda *a: None, "flush": lambda *a: None})())

        config_mod._warn_config_parse_failure(cfg, ValueError("bad yaml"))

        assert len(logged) == 1
        assert "Failed to parse" in logged[0]
        assert "Fix the YAML" in logged[0]
        assert list(tmp_path.glob("config.yaml.corrupt.*.bak"))


class TestCheckConfigVersionUsesRetry:
    def test_version_read_survives_one_transient_failure(
        self, tmp_path, monkeypatch
    ):
        cfg = tmp_path / "config.yaml"
        cfg.write_text("_config_version: 7\nmodel: {}\n", encoding="utf-8")
        real_open = open
        monkeypatch.setattr(
            "builtins.open", _fake_open(real_open, cfg, [_errno22()])
        )
        monkeypatch.setattr(config_mod, "get_config_path", lambda: cfg)

        current, latest = config_mod.check_config_version()

        assert current == 7
        assert latest >= current
