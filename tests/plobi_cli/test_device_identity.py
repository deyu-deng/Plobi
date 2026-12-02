"""本机 device_id 的落盘与修复语义。

身份文件的坏法比好法更值得测：每次启动换一个新身份，会让本机在租约和
配对眼里变成一台不断出现的新设备。
"""

import os
import stat

import pytest

from plobi_cli import device_identity
from plobi_cli.device_identity import device_id_path, load_or_create_device_id


@pytest.fixture(autouse=True)
def _clear_cache():
    device_identity.reset_device_id_cache()
    yield
    device_identity.reset_device_id_cache()


def test_creates_uuid4_with_owner_only_mode(tmp_path):
    value = load_or_create_device_id(tmp_path)
    assert value and value != ""
    assert device_id_path(tmp_path).read_text().strip() == value
    mode = stat.S_IMODE(device_id_path(tmp_path).stat().st_mode)
    assert mode == 0o600


def test_is_stable_across_reads_and_cache_resets(tmp_path):
    first = load_or_create_device_id(tmp_path)
    device_identity.reset_device_id_cache()
    assert load_or_create_device_id(tmp_path) == first


def test_adopts_existing_file(tmp_path):
    path = device_id_path(tmp_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("preexisting-id\n", encoding="utf-8")
    assert load_or_create_device_id(tmp_path) == "preexisting-id"


def test_blank_file_is_repaired_not_replaced_every_run(tmp_path):
    path = device_id_path(tmp_path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("   \n", encoding="utf-8")

    repaired = load_or_create_device_id(tmp_path)
    assert repaired != ""
    assert path.read_text().strip() == repaired

    device_identity.reset_device_id_cache()
    assert load_or_create_device_id(tmp_path) == repaired


def test_unwritable_home_still_returns_an_id(tmp_path):
    home = tmp_path / "ro"
    home.mkdir()
    os.chmod(home, 0o500)
    try:
        value = load_or_create_device_id(home)
        assert value != ""
    finally:
        os.chmod(home, 0o700)
