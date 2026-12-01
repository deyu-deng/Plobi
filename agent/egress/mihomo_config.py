"""Compile the egress table into a mihomo (Clash Meta) configuration.

The table stays the truth; this is one *projection* of it, used only when
``network.egress.engine.enabled`` is true.  Nothing here downloads, starts or
monitors a binary — that is :mod:`agent.egress.engine` — and
:func:`verify_with_binary` is the honest "did the engine accept this?" path.
"""

from __future__ import annotations

import ipaddress
import os
import shutil
import subprocess
from typing import Any
from urllib.parse import unquote, urlparse

import yaml

from agent.egress.rules import BUILTIN_DIRECT_RANGES, EgressConfigError, Node, Table
from agent.egress.winspawn import NO_WINDOW

_SCHEME_TO_TYPE = {"http": "http", "https": "http", "socks5": "socks5", "socks5h": "socks5h"}
_DEFAULT_PORT = {"http": 80, "socks5": 1080, "socks5h": 1080}


def compile_config(
    table: Table,
    *,
    mixed_port: int | None = None,
    external_controller: str = "",
    secret: str = "",
    log_level: str = "info",
) -> str:
    """Render the table as mihomo YAML, preserving rule order."""
    if not table.active:
        raise EgressConfigError(
            "no egress rules to compile — network.egress.rules is empty, so there "
            "is nothing for the engine to enforce"
        )
    port = table.engine_mixed_port if mixed_port is None else mixed_port
    if not isinstance(port, int) or port <= 0:
        raise EgressConfigError(
            f"the engine needs an explicit listen port, got {port!r} — set "
            f"network.egress.engine.mixed_port (no default is invented here)"
        )

    #: A referenced pool cannot be rendered: measured on this box with mihomo
    #: v1.19.32 (2026-10-12 08:46) a top-level ``include`` key is **ignored** —
    #: ``mihomo -t`` answers ``proxy [<name>] not found`` and exits 1 for a rule
    #: whose node lives only in the referenced file — so emitting it would produce
    #: either a refused config or an engine with no upstreams at all.  The pool is
    #: the engine's own workdir (``agent.egress.engine`` starts ``-d`` on it); a
    #: table that wants to *compile* its membership declares it under ``nodes``.
    if table.engine_include:
        raise EgressConfigError(
            f"network.egress.engine.include_files names {len(table.engine_include)} file(s), and "
            f"this compiler will not emit them: mihomo ignores a top-level 'include' key "
            f"(-t: 'proxy [x] not found', rc=1, measured on this box 2026-10-12 08:46).  Either "
            f"start the engine on that directory as its own workdir "
            f"(agent.egress.engine does exactly that), or put the membership under "
            f"network.egress.nodes/.groups so this table can compile it."
        )

    declared: set[str] = set()
    proxies: list[dict[str, Any]] = []
    #: URL exits that point at the engine's **own** listener.  They are the front
    #: door a client walks in through, and the engine must not forward to them —
    #: that is traffic into its own accept queue.  So they are not emitted as
    #: engine proxies at all, and a rule that targets one is refused below with
    #: the words that say what to write instead.
    own_listener: set[str] = set()
    for name in sorted(table.proxies):
        url = table.proxies[name]
        if is_own_listener(url, port):
            own_listener.add(name)
            continue
        entry = _proxy_entry(name, url)
        declared.add(name)
        proxies.append(entry)

    #: Engine-side members join the same ``proxies`` list the engine reads; their
    #: secrets are resolved from the environment **here and only here**, so the
    #: table object never carries a value that could reach a log or a report.
    for name in sorted(table.nodes):
        entry = _node_entry(table.nodes[name])
        declared.add(name)
        proxies.append(entry)
    groups: list[dict[str, Any]] = []
    for name in sorted(table.groups):
        group = table.groups[name]
        members = sorted(table.nodes) if group.all_members else list(group.members)
        entry: dict[str, Any] = {"name": name, "type": group.type, "proxies": members}
        if group.interval:
            entry["interval"] = group.interval
        if group.type != "select":
            entry["url"] = "http://www.gstatic.com/generate_204"
            entry["lazy"] = True
        declared.add(name)
        groups.append(entry)

    rules: list[str] = []

    # Built-in direct ranges go first and are not negotiable with user rules: the
    # table is a policy for remote destinations, not for this machine's own
    # listeners (see ``agent.egress.rules.BUILTIN_DIRECT_RANGES``).  Without this
    # the catch-all node rule swallowed 127.0.0.1:8000, the backend gateway, and
    # the node answered with an empty-body 502 while the gateway was healthy
    # (measured on this box 2026-12-01 21:0x).  Emitting them here — rather than
    # trusting the YAML — is what makes them survive a subscription rewrite.
    for value in BUILTIN_DIRECT_RANGES:
        rules.append(_rule_line("cidr", value, "DIRECT"))

    for rule in table.rules:
        # A table that already spells out one of the built-in ranges (the runtime
        # config on this box carries ``127.0.0.0/8 -> direct`` from the 2026-12-01
        # hotfix) would otherwise compile the same line twice.  The built-in one
        # already won by being first, so the user copy is pure noise.
        if rule.via == "direct" and rule.kind == "cidr" and rule.value in BUILTIN_DIRECT_RANGES:
            continue
        target = "DIRECT" if rule.via == "direct" else rule.via[len("proxy:") :]
        if target in own_listener:
            raise EgressConfigError(
                f"rule '{rule.match}' targets '{target}', which is the engine's own "
                f"mixed-port (http://127.0.0.1:{port}) — the compiled config would route "
                f"traffic to the engine itself: it hands it to its own accept queue and "
                f"every connection dies there.  mihomo validates it anyway (observed on "
                f'this box: rc=0, "test is successful"), so only the compiler can stop it.  '
                f"Point the engine's own rule at a node or a group (network.egress.nodes / "
                f"network.egress.groups); clients reach the engine through the front door "
                f"on their own."
            )
        if target != "DIRECT" and target not in declared:
            raise EgressConfigError(
                f"rule '{rule.match}' targets '{target}', which is neither declared under "
                f"network.egress.proxies nor present among .nodes/.groups"
            )
        rules.append(_rule_line(rule.kind, rule.value, target))

    document: dict[str, Any] = {
        "mixed-port": port,
        "mode": "rule",
        "log-level": log_level,
        "allow-lan": False,
        "proxies": proxies,
        "rules": rules,
    }
    if groups:
        document["proxy-groups"] = groups
    if external_controller:
        document["external-controller"] = external_controller
    if secret:
        document["secret"] = secret
    #: Name resolution is not ours to invent.  Every node in a real pool on this
    #: box is addressed by **domain** (46/46 measured 2026-10-13 08:3x), and a
    #: compiled config with no `dns:` block cannot resolve them: the engine starts,
    #: `mihomo -t` is happy, and every request comes back 502.  So a table with
    #: domain-addressed nodes must state its resolvers — refusing is cheaper than
    #: silently picking public DNS for somebody else's machine.
    domain_nodes = [n for n in table.nodes.values() if not _is_ip_literal(n.server)]
    if domain_nodes and not table.engine_dns:
        raise EgressConfigError(
            f"{len(domain_nodes)} of {len(table.nodes)} node(s) are addressed by domain "
            f"(e.g. {domain_nodes[0].name} -> {domain_nodes[0].server}) but "
            f"network.egress.engine.dns is empty — the engine would start, pass -t, and answer 502 "
            f"because it cannot resolve its own upstreams.  Declare "
            f"engine.dns: {{default_nameserver: [...], nameserver: [...]}} (the resolvers this "
            f"box's own pool uses are named in its config.yaml), or address nodes by IP."
        )
    if table.engine_dns:
        document["dns"] = dict(table.engine_dns)

    #: A TUN block is emitted only when the table asked for one and the parser kept
    #: its shape (`agent.egress.rules._parse_tun` refuses nameless / stackless
    #: blocks).  Whether this machine may *have* one is a different question — that
    #: gate runs in `agent.egress.tun.preflight` before we ever spawn the engine.
    if table.engine_tun.get("enabled"):
        document["tun"] = _tun_for_engine(table.engine_tun)

    _refuse_self_reference(proxies, port)

    return yaml.safe_dump(document, sort_keys=False, allow_unicode=True)


#: Keys our table owns that the engine must never see: `enabled` is our spelling of
#: the engine's `enable`, and `allow-foreign` is the guard's switch (纸 §25).
_TUN_GUARD_ONLY = ("enabled", "allow-foreign")


def _tun_for_engine(tun: dict[str, Any]) -> dict[str, Any]:
    """Re-spell our `engine.tun` into the block mihomo reads.

    Proved with the shipped binary on this box (v1.19.32, 10-16 08:5x): a block written
    the way our table spells it (`enabled: true`, `name: ...`) produced **no TUN log line
    at all** — the engine started with TUN off and no error, while `enable: true` logged
    `Start TUN listening error: configure tun interface: Access is denied` (honoured, then
    refused for lack of admin).  Passing our dict through would have been a silent 假绿:
    guard says yes, config says yes, the machine keeps its old route.
    """
    block = {key: value for key, value in tun.items() if key not in _TUN_GUARD_ONLY}
    block["enable"] = True
    if "name" in block:
        block["device"] = block.pop("name")
    return block


#: Hosts that mean "this machine, and specifically the socket we are about to
#: bind" — `allow-lan: false` makes the engine listen on loopback.
_SELF_HOSTS = {"127.0.0.1", "localhost", "::1", "0.0.0.0"}


def is_own_listener(url: str, port: int) -> bool:
    """Is this URL the engine's own mixed-port on this machine?"""
    parsed = urlparse(url)
    host = (parsed.hostname or "").lower()
    try:
        url_port = parsed.port or 0
    except ValueError:
        return False
    return host in _SELF_HOSTS and url_port == port


def _refuse_self_reference(proxies: list[dict[str, Any]], port: int) -> None:
    """Reject a table that tells the engine to hand traffic to itself.

    The same `(host, port)` is read two different ways by two consumers: a
    spawned process sees it as "who to hand my traffic to" (correct — that is the
    engine's listener), while the compiled config sees it as "where to forward"
    (fatal — the engine forwards into its own accept queue).  Reproduced on this
    box with v1.19.32 (2026-10-11 16:40): the rendered config passes
    ``mihomo -t`` with rc=0 "test is successful", then at runtime every request
    dies with ``dial tcp 127.0.0.1:<port>: bind: Only one usage of each socket
    address``, and the churn pushed this box's TimeWait to ~15.6k ephemeral
    sockets.  **A validation that cannot see it is why the compiler must refuse
    it** — otherwise the supervision slice starts a dead loop as its first act.

    Only the entries the engine would *dial* are checked: a node whose server is
    the engine's own listener.  The engine's **front door** (a URL exit on the
    same address) is not in this list at all — clients walk in through it, and
    the engine must not treat it as an upstream of its own.
    """
    for entry in proxies:
        if entry["port"] == port and str(entry["server"]).lower() in _SELF_HOSTS:
            raise EgressConfigError(
                f"network.egress.nodes.{entry['name']} points at "
                f"{entry['server']}:{port}, which is the engine's own "
                f"mixed-port — the compiled config would route traffic to the engine "
                f"itself.  mihomo validates it anyway (observed on this box: rc=0, "
                f'"test is successful"), then every connection dies at runtime.  '
                f"Give the engine a listen port of its own and point this exit at "
                f"whatever really sits upstream, or drop the engine projection."
            )


def _proxy_entry(name: str, url: str) -> dict[str, Any]:
    parsed = urlparse(url)
    kind = _SCHEME_TO_TYPE.get(parsed.scheme.lower())
    if kind is None:
        raise EgressConfigError(f"proxy '{name}' has unsupported scheme '{parsed.scheme}'")
    if not parsed.hostname:
        raise EgressConfigError(f"proxy '{name}' URL '{url}' has no host")
    entry: dict[str, Any] = {
        "name": name,
        "type": kind,
        "server": parsed.hostname,
        "port": parsed.port or _DEFAULT_PORT[kind],
    }
    if parsed.username:
        entry["username"] = unquote(parsed.username)
    if parsed.password:
        entry["password"] = unquote(parsed.password)
    return entry


def _is_ip_literal(value: str) -> bool:
    try:
        ipaddress.ip_address(value)
        return True
    except ValueError:
        return False


def _node_entry(node: "Node") -> dict[str, Any]:
    """One engine-side member, with its secret resolved from the environment now.

    Resolution happens here and nowhere else: the table carries ``*_env`` **names**,
    so a status print, a log line or the settings API cannot leak a value by
    accident.  A named-but-unset variable is a refusal that names it — never a
    silently empty credential, which the engine would accept and then never dial.
    """
    entry: dict[str, Any] = {
        "name": node.name,
        "type": node.type,
        "server": node.server,
        "port": node.port,
    }
    entry.update(node.fields)
    entry.update(node.secrets)
    for field, env_name in sorted(node.secret_env.items()):
        value = os.environ.get(env_name, "").strip()
        if not value:
            raise EgressConfigError(
                f"network.egress.nodes.{node.name}.{field}_env names '{env_name}' but that variable "
                f"is not set — the credential belongs in the root .env. If it IS in that .env, then "
                f"this process never loaded it: anything that builds the engine outside the main "
                f"process (the egress sidecar, cron jobs, scripts) must call "
                f"plobi_cli.env_loader.load_plobi_dotenv() before it asks for a table."
            )
        entry[field] = value
    return entry


def _rule_line(kind: str, value: str, target: str) -> str:
    if kind == "all":
        return f"MATCH,{target}"
    if kind == "exact":
        return f"DOMAIN,{value},{target}"
    if kind == "suffix":
        return f"DOMAIN-SUFFIX,{value},{target}"
    # ``Rule.value`` is already the bare name: ``rules._matcher_value`` strips the
    # kind's prefix when it compiles the entry, so nothing here slices a string.
    if kind == "geosite":
        return f"GEOSITE,{value},{target}"
    if kind == "geoip":
        return f"GEOIP,{value},{target}"
    if kind == "keyword":
        return f"DOMAIN-KEYWORD,{value},{target}"
    if kind == "regex":
        return f"DOMAIN-REGEX,{value},{target}"
    if kind == "process":
        return f"PROCESS-NAME,{value},{target}"
    if kind == "src-cidr":
        # No ``no-resolve`` here: this matcher reads the connection's *source*
        # address, which the OS already resolved before the packet existed.
        return f"SRC-IP-CIDR,{value},{target}"
    if kind == "cidr":
        version = "IP-CIDR6" if ":" in value else "IP-CIDR"
        try:
            net = ipaddress.ip_network(value)
            version = "IP-CIDR6" if net.version == 6 else "IP-CIDR"
        except ValueError:
            pass
        return f"{version},{value},{target},no-resolve"
    raise EgressConfigError(f"cannot compile matcher kind '{kind}' for the engine")


#: mihomo validates ``<dir>/config.yaml`` — it does not take a config path.
#: Verified on this box (Mihomo Meta v1.19.32): pointing ``-t`` at a directory
#: holding only ``mihomo-config.yaml`` **creates** a 16-byte ``config.yaml`` and
#: reports "successful", so a caller that ignores the filename gets a green
#: verdict for bytes the engine never read.
CONFIG_BASENAME = "config.yaml"


def verify_with_binary(binary: str, config_path: str) -> tuple[str, str]:
    """Ask the engine itself whether it accepts the rendered config.

    Returns ``("UNVERIFIED", why)`` rather than pretending success when no
    binary is available — a compiler that was never accepted by its target is
    not a passing test.  It also refuses to report a verdict for a file the
    engine would not read (see :data:`CONFIG_BASENAME`), and confirms from the
    engine's own output which path it validated.

    Two limits measured on this box (v1.19.32) that keep this from meaning
    "the config works":
    * ``GEOSITE`` rules make ``-t`` **go to the network** when the directory has
      no ``GeoSite.dat`` — observed 16:40:40 → 16:40:50, then ``test failed``.
      Ship or copy the geo data into the workdir, otherwise the verdict depends
      on this machine's reachability at that moment.
    * ``-t`` validates syntax and rule resolution only.  It accepts a
      self-referential config (see :func:`_refuse_self_reference`), so a VERIFIED
      verdict is never evidence that the engine can carry traffic.
    """
    if not binary:
        return "UNVERIFIED", "network.egress.engine.binary is empty"
    if not os.path.isfile(config_path):
        return "UNVERIFIED", f"no config at '{config_path}' to check"
    if os.path.basename(config_path) != CONFIG_BASENAME:
        return (
            "UNVERIFIED",
            f"mihomo validates <dir>/{CONFIG_BASENAME}, but the file given is "
            f"'{os.path.basename(config_path)}' — rendering it under that name would let "
            f"-t check whatever else is in that directory (it creates an empty "
            f"{CONFIG_BASENAME} when none exists) and still report success",
        )
    path = binary if os.path.isabs(binary) else shutil.which(binary)
    if not path or not os.path.isfile(path):
        return "UNVERIFIED", f"engine binary not found at '{binary}'"
    workdir = os.path.dirname(config_path) or "."
    try:
        proc = subprocess.run(
            [path, "-t", "-d", workdir],
            capture_output=True,
            text=True,
            timeout=60,
            #: 别让 `mihomo -t` 在用户桌面上闪一个黑窗：backend 没有控制台，
            #: 而 capture_output 只挪走输出，不阻止系统给它分配控制台窗口。
            creationflags=NO_WINDOW,
        )
    except (OSError, subprocess.SubprocessError) as exc:
        return "UNVERIFIED", f"could not run '{path}': {exc}"
    detail = (proc.stdout + proc.stderr).strip()
    checked = os.path.normcase(os.path.abspath(config_path))
    named = set()
    for token in detail.replace("\\", "/").split():
        candidate = token.strip("\"'")
        if candidate.lower().endswith(CONFIG_BASENAME):
            named.add(os.path.normcase(os.path.abspath(candidate)))
    if proc.returncode != 0:
        return "REJECTED", detail
    if checked not in named:
        return (
            "UNVERIFIED",
            f"-t exited 0 but never named this file in its output, so the verdict belongs "
            f"to some other config: {detail[-200:]}",
        )
    return "VERIFIED", detail

