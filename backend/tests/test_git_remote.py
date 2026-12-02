"""Only plain github.com owner/repo remotes become a GitHub hand-off."""

from pathlib import Path

from agentos.adapters.git_remote import github_url, repository_github_url


def test_github_remotes_become_https_pages() -> None:
    page = "https://github.com/amg-xai/DynamicAgentOS"
    for remote in (
        "https://github.com/amg-xai/DynamicAgentOS.git",
        "https://github.com/amg-xai/DynamicAgentOS",
        "git@github.com:amg-xai/DynamicAgentOS.git",
        "ssh://git@github.com/amg-xai/DynamicAgentOS.git\n",
    ):
        assert github_url(remote) == page


def test_anything_else_is_not_offered() -> None:
    for remote in (
        "https://gitlab.com/a/b.git",
        "https://user:token@github.com/a/b.git",
        "https://github.com.evil.com/a/b",
        "https://github.com/a/b/c",
        "https://github.com/a/..",
        "file:///c/repo",
        "",
    ):
        assert github_url(remote) is None


def test_a_folder_without_a_remote_gives_none(tmp_path: Path) -> None:
    assert repository_github_url(tmp_path) is None
