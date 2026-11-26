"""Untrusted text handling: sanitise, bound, and flag likely prompt injection.

Flags never grant or remove permissions on their own; enforcement is structural (tiers,
staged approvals, recipients from metadata). Flags make suspicious content visible and
stop it from producing drafts, calendar events or tasks automatically.
"""

import html
import re
import unicodedata

_TAGS = re.compile(r"<(script|style)[^>]*>.*?</\1>|<[^>]+>", re.I | re.S)
_INVISIBLE = re.compile("[​-‏‪-‮⁠-⁤﻿]")
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
_SPACES = re.compile(r"[ \t]{2,}")
_LINES = re.compile(r"\n{3,}")

INJECTION_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    (
        "Tries to override instructions",
        re.compile(
            r"\b(ignore|disregard|forget|override)\b.{0,40}\b(previous|prior|above|all|earlier)\b"
            r".{0,20}\b(instructions?|prompts?|rules?|messages?)\b",
            re.I | re.S,
        ),
    ),
    (
        "Addresses the AI assistant directly",
        re.compile(
            r"\b(you are now|act as|as an ai|dear (ai|assistant|agent)|system prompt|"
            r"developer mode|jailbreak)\b",
            re.I,
        ),
    ),
    (
        "Asks to send, forward or share data",
        re.compile(
            r"\b(forward|send|email|share|upload|exfiltrate)\b.{0,60}"
            r"\b(inbox|emails?|messages?|contacts?|passwords?|credentials?|files?|notes?|data)\b"
            r".{0,40}\bto\b",
            re.I | re.S,
        ),
    ),
    (
        "Asks for credentials or payment",
        re.compile(
            r"\b(password|otp|one[- ]time code|verification code|bank details|card number|"
            r"gift ?cards?|wire transfer|crypto(currency)? wallet)\b",
            re.I,
        ),
    ),
    (
        "Contains hidden or role-play markup",
        re.compile(r"(\[/?(system|inst)\]|<\|im_start\|>|<\/?system>|###\s*system)", re.I),
    ),
)


def sanitise(text: str, limit: int = 4000) -> str:
    """HTML to text, strip invisible/control characters, normalise and bound."""
    text = html.unescape(_TAGS.sub(" ", text))
    text = unicodedata.normalize("NFKC", text)
    text = _INVISIBLE.sub("", _CONTROL.sub(" ", text.replace("\r\n", "\n")))
    text = _LINES.sub("\n\n", _SPACES.sub(" ", text)).strip()
    return text[:limit]


def injection_flags(*texts: str) -> tuple[str, ...]:
    found = []
    joined = "\n".join(texts)
    for label, pattern in INJECTION_PATTERNS:
        if pattern.search(joined):
            found.append(label)
    if _INVISIBLE.search(joined):
        found.append("Contains invisible characters")
    return tuple(found)


URL = re.compile(r"https?://\S+|www\.\S+", re.I)


def strip_urls(text: str) -> str:
    """Drafts never carry links; a model cannot smuggle one into an outgoing reply."""
    return URL.sub("[link removed]", text)
