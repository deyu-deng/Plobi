"""The notice keys must exist once, so the emitter and the client cannot drift.

``notification.show`` carries free-form ``text`` that expects the client to
localise from ``payload.key``. A key that only one side knows about is silent
breakage: the base emits a notice, the renderer finds no handler, the user is
told nothing. Before this test the key was written twice by hand, with a comment
asking people to keep the copies in sync.

Now ``plobi_constants.py`` owns it and the desktop constant is generated from
that block. These tests fail if the generated file is stale or if anyone
re-introduces a hand-written copy.
"""

import re
from pathlib import Path

from plobi_constants import LEASE_LOST_NOTICE_KEY

REPO_ROOT = Path(__file__).resolve().parents[1]
GENERATED = REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "gateway-notices.generated.ts"
GATEWAY_EVENTS = REPO_ROOT / "apps" / "desktop" / "src" / "lib" / "gateway-events.ts"
CONSTANTS = REPO_ROOT / "plobi_constants.py"
GENERATOR = REPO_ROOT / "apps" / "desktop" / "scripts" / "gen-gateway-notices.mjs"

ASSIGNMENT = re.compile(r'^([A-Z][A-Z0-9_]*_NOTICE_KEY)\s*=\s*"([^"]*)"\s*$', re.MULTILINE)


def _python_keys() -> dict[str, str]:
    return dict(ASSIGNMENT.findall(CONSTANTS.read_text(encoding="utf-8")))


def _generated_keys() -> dict[str, str]:
    text = GENERATED.read_text(encoding="utf-8")
    return dict(re.findall(r"export const ([A-Z][A-Z0-9_]*_NOTICE_KEY) = '([^']*)'", text))


def test_constants_module_owns_the_lease_lost_key():
    assert LEASE_LOST_NOTICE_KEY == "session.lease_lost"
    assert _python_keys()["LEASE_LOST_NOTICE_KEY"] == LEASE_LOST_NOTICE_KEY


def test_run_agent_reexports_the_same_constant():
    import run_agent

    # Drivers and older tests import it from here; the value must not fork.
    assert run_agent.LEASE_LOST_NOTICE_KEY is LEASE_LOST_NOTICE_KEY


def test_generated_client_copy_matches_the_python_source():
    assert _generated_keys() == _python_keys(), (
        "apps/desktop/src/lib/gateway-notices.generated.ts is stale — run `npm run gen:notices`"
    )


def test_gateway_events_re_exports_instead_of_redefining():
    text = GATEWAY_EVENTS.read_text(encoding="utf-8")

    assert re.search(r"export \{[^}]*LEASE_LOST_NOTICE_KEY[^}]*\} from '\./gateway-notices\.generated'", text)
    # A literal here is exactly the second copy this change removed.
    assert "'session.lease_lost'" not in text


def test_generator_is_wired_into_the_repo_scripts():
    assert GENERATOR.is_file()
    package_json = (REPO_ROOT / "package.json").read_text(encoding="utf-8")

    assert "gen-gateway-notices.mjs" in package_json
