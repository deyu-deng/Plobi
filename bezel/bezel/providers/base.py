"""Provider abstraction layer.

Every desktop app we aggregate (Cursor / Antigravity / Workbuddy) is modeled as a
`Provider`. A Provider owns one or more `Account`s (upstream credentials) and knows
how to:

  1. load / refresh credentials from the desktop app's local storage
  2. translate an OpenAI ChatCompletion request into the upstream's native protocol
  3. translate the upstream response (incl. streaming) back into OpenAI shape
  4. read remaining quota / rate-limit signals

The contract is deliberately narrow so the scheduler (bezel/scheduler.py) can treat
all providers uniformly. This mirrors Sub2API's `internal/gateway` adapter idea and
antigravity-proxy's format-conversion modules.
"""

from __future__ import annotations

import asyncio
import enum
import time
from collections.abc import AsyncIterator
from dataclasses import dataclass, field

import httpx


class AccountState(str, enum.Enum):
    ACTIVE = "active"  # schedulable
    COOLDOWN = "cooldown"  # 429 / temporary backoff, will recover
    REAUTH = "reauth"  # 401 / refresh token dead, needs user re-login
    DISABLED = "disabled"  # 403 entitlement / manually disabled


@dataclass
class Credential:
    """Normalized credential blob. Providers fill what they have."""

    access_token: str = ""
    refresh_token: str = ""
    expires_at: float = 0.0  # unix ts; 0 = unknown
    extra: dict = field(
        default_factory=dict
    )  # provider-specific (checksum, session id, client_id...)

    def is_expired(self, skew: float = 60.0) -> bool:
        return self.expires_at != 0 and time.time() >= (self.expires_at - skew)


@dataclass
class Account:
    """A single upstream seat inside a provider's pool."""

    id: str
    provider: str
    label: str = ""
    cred: Credential = field(default_factory=Credential)
    state: AccountState = AccountState.ACTIVE
    cooldown_until: float = 0.0
    fail_count: int = 0
    # The last thing the upstream said when it stopped serving this seat ("429 rate
    # limited [upstream body: ...]"). Kept so a later "no account available" can tell
    # the user *why* instead of guessing "the lease probably expired" — measured
    # 2026-12-10: the seat was cooling from a free-tier 429 while the card claimed the
    # login lease was stale, which sends the user to re-login over a spent allowance.
    refusal: str = ""
    # passive quota view, refreshed from upstream rate-limit headers (Sub2API style)
    quota: dict = field(default_factory=dict)
    lock: asyncio.Lock = field(default_factory=asyncio.Lock, repr=False)

    def schedulable(self) -> bool:
        if self.state == AccountState.ACTIVE:
            return True
        if self.state == AccountState.COOLDOWN and time.time() >= self.cooldown_until:
            self.state = AccountState.ACTIVE
            self.fail_count = 0
            self.refusal = ""
            return True
        return False

    async def revive_accounts(self) -> bool:
        """Bring this leg's retired accounts back if the credential is usable again.

        Default: nothing to do. A leg that can renew its own credential locally should
        override this — otherwise one network blip marks an account "needs re-auth" and
        it stays dead until the process restarts, while the card says everything is fine.
        Returns True when at least one account became schedulable.
        """
        return False

    def trip(self, seconds: float, refusal: str = ""):
        """Circuit-break this account for `seconds` (exponential caller-side).

        ``refusal`` is what the upstream answered, kept verbatim so the error card can
        explain the refusal later instead of inventing a cause.
        """
        self.state = AccountState.COOLDOWN
        self.cooldown_until = time.time() + seconds
        self.fail_count += 1
        if refusal:
            self.refusal = refusal


class UpstreamError(Exception):
    """Raised by adapters so the scheduler can decide retry vs. fail-fast."""

    def __init__(
        self,
        status: int,
        message: str,
        retryable: bool = False,
        reauth: bool = False,
        cooldown: float = 0.0,
    ):
        super().__init__(message)
        self.status = status
        self.retryable = retryable
        self.reauth = reauth
        self.cooldown = cooldown


@dataclass(frozen=True)
class Capabilities:
    """What a provider can honestly do over the OpenAI surface.

    Exposed on ``GET /v1/models`` so clients (Plobi desktop / Plobi) can hide
    models that cannot serve the current agent features (tools, vision, ...).
    """

    stream: bool = True
    tools: bool = False
    vision: bool = False
    embeddings: bool = False
    # True when the provider keeps a multi-turn / tool session across requests
    # (e.g. long-lived CLI process). Stateless flatten-every-turn CLIs are False.
    sessionful: bool = False
    # compliant | gray | research  — product routing hint, not a security boundary
    compliance: str = "research"

    def as_dict(self) -> dict:
        return {
            "stream": self.stream,
            "tools": self.tools,
            "vision": self.vision,
            "embeddings": self.embeddings,
            "sessionful": self.sessionful,
            "compliance": self.compliance,
        }


class Provider:
    """Base class. Subclasses implement the abstract methods."""

    name: str = "base"
    # Human label for the sign-in surface (the registry key is routing vocabulary).
    display_name: str = ""
    # model ids this provider serves in the unified namespace, e.g. "cursor/gpt-4o"
    served_models: tuple[str, ...] = ()
    # Does this leg own a catalogue? Umbrella legs only fan out to their
    # per-vendor children and deliberately keep ``served_models`` empty, so an
    # empty list there is the intended state, not a failed refresh.
    publishes_models: bool = True
    # Default capability flags; subclasses override ``capabilities()`` when needed.
    default_capabilities: Capabilities = Capabilities()

    def __init__(self, config: dict, http: httpx.AsyncClient):
        self.config = config
        self.http = http
        self.accounts: list[Account] = []

    def capabilities(self) -> Capabilities:
        """Return capability flags for this provider (overridable per subclass)."""
        return self.default_capabilities

    def capabilities_for(self, model: str) -> Capabilities:
        """The flags of **this model**, which need not be the provider's.

        `capabilities()` answers for a leg; a catalogue row answers for one id. They
        differ exactly where it matters: one leg sells a text-only cheap tier beside
        a vision flagship, and copying the leg's answer onto every row turned a
        whole vendor's roster into "no pictures" (measured 2026-12-02: all 17
        WorkBuddy models read images while `/v1/models` said `vision: false`).

        The default keeps the two equal — a leg with one uniform answer has nothing
        more to say, and "did not say" must not become "does not have".
        """
        return self.capabilities()

    # --- presence --------------------------------------------------------
    def present(self) -> bool:
        """Is this product installed on this machine at all?

        The settings surface lists what the scan finds (user ruling 2026-10-27:
        「自动扫描用户电脑中存在的产品，并选择相应卡片」) — Plobi never downloads an
        app or a CLI for the user, so a product that is not here has no card to show.
        Providers that ride a local desktop session override this with the probe they
        already have; a browser-OAuth leg (Antigravity) is reachable by signing in, so
        it stays visible without any local install.
        """
        return True

    def signed_in(self) -> tuple[bool, str]:
        """Does the user have a credential for this leg? A *credential* question only.

        Two things must not be answered with one field, because the settings card turns
        the second one into a login button the user already pressed:

          * `signed_in` — he has a session over there. Changes when he signs in, or when
            that credential expires.
          * `credential_health` — can this leg serve a turn *right now*. Also folds in
            reachability (the Settings → VPN node), which is a network condition no
            amount of logging in fixes.

        Legs whose credential we can read override this. The default keeps the two
        answers equal, which is honest for a leg with no node involved.
        """
        health = getattr(self, "credential_health", None)
        if not callable(health):
            return True, "ok"
        live, reason = health()
        return bool(live), str(reason or "ok")

    # --- what one model can change ---------------------------------------
    def tuning(self, model: str) -> dict:
        """What *this model* lets the user change, copied from what the vendor wrote.

        A leg that reads a live catalogue can answer with the model's own numbers —
        the thinking levels it actually sells, the context windows it offers, its
        output cap. `/v1/models` puts the answer on every row as `tuning`, and an
        empty dict means "this leg did not say", never "there is nothing to choose":
        the picker keeps its generic controls for that model instead of inventing a
        list we cannot back up.
        """
        return {}

    # --- how long a leg stays shut ---------------------------------------
    def quota_retry_after(self) -> int | None:
        """Seconds until this leg can serve again, or None when nothing is cooling.

        Some legs are not broken, they are *spent*: the upstream answered 429 with
        its own ``retry-after`` and the leg parked itself for exactly that long.
        Saying so is what lets the HTTP surface send a real ``Retry-After`` instead
        of an untimed "service unavailable", and what lets ``/v1/models`` state when
        the rows come back. Legs with no such notion answer None and behave as before.
        """
        return None

    # --- remembering that cooldown across a restart -----------------------
    def note_cooldown(self, seconds: float, reason: str = "quota_exhausted") -> None:
        """Record that this leg is parked for ``seconds`` (from now), and why.

        The in-memory field a provider keeps dies with the process, and a gateway
        restart is routine.  A leg that the upstream said "not for another ten
        hours" must still say so after the restart — otherwise the picker offers
        its models again and the user finds out by clicking one
        (user, 2026-11-08 21:2x: 「开关打开就一定要能用」).
        """
        from .. import leg_cooldown

        leg_cooldown.note(self.name, seconds, reason)

    def cooldown_remaining(self) -> float:
        """Seconds left on this leg's recorded cooldown; 0 when it is not parked."""
        from .. import leg_cooldown

        return leg_cooldown.remaining(self.name)

    def clear_cooldown(self) -> None:
        """Forget this leg's cooldown — a served turn is the proof that it is back."""
        from .. import leg_cooldown

        leg_cooldown.clear(self.name)

    # --- sign-in ---------------------------------------------------------
    def login_plan(self) -> dict:
        """How the user signs into THIS provider, stated by the provider itself.

        The desktop's 连接 button asks the hub for a plan instead of carrying a
        hardcoded list of product names, so adding a leg never means editing the
        app. Shapes:

          ``{"kind": "local_session", "reason": ...}``  already signed in over there
          ``{"kind": "cli_login", "binary": ..., "argv": [...], "timeout": ...}``
                run that CLI's own login; it prints the URL and waits
          ``{"kind": "oauth", "runner": callable}``      the provider owns a browser
                OAuth flow (Antigravity: PKCE + local callback)
          ``{"kind": "none", "reason": ...}``            **we did not wire it** — which
                is not the same claim as "it is broken", and must never read as one.

        Declaring nothing is the default on purpose: an unverified login command
        would open a browser to the wrong place and look like a working button.
        """
        return {"kind": "none", "reason": "not declared"}

    # --- lifecycle -------------------------------------------------------
    async def discover_accounts(self) -> list[Account]:
        """Load credentials from the desktop app's local storage. Return accounts."""
        raise NotImplementedError

    async def ensure_fresh(self, acc: Account) -> None:
        """Refresh access_token in place if expired. Raise UpstreamError(reauth=True)
        when the refresh token itself is dead."""
        raise NotImplementedError

    # --- request path ----------------------------------------------------
    async def chat(self, acc: Account, oai_req: dict) -> dict:
        """Non-streaming: return an OpenAI ChatCompletion object."""
        raise NotImplementedError

    async def chat_stream(self, acc: Account, oai_req: dict) -> AsyncIterator[dict]:
        """Streaming: yield OpenAI chat.completion.chunk dicts."""
        raise NotImplementedError
        yield  # pragma: no cover  (make this an async generator)

    # --- embeddings ----------------------------------------------------
    async def embeddings(self, acc: Account, oai_req: dict) -> dict:
        """OpenAI /v1/embeddings. Default: unsupported (real adapters add this)."""
        raise UpstreamError(501, "embeddings not supported by this provider", retryable=False)

    # --- introspection ---------------------------------------------------
    async def refresh_quota(self, acc: Account) -> None:
        """Optionally poll upstream for remaining quota. No-op by default."""
        return None

    async def refresh_models(self, acc: Account) -> list[str] | None:
        """Optionally refresh the provider's served model list from upstream.

        Returns the new short model ids on success, or ``None`` to signal
        "unsupported / failed" so the registry keeps the existing catalog.
        Subclasses that can discover models dynamically override this.
        """
        return None

    # --- helpers shared by subclasses -----------------------------------
    @staticmethod
    def _classify_http(status: int) -> UpstreamError | None:
        """Map upstream HTTP status to our retry/cooldown/reauth policy.
        Mirrors Sub2API: 401->reauth, 403->disable, 429->cooldown."""
        if status == 401:
            return UpstreamError(401, "unauthorized", reauth=True)
        if status == 403:
            return UpstreamError(403, "entitlement/forbidden", retryable=False)
        if status == 429:
            return UpstreamError(429, "rate limited", retryable=True, cooldown=30.0)
        if status >= 500:
            return UpstreamError(status, "upstream 5xx", retryable=True, cooldown=5.0)
        return None
