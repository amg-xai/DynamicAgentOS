"""Local setup and loopback launcher. Never overwrites existing configuration."""

import argparse
import os
import re
from pathlib import Path

import uvicorn
from dotenv import load_dotenv

from agentos.adapters.desktop import serve_desktop
from agentos.adapters.diagnostics import diagnose
from agentos.domain.workspace import WorkspaceSettings


def setup_sample(root: Path) -> Path:
    directory = root / ".agentos"
    directory.mkdir(parents=True, exist_ok=True)
    target = directory / "workspace.json"
    settings = WorkspaceSettings(
        name="Calculator acceptance project",
        repository=(root / "samples" / "calculator").resolve(strict=True),
        files=("calculator.py", "test_calculator.py", "README.md"),
        test_commands=(("python", "-m", "unittest", "discover", "-v"),),
    )
    with target.open("x", encoding="utf-8") as output:
        output.write(settings.model_dump_json(indent=2) + "\n")
    return target


LOCAL_MODEL_DIR = Path(".agentos") / "local-model"


CLOUD_MODEL_DIR = Path(".agentos") / "cloud-model"
ASSISTANT_MODEL_DIR = Path(".agentos") / "assistant-model"
OPENROUTER_URL = "https://openrouter.ai/api/v1"
GROQ_URL = "https://api.groq.com/openai/v1"
# Cloud providers a policy can be provisioned for, with the endpoint each defaults to
# (the same defaults ModelSettings.from_environment uses).
CLOUD_PROVIDERS = {"openrouter": OPENROUTER_URL, "groq": GROQ_URL}


def cloud_model_target(model: str | None, env: dict[str, str]) -> tuple[str, str]:
    """The model and endpoint the policy must name: exactly what AgentOS will call, or its
    exact-match check fails and the cloud model is silently unavailable. --model may only
    restate the model .env selects."""
    configured = env.get("AGENTOS_MODEL", "").strip()
    provider = env.get("AGENTOS_MODEL_PROVIDER", "")
    if provider not in CLOUD_PROVIDERS or not configured:
        raise ValueError(
            "Set AGENTOS_MODEL_PROVIDER=openrouter or groq, and AGENTOS_MODEL, in .env first"
        )
    if model and model != configured:
        raise ValueError(f"--model {model} differs from AGENTOS_MODEL={configured} in .env")
    endpoint = (env.get("AGENTOS_MODEL_URL") or CLOUD_PROVIDERS[provider]).rstrip("/")
    return configured, endpoint


def provision_cloud_model(
    root: Path, model: str, endpoint: str, days: int, spend_control: str, *, assistant: bool = False
) -> tuple[Path, Path]:
    """A fresh request policy and ledger for a cloud model (OpenRouter or Groq), at fixed paths that
    .env names. Same 26-request budget. `spend_control` is your own statement of how spending
    is capped on the provider (for example a per-key credit limit); it is never assumed."""
    if not spend_control.strip():
        raise ValueError("Describe how spending is capped on the provider")
    reference = (
        f"{spend_control.strip()[:380]} (confirmed by the user); at most 26 model requests "
        "before this policy must be provisioned again."
    )
    return provision_local_model(
        root,
        model,
        endpoint,
        days,
        directory=ASSISTANT_MODEL_DIR if assistant else CLOUD_MODEL_DIR,
        spend=reference,
        assistant=assistant,
    )


def provision_local_model(
    root: Path,
    model: str,
    endpoint: str,
    days: int,
    *,
    directory: Path = LOCAL_MODEL_DIR,
    spend: str = "Local Ollama on this computer (loopback, cloud disabled); no paid API is used.",
    assistant: bool = False,
) -> tuple[Path, Path]:
    """A fresh request policy and ledger for the local Ollama model, at fixed paths that .env
    names. The previous pair is kept with a timestamp, never deleted. Run it again when the
    allowance is used up or the policy expires."""
    from datetime import UTC, datetime, timedelta

    from agentos.adapters.live_limits import LiveRequestLedger, LiveRequestPolicy

    directory = root / directory
    directory.mkdir(parents=True, exist_ok=True)
    now = datetime.now(UTC)
    stamp = now.strftime("%Y%m%d%H%M%S%f")
    policy_path, ledger_path = directory / "policy.json", directory / "ledger.sqlite"
    for path in (policy_path, ledger_path):
        if path.exists():
            path.rename(path.with_name(f"{path.stem}-{stamp}{path.suffix}"))
    kind = "local" if directory.name == "local-model" else "assistant" if assistant else "cloud"
    policy = LiveRequestPolicy(
        session_id=f"{kind}_{stamp}",
        endpoint=endpoint,
        model=model,
        expires_at=now + timedelta(days=days),
        max_requests=26,
        # The FAQ assistant's policy holds only its own budget; the roles keep theirs.
        developer_requests=0 if assistant else 9,
        creator_requests=0 if assistant else 8,
        student_requests=0 if assistant else 9,
        help_requests=26 if assistant else 0,
        mail_requests=0 if assistant else 8,  # emails you ask AgentOS to write
        max_output_tokens=4096,
        max_request_bytes=200_000,
        provider_spend_control_confirmed=True,
        spend_control_reference=spend,
    )
    policy_path.write_text(policy.model_dump_json(indent=2), encoding="utf-8")
    LiveRequestLedger.initialize(ledger_path, policy)
    return policy_path, ledger_path


def main() -> None:
    parser = argparse.ArgumentParser(description="AgentOS local Mission Control")
    parser.add_argument(
        "command",
        choices=(
            "serve",
            "setup-sample",
            "doctor",
            "google-auth",
            "local-model",
            "cloud-model",
            "assistant-model",
        ),
    )
    parser.add_argument(
        "--model",
        default=None,
        help="local-model: installed Ollama tag (default qwen3:8b); cloud-model: must match "
        "AGENTOS_MODEL",
    )
    parser.add_argument(
        "--spend-control",
        default="",
        help="cloud-model (required): how spending is capped on the provider, in your words, "
        "e.g. 'per-key credit limit of $5, auto top-up off'",
    )
    parser.add_argument(
        "--days", type=int, default=30, help="local-model: days until the policy expires"
    )
    parser.add_argument("--root", type=Path, default=Path.cwd())
    parser.add_argument("--port", type=int, default=8000)
    parser.add_argument(
        "--host",
        default="127.0.0.1",
        help="serve: address to listen on. Anything but loopback needs server mode "
        "(AGENTOS_PUBLIC_ORIGIN and AGENTOS_ADMIN_PASSWORD), which puts a sign-in in front",
    )
    parser.add_argument("--json", action="store_true", help="Print doctor results as JSON")
    parser.add_argument("--demo", action="store_true", help="Use isolated scripted workflow demos")
    parser.add_argument("--desktop", action="store_true", help=argparse.SUPPRESS)
    parser.add_argument(
        "--workflow",
        choices=("developer", "creator", "student"),
        default="developer",
        help="Workflow to check with doctor",
    )
    parser.add_argument(
        "--allow-send", action="store_true", help="google-auth: also request gmail.send"
    )
    parser.add_argument(
        "--allow-archive", action="store_true", help="google-auth: also request gmail.modify"
    )
    parser.add_argument(
        "--save",
        action="store_true",
        help="google-auth: write the refresh token into .env without printing it",
    )
    args = parser.parse_args()
    if args.command == "google-auth":
        from agentos.integrations.google_auth_cli import authorize

        load_dotenv(args.root.resolve() / ".env", override=False)
        env_file = args.root.resolve() / ".env"
        raise SystemExit(
            authorize(args.allow_send, args.allow_archive, save_env=env_file if args.save else None)
        )
    desktop_session = os.environ.get("AGENTOS_DESKTOP_SESSION", "")
    if args.desktop and (
        args.command != "serve" or re.fullmatch(r"[0-9a-f]{32}", desktop_session) is None
    ):
        parser.error("Desktop startup requires an owned launch session and serve command")
    if args.demo and args.command == "setup-sample":
        parser.error("Demo mode selects its sample without changing workspace configuration")
    root = args.root.resolve(strict=True)
    if not (root / "packages").is_dir():
        parser.error("Run from the AgentOS checkout, or select it with --root")
    if args.command == "setup-sample":
        try:
            print(f"Sample workspace configured: {setup_sample(root)}")
        except FileExistsError:
            parser.error("Workspace configuration already exists; it was preserved")
        return
    if not 1 <= args.port <= 65535:
        parser.error("Port must be between 1 and 65535")
    os.chdir(root)
    load_dotenv(root / ".env", override=False)
    if args.command == "local-model":
        if not 1 <= args.days <= 365:
            parser.error("--days must be between 1 and 365")
        endpoint = os.environ.get("AGENTOS_MODEL_URL", "http://127.0.0.1:11434")
        model = args.model or "qwen3:8b"
        policy, ledger = provision_local_model(root, model, endpoint, args.days)
        print(f"Local model policy for {model} at {endpoint}: {policy}")
        print(f"Request ledger (26 requests, {args.days} days): {ledger}")
        print("Restart AgentOS to use it. Run this again when the allowance is used up.")
        return
    if args.command in {"cloud-model", "assistant-model"}:
        assistant = args.command == "assistant-model"
        if not 1 <= args.days <= 365:
            parser.error("--days must be between 1 and 365")
        if not args.spend_control.strip():
            parser.error(
                "cloud-model needs --spend-control: say how spending is capped on the provider "
                "(for example a per-key credit limit, auto top-up off). It is recorded as "
                "your confirmation, never assumed."
            )
        try:
            model, endpoint = cloud_model_target(args.model, dict(os.environ))
        except ValueError as exc:
            parser.error(str(exc))
        policy, ledger = provision_cloud_model(
            root, model, endpoint, args.days, args.spend_control, assistant=assistant
        )
        label = "FAQ assistant model policy" if assistant else "Cloud model policy"
        print(f"{label} for {model} at {endpoint}: {policy}")
        print(f"Request ledger (26 requests, {args.days} days): {ledger}")
        print("Restart AgentOS to use it. Run this again when the allowance is used up.")
        return
    if args.command == "doctor":
        report = diagnose(root, demo=args.demo, workflow=args.workflow)
        if args.json:
            print(report.model_dump_json(indent=2))
        else:
            for check in report.checks:
                print(f"{'PASS' if check.passed else 'BLOCKED'} [{check.id}] {check.detail}")
            print("Read-only checks only. Live model and browser acceptance remain separate.")
        raise SystemExit(0 if report.configured_ready else 1)
    print(f"Mission Control: http://127.0.0.1:{args.port}/app/")
    if not (root / "frontend" / "dist" / "index.html").exists():
        parser.error(
            "Build the client first: npm --prefix frontend ci; npm --prefix frontend run build"
        )
    factory = "create_demo_app" if args.demo else "create_app"
    if args.demo:
        print("Offline demo: scripted responses, no model calls; separate .agentos/demo history.")
    if args.desktop:
        from agentos.api.app import create_app

        serve_desktop(
            create_app(demo_root=root if args.demo else None, desktop_session=desktop_session),
            args.port,
        )
    else:
        local = args.host in ("127.0.0.1", "localhost", "::1")
        has_origin = bool(
            os.environ.get("AGENTOS_PUBLIC_ORIGIN") or os.environ.get("RENDER_EXTERNAL_URL")
        )
        has_password = len(os.environ.get("AGENTOS_ADMIN_PASSWORD", "")) >= 12 or any(
            root.glob(".agentos*/auth.json")
        )
        if not local and not (has_origin and has_password):
            parser.error(
                "--host other than 127.0.0.1 needs server mode: set AGENTOS_PUBLIC_ORIGIN"
                "=https://... and AGENTOS_ADMIN_PASSWORD (12+ characters)"
            )
        uvicorn.run(
            f"agentos.api.app:{factory}",
            factory=True,
            host=args.host,
            port=args.port,
            # Behind the host's HTTPS proxy: trust its forwarded scheme and client address.
            proxy_headers=not local,
            forwarded_allow_ips="*" if not local else None,
            # A proxy or tunnel in front (Cloudflare, Render) reuses idle connections for up to
            # 90 s. Uvicorn's default closes them after 5 s, so a request sent on one as it
            # closes is lost ("invalid or incomplete response"). Outlive the proxy instead.
            timeout_keep_alive=120,
        )
