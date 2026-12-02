"""The workspace repository's GitHub page, read from its git remote (read-only).

Used only to send you to GitHub after you approve a Developer result: a new-issue page,
filled in, that posts nothing until you press Submit. Anything that is not a plain
github.com owner/repo remote gives None, and the hand-off is simply not offered.
"""

import re
import shutil
import subprocess
from pathlib import Path

from agentos.adapters.local_tools import minimal_environment

_REMOTE = re.compile(
    r"^(?:https://github\.com/|ssh://git@github\.com/|git@github\.com:)"
    r"(?P<owner>[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/(?P<repo>[A-Za-z0-9._-]{1,100}?)(?:\.git)?/?$"
)


def github_url(remote: str) -> str | None:
    match = _REMOTE.match(remote.strip())
    if not match or match["repo"] in {".", ".."}:
        return None
    return f"https://github.com/{match['owner']}/{match['repo']}"


def repository_github_url(repository: Path) -> str | None:
    git = shutil.which("git")
    if not git:
        return None
    try:
        result = subprocess.run(
            [git, "-C", str(repository), "remote", "get-url", "origin"],
            env=minimal_environment(),
            stdin=subprocess.DEVNULL,
            capture_output=True,
            text=True,
            timeout=5,
            check=False,
        )
    except (OSError, subprocess.SubprocessError):
        return None
    return github_url(result.stdout) if result.returncode == 0 else None
