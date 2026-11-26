"""Product role packages, distinct from authorization roles."""

from typing import Annotated, Literal

from pydantic import Field, field_validator

from agentos.domain.agents import Definition, Identifier, Text, VersionedManifest


class RolePackage(Definition):
    id: Identifier
    name: Text
    description: Text
    agents: tuple[Identifier, ...] = Field(min_length=1)
    tools: tuple[Identifier, ...] = ()
    # Free-text goal routing: lowercase words or phrases, plus example goals for the UI.
    keywords: tuple[Annotated[str, Field(min_length=2, max_length=60)], ...] = Field(
        default=(), max_length=64
    )
    examples: tuple[Annotated[str, Field(min_length=1, max_length=200)], ...] = Field(
        default=(), max_length=8
    )

    @field_validator("agents", "tools", "keywords")
    @classmethod
    def unique_entries(cls, values: tuple[str, ...]) -> tuple[str, ...]:
        if len(set(values)) != len(values):
            raise ValueError("Entries must be unique")
        return values


class RoleManifest(VersionedManifest):
    kind: Literal["role"]
    role: RolePackage
