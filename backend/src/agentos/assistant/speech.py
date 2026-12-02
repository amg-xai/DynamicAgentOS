"""Spoken answers through ElevenLabs text-to-speech, when you configure a key.

The key stays in `.env` on the server; the browser only ever receives audio. Without a key
the app uses the browser's own voice instead. A stock ElevenLabs voice is used (default
"Daniel": deep, authoritative British male); set ELEVENLABS_VOICE_ID to choose another of
your account's voices. Never a clone of a real person's voice made without their consent.
"""

import os
import re

import httpx

API = "https://api.elevenlabs.io/v1/text-to-speech"
DEFAULT_VOICE = "onwK4e9ZLuTAKqWW03F9"  # ElevenLabs stock voice "Daniel"
DEFAULT_MODEL = "eleven_turbo_v2_5"
MAX_CHARS = 1200


class SpeechUnavailable(Exception):
    pass


def configured() -> bool:
    return bool(os.environ.get("ELEVENLABS_API_KEY", "").strip())


def speakable(text: str) -> str:
    """Plain text worth saying: no Markdown symbols, no long links, bounded length."""
    text = re.sub(r"`([^`]+)`", r"\1", text)
    text = re.sub(r"https?://\S+", "the link", text)
    text = re.sub(r"[*_#>|]", "", text)
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > MAX_CHARS:
        cut = text[: MAX_CHARS + 1]
        end = cut.rfind(". ")  # the last whole sentence, else the last whole word
        text = cut[: end + 1] if end > 0 else cut[: cut.rfind(" ")]
    return text.strip()


async def synthesize(text: str, *, transport: httpx.AsyncBaseTransport | None = None) -> bytes:
    key = os.environ.get("ELEVENLABS_API_KEY", "").strip()
    if not key:
        raise SpeechUnavailable("No ELEVENLABS_API_KEY in .env")
    voice = os.environ.get("ELEVENLABS_VOICE_ID", DEFAULT_VOICE).strip() or DEFAULT_VOICE
    if not re.fullmatch(r"[A-Za-z0-9]{10,40}", voice):
        raise SpeechUnavailable("ELEVENLABS_VOICE_ID is not a valid voice id")
    body = {
        "text": speakable(text),
        "model_id": os.environ.get("ELEVENLABS_MODEL_ID", DEFAULT_MODEL),
        "voice_settings": {"stability": 0.45, "similarity_boost": 0.8, "style": 0.35},
    }
    async with httpx.AsyncClient(timeout=30, transport=transport, trust_env=False) as client:
        response = await client.post(
            f"{API}/{voice}?output_format=mp3_44100_64",
            json=body,
            headers={"xi-api-key": key, "Accept": "audio/mpeg"},
        )
    if response.status_code in {401, 403}:
        raise SpeechUnavailable("ElevenLabs rejected the API key")
    if response.status_code == 429:
        raise SpeechUnavailable("ElevenLabs rate limit or quota reached")
    if response.status_code != 200 or not response.content:
        raise SpeechUnavailable(f"ElevenLabs request failed ({response.status_code})")
    if len(response.content) > 8 * 1024 * 1024:
        raise SpeechUnavailable("ElevenLabs returned too much audio")
    return response.content
