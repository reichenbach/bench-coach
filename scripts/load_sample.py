#!/usr/bin/env python3
"""Build the sample coach, the way a real coach would be built.

Nothing here reaches into the database. The roster and the schedule go in
through the same setup pages a coach uses, preview and confirm and all, and the
opponent facts go in through the same admin endpoint the Mac pipeline will use
later. If this script works, those paths work.

The data is the synthetic sample data from yds_graph: trees for players,
Opponent A through C for schools, OPP-11 and OPP-24 for pitchers. There is no
real person, program or number anywhere in it.

Run it through scripts/load_sample.sh, which finds the admin token for you.
"""

from __future__ import annotations

import argparse
import html
import json
import os
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

# A checkout of github.com/reichenbach/scouting-graph, which holds the sample data.
YDS_GRAPH = Path(os.environ.get("YDS_GRAPH_DIR", Path.home() / "code/yds_graph"))
SAMPLE = YDS_GRAPH / "sample_data"
FACTS_JSON = YDS_GRAPH / "outbox/sample/sample_demo-approve.facts.json"

# Which school each sample pitcher throws for. The facts sheet only knows
# pitcher ids, and Bench Coach answers questions about opponents.
PITCHER_TEAM = {"OPP-11": "Opponent A", "OPP-24": "Opponent A"}


class Client:
    """Enough of a browser to post a form and keep a cookie."""

    def __init__(self, base: str, admin_token: str):
        self.base = base.rstrip("/")
        self.admin = admin_token
        self.cookie: str | None = None

    def _open(self, request: urllib.request.Request) -> tuple[int, str, dict]:
        try:
            with urllib.request.urlopen(request) as response:
                return response.status, response.read().decode(), dict(response.headers)
        except urllib.error.HTTPError as error:
            return error.code, error.read().decode(), dict(error.headers)

    def form(self, path: str, fields: dict) -> tuple[int, str, dict]:
        request = urllib.request.Request(
            self.base + path, data=urllib.parse.urlencode(fields).encode(), method="POST"
        )
        request.add_header("content-type", "application/x-www-form-urlencoded")
        # Cloudflare's browser integrity check turns away a bare urllib user
        # agent with a 1010 before the worker ever sees the request.
        request.add_header("user-agent", "benchcoach-loader/1.0")
        if self.cookie:
            request.add_header("cookie", self.cookie)
        status, body, headers = self._open(request)
        raw = headers.get("Set-Cookie")
        if raw and raw.startswith("bc_session="):
            self.cookie = raw.split(";")[0]
        return status, body, headers

    def admin_post(self, path: str, payload: dict | list) -> dict:
        request = urllib.request.Request(
            self.base + path, data=json.dumps(payload).encode(), method="POST"
        )
        request.add_header("content-type", "application/json")
        request.add_header("authorization", f"Bearer {self.admin}")
        # Cloudflare's browser integrity check turns away a bare urllib user
        # agent with a 1010 before the worker ever sees the request.
        request.add_header("user-agent", "benchcoach-loader/1.0")

        status, body, _ = self._open(request)
        if status >= 400:
            raise SystemExit(f"{path} returned {status}: {body}")
        return json.loads(body)


def field(body: str, name: str) -> str:
    match = re.search(rf'name="{name}" value="([^"]*)"', body)
    if not match:
        raise SystemExit(f"Could not find the {name} field. The page said:\n{body[:800]}")
    return html.unescape(match.group(1))


def upload(client: Client, kind: str, text: str) -> str:
    """Preview, read what the server understood, then confirm it."""
    status, body, _ = client.form(f"/setup/{kind}", {"pasted": text, "year": ""})
    if "This is what came through" not in body:
        raise SystemExit(f"{kind} preview failed ({status}):\n{re.sub('<[^>]+>', ' ', body)[:800]}")
    rows = re.search(r'class="lede">([^.]+)\.', body)
    client.form(f"/setup/{kind}/confirm", {"payload": field(body, "payload")})
    return rows.group(1).strip() if rows else "saved"


def build_facts() -> list[dict]:
    """Reshape the yds_graph facts sheet into what /admin/opponent_facts takes."""
    if not FACTS_JSON.exists():
        raise SystemExit(
            f"No facts sheet at {FACTS_JSON}. Run yds_graph once to produce one:\n"
            "  cd $YDS_GRAPH_DIR && YDS_GRAPH_STUB=1 "
            ".venv/bin/python -m yds_graph run inbox/sample.csv --coach sample"
        )
    sheet = json.loads(FACTS_JSON.read_text())
    out = []
    for fact in sheet["facts"].values():
        pitcher = fact["pitcher"]
        label = fact["label"]
        if fact.get("unit") == "percent":
            label = f"{label} (percent)"
        elif fact.get("unit") and fact["unit"] != "count":
            label = f"{label} ({fact['unit']})"
        out.append(
            {
                "opponent": PITCHER_TEAM.get(pitcher, "Opponent A"),
                "pitcher": pitcher,
                "fact_id": fact["id"],
                "label": label,
                "value": fact["value"],
                "n": fact["n"],
                "source": "synthetic sample, shaped like the public data pipeline",
                "as_of": sheet["provenance"]["date_range"][1],
            }
        )
    return out


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="http://127.0.0.1:8788")
    parser.add_argument("--email", default="sample.coach@yourdatascouting.com")
    parser.add_argument("--program", default="Sample Program")
    parser.add_argument("--admin-token", default=os.environ.get("BENCHCOACH_ADMIN_TOKEN", ""))
    parser.add_argument(
        "--facts-only",
        action="store_true",
        help="Push opponent facts and nothing else. Use this to refresh a coach who already exists.",
    )
    args = parser.parse_args()
    if not args.admin_token:
        raise SystemExit("No admin token. Run this through scripts/load_sample.sh.")

    client = Client(args.base, args.admin_token)
    print(f"Server: {client.base}")

    facts = build_facts()
    written = client.admin_post("/admin/opponent_facts", {"facts": facts})["written"]
    print(f"Opponent facts pushed: {written} for {len({f['pitcher'] for f in facts})} pitchers.")
    if args.facts_only:
        return 0

    invite = client.admin_post("/admin/invite", {"note": f"sample coach {args.email}"})["invite_code"]
    print("Invite issued.")

    status, body, _ = client.form(
        "/setup/signin", {"email": args.email, "code": invite, "program": args.program}
    )
    if "Write this code down now" not in body:
        if "already set up here" in body:
            raise SystemExit(
                f"{args.email} already exists on this server. Delete it at /setup/delete, "
                "or run again with --facts-only, or pass a different --email."
            )
        raise SystemExit(f"Sign in failed ({status}):\n{re.sub('<[^>]+>', ' ', body)[:800]}")
    returning = re.search(r'class="codebox">([^<]+)', body).group(1).strip()

    print("Sample coach created:", upload(client, "roster", (SAMPLE / "roster.csv").read_text()))
    print("                     ", upload(client, "schedule", (SAMPLE / "schedule.csv").read_text()))
    client.form("/setup/philosophy", {"text": (SAMPLE / "philosophy.md").read_text()})
    print("                      philosophy saved")

    # Printed on stdout so load_sample.sh can file it away. Never echoed by the
    # shell script itself.
    print(f"RETURNING_CODE={returning}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
