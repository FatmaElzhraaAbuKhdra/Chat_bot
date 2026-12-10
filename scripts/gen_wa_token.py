#!/usr/bin/env python3
"""
Generate a long-lived service JWT for the WhatsApp gateway.

Usage (run once on the VPS inside the app container):
    docker compose exec -T app python3 scripts/gen_wa_token.py

Copy the printed token and add to .env:
    WA_SERVICE_JWT=<token>
"""

import os, sys, json
from datetime import datetime, timezone

try:
    import jwt
except ImportError:
    print("ERROR: PyJWT not installed (pip install PyJWT)")
    sys.exit(1)

secret = os.getenv("JWT_SECRET", "").strip()
if not secret:
    print("ERROR: JWT_SECRET not set in environment")
    sys.exit(1)

payload = {
    "sub":   "whatsapp_service",
    "role":  "admin",
    "iss":   "justclick_chatbot",
    "iat":   int(datetime.now(timezone.utc).timestamp()),
    # No 'exp' — service token is long-lived; rotate manually if needed
}

token = jwt.encode(payload, secret, algorithm="HS256")
print("\n✅ Service JWT generated successfully:\n")
print(f"WA_SERVICE_JWT={token}")
print("\nAdd this line to /home/abdalla/Chatbot/.env\n")
