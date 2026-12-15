"""Host-level file capability abstractions for Plobi."""

from plobi.files.coedit import (
    CoEditError,
    CoEditProvider,
    CoEditRegistry,
    compile_coedit,
    extract_coedit,
    get_coedit_registry,
    get_coedit_status,
    init_coedit,
    list_coedit_providers,
    register_coedit_provider,
    rollback_coedit,
    unregister_coedit_provider,
)

__all__ = [
    "CoEditError",
    "CoEditProvider",
    "CoEditRegistry",
    "compile_coedit",
    "extract_coedit",
    "get_coedit_registry",
    "get_coedit_status",
    "init_coedit",
    "list_coedit_providers",
    "register_coedit_provider",
    "rollback_coedit",
    "unregister_coedit_provider",
]
