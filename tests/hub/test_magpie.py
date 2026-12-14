"""Offline contracts for the Magpie leg.

magpie is somebody else's project (MIT, github.com/yetone/magpie): a local
multi-model gateway that keeps the vendor subscriptions behind one
OpenAI-compatible endpoint and serves most of them through community provider
plugins. This leg only has to do three things, and each is pinned here:

1. find the gateway and know it is there (`GET /api/hello` says `magpie`);
2. publish **their** roster with **their** per-model numbers — the window, the
   thinking levels, the output cap — because that is the whole point of reading
   a live catalogue instead of writing one down ourselves;
3. send the turn under our own key name, so the calls are counted as ours.

No network, no magpie installed: the transport is an httpx mock and the hello
probe is answered by the leg's own seam.
"""

from __future__ import annotations

import asyncio
import json

import httpx
import pytest

from providers.hub.providers.apps.magpie import MagpieProvider, MagpieProviderLeg, their_list
from providers.hub.providers.base import UpstreamError


def _provider(http, **extra):
    config = {
        "timeout": 30,
        **extra,
    }
    return MagpieProvider(config, http)


@pytest.fixture(autouse=True)
def no_local_settings(tmp_path, monkeypatch):
    """Nobody's magpie settings on this machine — the port is ours to set."""
    settings = tmp_path / "magpie" / "settings.json"
    monkeypatch.setattr(MagpieProvider, "_settings_path", lambda self: settings)
    return settings


def _models_payload() -> dict:
    """A slice of magpie's own catalogue, in the shape their docs describe."""
    return {
        "object": "list",
        "data": [
            {
                "id": "opencode-zen-free/big-pickle",
                "display_name": "Big Pickle",
                "owned_by": "opencode-zen-free",
                "context_window": 200000,
                "max_output_tokens": 32000,
                "reasoning": {"effort": "high"},
                "supported_reasoning_levels": [{"effort": "low"}, {"effort": "high"}],
            },
            {
                "id": "workbuddy/hy4free",
                "display_name": "Hy4",
                "owned_by": "workbuddy",
                "context_window": 960000,
                "max_output_tokens": 64000,
            },
            {"display_name": "a row with no id cannot be routed"},
        ],
    }


def _http(routes: dict):
    def handler(request: httpx.Request) -> httpx.Response:
        path = request.url.path
        if path in routes:
            return routes[path]
        return httpx.Response(404, json={"error": "no route"})

    return httpx.AsyncClient(transport=httpx.MockTransport(handler))


def _with_gateway(prov, *, live=True):
    """Answer the hello probe the way the gateway would."""
    prov._hello_body = lambda: ({"name": "magpie", "version": "0.1.0"} if live else None)
    return prov


# --- is it there -----------------------------------------------------------


def test_magpie_is_not_a_card_the_user_configures():
    """The Providers screen lists what *he* signs in to; magpie is behind it.

    User ruling (11-09 20:0x): 「不要这样弄。我说了前端还是用我们自己的操作逻辑。
    要配置 workbuddy 就要在相应的卡片点击加号配置的」 — so WorkBuddy keeps its own
    card and its own "+", and magpie (which ships with us) must not appear as
    one more thing to configure.
    """
    from providers.hub.registry import ADAPTED_APPS

    prov = _with_gateway(_provider(_http({})))
    assert prov.present() is False, "a leg that is not a product must not become a card"
    assert "magpie" not in ADAPTED_APPS, "the card list is the table of products"


def test_a_gateway_that_answers_is_live():
    prov = _with_gateway(_provider(_http({})))
    assert prov.credential_health() == (True, "ok")


def test_a_gateway_that_is_not_there_says_so_with_a_reason_the_screen_owns():
    """The reason must be one the four locales already know how to say.

    A machine word we invent would reach the card's tooltip verbatim.
    """
    prov = _with_gateway(_provider(_http({})), live=False)
    live, reason = prov.credential_health()
    assert live is False
    assert reason == "no_desktop_credential"


def test_something_else_on_that_port_is_not_magpie():
    prov = _provider(_http({}))
    prov._hello_body = lambda: {"name": "something-else"}
    assert prov.credential_health() == (False, "no_desktop_credential")


# --- where it is -----------------------------------------------------------


def test_the_port_comes_from_magpies_own_settings(no_local_settings):
    no_local_settings.parent.mkdir(parents=True, exist_ok=True)
    no_local_settings.write_text(json.dumps({"port": 4321}), encoding="utf-8")
    prov = _provider(_http({}))
    assert prov._base_url() == "http://127.0.0.1:4321"


def test_a_missing_settings_file_falls_back_to_their_default_port(no_local_settings):
    prov = _provider(_http({}))
    assert prov._base_url() == "http://127.0.0.1:3425"


# --- the roster ------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_roster_is_theirs_and_it_carries_their_own_numbers():
    http = _http({"/v1/models": httpx.Response(200, json=_models_payload())})
    prov = _with_gateway(_provider(http))

    accounts = await prov.discover_accounts()
    assert len(accounts) == 1, "the gateway needs no credential of ours"

    got = await prov.refresh_models(accounts[0])
    # The umbrella publishes nothing: every row belongs to the provider leg for
    # its own vendor, so the same models are never listed twice under two names.
    assert prov.served_models == (), prov.served_models
    assert got is None, "the umbrella is a reader, not a leg"

    leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "opencode-zen-free", "name": "OpenCode Zen Free"},
        umbrella=prov,
    )
    served = await leg.refresh_models(accounts[0])
    assert served == ["opencode-zen-free/big-pickle"], served
    assert leg.served_models == tuple(served)

    big_pickle = leg.tuning("opencode-zen-free/big-pickle")
    assert big_pickle["context"]["choices"] == [200000], big_pickle
    assert big_pickle["context"]["max"] == 200000
    assert big_pickle["max_output"] == 32000
    assert big_pickle["efforts"] == ["low", "high"], big_pickle
    assert big_pickle["default_effort"] in big_pickle["efforts"]

    wb_leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "workbuddy", "name": "WorkBuddy"},
        umbrella=prov,
    )
    await wb_leg.refresh_models(accounts[0])
    hy4 = wb_leg.tuning("workbuddy/hy4free")
    assert hy4["context"]["choices"] == [960000], hy4
    assert "efforts" not in hy4, "a model that says nothing keeps the generic controls"


@pytest.mark.asyncio
async def test_a_gateway_that_cannot_be_read_keeps_what_we_had():
    http = _http({"/v1/models": httpx.Response(500, json={"error": "boom"})})
    prov = _with_gateway(_provider(http))
    accounts = await prov.discover_accounts()

    assert await prov.refresh_models(accounts[0]) is None
    assert prov.served_models == (), "a failed read must not invent a roster"


# --- the turn --------------------------------------------------------------


@pytest.mark.asyncio
async def test_the_turn_goes_out_under_our_own_key_name():
    seen: dict = {}

    def handler(request: httpx.Request) -> httpx.Response:
        seen["url"] = str(request.url)
        seen["auth"] = request.headers.get("authorization")
        seen["body"] = json.loads(request.content.decode("utf-8"))
        return httpx.Response(200, json={
            "id": "chatcmpl-x",
            "object": "chat.completion",
            "choices": [{"index": 0, "message": {"role": "assistant", "content": "hi"},
                         "finish_reason": "stop"}],
        })

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        out = await prov.chat(accounts[0], {
            "model": "magpie/opencode-zen-free/big-pickle",
            "messages": [{"role": "user", "content": "hi"}],
            "tools": [{"type": "function", "function": {"name": "read_file"}}],
        })

    assert seen["url"].endswith("/v1/chat/completions")
    assert seen["auth"] == "Bearer magpie-plobi", "our calls are counted under our own name"
    assert seen["body"]["model"] == "opencode-zen-free/big-pickle", "their id, not ours"
    assert seen["body"]["stream"] is False
    assert seen["body"]["tools"], "the tool list has to reach the gateway"
    assert out["model"] == "magpie/opencode-zen-free/big-pickle"
    assert out["choices"][0]["message"]["content"] == "hi"

# --- our table is the truth about the cards --------------------------------
#
# magpie ships several releases a day and its `plugin list --json` is an
# internal shape. If that JSON decided the cards, a rename on their side would
# rename our cards — and our model ids with them (the user's presets and
# sessions hold those ids). So: our table decides, their CLI only answers
# "does this provider still exist".


def test_the_login_command_gets_a_real_terminal(tmp_path, monkeypatch):
    """（这一条已被「点名方法」取代：magpie 的菜单不该出现，也就不需要终端窗口。）

    留着的理由是**记下那条走错的路**：2026-11-10 先试的是「给它一个真终端」
    （`tty`），那确实让菜单画出来了，可菜单在**另一个窗口**里，用户看不见 ⇒
    卡片照样一直转圈。真正的解是下面那条：自己点名方法，菜单压根不出现。
    """
    prov = _provider(_http({}))
    # 隔离配置目录：这台机器真的装着 magpie，它的表会把这条件测成另一件事。
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setattr(MagpieProvider, "_binary", lambda self: None)
    leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "workbuddy", "upstream": "workbuddy", "name": "WorkBuddy"},
        umbrella=prov,
    )
    plan = leg.login_plan()

    # 没有 magpie 的表（他们那份读不到）时退回「给个终端」——那是唯一还能走的路。
    assert plan["argv"][:3] == ["plugin", "login", "workbuddy"]
    assert plan.get("tty") is True, "读不到他们那张表 ⇒ 退回真终端，别让登录无声无息地死掉"


def test_the_login_names_the_method_so_no_menu_appears(tmp_path, monkeypatch):
    """magpie 的登录不给方法就会在终端上问菜单——被管道接走时它一个字都不吐、干等。

    实测 2026-11-10 17:0x：卡片一直转圈，会话 `failed`，`detail` 是菜单尾巴
    「3. WorkBuddy API key；>」。magpie 的 `plugin login <provider> [method]`
    接受 1 基序号／标签／类型 ⇒ 我们自己从它那张表里点名「浏览器登录」那一个。
    """
    magpie_dir = tmp_path / "magpie"
    magpie_dir.mkdir(parents=True, exist_ok=True)
    (magpie_dir / "plugin-providers.json").write_text(
        json.dumps([
            {
                "id": "workbuddy",
                "methods": [
                    {"type": "oauth", "label": "WorkBuddy account (browser)"},
                    {"type": "oauth", "label": "WorkBuddy desktop's sign-in"},
                    {"type": "api", "label": "WorkBuddy API key"},
                ],
            }
        ]),
        encoding="utf-8",
    )
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    prov = _provider(_http({}))
    leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "workbuddy", "upstream": "workbuddy", "name": "WorkBuddy"},
        umbrella=prov,
    )
    plan = leg.login_plan()

    assert plan["argv"] == ["plugin", "login", "workbuddy", "WorkBuddy account (browser)"]
    assert plan.get("tty") is False, "点了方法名就不该再开终端窗口（菜单不会再出现）"


def test_a_provider_with_only_a_key_sign_in_keeps_the_terminal(tmp_path, monkeypatch):
    """只有一个「填 key」的方法时，键要人敲 ⇒ 终端还是得给。"""
    magpie_dir = tmp_path / "magpie"
    magpie_dir.mkdir(parents=True, exist_ok=True)
    (magpie_dir / "plugin-providers.json").write_text(
        json.dumps([
            {"id": "opencode-zen-free", "methods": [{"type": "api", "label": "Zen 免费访问（密钥填 public）"}]}
        ]),
        encoding="utf-8",
    )
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    prov = _provider(_http({}))
    leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "opencode-zen-free", "upstream": "opencode-zen-free"},
        umbrella=prov,
    )
    plan = leg.login_plan()

    assert plan["argv"] == ["plugin", "login", "opencode-zen-free"]
    assert plan.get("tty") is True, "键要人敲 ⇒ 得有终端"


def test_every_provider_magpie_reports_gets_a_card():
    """The set is theirs; the wording is ours.

    A provider we have never named still shows — under the name its vendor
    reported. That is precisely the case a fixed table used to swallow, and it
    is why this file no longer decides who exists.
    """
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {
        "workbuddy": {"id": "workbuddy", "name": "WorkBuddy"},
        "opencode-zen-free": {"id": "opencode-zen-free", "name": "OpenCode Zen Free"},
        "brand-new-one": {"id": "brand-new-one", "name": "Brand New One"},
    }
    specs = asyncio.run(prov.provider_specs())

    ids = [s["id"] for s in specs]
    assert "workbuddy" in ids and "opencode-zen-free" in ids, ids
    assert "brand-new-one" in ids, "它报出来的就该出卡，哪怕我们还没给它起名字"

    names = {s["id"]: s["name"] for s in specs}
    assert names["workbuddy"] == "WorkBuddy", "命名过 ⇒ 读我们的名字"
    assert names["brand-new-one"] == "Brand New One", "没命名过 ⇒ 读它自报的名字"

    intros = {s["id"]: s["intro_key"] for s in specs}
    assert intros["workbuddy"] == "workbuddy"
    assert intros["opencode-zen-free"] == "opencode_cli", "免费池复用现成的四语键"

def test_an_unnamed_provider_is_a_naming_todo_not_a_missing_card():
    """未命名不挡卡 —— 这份清单现在只是提醒我们补措辞。"""
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {
        "workbuddy": {"id": "workbuddy", "name": "WorkBuddy"},
        "brand-new-one": {"id": "brand-new-one", "name": "Brand New One"},
    }
    unclaimed = prov.unclaimed_providers()
    assert [u["id"] for u in unclaimed] == ["brand-new-one"], unclaimed

def test_our_model_ids_survive_their_rename():
    """Their provider id is a wire detail; ours is what the user's presets hold."""
    prov = _with_gateway(_provider(_http({})))
    leg = MagpieProviderLeg(
        {"base_url": "http://127.0.0.1:3425"},
        prov.http,
        {"id": "workbuddy", "upstream": "workbuddy-v2", "name": "WorkBuddy"},
        umbrella=prov,
    )
    assert leg._map_model("workbuddy/hy4free") == "workbuddy-v2/hy4free"
    assert leg.provider_of("workbuddy/hy4free") == "workbuddy"


def test_the_cards_exist_even_when_magpie_is_not_running():
    """Magpie missing is a reason we can say out loud — not a missing card."""
    prov = _provider(_http({}))
    prov._hello_body = lambda: None
    prov._their_provider_ids = lambda: None
    specs = asyncio.run(prov.provider_specs())
    assert specs, "our table does not depend on them being up"

    leg = MagpieProviderLeg({"base_url": "http://127.0.0.1:3425"}, prov.http, specs[0], umbrella=prov)
    signed, reason = leg.signed_in()
    assert signed is False
    assert "Magpie" in reason, reason


# --- their roster ---------------------------------------------------------
#
# magpie has **no** HTTP endpoint for its provider list (that was measured:
# /api/providers, /v1/providers, /api/plugins all answer 404), and
# `plugin list --json` answers `providers: null` unless their plugin host is
# up. So the roster is read from their own files: the host's table on disk
# first, their printed table as the fallback.


def test_their_roster_is_read_from_their_own_table(tmp_path, monkeypatch):
    """The plugin host writes the roster next to the rest of its data."""
    data = tmp_path / "magpie"
    data.mkdir(parents=True, exist_ok=True)
    (data / "plugin-providers.json").write_text(
        json.dumps([
            {"id": "workbuddy", "name": "WorkBuddy", "signedIn": False},
            {"id": "opencode-zen-free", "name": "OpenCode Zen Free", "signedIn": True},
        ]),
        encoding="utf-8",
    )
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    prov = _provider(_http({}))
    assert prov._their_provider_ids() == {"workbuddy", "opencode-zen-free"}


def test_an_empty_roster_is_not_a_verdict(tmp_path, monkeypatch):
    """A host that has not loaded yet must not take every card away.

    The card list is our table; their roster only says whether a vendor is
    still theirs. A file we can read but that says nothing is not the same as
    "they have no providers" — it is "we do not know".
    """
    data = tmp_path / "magpie"
    data.mkdir(parents=True, exist_ok=True)
    (data / "plugin-providers.json").write_text("[]", encoding="utf-8")
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    monkeypatch.setattr(MagpieProvider, "_binary", lambda self: None)
    prov = _provider(_http({}))
    assert prov._their_provider_ids() is None


def test_their_printed_table_is_the_fallback(tmp_path, monkeypatch):
    """Their CLI prints one line per provider; their host's logs share the stream."""
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    seen: dict = {}

    def fake_cli(binary, env=None, timeout=120.0):
        seen["binary"] = binary
        return {"workbuddy-ai": {"id": "workbuddy-ai"}, "grok": {"id": "grok"}}

    monkeypatch.setattr(their_list, "cli_providers", fake_cli)
    monkeypatch.setattr(MagpieProvider, "_binary", lambda self: "magpie-cli.exe")
    prov = _provider(_http({}))
    assert prov._their_provider_ids() == {"workbuddy-ai", "grok"}
    assert seen["binary"] == "magpie-cli.exe"


def test_their_printed_table_is_read_by_shape():
    """Only the rows with their shape are read — a name may carry brackets."""
    text = "\n".join([
        "2026/11/10 plugin: host starts with no proxy NO_PROXY=localhost",
        "  workbuddy-ai (WorkBuddy AI, 16 models)  not signed in · magpie plugin login workbuddy-ai",
        "  opencode-zen-free (OpenCode Zen Free, 11 models)  signed in",
        "  grok (Grok (SuperGrok), 1 models)  not signed in · magpie plugin login grok",
        "  kiro (Kiro, 1 model)  not signed in · magpie plugin login kiro",
        "  @magpie-community/opencode-workbuddy-auth@latest  on",
    ])
    assert their_list.parse_cli_table(text) == {
        "workbuddy-ai",
        "opencode-zen-free",
        "grok",
        "kiro",
    }


def test_a_vendor_magpie_no_longer_has_loses_its_card():
    """Their roster is the card list; what it drops, the screen drops.

    Both directions follow one rule now: a provider it reports gets a card even
    if we never named it, and a provider it stopped reporting takes its card
    with it — even though our cosmetics table still has a row for it.
    """
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {
        "workbuddy": {"id": "workbuddy", "name": "WorkBuddy"},
        "opencode-zen-free": {"id": "opencode-zen-free", "name": "OpenCode Zen Free"},
    }
    specs = asyncio.run(prov.provider_specs())
    present = {s["id"]: s["present"] for s in specs}
    assert present["workbuddy"] is True
    assert "qoder" not in present, "magpie 没有 qoder ⇒ 这张卡不该出现，哪怕表里还留着它的措辞"

def test_our_table_claims_every_vendor_it_names():
    """Every row of our table is a card, and every row is well formed."""
    prov = _provider(_http({}))
    table = prov._our_table()
    assert table, "our table is the card list — it cannot be empty"

    seen: set[str] = set()
    for key, row in table.items():
        upstream = str(row.get("upstream") or key)
        assert upstream not in seen, f"{upstream} is claimed twice"
        seen.add(upstream)
        assert str(row.get("name") or "").strip(), f"{key} has no name on screen"
        assert row.get("card") is True, f"{key} is claimed but has no card"
        assert str(row.get("login") or "") in {"oauth", "api"}, f"{key} has no way in"

    assert "workbuddy" in table and "workbuddy-ai" in table, "国内版与国际版是两张卡"
    assert table["workbuddy"]["name"] == "WorkBuddy"
    assert table["workbuddy-ai"]["name"] == "WorkBuddy AI"


# --- what a struggling gateway is allowed to be called ----------------------
#
# Measured 2026-11-14 on the user's installed copy (`D:\Software\Plobi` +
# `D:\Data\AppData\Plobi`): 19:50:43 magpie upgraded five plugins, 19:50:47 it
# restarted its plugin host, 19:51:01/04/10 the desktop made three attempts and
# got `HTTP 502` back in ~134 ms each, and the catalogue stayed empty until
# 19:53:58. magpie's own log had no upstream failure in that window — those three
# calls never reached a vendor. They died on a *local* sidecar that was still
# coming back, and this leg called that "bad gateway", which every client in the
# world reads as "the network is broken, retry right now". That is how a 9-second
# retry budget got spent inside a 3 m 46 s window and the screen ended up saying
# the model was broken. "Not ready, come back" is what was true.


def _gateway_saying(status: int):
    """A gateway that answers `status` on chat and a healthy catalogue otherwise."""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/models":
            return httpx.Response(200, json=_models_payload())
        return httpx.Response(status, json={"error": {"message": f"upstream {status}"}})

    return handler


def _turn(model: str = "magpie/workbuddy/hy4free") -> dict:
    return {"model": model, "messages": [{"role": "user", "content": "hi"}]}


@pytest.mark.asyncio
@pytest.mark.parametrize("status", [502, 503, 504])
async def test_a_gateway_that_is_restarting_is_not_a_bad_gateway(status):
    """5xx from the local sidecar means "coming back", and it must be retryable."""
    async with httpx.AsyncClient(transport=httpx.MockTransport(_gateway_saying(status))) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            await prov.chat(accounts[0], _turn())

    err = caught.value
    assert err.status == 503, f"{status} passed through as a bad gateway"
    assert err.retryable is True, "a restart window is exactly when retrying works"
    assert err.cooldown > 0, "without a cooldown the scheduler spins on it"


@pytest.mark.asyncio
async def test_a_gateway_that_is_not_listening_says_come_back():
    """Connection refused is the same story: nothing there *yet*."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            await prov.chat(accounts[0], _turn())

    assert caught.value.status == 503
    assert caught.value.retryable is True
    assert "unreachable" in str(caught.value)


@pytest.mark.asyncio
async def test_a_stream_that_cannot_open_says_come_back_too():
    """The stream path must not leak a raw httpx error to the scheduler."""

    def handler(request: httpx.Request) -> httpx.Response:
        raise httpx.ConnectError("connection refused", request=request)

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            async for _ in prov.chat_stream(accounts[0], _turn()):
                pass

    assert caught.value.status == 503
    assert caught.value.retryable is True


@pytest.mark.asyncio
async def test_their_own_answer_is_still_their_answer():
    """The new mapping must not swallow what magpie says about *our* request.

    A model they do not serve is a 404 carrying our name for it, and retrying that
    is pointless — so it may never become a 503.
    """
    async with httpx.AsyncClient(
        transport=httpx.MockTransport(_gateway_saying(404))
    ) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            await prov.chat(accounts[0], _turn("magpie/nope/nope"))

    assert caught.value.status == 404, "a model we cannot route is not a restart"
    assert caught.value.retryable is False

def test_a_loaded_plugin_is_installed_and_needs_no_command():
    """插件在机上：卡照旧，不给安装动作。"""
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {
        "qoder": {
            "id": "qoder",
            "name": "Qoder",
            "spec": "@magpie-community/opencode-qoder-auth@latest",
        },
    }
    prov._installed_plugins = lambda: {"@magpie-community/opencode-qoder-auth"}

    (spec,) = asyncio.run(prov.provider_specs())
    assert spec["installed"] is True
    assert spec["install_command"] is None


def test_a_removed_plugin_is_installed_false_and_can_be_added_back():
    """卸载插件后 provider 还留在他们的名册里（账号是特意留的），但这不等于「在」。

    没有这个标志，卡会一直显示「去登录」，而登录永远等不到那个插件回来。
    """
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {
        "qoder": {
            "id": "qoder",
            "name": "Qoder",
            "spec": "@magpie-community/opencode-qoder-auth@latest",
        },
    }
    prov._installed_plugins = lambda: set()

    (spec,) = asyncio.run(prov.provider_specs())
    assert spec["installed"] is False
    assert spec["install_command"] == "magpie plugin add @magpie-community/opencode-qoder-auth@latest"


def test_the_install_list_is_read_from_their_own_plugins_file(tmp_path, monkeypatch):
    """`plugins.json` 是「装了什么」，`plugin-providers.json` 是「记得什么」，两码事。"""
    data = tmp_path / "magpie"
    data.mkdir(parents=True, exist_ok=True)
    (data / "plugins.json").write_text(
        json.dumps({"plugins": [{"spec": "@magpie-community/opencode-qoder-auth@latest"}]}),
        encoding="utf-8",
    )
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))

    found = their_list.read_installed_plugins(tmp_path)
    assert found == {"@magpie-community/opencode-qoder-auth"}, "版本标签不进比对"


def test_no_plugins_file_is_not_an_empty_install_list(tmp_path):
    """文件读不到 ⇒ None（交回 CLI 去问），不是「什么都没装」。"""
    (tmp_path / "magpie").mkdir(parents=True, exist_ok=True)
    assert their_list.read_installed_plugins(tmp_path) is None


def test_an_unaskable_plugin_list_leaves_the_card_alone():
    """问不到就不猜：`installed` 保持 None，卡按老样子显示。"""
    prov = _provider(_http({}))
    prov._their_providers = lambda serving=None: {"qoder": {"id": "qoder", "name": "Qoder"}}
    prov._installed_plugins = lambda: None

    (spec,) = asyncio.run(prov.provider_specs())
    assert spec["installed"] is None
    assert spec["install_command"] is None


def test_a_card_carries_the_way_to_put_its_plugin_back():
    """卡片自己带着「装回来」的那句话（用户 11-21：「点击配置，插件没下载会自动下载」）。

    设置页的首次配置面板只认三样东西：`state == not_installed`、`installCommand` 有值，
    然后它自己按下安装键。缺了这一行，卡片会一直停在「去登录」，而登录永远等不到插件。
    """
    prov = _provider(_http({}))
    prov._installed_plugins = lambda: set()
    leg = MagpieProviderLeg(
        {"leg": "qoder"},
        prov.http,
        {
            "id": "qoder",
            "name": "Qoder",
            "plugin": "@magpie-community/opencode-qoder-auth@latest",
            "installed": True,  # 构建那一刻还在：卡上必须问现在，不是问当时
        },
        prov,
    )

    spec = leg.card_spec()
    assert spec["installed"] is False
    assert spec["install_command"] == "magpie plugin add @magpie-community/opencode-qoder-auth@latest"
    assert spec["install"] == {
        "kind": "plugin",
        "command": "magpie plugin add @magpie-community/opencode-qoder-auth@latest",
    }


def test_a_loaded_plugin_offers_no_install_command():
    """插件在机上：卡上不许出现安装动作，否则每次打开都问一遍「要不要重装」。"""
    prov = _provider(_http({}))
    prov._installed_plugins = lambda: {"@magpie-community/opencode-qoder-auth"}
    leg = MagpieProviderLeg(
        {"leg": "qoder"},
        prov.http,
        {"id": "qoder", "name": "Qoder", "plugin": "@magpie-community/opencode-qoder-auth@latest"},
        prov,
    )

    spec = leg.card_spec()
    assert spec["installed"] is True
    assert spec["install_command"] is None
    assert spec["install"] is None


def _gateway_answering_chat_with(body: bytes, content_type: str):
    """聊天口回 200，body 却不是我们要的形状；其余照常。"""

    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/v1/models":
            return httpx.Response(200, json=_models_payload())
        return httpx.Response(200, content=body, headers={"content-type": content_type})

    return handler


@pytest.mark.asyncio
async def test_a_200_that_is_not_json_says_come_back():
    """200 而 body 是一手流（或半截）：网关没准备好，不是"坏网关"。

    以前这里报 502，客户端读到的是"bad gateway"，于是把同一发 64k 的请求重烧四遍
    ——desktop.log 里 2026-11-14 起那一簇 502 就是这么来的，而 magpie 自己的 usage
    一条记录都没有：回合根本没走完。
    """

    handler = _gateway_answering_chat_with(
        b'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n', "text/event-stream"
    )
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            await prov.chat(accounts[0], _turn())

    assert caught.value.status == 503, "a 200 we cannot parse is 'not ready', not 'bad gateway'"
    assert caught.value.retryable is True
    assert "not JSON" in str(caught.value)


@pytest.mark.asyncio
async def test_a_200_that_is_not_an_object_says_come_back():
    """JSON 但不对象（比如一张错误数组）：同样是未就绪，不该冒 502。"""

    handler = _gateway_answering_chat_with(b'["not", "a", "completion"]', "application/json")
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        prov = _with_gateway(_provider(http))
        accounts = await prov.discover_accounts()
        with pytest.raises(UpstreamError) as caught:
            await prov.chat(accounts[0], _turn())

    assert caught.value.status == 503
    assert caught.value.retryable is True
    assert "not an object" in str(caught.value)
