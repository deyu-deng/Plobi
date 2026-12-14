"""凭据与令牌管理（provider-layer 阶段 3，从 ``providers/hub/tokens/`` 搬入）。

- ``vault.py``：本地加密仓（``cryptography.fernet`` + ``keyring`` 兜底）。
- ``desktop_stores.py``：从别家桌面客户端（Chromium ``Local Storage`` / Windows
  凭据管理器 / macOS Keychain）里读登录态，纯 stdlib。
- ``manager.py``：把上面两者包成 ``TokenManager``，管 ``Account`` / ``Health``。

旧位置 ``providers/hub/tokens/`` 保留为转发层，转发的是**同一模块对象**。
"""

from __future__ import annotations

from . import desktop_stores, manager, vault  # noqa: E402

__all__ = ["desktop_stores", "manager", "vault"]
