"""principal wiring (B3): route the principal loop through the quota pool.

``ModelConfirmer`` (and any future principal call site) currently spends against a
single ``PLOBI_PRINCIPAL_CHAT_URL`` endpoint. B3 makes that spend *source-aware*:

- :func:`resolve_principal_endpoint` returns the endpoint of the source the pool picks
  (cheap-first, bezel-fallback, skip-unavailable);
- :class:`QuotaAwareCompleter` is a drop-in completer that wraps a per-source
  ``send`` and does real failover — when a source errors, it is marked failed
  and the next candidate is tried, up to ``max_attempts``.

This is the "source 失效自动切换" acceptance criterion, in code rather than in
a mock. The underlying ``send`` is injectable so tests can drive the failover
without any network.
"""

from __future__ import annotations

import json
import logging
import urllib.error
import urllib.request
from typing import Callable, Optional

from plobi.quota.pool import QuotaPool, get_quota_pool
from plobi.quota import usage_ledger
from plobi.quota.sources import QuotaSource

logger = logging.getLogger(__name__)

_DEFAULT_TIMEOUT = 20.0

#: Spend bound per source kind. A desktop-quota channel fronting a spawn-CLI
#: adapter boots a whole agent process per request — measured on this machine
#: 2026-10-07: 43.2 s and 43.4 s for the bare CLI, 41.1–62.2 s through the
#: gateway, on three different models. One flat 20 s bound therefore timed out
#: *every* desktop-quota spend, and because a timeout is swallowed into
#: ``None`` the failure was silent. HTTP-backed cheap APIs keep the short bound.
_KIND_TIMEOUTS = {"bezel": 120.0}


def _cost_of(usage: dict) -> float | None:
    """Money only if someone actually reported it. Never 0 by default (R-073)."""
    for key in ("total_cost_usd", "cost", "cost_usd"):
        value = usage.get(key)
        if isinstance(value, (int, float)):
            return float(value)
    return None


def _cost_status(usage: dict) -> str:
    if _cost_of(usage) is not None:
        return usage_ledger.COST_STATUS_PRICED
    return (
        usage_ledger.COST_STATUS_USAGE_NO_PRICE
        if usage
        else usage_ledger.COST_STATUS_NO_USAGE
    )


def spend_timeout(source: QuotaSource) -> float:
    return _KIND_TIMEOUTS.get(source.kind, _DEFAULT_TIMEOUT)


def resolve_principal_endpoint(pool: Optional[QuotaPool] = None) -> Optional[dict]:
    """Return ``{base_url, api_key, model}`` for the source the pool picks.

    ``None`` when no source is usable (caller degrades — never hard-block).

    Takes a catalog read first (TTL-guarded, never raises) so a desktop app the
    user just connected is spendable without restarting the process.
    """
    pool = pool or get_quota_pool()
    pool.refresh_gateway()
    source = pool.resolve()
    if source is None:
        return None
    return source.endpoint


def _default_send(prompt: str, source: QuotaSource, *, timeout: Optional[float] = None) -> Optional[str]:
    """POST ``prompt`` to ``source`` as an OpenAI-compatible completion.

    Raises on any transport/HTTP error (so the caller can fail over). An empty
    answer is *not* treated as success here: the gateway already turns
    "the CLI exited 0 but printed nothing" into a 502, so a 200 with no text
    would mean something upstream regressed — let it surface as a failure.
    """
    if timeout is None:
        timeout = spend_timeout(source)
    if not source.base_url or not source.api_key:
        raise RuntimeError(f"source {source.name!r} has no endpoint credential")
    body = json.dumps(
        {
            "model": source.model,
            "temperature": 0,
            "messages": [{"role": "user", "content": prompt}],
        },
        ensure_ascii=False,
    ).encode("utf-8")

    # ``base_url`` is an OpenAI **base** (``…/v1``), not a request target — every
    # gateway-facing config in this repo stores it that way, including the derived
    # sources from ``plobi.quota.gateway``. Same normalisation as
    # ``plobi.agents.registry._openai_chat_complete``; posting to the bare base
    # returns 404, which a caller would otherwise read as "this source is dead".
    url = source.base_url.rstrip("/")
    if not url.endswith("/chat/completions"):
        url = f"{url}/chat/completions"

    request = urllib.request.Request(
        url,
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": f"Bearer {source.api_key}",
        },
        method="POST",
    )
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read().decode("utf-8"))

    choices = payload.get("choices") or []
    message = choices[0].get("message") or {} if choices else {}
    content = message.get("content")
    text = content if isinstance(content, str) else ""
    # The response almost always carries a usage block; nobody used to read it.
    usage = payload.get("usage") if isinstance(payload.get("usage"), dict) else {}
    usage_ledger.record(
        source=getattr(source, "name", "?"),
        kind=getattr(source, "kind", ""),
        ok=bool(text.strip()),
        error_class="" if text.strip() else "empty_completion",
        usage=usage,
        cost=_cost_of(usage),
        cost_status=_cost_status(usage),
    )

    if not text.strip():
        # The gateway turns "the CLI exited 0 but printed nothing" into a 502, so
        # an empty 200 means something regressed upstream. Raising here keeps a
        # blank response from arriving as a *successful* answer the UI then shows.
        raise RuntimeError(f"source {source.name!r} returned an empty completion")

    return text


def _record_unresolved(error_class: str) -> None:
    """A row for the two ways this completer gives up *without* calling anything.

    Without it, "no usable source" and "attempts exhausted" leave no trace in the
    ledger, so a round that failed leaves only the successful attempts behind and
    the cause has to be reconstructed from token counts.
    """
    usage_ledger.record(
        source="quota-route",
        kind="route",
        attempted=False,
        ok=False,
        error_class=error_class,
        cost_status=usage_ledger.COST_STATUS_NOT_ATTEMPTED,
    )


class QuotaAwareCompleter:
    """A ``ModelConfirmer``-compatible completer that fails over across sources.

    Implements the ``Completer`` protocol ``(prompt, route) -> Optional[str]``.
    Each attempt resolves the current source from the pool, sends through
    ``send``, and on a raised error **or an empty reply** marks that source failed
    and retries the next candidate — an empty answer is never handed to the caller
    as if it were one. ``None`` means "nothing answered", and it is always
    accompanied by a ledger row naming why. ``route`` is preserved for the
    caller's ADR-0011 bookkeeping; the actual endpoint + model come from the
    selected source.
    """

    def __init__(
        self,
        pool: Optional[QuotaPool] = None,
        *,
        send: Optional[Callable[[str, QuotaSource], Optional[str]]] = None,
        max_attempts: int = 3,
        timeout: Optional[float] = None,
    ) -> None:
        self._pool = pool
        self._send = send
        self._max_attempts = max(1, max_attempts)
        # ``None`` = decide per source (see :data:`_KIND_TIMEOUTS`).
        self._timeout = timeout

    def __call__(self, prompt: str, route) -> Optional[str]:
        pool = self._pool or get_quota_pool()
        send = self._send or (
            lambda p, s: _default_send(p, s, timeout=self._timeout)
        )
        pool.refresh_gateway()

        for _ in range(self._max_attempts):
            source = pool.resolve()
            if source is None:
                logger.warning("plobi quota: no usable source; leaving unresolved")
                _record_unresolved("no_usable_source")
                return None
            try:
                reply = send(prompt, source)
            except (urllib.error.URLError, OSError, json.JSONDecodeError, KeyError, RuntimeError) as exc:
                logger.warning("plobi quota: source %r failed (%s); failing over", source.name, exc)
                # One row per attempt: "did we even call it, which source, how many
                # times" must be answerable even when the sender is injected and no
                # usage block exists to read.
                usage_ledger.record(
                    source=getattr(source, "name", "?"),
                    kind=getattr(source, "kind", ""),
                    ok=False,
                    error_class=type(exc).__name__,
                    cost_status=usage_ledger.COST_STATUS_NOT_ATTEMPTED,
                )
                pool.mark_failed(source.name)
                continue
            got = bool(reply and reply.strip())
            usage_ledger.record(
                source=getattr(source, "name", "?"),
                kind=getattr(source, "kind", ""),
                ok=got,
                error_class="" if got else "empty_reply",
                cost_status=usage_ledger.COST_STATUS_NO_USAGE,
            )
            if not got:
                # An empty answer is not an answer. ``_default_send`` already raises
                # for this shape, so returning it here would make the two senders
                # disagree about the same reply — and the caller above would then
                # treat "nothing came back" as a completed round.
                logger.warning("plobi quota: source %r returned an empty completion; failing over", source.name)
                pool.mark_failed(source.name)
                continue
            return reply

        logger.warning("plobi quota: exhausted %d source attempts", self._max_attempts)
        _record_unresolved("attempts_exhausted")
        return None
