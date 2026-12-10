"""
Text-to-Speech router (internal service endpoint).
Used by the WhatsApp gateway to generate voice notes.

Auth: X-Service-Secret header checked against WA_SECRET env var.
Output: OGG/OPUS audio (WhatsApp-compatible) with MP3 fallback.
"""

import os
import asyncio
import logging

from fastapi import APIRouter, Header, HTTPException
from fastapi.responses import Response
from pydantic import BaseModel

log = logging.getLogger("tts")

router = APIRouter(prefix="/api/tts", tags=["tts"])

VOICES: dict[str, str] = {
    "ar":   "ar-SA-HamedNeural",    # Arabic male
    "ar-f": "ar-SA-ZariyahNeural",  # Arabic female
    "en":   "en-US-AriaNeural",
}

MAX_CHARS = 1000  # WhatsApp voice notes shouldn't be too long


class TTSRequest(BaseModel):
    text: str
    voice: str = "ar"


def _require_service_auth(x_service_secret: str = Header(default="")) -> None:
    expected = os.getenv("WA_SECRET", "").strip()
    if not expected:
        raise HTTPException(503, "TTS service is not configured (WA_SECRET missing)")
    if x_service_secret != expected:
        raise HTTPException(401, "Invalid service secret")


async def _mp3_to_ogg(mp3_data: bytes) -> bytes | None:
    """Convert MP3 to OGG/OPUS via ffmpeg subprocess. Returns None if ffmpeg unavailable."""
    try:
        proc = await asyncio.create_subprocess_exec(
            "ffmpeg", "-i", "pipe:0",
            "-c:a", "libopus", "-b:a", "32k",
            "-vbr", "on", "-application", "voip",
            "-f", "ogg", "pipe:1",
            stdin=asyncio.subprocess.PIPE,
            stdout=asyncio.subprocess.PIPE,
            stderr=asyncio.subprocess.DEVNULL,
        )
        ogg_data, _ = await proc.communicate(input=mp3_data)
        return ogg_data if ogg_data else None
    except FileNotFoundError:
        log.warning("[TTS] ffmpeg not found — falling back to MP3")
        return None
    except Exception as e:
        log.warning("[TTS] ffmpeg conversion failed: %s", e)
        return None


@router.post("/")
async def synthesize(req: TTSRequest, x_service_secret: str = Header(default="")):
    """
    Convert Arabic/English text to audio for WhatsApp voice notes.
    Returns OGG/OPUS when ffmpeg is available, otherwise MP3.
    """
    _require_service_auth(x_service_secret)

    try:
        import edge_tts
    except ImportError:
        raise HTTPException(503, "edge-tts not installed")

    voice_id = VOICES.get(req.voice, VOICES["ar"])
    text     = req.text.strip()[:MAX_CHARS]

    if not text:
        raise HTTPException(422, "text is empty")

    communicate = edge_tts.Communicate(text, voice_id)
    mp3_data    = b""

    async for chunk in communicate.stream():
        if chunk["type"] == "audio":
            mp3_data += chunk["data"]

    if not mp3_data:
        raise HTTPException(500, "TTS returned empty audio")

    ogg_data = await _mp3_to_ogg(mp3_data)
    if ogg_data:
        log.info("[TTS] OGG %.1f KB ← %d chars", len(ogg_data) / 1024, len(text))
        return Response(content=ogg_data, media_type="audio/ogg")

    log.info("[TTS] MP3 %.1f KB ← %d chars (ffmpeg unavailable)", len(mp3_data) / 1024, len(text))
    return Response(content=mp3_data, media_type="audio/mpeg")
