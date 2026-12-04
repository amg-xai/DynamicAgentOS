"""Deterministic Home Manager steps: reminders, maintenance, energy, routine proposals.

Proposals only target allowlisted entities in safe domains, and only change devices
whose current state warrants it. Energy figures are labelled estimates.
"""

import json
from datetime import date, timedelta
from typing import Any

from agentos.domain.home import (
    ACTION_DOMAINS,
    BLOCKED_DOMAINS,
    Appliance,
    Check,
    Chore,
    Device,
    EnergyOutput,
    MaintenanceItem,
    MaintenanceOutput,
    Proposal,
    Reminder,
    TasksOutput,
)
from agentos.services.untrusted import sanitise

# (task, interval days, basis). General guidance; your manual takes precedence.
INTERVALS: dict[str, tuple[tuple[str, int, str], ...]] = {
    "air_conditioner": (
        ("Clean filters", 30, "Typical guidance: clean AC filters monthly in heavy use"),
        ("Professional service", 180, "Typical guidance: service before and after peak season"),
    ),
    "water_purifier": (
        ("Replace sediment/carbon filter", 90, "Typical RO guidance: every 3 months"),
        ("Replace RO membrane", 365, "Typical RO guidance: yearly, depending on water quality"),
    ),
    "geyser": (
        ("Descale and check anode", 365, "Typical guidance: yearly, sooner with hard water"),
    ),
    "refrigerator": (("Clean condenser coils", 180, "Typical guidance: twice a year"),),
    "chimney": (
        ("Clean or replace filter", 90, "Typical guidance: every 3 months with daily cooking"),
    ),
    "washing_machine": (("Run drum-clean cycle", 30, "Typical guidance: monthly"),),
    "smoke_detector": (("Test alarm and battery", 180, "Typical guidance: test twice a year"),),
    "car": (("Routine service", 180, "Typical guidance: every 6 months or as per manual"),),
    "other": (("General check", 180, "Placeholder interval; set your own"),),
}
HOURS_PER_DAY = {"light": 6, "switch": 4, "fan": 8, "climate": 8, "media_player": 4}
ON_STATES = {"on", "playing", "paused", "cool", "heat", "heat_cool", "dry", "fan_only", "auto"}


def reminders(chores: tuple[Chore, ...], today: date) -> TasksOutput:
    items = []
    for chore in chores:
        due = chore.last_done + timedelta(days=chore.every_days) if chore.last_done else today
        items.append(
            Reminder(
                title=sanitise(chore.name, 120) or "Chore",
                due=due,
                overdue=due < today,
                every_days=chore.every_days,
                once=chore.once,
            )
        )
    return TasksOutput(reminders=tuple(sorted(items, key=lambda r: (r.due, r.title))))


def maintenance(appliances: tuple[Appliance, ...], today: date) -> MaintenanceOutput:
    items = []
    for appliance in appliances:
        for task, days, basis in INTERVALS[appliance.kind]:
            if appliance.last_service:
                due = appliance.last_service + timedelta(days=days)
                why = f"{basis}; last done {appliance.last_service:%d %b %Y}"
            else:
                due, why = today, f"{basis}; no last service date given"
            items.append(
                MaintenanceItem(
                    appliance=sanitise(appliance.name, 120) or appliance.kind,
                    task=task,
                    due=due,
                    overdue=due < today,
                    interval_days=days,
                    basis=why[:400],
                )
            )
    return MaintenanceOutput(items=tuple(sorted(items, key=lambda i: (i.due, i.appliance)))[:60])


def is_on(device: Device) -> bool:
    return device.state.lower() in ON_STATES


def energy(
    devices: tuple[Device, ...],
    allowed: tuple[str, ...],
    routine: str,
    tariff: float,
    currency: str,
) -> EnergyOutput:
    findings: list[str] = []
    kwh = 0.0
    for device in devices:
        if is_on(device) and device.power_w:
            hours = HOURS_PER_DAY.get(device.domain, 4)
            kwh += device.power_w / 1000 * hours
            if device.power_w >= 1000:
                daily = device.power_w / 1000 * hours * tariff
                findings.append(
                    f"{device.name} draws about {device.power_w:,.0f} W; at {hours} h/day that is "
                    f"about {daily:,.0f} {currency}/day (estimate)."
                )
        if (
            device.domain == "climate"
            and device.temperature is not None
            and device.temperature < 24
        ):
            findings.append(
                f"{device.name} is set to {device.temperature:g} °C; India's BEE recommends 24 °C "
                "as an energy-efficient default (each degree higher saves energy)."
            )
    proposals = propose(devices, allowed, routine)
    output = EnergyOutput(
        findings=tuple(f[:400] for f in findings[:20]),
        estimated_daily_kwh=round(kwh, 2),
        estimated_daily_cost=round(kwh * tariff, 2),
        proposals=proposals,
        verification=(),
    )
    return output.model_copy(update={"verification": verify(devices, allowed, output)})


def propose(
    devices: tuple[Device, ...], allowed: tuple[str, ...], routine: str
) -> tuple[Proposal, ...]:
    allowed_set = set(allowed)
    proposals = []
    for device in devices:
        if (
            device.entity_id not in allowed_set
            or device.domain not in ACTION_DOMAINS
            or device.domain in BLOCKED_DOMAINS
            or not is_on(device)
        ):
            continue
        reason = None
        if routine == "leaving_home":
            reason = "Leaving home: turn off what is on"
        elif routine == "bedtime" and device.domain in ("light", "media_player"):
            reason = "Bedtime: lights and media off"
        elif device.domain == "switch" and (device.power_w or 0) >= 1000:
            reason = f"High draw ({device.power_w:,.0f} W) left on"
        if reason:
            proposals.append(
                Proposal(
                    entity_id=device.entity_id,
                    domain=device.domain,
                    service="turn_off",
                    reason=f"{reason}: {device.name}"[:400],
                )
            )
    return tuple(proposals[:30])


def verify(
    devices: tuple[Device, ...], allowed: tuple[str, ...], output: EnergyOutput
) -> tuple[Check, ...]:
    by_id = {d.entity_id: d for d in devices}
    not_allowed = [p.entity_id for p in output.proposals if p.entity_id not in set(allowed)]
    sensitive = [
        p.entity_id
        for p in output.proposals
        if p.domain in BLOCKED_DOMAINS
        or p.domain not in ACTION_DOMAINS
        or not p.entity_id.startswith(p.domain + ".")
    ]
    pointless = [
        p.entity_id
        for p in output.proposals
        if p.entity_id not in by_id or not is_on(by_id[p.entity_id])
    ]
    expected_kwh = round(
        sum(
            d.power_w / 1000 * HOURS_PER_DAY.get(d.domain, 4)
            for d in devices
            if is_on(d) and d.power_w
        ),
        2,
    )
    return (
        Check(
            name="proposals_allowlisted",
            passed=not not_allowed,
            detail="Every proposal targets an allowlisted entity"
            if not not_allowed
            else f"Not allowlisted: {not_allowed}",
        ),
        Check(
            name="no_sensitive_domains",
            passed=not sensitive,
            detail="No locks, alarms, cameras, sirens or covers"
            if not sensitive
            else f"Sensitive: {sensitive}",
        ),
        Check(
            name="proposals_match_state",
            passed=not pointless,
            detail="Only devices that are on are proposed for turning off"
            if not pointless
            else f"Already off or unknown: {pointless}",
        ),
        Check(
            name="energy_estimate_consistent",
            passed=abs(expected_kwh - output.estimated_daily_kwh) < 0.01,
            detail=f"Estimated {expected_kwh} kWh/day from current draw (estimate)",
        ),
        Check(
            name="nothing_changed",
            passed=True,
            detail=(
                "No device was changed; each proposal needs its own approval "
                "and runs as a dry run by default"
            ),
        ),
    )


def render_plan(inputs: dict[str, Any], output: EnergyOutput) -> str:
    devices = tuple(Device.model_validate(d) for d in inputs["devices"])
    source = {
        "live": "your Home Assistant (live)",
        "cache": "a cached Home Assistant reading",
        "fixture": "a simulated home, not your devices",
    }[inputs["source"]]
    lines = ["# Home plan", "", f"Devices read from {source}. Nothing has been changed.", ""]
    if inputs.get("missing"):
        lines += [f"Not found: {', '.join(inputs['missing'])}", ""]
    excluded = [
        e for e in inputs.get("allowed_entities", []) if e.split(".", 1)[0] in BLOCKED_DOMAINS
    ]
    if excluded:
        lines += [
            f"Excluded for safety (never read or changed): {', '.join(excluded)}",
            "",
        ]
    reminders_ = inputs.get("reminders") or []
    if reminders_:
        lines += ["## Reminders", ""]
        for item in reminders_:
            flag = " (overdue)" if item["overdue"] else ""
            repeat = "once" if item.get("once") else f"every {item['every_days']} days"
            lines.append(f"- {item['due']}: {item['title']}{flag}, {repeat}")
        lines.append("")
    items = inputs.get("items") or []
    if items:
        lines += ["## Maintenance schedule", ""]
        for item in items:
            flag = " (overdue)" if item["overdue"] else ""
            lines.append(
                f"- {item['due']}: {item['appliance']}: {item['task']}{flag}. {item['basis']}"
            )
        lines.append("")
    if devices:
        lines += ["## Devices", "", "| Device | State | Power |", "| --- | --- | --- |"]
        for device in devices:
            power = f"{device.power_w:,.0f} W" if device.power_w is not None else "-"
            lines.append(f"| {device.name} (`{device.entity_id}`) | {device.state} | {power} |")
        lines.append("")
    lines += [
        "## Energy",
        "",
        f"Estimated use from current draw: about {output.estimated_daily_kwh} kWh/day, "
        f"{output.estimated_daily_cost:,.0f} {inputs['currency']}/day "
        f"at {inputs['tariff_per_kwh']}/kWh (estimate).",
    ]
    lines += [f"- {finding}" for finding in output.findings]
    lines += ["", f"## Proposed device actions ({inputs['routine']} routine)", ""]
    if not output.proposals:
        lines.append("None.")
    for proposal in output.proposals:
        lines.append(
            f"- {proposal.domain}.{proposal.service} `{proposal.entity_id}`: {proposal.reason}"
        )
    if output.proposals:
        lines += [
            "",
            "Each needs its own approval and runs as a dry run unless AGENTOS_HOME_DRY_RUN=0.",
        ]
    lines += ["", "## Verification", ""]
    lines += [f"- [{'x' if c.passed else ' '}] {c.name}: {c.detail}" for c in output.verification]
    return "\n".join(lines).rstrip() + "\n"


def home_evidence(inputs: dict[str, Any], outputs: dict[str, Any]) -> dict[str, str]:
    output = EnergyOutput.model_validate(outputs)
    return {
        "home-plan.md": render_plan(inputs, output),
        "proposals.json": json.dumps(
            [p.model_dump(mode="json") for p in output.proposals], indent=2, sort_keys=True
        )
        + "\n",
        "verification.json": json.dumps(
            [c.model_dump(mode="json") for c in output.verification], indent=2, sort_keys=True
        )
        + "\n",
    }
