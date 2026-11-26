# Trip Planner (role `trip`, contract `trip_v1`)

Plans a trip and stops at a reviewed plan. **Nothing is booked or paid**: there is no
booking tool, and every booking appears in a checklist marked "needs your confirmation".

```
research -> budget -> transport_stay -> itinerary -> review (human review)
```

| Agent | Tool | Does |
| --- | --- | --- |
| `trip_research` | `places_search` | Geocode; attractions with opening hours, fees; interests boost ranking |
| `trip_budget` | none | Nights, rooms, food and local-transport assumptions, entry estimate, 10% buffer, allowances |
| `trip_transport_stay` | `travel_search` | Flights/hotels (Amadeus test) and ground estimates; cheapest within allowance plus alternatives |
| `trip_itinerary` | `route_matrix` | Route order (nearest neighbour + 2-opt) and a per-day schedule |
| `trip_reviewer` | none | Cost table, total, budget and feasibility checks, booking checklist |

All agents are READ only. Request: `destination`, `start_date`, `days` (1-14),
`travellers`, optional `origin` / `origin_iata` + `destination_iata`, `budget_max`,
`currency`, `interests`, `pace` (relaxed 3, normal 4, packed 5 stops a day).

## Scheduling rules (code)

Days start 09:30 (14:00 on an arrival day) and end by 19:30; at most 180 min of travel a
day; a 60-minute lunch when the day crosses 13:00 (or during a long wait). Stops are
placed only inside parsed OSM opening hours (`Mo-Su 09:00-17:00`, `Su off`, split hours,
`24/7`); unknown formats are scheduled with a "check locally" note. Anything that does not
fit moves to the next day; leftovers are listed under "Not scheduled".

The reviewer recomputes the cost table, total, budget, opening hours, day length, travel,
repeats and empty days; approval re-derives `itinerary.md`, `costs.csv`,
`booking-checklist.md` and `verification.json`. Over-budget plans are shown with
"Needs changes", never hidden.

## Data sources

| Data | Offline (default) | Free / live |
| --- | --- | --- |
| Places | Approximate Jaipur sample (real coordinates; indicative hours/fees) | OSM Nominatim + Overpass (main instance, then mirrors) |
| Travel times | Straight-line x 1.4 at 25 km/h, labelled estimate | OSRM table service |
| Flights, hotels | Sample fares | Amadeus self-service **test** environment (`AMADEUS_API_KEY`, `AMADEUS_API_SECRET`) |
| Trains, buses | Labelled estimates with IRCTC / redBus links | Same (no free fare API) |

Set `AGENTOS_PLACES_MODE`, `AGENTOS_ROUTING_MODE` (`free` needs no key) and
`AGENTOS_TRAVEL_MODE`. OSM requests send a real User-Agent and are spaced about one
second apart per host. If a provider is busy, the plan falls back to labelled sample data.

Status: offline behaviour is tested. OSRM and Nominatim were checked live; Overpass was
at capacity during testing, and Amadeus test-environment responses are not validated.
Amadeus test data is not real availability.
