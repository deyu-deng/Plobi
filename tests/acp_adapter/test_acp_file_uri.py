"""ACP 附件 URI 到本地路径的解析规则（宿主平台相关行为）。"""

from __future__ import annotations

import os
from pathlib import Path

import pytest

from acp_adapter.server import _path_from_file_uri


def test_file_uri_of_windows_drive_resolves_on_windows_host():
    """Windows 宿主必须保留盘符路径。

    翻成 ``/mnt/d/...`` 在 Windows 上根本不存在，附件会被静默降级成
    "cannot read"，所以这里钉住盘符不被改写。
    """
    if os.name != "nt":
        pytest.skip("only meaningful on a Windows host")

    assert _path_from_file_uri("file:///D:/Temp/notes.md") == Path("D:/Temp/notes.md")


def test_bare_windows_drive_path_is_not_mistaken_for_a_url_scheme():
    """``D:\\notes.md`` 会被 urlparse 读成 scheme="d"，必须先按盘符识别。"""
    if os.name != "nt":
        pytest.skip("only meaningful on a Windows host")

    assert _path_from_file_uri("D:\\Temp\\notes.md") == Path("D:/Temp/notes.md")
    assert _path_from_file_uri("C:/Temp/notes.md") == Path("C:/Temp/notes.md")


def test_non_file_scheme_is_rejected():
    assert _path_from_file_uri("https://example.com/a.png") is None


def test_empty_and_remote_file_uris_have_no_path():
    assert _path_from_file_uri("") is None
    assert _path_from_file_uri("   ") is None
    # file://host/... 是远端资源，不是本机路径
    assert _path_from_file_uri("file://example.com/a.png") is None
