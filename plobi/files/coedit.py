"""Host thin co-editing protocol and registry.

Plobi's host intentionally stays agnostic of any specific bidirectional sync or
co-editing engine. Plugins (such as ``plobi-biweft``) register a
:class:`CoEditProvider` implementation here; when no provider is enabled or no
provider supports a file, every query cleanly reports ``available=False`` so
the UI slot remains completely hidden.
"""

from __future__ import annotations

import logging
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional, Protocol, runtime_checkable

logger = logging.getLogger(__name__)


class CoEditError(RuntimeError):
    """Raised when a co-editing operation fails or no provider is available."""


@runtime_checkable
class CoEditProvider(Protocol):
    """Contract implemented by co-editing plugins."""

    name: str
    label: str
    plugin_key: str

    def supports(self, file_path: Path) -> bool:
        """Return True if this provider can manage co-editing for *file_path*."""
        ...

    def status(self, file_path: Path) -> Dict[str, Any]:
        """Return current co-edit state, recent history, and latest semantic diff."""
        ...

    def init(self, file_path: Path) -> Dict[str, Any]:
        """Initialize co-editing tracking for *file_path*."""
        ...

    def extract(self, file_path: Path) -> Dict[str, Any]:
        """Extract external/human edits from *file_path* and return diff info."""
        ...

    def compile(self, file_path: Path) -> Dict[str, Any]:
        """Re-apply / compile structured spec back into *file_path*."""
        ...

    def rollback(
        self,
        file_path: Path,
        *,
        snapshot_id: Optional[str] = None,
        steps: int = 1,
    ) -> Dict[str, Any]:
        """Roll back *file_path* to a prior snapshot."""
        ...


def _is_plugin_active(plugin_key: str) -> bool:
    """Verify that the owning plugin is not disabled or uninstalled in config."""
    key = (plugin_key or "").strip()
    if not key:
        return True
    try:
        from plobi_cli.plugins import (
            _get_disabled_plugins,
            _get_uninstalled_plugins,
            _normalize_plugin_keys,
            get_plugin_manager,
        )

        disabled = _normalize_plugin_keys(_get_disabled_plugins()) or set()
        uninstalled = _normalize_plugin_keys(_get_uninstalled_plugins()) or set()
        if key in disabled or key in uninstalled:
            return False

        manager = get_plugin_manager()
        loaded = getattr(manager, "_plugins", {}).get(key)
        if loaded is not None and not getattr(loaded, "enabled", True):
            return False
    except Exception:
        # Outside full Plobi runtime (e.g. unit tests) fail open for explicit registrations.
        return True
    return True


class CoEditRegistry:
    """Thread-safe registry for pluggable co-editing providers."""

    def __init__(self) -> None:
        self._lock = threading.RLock()
        self._providers: Dict[str, CoEditProvider] = {}

    def register(self, provider: CoEditProvider) -> None:
        name = str(getattr(provider, "name", "") or "").strip()
        if not name:
            raise ValueError("CoEditProvider must define a non-empty 'name'")
        with self._lock:
            self._providers[name] = provider
        logger.debug("Registered co-edit provider: %s", name)

    def unregister(self, name: str) -> bool:
        with self._lock:
            return self._providers.pop(name, None) is not None

    def clear(self) -> None:
        with self._lock:
            self._providers.clear()

    def list_providers(self, *, active_only: bool = True) -> List[CoEditProvider]:
        with self._lock:
            providers = list(self._providers.values())
        if not active_only:
            return providers
        return [
            p
            for p in providers
            if _is_plugin_active(str(getattr(p, "plugin_key", "") or ""))
        ]

    def resolve(self, file_path: Path) -> Optional[CoEditProvider]:
        for provider in self.list_providers(active_only=True):
            try:
                if provider.supports(file_path):
                    return provider
            except Exception as exc:
                logger.warning(
                    "CoEditProvider %r supports() failed for %s: %s",
                    getattr(provider, "name", "?"),
                    file_path,
                    exc,
                )
        return None


_REGISTRY = CoEditRegistry()


def get_coedit_registry() -> CoEditRegistry:
    return _REGISTRY


def register_coedit_provider(provider: CoEditProvider) -> None:
    _REGISTRY.register(provider)


def unregister_coedit_provider(name: str) -> bool:
    return _REGISTRY.unregister(name)


def list_coedit_providers(*, active_only: bool = True) -> List[CoEditProvider]:
    return _REGISTRY.list_providers(active_only=active_only)


def _ensure_plugins_loaded() -> None:
    """Best-effort trigger for plugin discovery so bundled co-edit providers register."""
    try:
        from plobi_cli.plugins import (
            _ensure_plugins_discovered,
            refresh_plugins_if_disk_changed,
        )

        refresh_plugins_if_disk_changed()
        _ensure_plugins_discovered()
    except Exception as exc:
        logger.debug("Co-edit plugin discovery skipped: %s", exc)


def _normalize_path(file_path: str | Path) -> Path:
    return Path(file_path).expanduser().resolve(strict=False)


def _provider_meta(provider: CoEditProvider) -> Dict[str, str]:
    return {
        "name": str(getattr(provider, "name", "")),
        "label": str(getattr(provider, "label", "") or getattr(provider, "name", "")),
    }


def _require_provider(file_path: Path) -> CoEditProvider:
    _ensure_plugins_loaded()
    provider = _REGISTRY.resolve(file_path)
    if provider is None:
        raise CoEditError(f"No active co-edit provider supports {file_path.name}")
    return provider


def get_coedit_status(file_path: str | Path) -> Dict[str, Any]:
    """Return generic co-edit status for *file_path*.

    Returns ``{"available": False, ...}`` when no enabled plugin supports the file.
    """
    _ensure_plugins_loaded()
    target = _normalize_path(file_path)
    provider = _REGISTRY.resolve(target)
    if provider is None:
        return {
            "available": False,
            "supported": False,
            "initialized": False,
            "provider": None,
            "path": str(target),
            "spec_path": None,
            "pending_human_edits": False,
            "last_diff": "",
            "history": [],
        }

    raw = dict(provider.status(target) or {})
    raw.setdefault("supported", True)
    raw.setdefault("initialized", False)
    raw.setdefault("pending_human_edits", False)
    raw.setdefault("last_diff", "")
    raw.setdefault("history", [])
    raw["available"] = True
    raw["provider"] = _provider_meta(provider)
    raw["path"] = str(target)
    return raw


def init_coedit(file_path: str | Path) -> Dict[str, Any]:
    target = _normalize_path(file_path)
    provider = _require_provider(target)
    result = dict(provider.init(target) or {})
    result["available"] = True
    result["provider"] = _provider_meta(provider)
    result["path"] = str(target)
    return result


def extract_coedit(file_path: str | Path) -> Dict[str, Any]:
    target = _normalize_path(file_path)
    provider = _require_provider(target)
    result = dict(provider.extract(target) or {})
    result["available"] = True
    result["provider"] = _provider_meta(provider)
    result["path"] = str(target)
    return result


def compile_coedit(file_path: str | Path) -> Dict[str, Any]:
    target = _normalize_path(file_path)
    provider = _require_provider(target)
    result = dict(provider.compile(target) or {})
    result["available"] = True
    result["provider"] = _provider_meta(provider)
    result["path"] = str(target)
    return result


def rollback_coedit(
    file_path: str | Path,
    *,
    snapshot_id: Optional[str] = None,
    steps: int = 1,
) -> Dict[str, Any]:
    target = _normalize_path(file_path)
    provider = _require_provider(target)
    result = dict(
        provider.rollback(target, snapshot_id=snapshot_id, steps=steps) or {}
    )
    result["available"] = True
    result["provider"] = _provider_meta(provider)
    result["path"] = str(target)
    return result
