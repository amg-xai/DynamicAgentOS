"""New emails from a typed goal: written, staged for approval, sent only after approval."""

import asyncio
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from agentos.api.app import create_app
from agentos.api.compose import write_email
from agentos.domain.agents import AgentDefinition
from agentos.domain.missions import MissionValidationError
from agentos.services.compose import name_from_address, read_request, template_draft
from agentos.services.routing import COMPOSE_ROLE_ID, route_goal


@pytest.mark.parametrize(
    ("goal", "to", "said"),
    [
        (
            "email riya.sharma@example.com asking to move our meeting to Friday",
            "riya.sharma@example.com",
            "asking to move our meeting to Friday",
        ),
        (
            "send an email to hr@company.in that I will be on leave on Monday",
            "hr@company.in",
            "that I will be on leave on Monday",
        ),
        (
            "Write a mail to prof.mehta@iitd.ac.in: thank him for the recommendation letter.",
            "prof.mehta@iitd.ac.in",
            "thank him for the recommendation letter",
        ),
        (
            "rahul99@gmail.com tell him the party is at 8 tonight",
            "rahul99@gmail.com",
            "tell him the party is at 8 tonight",
        ),
    ],
)
def test_it_reads_who_and_what(goal: str, to: str, said: str) -> None:
    req = read_request(goal)
    assert req.to == to
    assert req.request == said


def test_it_needs_one_address_and_something_to_say() -> None:
    with pytest.raises(MissionValidationError, match="email address"):
        read_request("email riya about the meeting")
    with pytest.raises(MissionValidationError, match="One recipient"):
        read_request("email a@x.com and b@y.com about lunch")
    with pytest.raises(MissionValidationError, match="should say"):
        read_request("email riya@example.com")


def test_names_come_from_personal_addresses_only() -> None:
    assert name_from_address("riya.sharma@example.com") == "Riya"
    assert name_from_address("hr@company.in") == ""
    assert name_from_address("support@shop.com") == ""
    assert name_from_address("a1@x.com") == ""


def test_the_template_writes_a_complete_email() -> None:
    draft = template_draft(
        read_request("email riya@example.com asking to move our meeting to Friday")
    )
    assert draft.written_by == "template"
    assert draft.subject == "Request to move our meeting to Friday"
    assert draft.body.startswith("Hi Riya,")
    assert "I wanted to ask if we could move our meeting to Friday." in draft.body
    assert draft.body.rstrip().endswith("Best regards,")
    assert "[" not in draft.body


class Model:
    def __init__(self, reply: dict[str, Any] | Exception) -> None:
        self.reply = reply
        self.seen: list[tuple[AgentDefinition, dict[str, Any]]] = []

    async def generate(self, agent: AgentDefinition, inputs: dict[str, Any]) -> dict[str, Any]:
        self.seen.append((agent, inputs))
        if isinstance(self.reply, Exception):
            raise self.reply
        return self.reply


def test_the_model_writes_it_when_it_can() -> None:
    req = read_request("email riya@example.com asking to move our meeting to Friday")
    model = Model(
        {
            "subject": "Moving our meeting to Friday",
            "body": "Hi Riya,\n\nCould we...\n\nBest regards,",
        }
    )
    draft = asyncio.run(write_email(req, model))
    assert draft.written_by == "model" and draft.subject == "Moving our meeting to Friday"
    agent, inputs = model.seen[0]
    assert agent.role == "mail" and inputs["request"] == req.request


@pytest.mark.parametrize(
    "reply",
    [
        RuntimeError("Live acceptance request allowance is unavailable"),
        {"subject": "Meeting", "body": "Hi [Name],\n\nSee you at [time]."},
    ],
)
def test_no_model_or_a_bad_draft_falls_back(reply: dict[str, Any] | Exception) -> None:
    req = read_request("email riya@example.com asking to move our meeting to Friday")
    assert asyncio.run(write_email(req, Model(reply))).written_by == "template"
    assert asyncio.run(write_email(req, None)).written_by == "template"


def test_goals_with_an_address_route_to_a_new_email() -> None:
    roles: list = []
    decision = route_goal("email riya@example.com asking to move the meeting", roles)
    assert decision.role_id == COMPOSE_ROLE_ID and decision.intent == "Writing an email"
    with pytest.raises(MissionValidationError):
        route_goal("summarise emails from boss@company.com", roles)


def test_the_email_waits_for_approval(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    staged = api.post(
        "/mail/compose",
        json={"goal": "email riya@example.com asking to move our meeting to Friday"},
    )
    assert staged.status_code == 201, staged.text
    action = staged.json()
    assert action["status"] == "PENDING" and action["tool_id"] == "gmail_send"
    assert action["inputs"]["to"] == "riya@example.com"
    assert action["inputs"]["thread_id"] == "" and action["written_by"] == "template"
    assert "written without the AI model" in action["summary"]
    mission = api.get(f"/missions/{action['mission_id']}").json()
    assert mission["status"] == "COMPLETED" and mission["role_id"] == "mail"
    assert api.post("/mail/compose", json={"goal": "email riya about lunch"}).status_code == 422
    done = api.post(
        f"/actions/{action['id']}/decision",
        json={"decision": "approve", "payload_digest": action["payload_digest"], "confirm": True},
    )
    assert done.status_code == 200, done.text
    assert done.json()["status"] == "EXECUTED"


def test_a_refused_live_send_fails_instead_of_looking_sent(monkeypatch: pytest.MonkeyPatch) -> None:
    from agentos.integrations.base import IntegrationFailure, IntegrationGateway, IntegrationMode

    class Refusing:
        id = "gmail"
        credential_env = ("X_TOKEN",)
        free_without_credentials = False

        async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
            raise IntegrationFailure("auth")

    monkeypatch.setenv("X_TOKEN", "t")
    gateway = IntegrationGateway(Refusing(), mode=IntegrationMode.LIVE)
    params = {"to": "a@x.com", "subject": "s", "body": "b", "thread_id": "", "in_reply_to": ""}
    with pytest.raises(IntegrationFailure, match="auth"):
        asyncio.run(gateway.call("send", params))


@pytest.mark.parametrize(
    ("goal", "subject", "says"),
    [
        (
            "rahul99@gmail.com tell him the party is at 8 tonight",
            "The party is at 8 tonight",
            "I wanted to let you know the party is at 8 tonight.",
        ),
        (
            "mail neha@x.com asking her to send the project report by Monday",
            "Request: send the project report by Monday",
            "Could you please send the project report by Monday?",
        ),
        (
            "email priya@x.com asking if she is free for lunch on Sunday",
            "Are you free for lunch on Sunday?",
            "I wanted to ask if you are free for lunch on Sunday.",
        ),
        (
            "Write a mail to prof.mehta@iitd.ac.in: thank him for the recommendation letter.",
            "Thank you",
            "Thank you so much for the recommendation letter.",
        ),
        (
            "email boss@co.in remind him about the client demo tomorrow at 11",
            "Reminder: the client demo tomorrow at 11",
            "Just a friendly reminder about the client demo tomorrow at 11.",
        ),
        (
            "email sara@z.com invite her to my birthday dinner on Saturday at 8pm",
            "Invitation: my birthday dinner on Saturday at 8pm",
            "I would love to invite you to my birthday dinner on Saturday at 8pm.",
        ),
        (
            "email dev@q.com sorry for missing the call yesterday",
            "Apologies for missing the call yesterday",
            "I am sorry for missing the call yesterday.",
        ),
        (
            "send an email to hr@company.in that I will be on leave on Monday",
            "I will be on leave on Monday",
            "I wanted to let you know that I will be on leave on Monday.",
        ),
    ],
)
def test_the_plain_writer_reads_like_a_person(goal: str, subject: str, says: str) -> None:
    draft = template_draft(read_request(goal))
    assert draft.subject == subject
    assert says in draft.body


def test_you_can_edit_a_waiting_email_before_it_is_sent(demo_root: Path) -> None:
    api = TestClient(create_app(demo_root=demo_root))
    old = api.post(
        "/mail/compose", json={"goal": "email riya@example.com asking to move our meeting"}
    ).json()
    change = {
        "payload_digest": old["payload_digest"],
        "to": "anyone@example.org",
        "subject": "Moving our meeting",
        "body": "Hi,\n\nCould we meet on Friday instead?\n\nBest regards,",
    }
    edited = api.post(f"/mail/emails/{old['id']}/edit", json=change)
    assert edited.status_code == 201, edited.text
    new = edited.json()
    assert new["id"] != old["id"] and new["status"] == "PENDING"
    assert new["inputs"]["to"] == "anyone@example.org"
    assert new["inputs"]["body"].startswith("Hi,\n\nCould we meet")
    assert new["payload_digest"] != old["payload_digest"]
    assert "(edited by you)" in new["summary"]
    # The version before the edit can never be sent.
    assert api.get(f"/actions/{old['id']}").json()["status"] == "DENIED"
    stale = api.post(f"/mail/emails/{old['id']}/edit", json=change)
    assert stale.status_code == 409
    wrong = api.post(
        f"/mail/emails/{new['id']}/edit",
        json={**change, "payload_digest": new["payload_digest"], "to": "not an address"},
    )
    assert wrong.status_code == 422
    sent = api.post(
        f"/actions/{new['id']}/decision",
        json={"decision": "approve", "payload_digest": new["payload_digest"], "confirm": True},
    )
    assert sent.status_code == 200 and sent.json()["status"] == "EXECUTED"
