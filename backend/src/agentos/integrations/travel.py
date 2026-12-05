"""Trip providers: OpenStreetMap places, OSRM routing, Amadeus (test) flights/hotels.

- Places: Nominatim geocoding + Overpass attractions (free; usage policies require a
  real User-Agent and at most ~1 request/second, enforced by the shared HTTP client).
- Routing: OSRM table service (travel-time matrix).
- Travel: Amadeus self-service *test* environment, search only. Booking is never
  automated. Trains and buses have no free API; they are labelled estimates.
"""

import asyncio
import re
import time
from typing import Any

from agentos.integrations.base import IntegrationFailure, secret
from agentos.integrations.http import IntegrationHttpClient

NOMINATIM = "https://nominatim.openstreetmap.org/search"
# Main instance first, then public mirrors listed on the OSM wiki (often under load).
OVERPASS_ENDPOINTS = (
    "https://overpass-api.de/api/interpreter",
    "https://overpass.kumi.systems/api/interpreter",
    "https://overpass.private.coffee/api/interpreter",
    "https://maps.mail.ru/osm/tools/overpass/api/interpreter",
)
OSRM = "https://router.project-osrm.org/table/v1/driving/"
AMADEUS = "https://test.api.amadeus.com"
RATE_LIMITS = {
    "nominatim.openstreetmap.org": 1.1,
    "overpass-api.de": 1.0,
    "overpass.kumi.systems": 1.0,
    "overpass.private.coffee": 1.0,
    "maps.mail.ru": 1.0,
    "router.project-osrm.org": 1.0,
}
_FEE = re.compile(r"(\d[\d,]*)")
# Overpass is often slow under load. Ask the main instance first; if it has not answered
# within HEDGE_SECONDS (or fails), ask the mirrors too and take the first answer. The whole
# search is capped, then the caller falls back to the labelled offline sample.
HEDGE_SECONDS = 4.0
OVERPASS_DEADLINE = 25.0
# Attractions in a city barely change: a repeat trip to the same place reuses the answer.
ATTRACTIONS_TTL = 24 * 3600.0
_attractions_cache: dict[str, tuple[float, Any]] = {}


def web_link(value: Any) -> str:
    """A listed website, only if it is a plain http(s) address."""
    text = str(value or "").strip().split(";")[0].strip()
    if not re.fullmatch(r"https?://[^\s<>\"']{3,490}", text):
        return ""
    return text


def slug(text: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", text.lower()).strip("-")[:64] or "place"


class PlacesProvider:
    id: str = "places"
    credential_env: tuple[str, ...] = ()
    free_without_credentials: bool = True

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation != "search":
            raise IntegrationFailure("unsupported_operation")
        found = await self.http.request_json(
            "GET",
            NOMINATIM,
            params={"q": params["destination"], "format": "jsonv2", "limit": 1},
            cacheable=True,
        )
        if not isinstance(found, list) or not found:
            raise IntegrationFailure("not_found", "Destination not found")
        lat, lon = float(found[0]["lat"]), float(found[0]["lon"])
        around = f"(around:12000,{lat},{lon})"
        query = (
            "[out:json][timeout:20];("
            f'nwr["tourism"~"^(attraction|museum|viewpoint|zoo|theme_park)$"]["name"]{around};'
            f'nwr["historic"~"^(fort|castle|palace|monument|archaeological_site)$"]["name"]{around};'
            ");out center 60;"
        )
        data = await self._overpass(query)
        attractions: dict[str, dict[str, Any]] = {}
        for element in data.get("elements", []) if isinstance(data, dict) else []:
            tags = element.get("tags") or {}
            name = tags.get("name:en") or tags.get("name")
            point = element.get("center") or element
            if not name or "lat" not in point:
                continue
            fee = _FEE.search(str(tags.get("charge", "")))
            key = slug(name)
            attractions.setdefault(
                key,
                {
                    "id": key,
                    "name": str(name)[:200],
                    "lat": float(point["lat"]),
                    "lon": float(point["lon"]),
                    "category": str(tags.get("tourism") or tags.get("historic") or "")[:60],
                    "opening_hours": str(tags.get("opening_hours", ""))[:200],
                    "entry_fee": float(fee.group(1).replace(",", "")) if fee else 0.0,
                    "visit_minutes": 90,
                    "popularity": 60 if ("wikipedia" in tags or "wikidata" in tags) else 20,
                    "website": web_link(
                        tags.get("website") or tags.get("contact:website") or tags.get("url")
                    ),
                },
            )
        ranked = sorted(attractions.values(), key=lambda a: (-a["popularity"], a["name"]))
        return {
            "center": {
                "name": str(found[0].get("display_name", params["destination"]))[:200],
                "lat": lat,
                "lon": lon,
            },
            "attractions": ranked[: params.get("limit", 30)],
        }

    async def _overpass(self, query: str) -> Any:
        hit = _attractions_cache.get(query)
        if hit and time.monotonic() - hit[0] <= ATTRACTIONS_TTL:
            return hit[1]

        async def ask(endpoint: str) -> Any:
            data = await self.http.request_json(
                "POST", endpoint, form={"data": query}, timeout_seconds=20
            )
            # An overloaded server answers 200 with a "remark" (e.g. "Query timed out") and no
            # elements: that is a failure, so the other servers keep going.
            if not isinstance(data, dict) or data.get("remark"):
                raise IntegrationFailure("server_error", "OpenStreetMap search did not finish")
            return data

        main, *mirrors = OVERPASS_ENDPOINTS
        running = {asyncio.ensure_future(ask(main))}
        hedged = False
        deadline = time.monotonic() + OVERPASS_DEADLINE
        try:
            while running:
                remaining = deadline - time.monotonic()
                if remaining <= 0:
                    break
                wait = remaining if hedged else min(HEDGE_SECONDS, remaining)
                done, running = await asyncio.wait(
                    running, timeout=wait, return_when=asyncio.FIRST_COMPLETED
                )
                for task in done:
                    if not task.cancelled() and task.exception() is None:
                        data = task.result()
                        if data.get("elements"):  # never remember an empty answer
                            _attractions_cache[query] = (time.monotonic(), data)
                        return data
                if not hedged and (not running or not done):
                    # The main instance failed or is slow: ask the mirrors as well.
                    running |= {asyncio.ensure_future(ask(endpoint)) for endpoint in mirrors}
                    hedged = True
        finally:
            for task in running:
                task.cancel()
        raise IntegrationFailure("unavailable", "OpenStreetMap attraction search is busy")


class RoutingProvider:
    id: str = "routing"
    credential_env: tuple[str, ...] = ()
    free_without_credentials: bool = True

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        if operation != "table":
            raise IntegrationFailure("unsupported_operation")
        coordinates = ";".join(f"{p['lon']:.6f},{p['lat']:.6f}" for p in params["points"])
        body = await self.http.request_json(
            "GET",
            OSRM + coordinates,
            params={"annotations": "duration,distance"},
            cacheable=True,
        )
        if not isinstance(body, dict) or body.get("code") != "Ok":
            raise IntegrationFailure("invalid_response")
        return {"durations": body["durations"], "distances": body["distances"]}


class AmadeusProvider:
    id: str = "travel"
    credential_env: tuple[str, ...] = ("AMADEUS_API_KEY", "AMADEUS_API_SECRET")
    free_without_credentials: bool = False

    def __init__(self, http: IntegrationHttpClient) -> None:
        self.http = http

    async def _headers(self) -> dict[str, str]:
        key, value = secret("AMADEUS_API_KEY"), secret("AMADEUS_API_SECRET")
        if not key or not value:
            raise IntegrationFailure("missing_credentials")
        token = await self.http.request_json(
            "POST",
            f"{AMADEUS}/v1/security/oauth2/token",
            form={"grant_type": "client_credentials", "client_id": key, "client_secret": value},
        )
        access = token.get("access_token") if isinstance(token, dict) else None
        if not isinstance(access, str):
            raise IntegrationFailure("auth")
        return {"Authorization": f"Bearer {access}"}

    async def call(self, operation: str, params: dict[str, Any]) -> dict[str, Any]:
        headers = await self._headers()
        if operation == "flights":
            body = await self.http.request_json(
                "GET",
                f"{AMADEUS}/v2/shopping/flight-offers",
                params={
                    "originLocationCode": params["origin_iata"],
                    "destinationLocationCode": params["destination_iata"],
                    "departureDate": params["date"],
                    "adults": params["adults"],
                    "currencyCode": params["currency"],
                    "max": 5,
                },
                headers=headers,
            )
            options = []
            for offer in body.get("data", [])[:5]:
                segments = offer["itineraries"][0]["segments"]
                carrier = segments[0].get("carrierCode", "")
                start, end = segments[0]["departure"], segments[-1]["arrival"]
                options.append(
                    {
                        "kind": "flight",
                        "name": f"{carrier} {start['iataCode']}-{end['iataCode']}",
                        "unit_price": float(offer["price"]["grandTotal"])
                        / max(1, params["adults"]),
                        "detail": f"{len(segments)} segment(s), departs {start['at']}",
                        "url": "",
                    }
                )
            return {"options": options}
        if operation == "hotels":
            listing = await self.http.request_json(
                "GET",
                f"{AMADEUS}/v1/reference-data/locations/hotels/by-city",
                params={"cityCode": params["destination_iata"]},
                headers=headers,
            )
            ids = [h["hotelId"] for h in listing.get("data", [])[:20]]
            if not ids:
                return {"options": []}
            offers = await self.http.request_json(
                "GET",
                f"{AMADEUS}/v3/shopping/hotel-offers",
                params={
                    "hotelIds": ",".join(ids),
                    "checkInDate": params["date"],
                    "checkOutDate": params["checkout"],
                    "adults": min(params["adults"], 2),
                    "currency": params["currency"],
                },
                headers=headers,
            )
            options = []
            for item in offers.get("data", [])[:5]:
                nights = max(1, params["nights"])
                price = float(item["offers"][0]["price"]["total"]) / nights
                options.append(
                    {
                        "kind": "hotel",
                        "name": str(item["hotel"].get("name", "Hotel"))[:200],
                        "unit_price": price,
                        "detail": "Amadeus test-environment offer; real availability differs",
                        "url": "",
                    }
                )
            return {"options": options}
        raise IntegrationFailure("unsupported_operation")
