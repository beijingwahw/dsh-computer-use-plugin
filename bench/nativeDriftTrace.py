"""Re-run only discordant long forms with passive RPC digest logging. Never replace the paired scores."""
import argparse
import base64
import contextlib
import hashlib
import io
import json
from pathlib import Path
from unittest.mock import patch

import miniWobPilot as rpc
from nativeGoalPilot import run


def replay(root, release, seed, enabled):
    send, receive = rpc.send, rpc.receive
    events = []

    def incoming(agent):
        req = receive(agent)
        events.append([req["method"]])
        return req

    def outgoing(agent, obj):
        if events and events[-1][0] in ("capture", "tree", "hit"):
            raw = (base64.b64decode(obj) if events[-1][0] == "capture"
                   else json.dumps(obj, sort_keys=True).encode())
            events[-1].append(hashlib.sha256(raw).hexdigest())
        return send(agent, obj)

    buf = io.StringIO()
    with patch.object(rpc, "send", outgoing), patch.object(rpc, "receive", incoming), contextlib.redirect_stdout(buf):
        run(root, release, seed, 1, True, ["click-checkboxes-large"], reobserve=enabled)
    record = json.loads(buf.getvalue())
    record["trace"] = events
    return record


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("root", type=Path)
    parser.add_argument("--release", type=Path, default=Path("dist"))
    args = parser.parse_args()
    for order in ((False, True), (True, False)):
        for n in (721, 724, 1309):
            for mode in order:
                print(json.dumps(replay(args.root.resolve(), args.release.resolve(), n, mode),
                                 separators=(",", ":")), flush=True)
