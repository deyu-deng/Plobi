"""A failed turn has to reach the desktop as something the user can read.

``run_conversation`` returns ``failed`` results with no streamed text, so the
turn's only carrier is ``message.complete``'s ``text``. The desktop paints that
text as an error bubble (and persists it) only when it opens with a marker it
recognises; a bare ``unauthorized [...]`` summary lands as a normal assistant
sentence, which is exactly how a revoked provider token turned into "the
assistant ignored me".
"""

from tui_gateway import server


def test_auth_failure_leads_with_the_marker_and_names_the_recovery():
    text = server._format_turn_error_text(
        {"error": "unauthorized [upstream body: refresh token revoked (http 401)]"}
    )

    assert text.startswith("Provider error:")
    assert "Sign in" in text
    assert "refresh token revoked" in text


def test_generic_failure_keeps_its_detail_after_the_marker():
    assert (
        server._format_turn_error_text({"error": "invalid model slug: nope"})
        == "Provider error: invalid model slug: nope"
    )


def test_legacy_error_prefix_is_not_doubled():
    assert server._format_turn_error_text({"error": "Error: boom"}) == "Provider error: boom"


def test_empty_failure_still_produces_visible_text():
    text = server._format_turn_error_text({})

    assert text.startswith("Provider error:")


def test_falls_back_to_final_response_when_error_field_is_absent():
    assert (
        server._format_turn_error_text({"final_response": "quota exhausted"})
        == "Provider error: quota exhausted"
    )
