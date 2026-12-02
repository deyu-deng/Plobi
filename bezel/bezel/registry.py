"""Provider registry + model routing.

Builds provider instances from config and resolves a unified model id to the
provider (or providers) that should serve it. Supports:

  - concrete models: "antigravity/gemini-3-pro" -> that provider
  - aliases:         "gemini" -> "antigravity/gemini-3-pro"  (rename, in config)
  - routing rules:   a model (glob) -> an ordered list of candidate providers, so
                     the scheduler can fail over across apps that serve the same
                     model (e.g. multiple accounts / a mirrored model).

resolve() returns (provider_name | [provider_names], canonical_model). A list means
cross-provider failover; the scheduler only keeps providers that actually serve the
canonical model.
"""

from __future__ import annotations

import contextlib
import asyncio
import fnmatch
import logging
import os
import shutil
import time
from pathlib import Path

import httpx

from . import model_health
from .providers.acp import AcpProvider
from .providers.apps.antigravity import AntigravityCliProvider
from .providers.apps.claude_code import ClaudeCodeCliProvider
from .providers.apps.codex import CodexCliProvider
from .providers.apps.cursor import CursorProvider
from .providers.apps.magpie import MagpieProvider, MagpieProviderLeg
from .providers.apps.marvis import MarvisCliProvider, MarvisGuiProvider
from .providers.apps.opencode import OpenCodeCliProvider
from .providers.base import Provider
from .providers.mock import MockProvider

logger = logging.getLogger(__name__)

#: Ceiling on catalog-refresh passes for a leg that keeps answering with no models. Past
#: this the leg stays empty until the credential or seat situation moves (see
#: ``Registry._models_state_signature``), so a permanently-empty catalog costs a handful of
#: upstream calls rather than an endless poll — while an actual sign-in still gets a retry.
_MODELS_MAX_PASSES = 6

# All upstream adapters are registered here. Add a new desktop app by writing a
# Provider subclass and listing it below; config keys (e.g. "cursor") map 1:1 to
# PROVIDER_CLASSES keys.
#
# Two compliant routes exist for every app that supports them:
#   * spawn-CLI   (CliProvider)  -> drive a locally-installed CLI subprocess
#   * GUI         (GuiProvider)  -> Windows UI Automation of a desktop GUI
# Non-compliant routes (token scraping / reverse-engineered API) are kept only as
# explicit, documented fallbacks and should be avoided for shipped features.
#
#   cursor            -> Cursor (gRPC/Connect protobuf; token OK, chat needs .proto)
#   antigravity       -> Google Antigravity Cloud Code (Gemini; reverse-engineered
#                        envelope, needs a captured OAuth token — NON-compliant)
#   antigravity_cli   -> Google `agy` CLI spawned as a subprocess (opendesign-style,
#                        uses the user's own Google quota, no token scraping)
#   codex_cli         -> OpenAI Codex CLI (`codex exec --json`) + native 5h/weekly
#                        quota from /backend-api/wham/usage
#   claude_code_cli   -> Anthropic Claude Code (`claude -p --output-format json`) +
#                        native 5h/weekly usage from api.anthropic.com/api/oauth/usage
#   opencode_cli      -> OpenCode (`opencode run`) + OpenCode Go 5h/weekly/monthly
#                        usage from opencode.ai/zen/go/v1/usage  (retired from the
#                        quota card on 11-02; kept for rollback)
#   opencode_free     -> OpenCode **Free** over the client's own local http service
#                        (`opencode service` on 127.0.0.1:<port>) — the only lane that
#                        the free pool answers on (measured 11-09)
#   kiro_cli          -> AWS Kiro CLI (`kiro-cli chat --no-interactive`) + model
#                        catalog from `--list-models --format json`
#   cline_cli         -> Cline CLI over its own ACP stdio port (`cline --acp`): models
#                        from `session/new`, tools via `mcpServers`, sign-in state from
#                        the CLI's own refusal
#   marvis_cli        -> any CLI-based Marvis (openmarvis / marvisx-cli / ...) spawned
#                        as a subprocess; config-driven, no token scraping
#   marvis_gui        -> Tencent consumer Marvis (marvis.qq.com): native GUI app with
#                        no CLI/API; Windows UI Automation — GUI analog of spawn-CLI.
#                        FRAGILE + Windows-only + needs a live GUI session.
#   workbuddy_api     -> legacy config-driven HTTP passthrough (openai/anthropic
#                        dialect) — NON-compliant unless you own the API key
#   workbuddy_cli     -> spawn a Workbuddy CLI subprocess (compliant)
#   workbuddy_gui     -> Windows UI Automation of the Workbuddy desktop (compliant)
#   workbuddy         -> HYBRID: prefer CLI, fall back to GUI (compliant, recommended)
#   mock              -> local, ToS-safe echo/static/fail/dead (dev, demo, e2e tests)
PROVIDER_CLASSES: dict[str, type[Provider]] = {
    # 11-20：九条自研腿退场，码整份搬进 `providers/apps/_archive/`（不随包发）。
    # 退场的是 antigravity、gemini_api、opencode_api、opencode_free、kiro_cli、
    # cline_cli、qoder、qoder_intl、workbuddy —— 它们的活全在 magpie 的 provider
    # 列表里，留着两条车道跑同一家产品，只会让同一件事有两个真假。
    # `antigravity_cli` 与 `opencode_cli` 留着：它们和退场的那条同住一个目录，
    # 但是**另一个**通道（agy / opencode 自己的 CLI），而且在用。
    "cursor": CursorProvider,
    "antigravity_cli": AntigravityCliProvider,
    "codex_cli": CodexCliProvider,
    "claude_code_cli": ClaudeCodeCliProvider,
    "opencode_cli": OpenCodeCliProvider,
    "marvis_cli": MarvisCliProvider,
    "marvis_gui": MarvisGuiProvider,
    "magpie": MagpieProvider,
    "mock": MockProvider,
}


# ── adapted apps: one list, one truth (2026-11-07) ──────────────────────────
# 设置页「订阅额度」那一屏要列出**所有已写适配器**的应用，而不是只列出 config.yaml
# 恰好启用的那几条腿。在此之前卡片全集 = present() 为真的腿 ∩ config 启用的腿，
# 于是全新机器上屏幕是空的：没装的应用连一行都不给，用户不知道可以装什么，更不知道
# 点哪里装（用户 11-07：「首次配置所有开关显示 + 号，点 + 引导首次配置」）。
#
# 所以这里建一张 ADAPTED_APPS —— 唯一真源。每项写清：id、显示名、类型、安装判据、
# 登录方式、官方下载地址、（仅当包名确定时）自动安装命令。config.yaml 从此只表示
# 「这条腿本次是否预启用」，不再决定它是否出现在屏幕上：未预启用的腿由
# `Registry.enable_leg()` 在用户点 + 的那一刻按需装上。
#
# 判据：
#   {"probe": "cli",        "binary": "claude"}   查 PATH（CLI 类）
#   {"probe": "desktop",    "paths": ["Cursor"]}  查 %LOCALAPPDATA%\Programs\<p> 等（桌面类）
#   {"probe": "credential"}                       只看本地凭据（纯 API 类）
#   {"probe": "none"}                             装不装都能登（浏览器 OAuth 类）
#
# `install.command` 只在包名确定时填写：写不准的命令比没有命令更坏，没有就退到
# 「打开官方页面」，绝不猜一个装不上的包名。
ADAPTED_APPS: dict[str, dict] = {
    # 11-09：订阅那一半的卡片**跟着 Magpie 的 provider 列表走**（它加一个插件我们这边多一张卡，它撤一个我们这边少一张）。已退场的腿（antigravity／qoder／workbuddy／kiro／cline／codex／claude code／cursor／gemini）在这里也不再留卡片：留着的卡只会说「未在网关启用」，那是用户看得见的一句废话。
    # 11-10：**Marvis 的两张卡也下去了**（用户 11-10：「Marvis 没有 CLI。你都没有跑通。你怎么就上屏了呢？」）：这台机器上**它没有 CLI**，`marvis_cli` 那条腿根本起不来；`marvis_gui` 是「没有 CLI 也没有 API、只靠 Windows UI 自动化」的脆弱腿，我们从没跑通。**没跑通的东西不上屏**——适配器与配置段留着（`config.example.yaml`／`profiles/safe.yaml` 里已默认关掉），等它真有 CLI、我们真跑通了，再连卡一起开。
    # 11-09：Free 那张卡换了实现 —— 现在是 **http 腿**（走 OpenCode 客户端自带的本地
    # 服务，见 providers/apps/opencode/free.py），不再是 11-02 移出额度栏的 CLI spawn
    # 形态。腿 id 是 opencode_free；副标题沿用现成的 i18n 键 opencode_cli（那四语
    # 有在派认领，不动），桌面那张卡的图标键也同样指向这条腿。
    # 11-20：订阅那一屏不再由这张表决定（它只反映 magpie 的 provider 全集），但这
    # 一条留着：`opencode_api` 是**用户自己的 Zen 付费 key**，归 Key / Account 屏，
    # 与订阅屏无关。它和 magpie 的 `opencode-zen-free` 是两个东西——一个是填了自
    # 己 key 的付费车道，一个是免登录的免费池；早先混作一谈，才显得总有一张卡是死的。
}

#: 桌面应用的安装根：用户目录优先，其次机器级目录；macOS 的 /Applications 一并算上。
_DESKTOP_INSTALL_ROOTS = (
    ("LOCALAPPDATA", "Programs"),
    ("LOCALAPPDATA", ""),
    ("PROGRAMFILES", ""),
    ("PROGRAMFILES(X86)", ""),
    ("PROGRAMW6432", ""),
    ("APPDATA", ""),
)


def desktop_install_roots() -> list[Path]:
    roots: list[Path] = []
    for env, sub in _DESKTOP_INSTALL_ROOTS:
        base = os.environ.get(env)
        if not base:
            continue
        roots.append(Path(base) / sub if sub else Path(base))
    roots.append(Path("/Applications"))
    return roots


def detect_installed(spec: dict) -> bool:
    """测这台机器上到底装没装 —— 真值，不再恒为 True。"""
    probe = spec.get("probe") or {}
    kind = probe.get("probe")

    if kind in (None, "none"):
        return True
    if kind == "cli":
        return bool(shutil.which(str(probe.get("binary") or "")))
    if kind == "desktop":
        for name in probe.get("paths") or []:
            for root in desktop_install_roots():
                if (root / name).exists():
                    return True

        return False
    if kind == "credential":
        # 纯 API 类没有「装」这回事；判据交给凭据探测，这里只报「可以登」。
        return True

    return True


def spec_for(app_id: str) -> dict:
    """一条腿的清单项；没登记的应用退化为最小形状（保持旧行为可用）。"""
    spec = ADAPTED_APPS.get(app_id)
    if spec is not None:
        return {"id": app_id, **spec}

    return {
        "id": app_id,
        "name": app_id,
        "kind": "app",
        "login": "unknown",
        "probe": {"probe": "none"},
        "download": None,
        "intro_key": app_id,
    }


def _matches(pattern: str, model: str) -> bool:
    if not pattern:
        return False
    if pattern == model:
        return True
    return fnmatch.fnmatch(model, pattern)


class Registry:
    def __init__(self, config: dict, http: httpx.AsyncClient):
        self.config = config
        self.http = http
        self.providers: dict[str, Provider] = {}
        self.model_to_provider: dict[str, str] = {}
        self.aliases: dict[str, str] = config.get("aliases", {})
        self.rules: list[dict] = config.get("routing", {}).get("rules", [])
        # Model-list refresh bookkeeping (see ensure_models_refreshed).
        self._models_lock = asyncio.Lock()
        self._models_refreshed = False
        self._models_attempt = 0.0
        self._models_passes = 0
        # The credential/seat situation the three fields above were earned in. A pass
        # budget only means something relative to the state it was spent in, so this is
        # the key the latch is validated against (see _models_state_signature).
        self._models_state = None

    async def build(self):
        for name, pcfg in self.config.get("providers", {}).items():
            if not pcfg.get("enabled", True):
                continue
            # `transport: acp` is the operator's switch for "this leg can take our tools
            # through an ACP session" (see docs/tasks/quota-leg-tools-via-mcp-task.md).
            # It stays a config decision: adding such a leg never means editing a table.
            if str(pcfg.get("transport") or "").lower() == "acp":
                prov = AcpProvider({**pcfg, "leg": name}, self.http)
            else:
                # `leg` is the card id. A class that publishes model ids needs it to
                # namespace them by card (the desktop joins on card id + model).
                prov = PROVIDER_CLASSES[name]({**pcfg, "leg": name}, self.http)
            await prov.discover_accounts()
            self.providers[name] = prov
            for m in prov.served_models:
                self.model_to_provider[m] = name
        await self._expand_magpie_providers()
        return self

    async def _expand_magpie_providers(self) -> None:
        """One leg per provider magpie has — the card list follows **their** list.

        magpie keeps the vendor adapters; we keep the mechanism (the card, the
        waiting verdict, the context ladder, the tool loop). So the products the
        user signs in to are magpie's providers, and each of them becomes one of
        our legs: its models are published under magpie's own ids (the provider
        is their first segment), so the picker groups them per vendor and the
        card says the vendor's name — no "MAGPIE" bucket, and a provider they
        add becomes a card without a line of ours changing (user, 11-09 20:3x:
        「你的卡片列表可以按它的列表来维护了」).
        """
        umbrella = self.providers.get("magpie")
        if umbrella is None:
            return
        specs = await umbrella.provider_specs()
        if not specs:
            return
        cfg = dict(self.config.get("providers", {}).get("magpie") or {})
        for spec in specs:
            leg_id = str(spec.get("id") or "").strip()
            if not leg_id or not spec.get("card", True):
                continue
            if spec.get("present") is False:
                # magpie no longer has this one: the card goes with it.
                continue
            if leg_id in self.providers:
                # Their provider id collides with a leg we already run (magpie calls
                # the CodeBuddy route "workbuddy" too). Two legs must not answer to
                # one id, or the second one silently takes the first one's models.
                # The card stays with the leg that is here.
                continue
            leg = MagpieProviderLeg({**cfg, "leg": leg_id}, self.http, spec, umbrella)
            await leg.discover_accounts()
            acc = next((a for a in leg.accounts if a.schedulable()), None)
            if acc is not None:
                await leg.refresh_models(acc)
            else:
                # No schedulable seat is not the same as "magpie does not serve this
                # vendor": the catalogue still lists its rows (measured 2026-11-24:
                # Devin lists 24 while we hold no seat for it). Publishing them keeps
                # our `/v1/models` equal to magpie's roster instead of silently
                # dropping a whole vendor; the leg's credential verdict then marks
                # every one of them unselectable *with a reason*, so a picker never
                # offers a model the account cannot turn.
                with contextlib.suppress(Exception):
                    await leg.refresh_models(None)
            self.providers[leg.name] = leg
            for m in leg.served_models:
                self.model_to_provider[m] = leg.name

        # Routing groups (`auto/...`) belong to no vendor card — they live on the
        # gateway itself. Measured 2026-11-24: `auto/glm-5.3` answers a real turn in
        # 2.9 s while we published nothing for it, so a working model was missing from
        # every picker. Whatever magpie serves and no leg claims stays on the umbrella,
        # under magpie's own id, so our catalogue is their roster — nothing more,
        # nothing less.
        try:
            await umbrella.refresh_unclaimed(set(self.providers))
        except Exception:  # noqa: BLE001 - a catalogue pass must not fail the build
            import logging as _logging

            _logging.getLogger("bezel").warning(
                "magpie: unclaimed catalogue pass failed", exc_info=True
            )

        # Providers magpie added that our cosmetics table does not name yet: they
        # still get a card, under the name their vendor reported, and they are
        # listed here so a human can give one a four-locale label in one line.
        try:
            unclaimed = umbrella.unclaimed_providers()
        except Exception:
            unclaimed = []
        if unclaimed:
            import logging

            logging.getLogger("bezel").info(
                "magpie: %d provider(s) have no label of ours (shown under their own name): %s",
                len(unclaimed),
                ", ".join(str(u.get("id")) for u in unclaimed),
            )

    async def enable_leg(self, name: str) -> Provider | None:
        """按需装上一条腿 —— 只在用户点了 + 的那一刻发生。

        config.yaml 里的 providers 段从 2026-11-07 起只是一份「预启用」清单；
        清单真源是 ADAPTED_APPS。用户要用的腿如果没被预启用，这里现场建起来，
        免得「屏幕上有这张卡、点下去却说自己没启用」这种死路。已建好的直接复用。
        """
        existing = self.providers.get(name)
        if existing is not None:
            return existing

        cls = PROVIDER_CLASSES.get(name)
        if cls is None:
            return None

        pcfg = dict(self.config.get("providers", {}).get(name) or {})
        pcfg.setdefault("enabled", True)

        if str(pcfg.get("transport") or "").lower() == "acp":
            prov: Provider = AcpProvider({**pcfg, "leg": name}, self.http)
        else:
            prov = cls(pcfg, self.http)

        await prov.discover_accounts()
        self.providers[name] = prov

        for m in prov.served_models:
            self.model_to_provider[m] = name

        logger.info("enabled leg on demand: %s", name)

        return prov

    async def ensure_accounts_discovered(self) -> None:
        """Re-ask the legs that booted with no seat.

        Accounts are discovered once, in `build()`. A store that was locked, empty or
        mid-renewal at that instant leaves the leg seat-less for the whole process:
        measured 2026-11-08 on the installed 0.3.0, Kiro's sqlite read fine a minute after
        boot (one account, a live token) while the running hub still reported zero seats
        and therefore zero models. Re-discovery for a seat-less leg is a local store read
        — no upstream call, no spend — so the refresh loop can afford to retry it, and a
        seat that appears gets its catalog refreshed by the caller right afterwards.
        """
        for name, prov in list(self.providers.items()):
            if prov.accounts:
                continue
            try:
                found = await prov.discover_accounts()
            except Exception as exc:  # a locked store is a reason to retry, not to crash
                logger.debug("%s account re-discovery failed: %s: %s", name, type(exc).__name__, exc)
                continue
            if found:
                logger.info("%s: %d seat(s) appeared after boot; re-reading its catalog", name, len(found))
                self._rebuild_model_index()

    def _models_state_signature(self) -> tuple:
        """What a catalog refresh's outcome actually depends on: which legs exist, how
        many seats each one can schedule from, and whether that seat's credential is
        live right now.

        This is the answer to "when may the pass budget start over". Six passes spent
        while a leg was signed out say nothing about that leg once the user signs in,
        and a leg that appeared on demand after boot starts with a clean slate by
        construction. Validating the latch against this signature is what makes the
        "giving up until next sign-in" promise below literally true, without every
        sign-in path having to remember to poke a reset.
        """
        state = []
        for name in sorted(self.providers):
            prov = self.providers[name]
            seats = sum(1 for a in getattr(prov, "accounts", ()) if a.schedulable())
            live = self.credential_health(prov)[0] if seats else False
            state.append((name, seats, live))
        return tuple(state)

    async def ensure_models_refreshed(self) -> None:
        """Refresh every provider's model catalog from upstream, retrying until no leg is
        left with nothing to offer.

        Safe to call concurrently (e.g. from the startup task and the first
        ``/v1/models`` request) — the lock + flag guarantee a single pass at a time.
        Failures are swallowed so the seed catalog keeps routing working.

        One pass is not enough for a leg whose only name source is upstream: measured
        2026-10-31 16:47, the hub booted with the Settings → VPN node down, Antigravity's
        ``fetchAvailableModels`` failed, and because that leg ships no seed list (deliberately)
        it kept zero models while its card still read signed-in and live — until a restart.
        So the flag stays down while a live leg with an account still has no catalog, and
        ``models_refresh_task`` re-arms within ``_MODELS_RETRY_AFTER`` and a bounded number
        of passes.

        The budget is per *credential/seat state*, not per process: ``_models_state_signature``
        is re-read on entry, so a sign-in, a seat that shows up after boot, and a leg enabled
        on demand each start a fresh budget. That is what the give-up log below has always
        claimed and what a bare latch could not deliver — the gate used to outlive the reason
        it closed, and a leg that was empty at hour zero stayed empty for the whole process.
        """
        state = self._models_state_signature()
        if self._models_state is None:
            # Nothing has been given up on yet, so there is no stale verdict to discard:
            # adopt the current world and let the latch stand as it is.
            self._models_state = state
        elif state != self._models_state:
            logger.info(
                "credential or seat set changed; reopening the model catalog refresh "
                "(was %d leg(s), now %d)", len(self._models_state), len(state),
            )
            self._models_state = state
            self._models_refreshed = False
            self._models_passes = 0
            self._models_attempt = 0.0
        if self._models_refreshed:
            # Nothing to do in this world. Record that we looked, so the poll-side re-arm
            # below stays on its floor instead of re-checking on every /v1/models call.
            self._models_attempt = time.monotonic()
            return
        async with self._models_lock:
            if self._models_refreshed:
                return
            self._models_attempt = time.monotonic()
            self._models_passes += 1
            await self._refresh_all_models()
            pending = self._legs_without_catalog()
            self._models_refreshed = not pending or self._models_passes >= _MODELS_MAX_PASSES
            if pending and self._models_refreshed:
                logger.info(
                    "model catalog still empty for %s after %d passes; giving up until next sign-in",
                    ", ".join(pending), self._models_passes,
                )

    #: How long to leave a leg with no catalog alone before asking upstream again (the
    #: total is capped by ``_MODELS_MAX_PASSES``). The floor keeps a picker poll from
    #: re-spawning a slow CLI leg every second.
    _MODELS_RETRY_AFTER = 60.0

    def _legs_without_catalog(self) -> list[str]:
        """Legs that *should* be able to answer: a live credential, a schedulable account,
        and no model to offer. Anything else is not a retry candidate — an unconfigured
        card or a leg with no account must not be polled forever."""
        out: list[str] = []
        for name, prov in self.providers.items():
            # A leg that publishes no catalogue of its own (an umbrella such as
            # magpie, which fans out to its per-vendor legs) is answered by
            # definition. Counting it as pending burned the whole retry budget
            # on a leg that never could fill its list; once _MODELS_MAX_PASSES
            # ran out the refresh loop switched off for the rest of the session
            # and the picker showed "no model" while chat kept working.
            if not getattr(prov, "publishes_models", True):
                continue
            if prov.served_models or not any(a.schedulable() for a in prov.accounts):
                continue
            if self.credential_health(prov)[0]:
                out.append(name)
        return out

    def models_refresh_task(self) -> asyncio.Task:
        """The model-refresh task for this process, created on first ask and re-armed
        while a live leg still has no catalog — or once more whenever the credential/seat
        situation has moved since the last verdict.

        A reader that only wants the catalog can wait on this with a short timeout
        instead of doing the work itself — so a slow leg makes the answer *later*, never
        makes the request hang, and cancelling a waiter cannot take the refresh down
        with it.
        """
        task = getattr(self, "_refresh_task", None)
        if task is None:
            self._refresh_task = asyncio.create_task(self.ensure_models_refreshed())
        elif task.done() and (
            time.monotonic() - self._models_attempt >= self._MODELS_RETRY_AFTER
        ):
            # No `not self._models_refreshed` guard here on purpose: a latched gate is a
            # verdict about the world as it was when it closed, and only the gate itself
            # can tell whether that world still holds. Re-arming is cheap — with nothing
            # changed it re-reads the signature and returns — while skipping it is what
            # let a closed gate outlive its reason and never be asked again.
            self._refresh_task = asyncio.create_task(self.ensure_models_refreshed())
        return self._refresh_task

    async def _refresh_all_models(self) -> None:
        """Refresh every leg at once, not one after another.

        Measured 2026-10-29 on this machine: the spawn-based legs boot their own process
        before they answer (cline ~10 s, qwen ~25 s). Run in sequence they pushed the
        whole step past 35 s, and `/v1/models` waits on it — so a desktop that opened
        during those seconds saw a picker with nothing in it. Each leg is independent,
        so they run together and the slowest one sets the cost.
        """
        names = list(self.providers)
        await asyncio.gather(
            *(self._refresh_provider_models(name) for name in names),
            return_exceptions=True,
        )

    async def _refresh_provider_models(self, name: str) -> None:
        prov = self.providers.get(name)
        if prov is None:
            return
        acc = next((a for a in prov.accounts if a.schedulable()), None)
        if acc is None:
            # No usable account yet (e.g. token not injected) — keep seed.
            return
        result = await prov.refresh_models(acc)
        if result is not None:
            self._rebuild_model_index()

    def magpie_roster_probe(self) -> None:
        """Prove the lamps in the background: a catalogue is not evidence.

        magpie lists what its adapters know about, not what this account may turn. The
        sweep runs after startup so a vendor call never delays the gateway becoming
        healthy, and it writes into the same ledger ``list_models`` already consults —
        so an id that cannot answer goes grey *with the upstream's own reason attached*
        instead of wearing a green dot that lies.
        """
        umbrella = self.providers.get("magpie")
        if umbrella is None:
            return
        cfg = dict(self.config.get("providers", {}).get("magpie") or {})
        if cfg.get("probe", True) is False:
            return
        timeout = float(cfg.get("probe_timeout", 45.0))

        async def _sweep() -> None:
            from .providers.apps.magpie.probe import probe_roster

            try:
                await probe_roster(umbrella, timeout=timeout)
            except Exception:  # noqa: BLE001 - a sweep never takes the gateway down
                import logging as _logging

                _logging.getLogger("bezel").warning(
                    "magpie: roster probe failed", exc_info=True
                )

        try:
            asyncio.get_running_loop().create_task(_sweep())
        except RuntimeError:  # no loop (plain sync use): nothing to prove this way
            return

    def _rebuild_model_index(self) -> None:
        """Rebuild model_to_provider from the (possibly updated) served_models."""
        self.model_to_provider = {}
        for name, prov in self.providers.items():
            for m in prov.served_models:
                self.model_to_provider[m] = name

    def resolve(self, model: str) -> tuple:
        """Return (provider_or_list, canonical_model). Raises KeyError if unknown."""
        # 1) routing rules match on the RAW requested name (so "auto" can fan out)
        for rule in self.rules:
            if _matches(rule.get("match", ""), model):
                provs = rule.get("providers") or [rule["provider"]]
                target = rule.get("model", model)
                if target != model and target in self.model_to_provider:
                    model = target
                return provs, model
        # 2) alias rename (concrete model rename)
        model = self.aliases.get(model, model)
        if model in self.model_to_provider:
            return self.model_to_provider[model], model
        # 3) allow "provider/anything" even if not pre-declared
        if "/" in model:
            prov = model.split("/", 1)[0]
            if prov in self.providers:
                return prov, model
        raise KeyError(f"no route for model '{model}'")

    def credential_health(self, prov) -> tuple[bool, str]:
        """What a provider's own credential says right now — local, no network.

        Providers that hold a desktop-app credential implement `credential_health()`
        returning `(live, reason)`; anything else is assumed live, because "we did
        not ask" must not be reported as "it is broken".
        """
        probe = getattr(prov, "credential_health", None)
        if not callable(probe):
            return True, "ok"
        try:
            live, reason = probe()
            return bool(live), str(reason or ("live" if live else "unavailable"))
        except Exception as e:  # a broken probe is not evidence the leg works
            return False, f"probe_error:{type(e).__name__}"

    def _caps_of(self, prov, model: str) -> dict:
        """One model's flags — the row's own answer when the leg has one.

        A leg can answer for itself (`capabilities()`) or for a single id
        (`capabilities_for(model)`). Asking the second and never the first is what
        kept every catalogue row wearing the leg's uniform flag: magpie's transport
        is text-only, its WorkBuddy models are not, and copying the transport's
        answer onto 17 rows made the picker hide pictures that worked. A leg that
        cannot answer at all is a leg that said nothing — fall back to the leg's own
        flags rather than to `{}`, which a reader would take as "no tools either".
        """
        if prov is None:
            return {}
        probe = getattr(prov, "capabilities_for", None)
        caps = None
        if callable(probe):
            try:
                caps = probe(model)
            except Exception:  # noqa: BLE001 - a row must not fail on a flag
                caps = None
        if caps is None:
            caps = prov.capabilities()
        as_dict = getattr(caps, "as_dict", None)
        return as_dict() if callable(as_dict) else {}

    def _tuning_of(self, prov, model: str) -> dict:
        """One model's own adjustable surface, as the leg reports it.

        A leg that cannot answer is a leg that said nothing — never a leg that said
        "no choices" — so a broken `tuning()` falls back to the empty dict and the
        picker keeps its generic controls.
        """
        probe = getattr(prov, "tuning", None)
        if not callable(probe):
            return {}
        try:
            answer = probe(model)
        except Exception:  # noqa: BLE001 - a catalog row must not fail on a knob
            return {}
        return answer if isinstance(answer, dict) else {}

    def list_models(self, selectable_only: bool = False) -> list[dict]:
        out = []
        seen = set()
        now = int(time.time())
        for m in list(self.model_to_provider) + list(self.aliases):
            if m in seen:
                continue
            seen.add(m)
            prov_name = self.model_to_provider.get(m) or (m.split("/", 1)[0] if "/" in m else None)
            # aliases map to another model id; resolve provider via target
            if m in self.aliases:
                target = self.aliases[m]
                prov_name = self.model_to_provider.get(target, prov_name)
            prov = self.providers.get(prov_name) if prov_name else None
            caps = self._caps_of(prov, m)
            live, reason = self.credential_health(prov) if prov else (False, "unknown_provider")
            refused = model_health.quarantined(m)
            # A lamp needs proof, not a listing. The roster claims a vendor serves these
            # ids; the probe either confirmed it or could not (measured 2026-11-24: Devin
            # listed 24 rows and every probe ran into a timeout). Unproven is not the same
            # as refused — no cooling clock — but it is not green either.
            unproven = model_health.unproven_reason(m)
            # A model is *selectable* only when it can actually serve an agent turn.
            # The owner ruled on 2026-10-12 that no surface needs a `tools=False` leg
            # (L1, L2 and cron all need tool calls to come back into our loop), so a
            # text-only transport is not pickable — it stays usable as an offload
            # channel. Dead credentials drop out of that view too, and reappear on
            # their own once the desktop app renews them: no name list is involved.
            # A third way an id is not pickable: the upstream itself refused it twice
            # (`model_rejected`) — the config says the leg serves it, the traffic says
            # it does not right now, and the traffic is the measurement.
            usable = live and bool(caps.get("tools")) and not refused and not unproven
            # Filtering is a *view*, not the endpoint's default. `/v1/models` is the
            # OpenAI-compat catalog and `plobi.quota.gateway` derives the quota apps
            # from it; silently shrinking it would make those surfaces report "no
            # such model" for legs that are merely expired. Every row carries its own
            # verdict instead, so a consumer that wants the strict view asks for it.
            if not usable and selectable_only:
                continue
            # A cooling leg is not "unknown": it is spent until a known moment. On
            # 2026-11-05 the opencode free pool took a 429 and parked for 21 hours, yet
            # this table still reported 41 models as live/ok until the first chat attempt,
            # so every surface promised "usable" and then ate an undated 503. Carrying the
            # remaining seconds and the end time on the row lets any reader answer both
            # "why can this not be picked" and "when does it come back".
            _probe = getattr(prov, "quota_retry_after", None) if prov else None
            retry_after = None
            if callable(_probe) and reason == "quota_exhausted":
                try:
                    retry_after = int(_probe())
                except Exception:  # one row's metadata must not fail the whole catalog
                    retry_after = None
                if retry_after is not None and retry_after <= 0:
                    retry_after = None
            out.append(
                {
                    "id": m,
                    "object": "model",
                    "created": now,
                    "owned_by": "bezel",
                    "permission": [],
                    "root": m,
                    "parent": None,
                    # Plobi / Plobi extensions (OpenAI clients ignore unknown keys)
                    "provider": prov_name,
                    # The product's own name for that provider — the desktop's group
                    # title. Without it the picker prints the slug (a machine word);
                    # with it, magpie's providers each carry their vendor's name
                    # ("WorkBuddy", "WorkBuddy AI", …).
                    "provider_name": self._provider_name(prov),
                    "capabilities": caps,
                    # What this model itself says the user may change: its thinking levels,
                    # its context windows, its output cap. `{}` = the leg did not say
                    # (see `Provider.tuning`), which the picker reads as "keep the generic
                    # controls", not as "nothing is adjustable".
                    "tuning": self._tuning_of(prov, m),
                    "live": live,
                    "live_reason": reason,
                    "selectable": usable,
                    "unselectable_reason": (
                        ""
                        if usable
                        else (
                            # Naming the class of refusal ("model_rejected") told a user
                            # nothing about the model in front of them. The ledger keeps
                            # the upstream's own sentence, so the picker can explain
                            # itself instead of just going grey.
                            (model_health.refusal_reason(m) or "model_rejected")
                            if refused
                            else (unproven or (reason if not live else "no_tools"))
                        )
                    ),
                    # When does a cooling leg come back: seconds left plus a readable end
                    # time. The machine code stays in unselectable_reason ("quota_exhausted")
                    # so existing string matching keeps working; these two keys only add the
                    # deadline, letting a badge say "allowance spent, back at {available_at}"
                    # instead of an unavailable with no end.
                    "retry_after_seconds": retry_after,
                    "available_at": (
                        time.strftime("%Y-%m-%dT%H:%M:%S", time.localtime(now + retry_after))
                        if retry_after
                        else None
                    ),
                }
            )
        return out

    @staticmethod
    def _provider_name(prov) -> str:
        """The product's own name for a leg, when the leg knows one."""
        spec = getattr(prov, "card_spec", None)
        if not callable(spec):
            return ""
        try:
            return str((spec() or {}).get("name") or "").strip()
        except Exception:
            return ""

    async def refresh_quotas(self) -> None:
        """Poll every schedulable account's quota summary (best effort).

        One account's failure never stops the others and never raises out of
        here: the health endpoint must keep rendering the last snapshot.
        """
        for prov in self.providers.values():
            for acc in list(prov.accounts):
                if not acc.schedulable():
                    continue
                try:
                    await prov.refresh_quota(acc)
                except Exception:
                    continue
