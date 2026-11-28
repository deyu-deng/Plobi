"""Mounted-folder environment: operate on a remote directory *in place*.

Semantics (see ``Docs/specs/multi-device-folder-mount.md`` §2):

* the remote directory is the single source of truth — no local copy is kept,
  no cache is written, no mirror is maintained;
* a dead link is an error (``DEVICE_OFFLINE``), never a silent fallback to a
  same-named local path nor a queued write to be replayed later.

Why this does not simply subclass ``SSHEnvironment``'s constructor: that
constructor builds a :class:`FileSyncManager` and immediately runs
``sync(force=True)``, then syncs before *every* ``execute`` and syncs back on
``cleanup``. That is the local-as-source model, the exact opposite direction of
what a mount needs, so the sync machinery must never be instantiated here.
"""

from __future__ import annotations

import hashlib
import logging
import posixpath
import re
import shlex
import subprocess
import tempfile
from pathlib import Path

from .base import BaseEnvironment
from .ssh import SSHEnvironment, _ensure_ssh_available

logger = logging.getLogger(__name__)


class DeviceOfflineError(RuntimeError):
    """The device hosting a mounted folder cannot be reached right now."""

    code = "DEVICE_OFFLINE"


class PathOutsideMountError(ValueError):
    """A resolved path escapes the whitelisted mount root."""

    code = "PATH_OUTSIDE_MOUNT"


_WIN_DRIVE_RE = re.compile(r"^([A-Za-z]):(.*)$")


def normalize_root(root: str) -> str:
    """Validate and canonicalise a mount root.

    Two absolute forms are accepted, because the remote side may be any OS:

    * POSIX — ``/srv/share/docs``;
    * Windows drive — ``D:\\Courses`` or ``D:/Courses``, canonicalised to the
      forward-slash form ``D:/Courses`` so one code path handles both.

    Relative paths, ``~``, bare ``/`` and bare drive roots (``D:``) are
    rejected: mounting a whole volume is never what the user meant, and is the
    kind of thing that should require an explicit decision instead of falling
    out of a typo.
    """
    raw = (root or "").strip()
    if not raw:
        raise PathOutsideMountError("mount root must not be empty")

    win = _WIN_DRIVE_RE.match(raw)
    if win:
        drive, rest = win.group(1).upper(), win.group(2).replace("\\", "/")
        rest = rest if rest.startswith("/") else "/" + rest
        if rest.strip("/") == "":
            raise PathOutsideMountError(
                f"refusing to mount a whole drive, got {root!r}"
            )
        return posixpath.normpath(f"{drive}:{rest}")

    if not raw.startswith("/"):
        raise PathOutsideMountError(
            f"mount root must be absolute (POSIX or 'X:/dir'), got {root!r}"
        )
    norm = posixpath.normpath(raw)
    if norm == "/":
        raise PathOutsideMountError("refusing to mount the filesystem root '/'")
    return norm


def _is_within(path: str, root: str) -> bool:
    return path == root or path.startswith(root + "/")


def _is_windows_root(root: str) -> bool:
    return bool(_WIN_DRIVE_RE.match(root))


def resolve_within_root(
    root: str,
    path: str,
    *,
    home: str | None = None,
    cwd: str | None = None,
) -> str:
    """Resolve ``path`` against ``root`` and refuse anything that escapes.

    ``..`` segments are folded *before* the containment check, so
    ``root/sub/../../../etc/passwd`` cannot sneak out. Note this is a lexical
    check; a symlink inside the root that points outside is still possible and
    is handled separately by :meth:`MountedFolderEnvironment.assert_real_path_within_root`,
    because catching it needs a remote ``realpath`` round-trip.
    """
    root = normalize_root(root)
    p = (path or "").strip()
    if not p:
        raise PathOutsideMountError("path must not be empty")

    # A Windows remote may hand us backslashes; only normalise them when the
    # root itself is a drive path, since '\\' is a legal filename byte on POSIX.
    if _is_windows_root(root):
        p = p.replace("\\", "/")

    if p == "~":
        if not home:
            raise PathOutsideMountError("cannot expand '~' without a known home")
        p = home
    elif p.startswith("~/"):
        if not home:
            raise PathOutsideMountError("cannot expand '~' without a known home")
        p = posixpath.join(home, p[2:])

    if not p.startswith("/") and not _WIN_DRIVE_RE.match(p):
        base = cwd or root
        p = posixpath.join(base, p)

    norm = posixpath.normpath(p)
    if _is_within(norm, root):
        return norm
    raise PathOutsideMountError(
        f"path {path!r} resolves outside the mounted root {root!r}"
    )


class MountedFolderEnvironment(SSHEnvironment):
    """A remote directory exposed as a working environment.

    Transport is SSH for now; the routing layer above only depends on
    :class:`BaseEnvironment`, so a self-hosted daemon can replace the transport
    without touching callers.
    """

    def __init__(
        self,
        host: str,
        user: str,
        remote_root: str,
        *,
        alias: str = "",
        timeout: int = 60,
        port: int = 22,
        key_path: str = "",
        connect_timeout: int = 10,
    ):
        # Intentionally skipped: SSHEnvironment.__init__ (it would create a
        # FileSyncManager and mirror local files onto the remote host).
        BaseEnvironment.__init__(self, cwd=remote_root, timeout=timeout)

        self.alias = alias or host
        self.host = host
        self.user = user
        self.port = port
        self.key_path = key_path
        self.connect_timeout = connect_timeout
        self.__dict__["_sync_manager"] = None  # no mirror, ever
        self.remote_root = normalize_root(remote_root)

        self.control_dir = Path(tempfile.gettempdir()) / "plobi-mount"
        self.control_dir.mkdir(parents=True, exist_ok=True)
        # Keep the Unix socket path short: macOS caps sun_path at 104 bytes and
        # $TMPDIR is already deep. Hashing keeps the name stable so
        # ControlMaster reuse still works across calls.
        socket_id = hashlib.sha256(
            f"{host}-{user}-{port}-{self.remote_root}".encode()
        ).hexdigest()[:16]
        self.control_socket = self.control_dir / f"{socket_id}.sock"

        _ensure_ssh_available()
        try:
            self._establish_connection()
            self._remote_home = self._detect_remote_home()
        except DeviceOfflineError:
            raise
        except Exception as exc:
            # Constructing a mount *is* its reachability check: a caller holding an
            # environment can assume the device answered. Whatever the SSH layer
            # raises becomes DEVICE_OFFLINE so callers branch on a stable code
            # rather than parsing ssh stderr.
            raise DeviceOfflineError(
                f"device {self.alias!r} ({self.user}@{self.host}:{self.port}) "
                f"is unreachable: {exc}"
            ) from exc
        self.init_session()
        # ``pwd -P`` / realpath can rewrite the configured root
        # (``/var/x`` -> ``/private/var/x`` on macOS, or any symlinked dir).
        # Containment has to accept both spellings, otherwise every legitimate
        # path under the mount looks like an escape attempt.
        self.remote_root_resolved = self._detect_remote_root()

    # ------------------------------------------------------------------
    # Sync hooks are deliberately inert
    # ------------------------------------------------------------------

    def _before_execute(self) -> None:
        """No-op: a mount must not push local files before running a command."""

    def _ensure_remote_dirs(self) -> None:
        """No-op: the mount root belongs to the user, we do not scaffold it."""

    # ------------------------------------------------------------------
    # Path containment
    # ------------------------------------------------------------------

    @property
    def root_candidates(self) -> list[str]:
        """Every spelling of the mount root considered legitimate."""
        cands = [self.remote_root]
        resolved = getattr(self, "remote_root_resolved", None)
        if resolved and resolved not in cands:
            cands.append(resolved)
        return cands

    def _detect_remote_root(self) -> str | None:
        """Ask the remote for its canonical view of the mount root."""
        if _is_windows_root(self.remote_root):
            return None  # no POSIX realpath on a Windows target
        resolved = self._remote_realpath(self.remote_root)
        return resolved if resolved and resolved != self.remote_root else None

    def _remote_realpath(self, path: str) -> str | None:
        """Canonicalise a remote path without ``realpath -m``.

        BSD ``realpath`` (macOS) has no ``-m`` flag, and GNU ``-m`` is absent
        everywhere else, so ``cd + pwd -P`` is the only portable spelling.
        """
        quoted = shlex.quote(path)
        try:
            out = self.execute(
                f"cd -- {quoted} 2>/dev/null && pwd -P", timeout=self.connect_timeout
            )
        except Exception:
            return None
        lines = [ln.strip() for ln in (out.get("output") or "").splitlines() if ln.strip()]
        if lines and lines[-1].startswith("/"):
            return lines[-1]
        return None

    def resolve(self, path: str) -> str:
        """Resolve ``path`` inside the mount, raising if it escapes."""
        error: PathOutsideMountError | None = None
        for root in self.root_candidates:
            try:
                return resolve_within_root(
                    root,
                    path,
                    home=self._remote_home,
                    cwd=self.cwd or root,
                )
            except PathOutsideMountError as exc:
                error = exc
        raise error if error else PathOutsideMountError(path)

    def assert_real_path_within_root(self, path: str) -> str:
        """Lexical check *plus* a remote ``realpath`` to catch symlink escapes.

        Called before destructive writes. Costs one round-trip, which is why it
        is not folded into :meth:`resolve`.
        """
        resolved = self.resolve(path)
        if _is_windows_root(self.remote_root):
            # No POSIX `realpath` on a Windows target; the lexical check stands.
            return resolved
        parent = posixpath.dirname(resolved) or "/"
        real_parent = self._remote_realpath(parent) or parent
        if not any(_is_within(real_parent, root) for root in self.root_candidates):
            raise PathOutsideMountError(
                f"real path {real_parent!r} (via symlink) escapes root {self.remote_root!r}"
            )
        return resolved

    # ------------------------------------------------------------------
    # Liveness
    # ------------------------------------------------------------------

    def probe(self) -> bool:
        """Cheap reachability check used to surface ``DEVICE_OFFLINE``."""
        cmd = self._build_ssh_command()
        cmd.append("true")
        try:
            result = subprocess.run(
                cmd,
                capture_output=True,
                text=True,
                timeout=self.connect_timeout,
                stdin=subprocess.DEVNULL,
            )
            return result.returncode == 0
        except (OSError, subprocess.SubprocessError):
            return False

    def ensure_online(self) -> None:
        if not self.probe():
            raise DeviceOfflineError(
                f"device {self.alias!r} ({self.user}@{self.host}) is unreachable; "
                "refusing to fall back to a local path and refusing to queue writes"
            )

    # ------------------------------------------------------------------
    # Teardown
    # ------------------------------------------------------------------

    def cleanup(self) -> None:
        """Close the ControlMaster socket. Never syncs anything back."""
        if self.control_socket.exists():
            try:
                subprocess.run(
                    [
                        "ssh",
                        "-o",
                        f"ControlPath={self.control_socket}",
                        "-O",
                        "exit",
                        f"{self.user}@{self.host}",
                    ],
                    capture_output=True,
                    timeout=5,
                    stdin=subprocess.DEVNULL,
                )
            except (OSError, subprocess.SubprocessError):
                pass
            try:
                self.control_socket.unlink()
            except OSError:
                pass


