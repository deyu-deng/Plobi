# Legacy Python Transition Directory

This directory is the temporary staging area for legacy Python modules as they are replaced by native Rust crates under `crates/` and `apps/cli`.

## Current Migration Status

- `crates/core` -> replaces `plobi_constants.py`, `plobi_logging.py`, `plobi_time.py`
- `crates/state` -> replaces `plobi_state.py` (Schema v21 parity complete)
- `crates/providers` -> replaces `providers/` (Core OpenAI-compatible & Registry live)
- `crates/tools` -> replaces `tools/`, `toolsets.py`, `model_tools.py` (Core workspace tools live)
- `crates/mcp` -> replaces `mcp_serve.py`, `mcp_tools_serve.py` (JSON-RPC 2.0 + Registry live)
- `crates/acp` -> replaces `acp_adapter/`, `acp_registry/` (Registry & events live)
- `crates/cron` -> replaces `cron/` (Schedule parser & atomic store live)
- `crates/runtime` -> replaces `run_agent.py`, `agent/`, `trajectory_compressor.py` (ReAct turn loop live)
- `crates/gateway` -> replaces `gateway/`, `plobi/daemon` (HTTP REST gateway live)
- `apps/cli` -> replaces `cli.py`, `plobi_cli/` (Native `plobi` binary live)

Once each Python module's remaining endpoints and adapters are cut over and verified, its source will be deleted and this directory removed.
