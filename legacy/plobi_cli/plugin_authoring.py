"""Unified plugin authoring & validation contract.

Every plugin — bundled or user-created, built by a human or written by an Agent
mid-conversation — uses the exact same directory layout, manifest contract, and
strict CSP rules:

    <plugin-dir>/
      plugin.yaml        # declarative manifest (engines.plobi, slots, permissions, tests)
      __init__.py        # optional Python entry point with register(ctx)
      ui/
        index.html       # optional sandboxed UI (plobi-plugin://<dir>/)
        app.js           # external JS (strict CSP: no inline <script>)
        style.css        # optional stylesheet
      tests/
        test_plugin.py   # optional self-contained smoke tests

This module is pure Python (stdlib + PyYAML) and safe to call from CLI commands,
backend HTTP routes, and Agent tool handlers alike.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath, PureWindowsPath
from typing import Any, Dict, List, Optional

from plobi_cli.plugin_capabilities import PLUGIN_CAPABILITIES, capability_grantable
from plobi_cli.plugin_packaging import (
    PLUGIN_HOST_ENGINE,
    PluginPackagingError,
    engine_requirement_met,
    package_lock_path,
    verify_package_lock,
)

__all__ = [
    "DEFAULT_ENGINE_REQUIREMENT",
    "PLUGIN_MANIFEST_VERSION",
    "PluginAuthoringError",
    "PluginValidationReport",
    "scaffold_plugin",
    "validate_plugin",
]

PLUGIN_MANIFEST_VERSION = 1
DEFAULT_ENGINE_REQUIREMENT = ">=0.3.0"

_SAFE_PLUGIN_NAME_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,63}$")
_INLINE_SCRIPT_RE = re.compile(
    r"<script(?![^>]*\bsrc\s*=)[^>]*>[\s\S]*?\S[\s\S]*?</script>",
    re.IGNORECASE,
)


class PluginAuthoringError(ValueError):
    """Raised when scaffolding parameters are invalid or target already exists."""


@dataclass
class PluginValidationReport:
    """Structured result of validating a plugin directory."""

    ok: bool
    plugin_dir: str
    name: str = ""
    errors: List[str] = field(default_factory=list)
    warnings: List[str] = field(default_factory=list)

    def to_dict(self) -> Dict[str, Any]:
        return {
            "ok": self.ok,
            "pluginDir": self.plugin_dir,
            "name": self.name,
            "errors": list(self.errors),
            "warnings": list(self.warnings),
        }


def _normalize_plugin_slug(raw_name: str) -> str:
    slug = (raw_name or "").strip().lower()
    if not _SAFE_PLUGIN_NAME_RE.match(slug):
        raise PluginAuthoringError(
            f"Invalid plugin name {raw_name!r}: use lowercase letters, digits, '-' or '_' (max 64 chars)."
        )
    return slug


def _render_manifest_yaml(
    *,
    name: str,
    display_name: str,
    description: str,
    developer: str,
    icon: str,
    engine_requirement: str,
    include_ui: bool,
    include_python: bool,
) -> str:
    lines = [
        f"manifest_version: {PLUGIN_MANIFEST_VERSION}",
        f"name: {name}",
        f'display_name: "{display_name}"',
        'version: "0.1.0"',
        f'description: "{description}"',
        f"developer: {developer}",
        f"author: {developer}",
        "engines:",
        f'  {PLUGIN_HOST_ENGINE}: "{engine_requirement}"',
    ]
    if include_ui:
        lines.extend(
            [
                "slots:",
                f"  - slot: workspace/tabs/{name}",
                f"    id: {name}",
                f"    icon: {icon}",
                f'    label: "{display_name}"',
                "    order: 80",
                f"    view: plugin:{name}",
            ]
        )
    if include_python:
        lines.extend(
            [
                "tests:",
                "  - tests/test_plugin.py",
            ]
        )
    return "\n".join(lines) + "\n"


def _render_ui_html(display_name: str) -> str:
    return (
        "<!doctype html>\n"
        '<html lang="zh-CN">\n'
        "  <head>\n"
        '    <meta charset="utf-8" />\n'
        '    <meta name="viewport" content="width=device-width, initial-scale=1" />\n'
        f"    <title>{display_name}</title>\n"
        '    <link rel="stylesheet" href="./style.css" />\n'
        "  </head>\n"
        "  <body>\n"
        '    <main class="plugin-root">\n'
        f"      <h1>{display_name}</h1>\n"
        '      <p class="subtitle">沙箱插件已加载，所有脚本通过外部文件执行。</p>\n'
        '      <button id="counter-btn" type="button">点击计数：0</button>\n'
        "    </main>\n"
        '    <script src="./app.js"></script>\n'
        "  </body>\n"
        "</html>\n"
    )


def _render_ui_js(name: str) -> str:
    return (
        "(() => {\n"
        "  const button = document.getElementById('counter-btn')\n"
        "  let count = 0\n"
        "  if (button) {\n"
        "    button.addEventListener('click', () => {\n"
        "      count += 1\n"
        "      button.textContent = `点击计数：${count}`\n"
        "      window.parent?.postMessage(\n"
        f"        {{ type: 'plobi:ready', payload: {{ plugin: '{name}', count }} }},\n"
        "        '*'\n"
        "      )\n"
        "    })\n"
        "  }\n"
        "})()\n"
    )


def _render_ui_css() -> str:
    return (
        ":root {\n"
        "  color-scheme: light dark;\n"
        "  font-family: -apple-system, BlinkMacSystemFont, 'SF Pro Text', sans-serif;\n"
        "}\n"
        "body {\n"
        "  margin: 0;\n"
        "  padding: 24px;\n"
        "  background: transparent;\n"
        "}\n"
        ".plugin-root {\n"
        "  max-width: 520px;\n"
        "  display: flex;\n"
        "  flex-direction: column;\n"
        "  gap: 12px;\n"
        "}\n"
        "h1 {\n"
        "  margin: 0;\n"
        "  font-size: 20px;\n"
        "}\n"
        ".subtitle {\n"
        "  margin: 0;\n"
        "  opacity: 0.72;\n"
        "  font-size: 13px;\n"
        "}\n"
        "button {\n"
        "  align-self: flex-start;\n"
        "  padding: 8px 14px;\n"
        "  border-radius: 8px;\n"
        "  border: 1px solid rgba(128, 128, 128, 0.35);\n"
        "  cursor: pointer;\n"
        "}\n"
    )


def _render_init_py(name: str, description: str) -> str:
    return (
        f'"""{description}"""\n\n'
        "from __future__ import annotations\n\n"
        "from typing import Any\n\n\n"
        "def register(ctx: Any) -> None:\n"
        f'    """Entry point called by Plobi when plugin {name!r} loads."""\n'
        "    # Use ctx.register_tool(...), ctx.register_hook(...), ctx.register_context_provider(...)\n"
        "    # and narrow capability handles on ctx.capabilities.\n"
        "    _ = ctx\n"
    )


def _render_smoke_test(name: str) -> str:
    return (
        "from pathlib import Path\n\n"
        "from plobi_cli.plugin_authoring import validate_plugin\n\n\n"
        "def test_plugin_manifest_is_valid() -> None:\n"
        "    report = validate_plugin(Path(__file__).resolve().parent.parent)\n"
        f'    assert report.ok, f"plugin {name!r} validation failed: {{report.errors}}"\n'
    )


def scaffold_plugin(
    parent_dir: Path,
    *,
    name: str,
    display_name: Optional[str] = None,
    description: str = "Self-contained Plobi plugin.",
    developer: str = "Plobi",
    icon: str = "plug",
    engine_requirement: str = DEFAULT_ENGINE_REQUIREMENT,
    include_ui: bool = True,
    include_python: bool = True,
) -> Path:
    """Create a new CSP-compliant, equal-citizen plugin package under *parent_dir*."""
    slug = _normalize_plugin_slug(name)
    label = (display_name or slug).strip()
    desc = (description or "Self-contained Plobi plugin.").strip().replace('"', "'")
    dev = (developer or "Plobi").strip()

    target = Path(parent_dir).expanduser() / slug
    if target.exists():
        raise PluginAuthoringError(f"Plugin directory already exists: {target}")

    target.mkdir(parents=True, exist_ok=False)
    (target / "plugin.yaml").write_text(
        _render_manifest_yaml(
            name=slug,
            display_name=label,
            description=desc,
            developer=dev,
            icon=icon.strip() or "plug",
            engine_requirement=engine_requirement.strip() or DEFAULT_ENGINE_REQUIREMENT,
            include_ui=include_ui,
            include_python=include_python,
        ),
        encoding="utf-8",
    )

    if include_ui:
        ui_dir = target / "ui"
        ui_dir.mkdir(parents=True, exist_ok=True)
        (ui_dir / "index.html").write_text(_render_ui_html(label), encoding="utf-8")
        (ui_dir / "app.js").write_text(_render_ui_js(slug), encoding="utf-8")
        (ui_dir / "style.css").write_text(_render_ui_css(), encoding="utf-8")

    if include_python:
        (target / "__init__.py").write_text(_render_init_py(slug, desc), encoding="utf-8")
        tests_dir = target / "tests"
        tests_dir.mkdir(parents=True, exist_ok=True)
        (tests_dir / "test_plugin.py").write_text(_render_smoke_test(slug), encoding="utf-8")

    return target


def _validate_view_string(view: Any) -> Optional[str]:
    if not isinstance(view, str) or not view.strip():
        return "missing view"
    text = view.strip()
    if text != view:
        return "view has surrounding whitespace"
    if ".." in text or "\\" in text or text.startswith("/"):
        return f"unsafe view path {view!r}"
    if text.startswith("plugin:"):
        rest = text[len("plugin:") :].strip()
        if not rest:
            return "plugin view is missing directory name"
        if any(seg in ("", ".", "..") for seg in rest.split("/")):
            return f"invalid path segment in view {view!r}"
    return None


def validate_plugin(plugin_dir: Path) -> PluginValidationReport:
    """Validate a plugin directory against the unified Plobi plugin contract."""
    from utils import fast_safe_load

    root = Path(plugin_dir).expanduser().resolve()
    errors: List[str] = []
    warnings: List[str] = []

    if not root.is_dir():
        return PluginValidationReport(
            ok=False,
            plugin_dir=str(root),
            errors=[f"Plugin directory does not exist: {root}"],
        )

    manifest_path = root / "plugin.yaml"
    if not manifest_path.is_file():
        manifest_path = root / "plugin.yml"
    if not manifest_path.is_file():
        return PluginValidationReport(
            ok=False,
            plugin_dir=str(root),
            errors=["Missing plugin.yaml manifest"],
        )

    try:
        data = fast_safe_load(manifest_path.read_text(encoding="utf-8"))
    except Exception as exc:  # noqa: BLE001
        return PluginValidationReport(
            ok=False,
            plugin_dir=str(root),
            errors=[f"Failed to parse {manifest_path.name}: {exc}"],
        )

    if not isinstance(data, dict):
        return PluginValidationReport(
            ok=False,
            plugin_dir=str(root),
            errors=[f"{manifest_path.name} must be a YAML mapping"],
        )

    name = str(data.get("name") or "").strip()
    if not name:
        errors.append("Manifest is missing required field 'name'")
    if not str(data.get("version") or "").strip():
        warnings.append("Manifest is missing 'version'")
    if not str(data.get("description") or "").strip():
        warnings.append("Manifest is missing 'description'")

    engines = data.get("engines")
    if not isinstance(engines, dict) or not str(engines.get(PLUGIN_HOST_ENGINE) or "").strip():
        warnings.append(f"Manifest is missing version pin 'engines.{PLUGIN_HOST_ENGINE}'")
    else:
        met, reason = engine_requirement_met(str(engines[PLUGIN_HOST_ENGINE]))
        if not met:
            errors.append(reason)

    limits = data.get("limits") if isinstance(data.get("limits"), dict) else {}
    for field_name in ("permissions", "optional_permissions"):
        raw = data.get(field_name)
        if raw is None:
            continue
        if not isinstance(raw, list):
            errors.append(f"'{field_name}' must be a list")
            continue
        for entry in raw:
            cap = str(entry or "").strip()
            if cap not in PLUGIN_CAPABILITIES:
                errors.append(
                    f"Unknown capability {cap!r} in '{field_name}' "
                    f"(allowed: {', '.join(sorted(PLUGIN_CAPABILITIES))})"
                )
            elif not capability_grantable(cap, limits):
                errors.append(
                    f"Capability {cap!r} requires matching bounds in 'limits' (fail-closed)"
                )

    uses_plugin_ui = False
    slots = data.get("slots")
    if isinstance(slots, list):
        for idx, slot in enumerate(slots):
            if not isinstance(slot, dict):
                errors.append(f"slots[{idx}] must be a mapping")
                continue
            slot_id = str(slot.get("slot") or "").strip()
            if not slot_id:
                errors.append(f"slots[{idx}] is missing 'slot'")
                continue
            position = str(slot.get("position") or "").strip()
            region = str(slot.get("region") or "").strip()
            is_tab = (
                slot_id == "workspace/tabs"
                or slot_id.startswith("workspace/tabs/")
                or position == "workspace/tabs"
                or (position == "workspace" and region == "tabs")
            )
            if is_tab:
                view = slot.get("view")
                problem = _validate_view_string(view)
                if problem:
                    errors.append(f"slots[{idx}] ({slot_id}): {problem}")
                elif isinstance(view, str) and view.startswith("plugin:"):
                    uses_plugin_ui = True

    ui_dir = root / "ui"
    if uses_plugin_ui or ui_dir.is_dir():
        index_html = ui_dir / "index.html"
        if not index_html.is_file():
            errors.append("Plugin declares or includes ui/ but ui/index.html is missing")
        else:
            html_text = index_html.read_text(encoding="utf-8", errors="replace")
            if _INLINE_SCRIPT_RE.search(html_text):
                errors.append(
                    "ui/index.html contains an inline <script>; strict CSP (script-src 'self') "
                    "blocks inline scripts — move JS to an external file (e.g. ./app.js)"
                )

    raw_tests = data.get("tests")
    if raw_tests is not None:
        entries = raw_tests if isinstance(raw_tests, list) else [raw_tests]
        for idx, entry in enumerate(entries):
            rel = str(entry or "").strip().replace("\\", "/")
            if not rel:
                continue
            if PurePosixPath(rel).is_absolute() or PureWindowsPath(rel).is_absolute():
                errors.append(f"tests[{idx}] ({rel!r}) must be a relative path")
                continue
            if ".." in PurePosixPath(rel).parts:
                errors.append(f"tests[{idx}] ({rel!r}) escapes plugin directory")
                continue
            target = (root / rel).resolve()
            try:
                target.relative_to(root)
            except ValueError:
                errors.append(f"tests[{idx}] ({rel!r}) escapes plugin directory via symlink")
                continue
            if not target.exists():
                warnings.append(f"tests[{idx}] ({rel!r}) does not exist on disk")

    if package_lock_path(root).is_file():
        try:
            consistent, reason, changed = verify_package_lock(root)
            if not consistent:
                detail = f" ({', '.join(changed[:5])})" if changed else ""
                errors.append(f"Package lock mismatch: {reason}{detail}")
        except PluginPackagingError as exc:
            errors.append(f"Invalid package lock: {exc}")

    return PluginValidationReport(
        ok=not errors,
        plugin_dir=str(root),
        name=name or root.name,
        errors=errors,
        warnings=warnings,
    )
