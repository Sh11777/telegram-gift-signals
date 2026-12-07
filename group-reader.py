"""Local read-only feed for the three configured public Telegram groups."""
import asyncio
import getpass
import json
import os
from pathlib import Path
import subprocess
import sys
import time

data = Path(os.environ["GIFT_DATA_DIR"])
sys.path.insert(0, str(data / "group-libs"))
from telethon import TelegramClient, errors
from telethon.sessions import StringSession
from telethon.tl.types import MessageEntityStrike, MessageEntityTextUrl

GROUPS = {"giftsellss", "DADYAGIFT", "nft_birza8"}


async def setup():
    app_id = int(input("Telegram api_id (my.telegram.org): "))
    app_hash = getpass.getpass("Telegram api_hash: ")
    client = TelegramClient(StringSession(), app_id, app_hash)
    try:
        await client.start(phone=lambda: getpass.getpass("Phone (+...): "),
                           code_callback=lambda: getpass.getpass("Telegram code: "),
                           password=lambda: getpass.getpass("Telegram 2FA: "))
        bundle = json.dumps([app_id, app_hash, client.session.save()])
        protect = """
$ErrorActionPreference='Stop'
$secret=ConvertTo-SecureString ([Console]::In.ReadToEnd()) -AsPlainText -Force
$target=Join-Path $env:GIFT_DATA_DIR 'groups.dpapi'
$temp="$target.$PID.tmp"
[IO.File]::WriteAllText($temp,(ConvertFrom-SecureString $secret))
if ([IO.File]::Exists($target)) {
    $backup="$target.$PID.bak"
    [IO.File]::Replace($temp,$target,$backup)
    [IO.File]::Delete($backup)
}
else { [IO.File]::Move($temp,$target) }
"""
        subprocess.run(["powershell.exe","-NoProfile","-NonInteractive","-Command",protect],
                       input=bundle, text=True, check=True)
    finally:
        await client.disconnect()


def public_message(group, m):
    if not m or not getattr(m,"message",None) or not m.date or m.fwd_from or getattr(m,"action",None):
        return None
    content = m.message
    for entity, label in m.get_entities_text():
        if isinstance(entity, MessageEntityStrike):
            return None
        if isinstance(entity, MessageEntityTextUrl):
            if "t.me/nft/" in label.lower() and label.rstrip("/") != entity.url.rstrip("/"):
                return None
            if entity.url.startswith("https://t.me/nft/"):
                content += "\n" + entity.url
    return {"group":group,"id":m.id,"at":int(m.date.timestamp()*1000),"text":content}


async def read():
    app_id, app_hash, session = json.loads(os.environ["GIFT_GROUP_SESSION"])
    client = TelegramClient(StringSession(session), app_id, app_hash, flood_sleep_threshold=0, receive_updates=False)
    peers = {}
    retry = 0
    try:
        await client.connect()
        if not await client.is_user_authorized():
            return
        while line := await asyncio.to_thread(sys.stdin.readline):
            req = json.loads(line)
            messages, failures = [], {}
            for group in req["groups"]:
                if group not in GROUPS:
                    continue
                try:
                    if retry > time.monotonic():
                        failures[group] = "пауза Telegram"
                        continue
                    if group not in peers:
                        peers[group] = await client.get_input_entity(group)
                    if req.get("post"):
                        page = [await client.get_messages(peers[group], ids=req["post"])]
                    else:
                        page = await client.get_messages(peers[group], limit=75)
                    for m in page:
                        row = public_message(group, m)
                        if row:
                            messages.append(row)
                except errors.FloodWaitError as exc:
                    retry = time.monotonic() + exc.seconds
                    failures[group] = "пауза Telegram"
                except (errors.RPCError, ValueError):
                    failures[group] = "нет доступа"
            print(json.dumps({"id":req["id"],"messages":messages,"errors":failures}),flush=True)
    finally:
        await client.disconnect()


if __name__ == "__main__":
    asyncio.run(setup() if sys.argv[1] == "setup" else read())
