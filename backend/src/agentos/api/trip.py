"""Trip Planner endpoint. Planning only: nothing is booked or paid."""

from fastapi import APIRouter

from agentos.domain.governance import UserRole, require_operator
from agentos.domain.missions import Mission
from agentos.domain.trip import TripRequest
from agentos.services.execution import ExecutorRegistry
from agentos.services.missions import MissionService
from agentos.services.registry import AgentRegistry
from agentos.services.trip_planning import compile_trip


def trip_router(
    *,
    role: UserRole,
    missions: MissionService,
    registry: AgentRegistry,
    executors: ExecutorRegistry,
) -> APIRouter:
    router = APIRouter()

    @router.post("/workflows/trip", status_code=201)
    def create_trip(request: TripRequest) -> Mission:
        require_operator(role)
        return missions.create(compile_trip(request, registry, executors))

    return router
