"""本机设备身份：S2 会话租约的硬前置。

租约要判断「这台机器是不是当前持有方」，就必须有一个跨重启稳定、又不
随主机名/网卡/系统升级漂移的本机标识。做法：首次使用时生成 uuid4 落到
``$PLOBI_HOME/device_id``（权限 0600），之后每次只读。

为什么不走机器指纹：改主机名、换主板、升级系统都会让指纹变化，本机会
突然变成「陌生设备」，把自己正在写的会话锁在门外，而旧租约又只能干等
TTL + grace 才收回。落盘反而最可预测——重装或删配置才换身份，这个动作
用户可感知，且旧租约仍会按 TTL + grace 自然回收。

为什么不用进程内随机值：租约要跨进程（gateway / CLI / worktree agent）
共享同一个身份，随机值会让同一台机器上的两个进程互相抢锁。
"""

from __future__ import annotations

import logging
import os
import uuid
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DEVICE_ID_FILENAME = "device_id"
_MAX_LEN = 128

# Path -> device id. 进程内缓存，避免每条消息写入都碰一次文件系统。
_CACHE: dict[str, str] = {}


def device_id_path(home: Optional[Path] = None) -> Path:
    """Return the on-disk path of the device id file."""
    if home is None:
        from plobi_cli.config import get_plobi_home

        home = get_plobi_home()
    return Path(home) / DEVICE_ID_FILENAME


def _valid(raw: str) -> bool:
    return bool(raw) and len(raw) <= _MAX_LEN and not any(c.isspace() for c in raw)


def load_or_create_device_id(home: Optional[Path] = None) -> str:
    """Return this machine's device id, creating ``device_id`` on first use.

    Read path is a plain file read (cached per path). The create path uses
    ``O_CREAT | O_EXCL`` so two processes racing at first boot end up with the
    same id — the loser of the race re-reads instead of overwriting.

    A corrupt or empty file is regenerated rather than raising: this file is
    advisory (it only names the lease holder), and failing closed here would
    take the whole session store down with it.
    """
    path = device_id_path(home)
    key = str(path)
    cached = _CACHE.get(key)
    if cached:
        return cached

    try:
        raw = path.read_text(encoding="utf-8").strip()
    except FileNotFoundError:
        raw = ""
    except OSError as exc:
        logger.warning("device id unreadable at %s: %s", path, exc)
        raw = ""

    if _valid(raw):
        _CACHE[key] = raw
        return raw

    candidate = str(uuid.uuid4())
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd = os.open(str(path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        # Another process won the race — adopt its id, don't overwrite.
        try:
            raw = path.read_text(encoding="utf-8").strip()
        except OSError:
            raw = ""
        if _valid(raw):
            _CACHE[key] = raw
            return raw
        # 文件在、内容却坏了（被截断成空、写进了乱码）：就地修掉。留着不管
        # 的话每次启动都会生成一个新身份，本机在租约和配对眼里就成了一台
        # 不断出现的新设备，谁也无法稳定持有会话。
        logger.warning("device id corrupt at %s — rewriting", path)
        try:
            path.write_text(candidate + "\n", encoding="utf-8")
            os.chmod(str(path), 0o600)
        except OSError as exc:
            logger.warning("cannot rewrite device id at %s: %s", path, exc)
            return candidate
        _CACHE[key] = candidate
        return candidate
    except OSError as exc:
        # Read-only home (container, NixOS managed dir). Stay usable for this
        # process; the id will differ next launch, which only costs one lease
        # reclaim cycle.
        logger.warning("cannot persist device id to %s: %s", path, exc)
        return candidate

    try:
        with os.fdopen(fd, "w", encoding="utf-8") as fh:
            fh.write(candidate + "\n")
    except OSError as exc:
        logger.warning("failed writing device id to %s: %s", path, exc)
        return candidate

    logger.info("generated device id for this machine: %s", candidate)
    _CACHE[key] = candidate
    return candidate


def reset_device_id_cache() -> None:
    """Drop the in-process cache (tests only)."""
    _CACHE.clear()
