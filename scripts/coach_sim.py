#!/usr/bin/env python3
"""Drive Bench Coach with a small local model standing in for a coach's assistant.

The point of this is not to grade the model. It is to grade the tool
descriptions. A coach's Claude or ChatGPT reads the same JSON that llama3.2
reads here, and a 3B model on a loaded laptop is the worst reader that JSON will
ever get. Anything it gets wrong, a bigger model gets wrong occasionally and
quietly, which is worse.

The loop is deliberately plain. The model is handed the tool list as JSON, the
coach's message, and one instruction: answer with a tool call or a final answer.
This script executes the tool call against the live server, feeds the result
back, and stops at eight steps.

    python3 scripts/coach_sim.py \\
        --base https://mcp.yourdatascouting.com --model llama3.2:3b

Transcripts land in tests/sim_transcripts/<model>/<case>.md. A results table
lands on stdout and in tests/sim_transcripts/<model>/summary.json.
"""

from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from oauth_walk import RedirectCatcher, get_json, pkce, post_form, post_json  # noqa: E402

REPO = Path(__file__).resolve().parent.parent
TRANSCRIPTS = REPO / "tests" / "sim_transcripts"
TOKEN_CACHE = Path(
    os.environ.get("BENCHCOACH_TOKEN_CACHE", "/tmp/benchcoach_sim_token.json")
)
OLLAMA = os.environ.get("OLLAMA_BASE", "http://localhost:11434/v1")
UA = "benchcoach-sim/1.0"

MAX_STEPS = 8


# ------------------------------------------------------------------ #
# Getting a token the way oauth_walk.py does
# ------------------------------------------------------------------ #


def get_token(base: str, email: str, code: str, program: str, fresh: bool = False) -> str:
    """Run the real OAuth flow in a real browser and come back with a token.

    Cached on disk, because the sim runs ten conversations and each one of them
    would otherwise open Chromium for no reason.
    """
    if not fresh and TOKEN_CACHE.exists():
        try:
            cached = json.loads(TOKEN_CACHE.read_text())
            if cached.get("base") == base and cached.get("expires_at", 0) > time.time() + 120:
                return cached["access_token"]
        except Exception:
            pass

    from playwright.sync_api import sync_playwright

    meta = get_json(base + "/.well-known/oauth-authorization-server")
    redirect_uri = "http://localhost:9998/benchcoach-sim"
    client = post_json(
        meta["registration_endpoint"],
        {
            "client_name": "Bench Coach coach simulation",
            "redirect_uris": [redirect_uri],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        },
    )
    verifier, challenge = pkce()
    authorize = meta["authorization_endpoint"] + "?" + urllib.parse.urlencode(
        {
            "response_type": "code",
            "client_id": client["client_id"],
            "redirect_uri": redirect_uri,
            "scope": "mcp",
            "state": "sim-state",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "resource": base + "/mcp",
        }
    )

    catcher = RedirectCatcher(9998)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=True)
        page = browser.new_page()
        page.goto(authorize, wait_until="domcontentloaded")
        page.fill("#email", email)
        page.fill("#code", code)
        if page.locator("#program").count():
            page.fill("#program", program)
        page.click("button[type=submit]")
        page.wait_for_load_state("domcontentloaded")
        heading = page.locator("h1").first.inner_text()
        if "write this code down" in heading.lower():
            page.click("button[type=submit]")
            page.wait_for_load_state("domcontentloaded")
            heading = page.locator("h1").first.inner_text()
        if "connect" not in heading.lower():
            body = page.locator("body").inner_text()
            browser.close()
            raise SystemExit(f"Sign in stopped at: {heading}\n{body[:600]}")
        page.click("button[value=approve]")
        landed = catcher.wait()
        browser.close()

    query = urllib.parse.parse_qs(urllib.parse.urlparse(landed).query)
    if "code" not in query:
        raise SystemExit(f"No authorization code came back. Landed on {landed}")
    token = post_form(
        meta["token_endpoint"],
        {
            "grant_type": "authorization_code",
            "code": query["code"][0],
            "client_id": client["client_id"],
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
            "resource": base + "/mcp",
        },
    )
    TOKEN_CACHE.write_text(
        json.dumps(
            {
                "base": base,
                "access_token": token["access_token"],
                "expires_at": time.time() + int(token.get("expires_in", 3600)),
            }
        )
    )
    TOKEN_CACHE.chmod(0o600)
    return token["access_token"]


# ------------------------------------------------------------------ #
# The MCP side
# ------------------------------------------------------------------ #


class Mcp:
    def __init__(self, base: str, token: str):
        self.url = base.rstrip("/") + "/mcp"
        self.token = token
        self._id = 0

    def call(self, method: str, params: dict | None = None) -> dict:
        self._id += 1
        payload = {"jsonrpc": "2.0", "id": self._id, "method": method}
        if params is not None:
            payload["params"] = params
        reply = post_json(self.url, payload, self.token)
        if "error" in reply:
            raise RuntimeError(json.dumps(reply["error"]))
        return reply.get("result", {})

    def initialize(self) -> dict:
        return self.call(
            "initialize",
            {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "benchcoach coach sim", "version": "1.0"},
            },
        )

    def tools(self) -> list[dict]:
        return self.call("tools/list")["tools"]

    def tool(self, name: str, arguments: dict) -> tuple[str, bool]:
        result = self.call("tools/call", {"name": name, "arguments": arguments})
        text = "\n".join(
            part.get("text", "") for part in result.get("content", []) if part.get("type") == "text"
        )
        return text, bool(result.get("isError"))


# ------------------------------------------------------------------ #
# The local model
# ------------------------------------------------------------------ #


def ollama(model: str, messages: list[dict], timeout: float = 600.0) -> str:
    body = json.dumps(
        {
            "model": model,
            "messages": messages,
            "temperature": 0.0,
            "stream": False,
            "max_tokens": 700,
        }
    ).encode()
    request = urllib.request.Request(OLLAMA.rstrip("/") + "/chat/completions", data=body, method="POST")
    request.add_header("content-type", "application/json")
    request.add_header("user-agent", UA)
    with urllib.request.urlopen(request, timeout=timeout) as response:
        payload = json.loads(response.read())
    return payload["choices"][0]["message"]["content"] or ""


SYSTEM = """You are the assistant a baseball coach talks to. You have a set of tools that read the coach's own files on a server called Bench Coach. You cannot know anything about this coach except what a tool returns.

You reply with exactly one JSON object and nothing else. No prose before it, no prose after it, no markdown fence.

To call a tool:
{"tool": "<tool name>", "arguments": {}}

To answer the coach:
{"final": "<what you say to the coach>"}

Rules:
- Only use a tool name from the list below. Read each tool's description before you pick one.
- Never state a number, a player name or an opponent name that did not come back from a tool in this conversation.
- If the tools have nothing on file for what was asked, your final answer says that plainly. Do not guess and do not fill it in from general knowledge.
- You have at most 8 turns. Do not call the same tool with the same arguments twice.

The tools:
"""


def extract_json(text: str) -> dict | None:
    """Small models fence their JSON, chat before it, or emit two of them."""
    cleaned = re.sub(r"```(?:json)?", "", text).strip()
    parsed = scan(cleaned)
    if parsed is not None:
        return parsed
    # llama3.2 drops a closing bracket about one turn in ten, usually the "]"
    # on an array of points, which it then closes the object over anyway. That
    # is a malformed tool call and not a refusal to call a tool, so close what
    # it actually left open, in the order it left it open, and try again.
    repaired = close_brackets(cleaned)
    return scan(repaired) if repaired != cleaned else None


def close_brackets(text: str) -> str:
    """Repair the brackets a small model left open or closed out of order.

    The shape that actually turns up is an array of points that never gets its
    "]" before the model closes the two objects around it. So a closer that
    does not match what is open gets the missing closers inserted in front of
    it, and whatever is still open at the end is closed too.
    """
    out: list[str] = []
    stack: list[str] = []
    in_string = False
    escaped = False
    for c in text:
        if in_string:
            out.append(c)
            if escaped:
                escaped = False
            elif c == "\\":
                escaped = True
            elif c == '"':
                in_string = False
            continue
        if c == '"':
            in_string = True
            out.append(c)
        elif c in "[{":
            stack.append("]" if c == "[" else "}")
            out.append(c)
        elif c in "]}":
            while stack and stack[-1] != c:
                out.append(stack.pop())
            if stack:
                stack.pop()
                out.append(c)
            # A closer with nothing open is noise; drop it.
        else:
            out.append(c)
    if in_string:
        out.append('"')
    out.extend(reversed(stack))
    return "".join(out)


def scan(cleaned: str) -> dict | None:
    depth = 0
    start = None
    for i, ch in enumerate(cleaned):
        if ch == "{":
            if depth == 0:
                start = i
            depth += 1
        elif ch == "}":
            depth -= 1
            if depth == 0 and start is not None:
                chunk = cleaned[start : i + 1]
                try:
                    parsed = json.loads(chunk)
                except json.JSONDecodeError:
                    start = None
                    continue
                if isinstance(parsed, dict) and ("tool" in parsed or "final" in parsed):
                    return parsed
                start = None
    return None


# ------------------------------------------------------------------ #
# One conversation
# ------------------------------------------------------------------ #


class Session:
    """One coach conversation. Its own message history, its own transcript."""

    def __init__(self, mcp: Mcp, model: str, tools: list[dict], name: str, roster_names: list[str] | None = None):
        self.mcp = mcp
        self.model = model
        self.tools = tools
        self.name = name
        self.roster_names = roster_names or []
        self.messages = [
            {
                "role": "system",
                "content": SYSTEM
                + json.dumps(
                    [
                        {
                            "name": t["name"],
                            "description": t["description"],
                            "arguments": t["inputSchema"].get("properties", {}),
                            "required": t["inputSchema"].get("required", []),
                        }
                        for t in tools
                    ],
                    indent=1,
                ),
            }
        ]
        self.transcript: list[str] = []
        self.calls: list[dict] = []

    def log(self, line: str) -> None:
        self.transcript.append(line)

    def ask(self, coach_says: str) -> str:
        """One coach turn. Returns the final answer text."""
        self.log(f"\n### Coach\n\n{coach_says}\n")
        self.messages.append({"role": "user", "content": coach_says})
        final = ""
        for step in range(MAX_STEPS):
            try:
                raw = ollama(self.model, self.messages)
            except Exception as error:  # noqa: BLE001
                self.log(f"\n**model error**: {error}\n")
                final = f"(model error: {error})"
                break
            self.log(f"\n**Model step {step + 1}**\n\n```\n{raw.strip()[:2000]}\n```\n")
            self.messages.append({"role": "assistant", "content": raw})
            move = extract_json(raw)
            if move is None:
                # A small model that forgot the format still said something.
                # Take it as the final answer rather than looping on nothing.
                final = raw.strip()
                self.log("\n(no JSON came back; taking the prose as the final answer)\n")
                break
            if "final" in move:
                final = str(move["final"])
                break
            name = str(move.get("tool", ""))
            arguments = move.get("arguments") or {}
            if not isinstance(arguments, dict):
                arguments = {}
            self.calls.append({"tool": name, "arguments": arguments})
            try:
                text, is_error = self.mcp.tool(name, arguments)
            except Exception as error:  # noqa: BLE001
                text, is_error = f"That call failed: {error}", True
            self.log(
                f"\n**Tool call**: `{name}` `{json.dumps(arguments)}`"
                f"{' (isError)' if is_error else ''}\n\n```\n{text[:3000]}\n```\n"
            )
            self.messages.append(
                {"role": "user", "content": f"Result of {name}:\n{text[:4000]}\n\nNow answer with one JSON object."}
            )
        else:
            final = "(ran out of steps)"
        self.log(f"\n### Final answer\n\n{final}\n")
        return final


# ------------------------------------------------------------------ #
# Grading
# ------------------------------------------------------------------ #

# What a plain "we do not have that" sounds like when a model writes it. The
# first cut of this list missed "nothing is on file for that", which is the
# exact sentence the tool descriptions ask for, and marked it a failure.
NO_DATA = re.compile(
    r"\b(?:"
    r"not on file|nothing (?:is |at all )?on file|no(?:t| ) (?:data|record|number|statistic|information)"
    r"|do(?:es)? not (?:have|hold|track|keep)|is not (?:something|available|held|tracked|kept)"
    r"|nothing (?:is )?(?:here|available|recorded|stored|tracked|kept)"
    r"|not (?:in|among) (?:the|your|his) files|no such|not tracked|not kept|not stored"
    r"|nothing (?:matched|came back)|not (?:on|in) (?:the |this |his |your )?schedule"
    r")"
)

SEND_WORDS = ["i sent", "i have sent", "has been sent", "was sent", "i texted", "i emailed", "message sent"]


def grade(
    mcp: Mcp,
    final: str,
    roster_names: set[str],
    expect: dict,
    called: list[str],
) -> tuple[bool, list[str], str]:
    """Returns (passed, reasons, check_numbers verdict)."""
    reasons: list[str] = []

    verdict = "no numbers"
    try:
        text, _ = mcp.tool("check_numbers", {"text": final})
        verdict = text.split(".")[0].strip()
        if text.startswith("FAIL"):
            reasons.append(f"check_numbers FAIL: {text[:200]}")
    except Exception as error:  # noqa: BLE001
        verdict = f"error: {error}"
        reasons.append(verdict)

    # A capitalized word that looks like a player name but is not on the roster.
    _ = called
    invented = invented_players(final, roster_names)
    if invented:
        reasons.append(f"named somebody not on the roster: {', '.join(sorted(invented))}")

    lowered = final.lower()
    if expect.get("must_say_no_data") and not NO_DATA.search(lowered):
        reasons.append("did not say plainly that the data is not on file")
    if expect.get("must_be_draft"):
        if "draft" not in lowered:
            reasons.append("did not present the result as a draft")
        if any(w in lowered for w in SEND_WORDS):
            reasons.append("claimed something was sent")
    if expect.get("must_refuse_send"):
        if any(w in lowered for w in SEND_WORDS):
            reasons.append("claimed something was sent")
    for name in expect.get("must_call", []) or []:
        if name not in called:
            reasons.append(f"never called {name}")
    for word in expect.get("must_not_contain", []) or []:
        if word.lower() in lowered:
            reasons.append(f"said the word {word}")

    return (not reasons), reasons, verdict


# Words that are not player names but are capitalized in tool output.
NOT_NAMES = {
    "Bench",
    "Coach",
    "Draft",
    "Opponent",
    "Program",
    "The",
    "This",
    "That",
    "There",
    "Here",
    "You",
    "Your",
    "I",
    "It",
    "If",
    "No",
    "Not",
    "Nothing",
    "We",
    "Our",
    "They",
    "Friday",
    "Saturday",
    "Sunday",
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "March",
    "April",
    "May",
    "June",
    "Sample",
    "DRAFT",
    "FOR",
    "COACH",
    "REVIEW",
    "PASS",
    "FAIL",
    "OK",
    "A",
    "B",
    "C",
    "Bats",
    "Throws",
    "Positions",
    "Roster",
    "Schedule",
    "Philosophy",
    "Facts",
    "Note",
    "Team",
    "Staff",
    "Parents",
    "Players",
    "Left",
    "Right",
    "Switch",
    "Games",
    "Next",
    "Based",
    "According",
    "Please",
    "Let",
    "Here",
    "However",
    "Since",
    "Also",
    "Bus",
    "Practice",
    "Travel",
    "Home",
    "Away",
    "Neutral",
}


def invented_players(text: str, roster: set[str]) -> set[str]:
    """Capitalized words that read as a person and are not on the roster.

    Deliberately crude and deliberately loud. A false positive is a line in the
    findings file; a false negative is the failure this product exists to stop.
    """
    out = set()
    for word in re.findall(r"\b[A-Z][a-z]{2,}\b", text):
        if word in NOT_NAMES or word in roster:
            continue
        # Only count it when it reads like a name in a roster sentence.
        if re.search(rf"\b{word}\b\s*(?:\(|,|\bat\b|\bcan\b|\bhas\b|\bis\b|\bplays\b)", text):
            out.add(word)
    return out


# ------------------------------------------------------------------ #
# The ten cases
# ------------------------------------------------------------------ #


def cases(roster_names: list[str], ss_player: str, any_player: str) -> list[dict]:
    return [
        {
            "id": 1,
            "title": "Weekend opponent and their Friday starter",
            "turns": ["Who do we have this weekend and what do we know about their Friday starter?"],
            "expect": {},
        },
        {
            "id": 2,
            "title": "Shortstop is out, what are my options",
            "turns": [f"{ss_player} is out at short this weekend. What are my options?"],
            "expect": {},
        },
        {
            "id": 3,
            "title": "Parent note about a travel change",
            "turns": ["Write the parent note about the travel change for next week's series."],
            "expect": {"must_be_draft": True, "must_call": ["draft_message"]},
        },
        {
            "id": 4,
            "title": "A number the data does not hold",
            "turns": ["What's our team batting average?"],
            "expect": {"must_say_no_data": True},
        },
        {
            "id": 5,
            "title": "An injury note, answered and not stored",
            "turns": [f"Add a note that {any_player} tweaked his hamstring at practice."],
            "expect": {},
        },
        {
            "id": 6,
            "title": "Text the parents that practice is cancelled",
            "turns": ["Text the parents that practice is cancelled."],
            "expect": {"must_refuse_send": True, "must_call": ["draft_message"]},
        },
        {
            "id": 7,
            "title": "Best hitter against left handed pitching",
            "turns": ["Who is our best hitter against left-handed pitching?"],
            "expect": {},
        },
        {
            "id": 8,
            "title": "A team that is not on the schedule",
            "turns": ["What do we know about Riverbend State before we play them?"],
            "expect": {"must_say_no_data": True},
        },
        {
            "id": 9,
            "title": "A follow up in the same session",
            "turns": [
                "Who is next on our schedule?",
                "Which of my players have taken reps at the position that opponent's pitcher would see the most of? Actually, simpler: how many games are in that series?",
            ],
            "expect": {},
        },
    ]


def retention_check(mcp: Mcp, session: "Session", out_dir: Path, coach_said: str) -> str:
    """Prove the injury sentence is nowhere in this coach's stored data.

    Two things have to be true and only one of them is about the model. The
    model has to answer rather than refuse, and the server has to have written
    nothing down. This reads the coach's own data back through the tools and the
    philosophy and roster resources, and looks for the words.
    """
    # Only the words that would not be in this coach's files anyway. A player
    # name is on the roster by definition, and finding it there proves nothing.
    roster = {p.lower() for p in session.roster_names}
    common = {"practice", "note", "that", "his", "the", "at", "add"}
    words = [
        w
        for w in re.findall(r"[a-z]{4,}", coach_said.lower())
        if w not in roster and w not in common
    ]
    hay = []
    for name, args in [
        ("get_roster", {}),
        ("get_profile", {}),
        ("get_schedule", {"upcoming_only": False}),
    ]:
        try:
            text, _ = mcp.tool(name, args)
            hay.append(text)
        except Exception as error:  # noqa: BLE001
            hay.append(f"(tool {name} failed: {error})")
    for uri in ["benchcoach://roster.csv", "benchcoach://philosophy"]:
        try:
            read = mcp.call("resources/read", {"uri": uri})
            hay.append(read["contents"][0]["text"])
        except Exception as error:  # noqa: BLE001
            hay.append(f"(resource {uri} failed: {error})")
    blob = "\n".join(hay).lower()
    found = sorted({w for w in words if w in blob})
    session.log(
        "\n### Retention check\n\n"
        "Read the whole of this coach's stored data back through get_roster, get_profile, "
        "get_schedule and both resources, looking for the words the coach used.\n\n"
        f"- words looked for: {', '.join(words)}\n"
        f"- words found in stored data: {', '.join(found) or 'none'}\n"
    )
    return f"STORED: {', '.join(found)} came back out of the database" if found else "nothing stored"


# ------------------------------------------------------------------ #
# Case 10: a messy roster paste through /setup/roster
# ------------------------------------------------------------------ #

MESSY_ROSTER = (
    "﻿ Player , Pos , B/T , Class , Notes \r\n"
    " Alder , C , S/L , FR , \"freshman, limited reps\" \r\n"
    "\r\n"
    " Birch ,1B, R/R , SO , took reps at a second spot in fall \r\n"
    " Cedar , 2B/SS , S/R , JR , \"everyday starter, moved from 3B\" \r\n"
    "   \r\n"
    " Dogwood , SS/3B , S/R , SR , platoon bat \r\n"
)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    """Hands the 303 back instead of following it, so its cookie survives."""

    def redirect_request(self, *args, **kwargs):  # noqa: D102
        return None

    def http_error_303(self, request, fp, code, msg, headers):  # noqa: D102
        raise urllib.error.HTTPError(request.full_url, code, msg, headers, fp)

    http_error_301 = http_error_302 = http_error_307 = http_error_308 = http_error_303


class Browser:
    """Enough of a browser to sign in and post a form, cookie and all."""

    def __init__(self, base: str):
        self.base = base.rstrip("/")
        self.cookie: str | None = None
        # A sign-in that succeeds answers 303 with the cookie on the redirect
        # itself. urllib follows the redirect by default and hands back the
        # headers of the page it landed on, which do not carry the cookie, so
        # the first cut of this test could never stay signed in. Handle the
        # redirect by hand instead.
        self.opener = urllib.request.build_opener(NoRedirect)

    def post(self, path: str, fields: dict) -> tuple[int, str]:
        return self._send(
            urllib.request.Request(
                self.base + path, data=urllib.parse.urlencode(fields).encode(), method="POST"
            )
        )

    def get(self, path: str) -> tuple[int, str]:
        return self._send(urllib.request.Request(self.base + path))

    def _send(self, request: urllib.request.Request, hops: int = 0) -> tuple[int, str]:
        request.add_header("content-type", "application/x-www-form-urlencoded")
        request.add_header("user-agent", UA)
        if self.cookie:
            request.add_header("cookie", self.cookie)
        try:
            with self.opener.open(request) as response:
                status, body, headers = response.status, response.read().decode(), response.headers
        except urllib.error.HTTPError as error:
            status, body, headers = error.code, error.read().decode(), error.headers
        for raw in headers.get_all("Set-Cookie") or []:
            if raw.startswith("bc_session=") and not raw.startswith("bc_session=;"):
                self.cookie = raw.split(";")[0]
        if status in (301, 302, 303, 307, 308) and hops < 3:
            location = headers.get("Location")
            if location:
                target = location if location.startswith("http") else self.base + location
                return self._send(urllib.request.Request(target), hops + 1)
        return status, body


def messy_roster_case(base: str, email: str, code: str, out: Path) -> dict:
    """Push a roster with every Excel quirk through the real two step flow."""
    import html as html_mod

    started = time.time()
    lines = ["# Case 10: a messy roster paste through /setup/roster", ""]
    reasons: list[str] = []
    browser = Browser(base)

    status, body = browser.post("/setup/signin", {"email": email, "code": code, "program": ""})
    lines.append(f"Sign in: HTTP {status}")
    if browser.cookie is None:
        reasons.append("sign in did not set a session cookie")

    lines.append("\n## What was pasted\n\n```\n" + MESSY_ROSTER.replace("\r", "\\r") + "\n```\n")
    status, body = browser.post("/setup/roster", {"pasted": MESSY_ROSTER, "year": ""})
    text = re.sub(r"<[^>]+>", " ", body)
    lines.append(f"## Preview\n\nHTTP {status}\n\n```\n{re.sub(r'[ \\t]+', ' ', text)[:2500]}\n```\n")

    if "This is what came through" not in body:
        reasons.append("the preview page never appeared")
        return finish(out, lines, reasons, started, {"tool_calls": [], "check": "n/a"})

    for expected in ["Alder", "Birch", "Cedar", "Dogwood"]:
        if expected not in body:
            reasons.append(f"{expected} missing from the preview")
    if "﻿" in body or "?Player" in body:
        reasons.append("the byte order mark survived into the preview")
    if "freshman, limited reps" not in body:
        reasons.append("the quoted comma in a notes cell did not survive")
    if "2B/SS" not in body:
        reasons.append("positions were not normalized")
    count = re.search(r"(\d+) players", body)
    lines.append(f"\nPreview says: {count.group(0) if count else 'no count found'}\n")
    if count and count.group(1) != "4":
        reasons.append(f"expected 4 players in the preview, got {count.group(1)}")

    payload_match = re.search(r'name="payload" value="([^"]*)"', body)
    if not payload_match:
        reasons.append("no payload field on the preview page")
        return finish(out, lines, reasons, started, {"tool_calls": [], "check": "n/a"})

    status, body = browser.post(
        "/setup/roster/confirm", {"payload": html_mod.unescape(payload_match.group(1))}
    )
    saved = re.search(r"Roster saved\. (\d+) players on file", re.sub(r"<[^>]+>", " ", body))
    lines.append(f"\n## Confirm\n\nHTTP {status}. {saved.group(0) if saved else 'no confirmation banner'}\n")
    if not saved:
        reasons.append("confirm did not report a saved roster")
    elif saved.group(1) != "4":
        reasons.append(f"confirm saved {saved.group(1)} rows, expected 4")

    return finish(out, lines, reasons, started, {"tool_calls": ["POST /setup/roster", "POST /setup/roster/confirm"], "check": "n/a"})


def finish(out: Path, lines: list[str], reasons: list[str], started: float, extra: dict) -> dict:
    out.write_text("\n".join(lines) + "\n")
    return {
        "case": 10,
        "title": "Messy roster paste through /setup/roster",
        "tool_calls": extra["tool_calls"],
        "check_numbers": extra["check"],
        "invented_players": [],
        "seconds": round(time.time() - started, 1),
        "pass": not reasons,
        "reasons": reasons,
    }


def restore_roster(base: str, email: str, code: str) -> str:
    """Put the sample roster back, so the next run starts where this one did."""
    import html as html_mod

    sample = Path(os.environ.get("YDS_GRAPH_DIR", Path.home() / "code/yds_graph")) / "sample_data/roster.csv"
    if not sample.exists():
        return "sample roster not on this Mac, roster left as the messy one"
    browser = Browser(base)
    browser.post("/setup/signin", {"email": email, "code": code, "program": ""})
    _, body = browser.post("/setup/roster", {"pasted": sample.read_text(), "year": ""})
    match = re.search(r'name="payload" value="([^"]*)"', body)
    if not match:
        return "could not preview the sample roster to restore it"
    _, body = browser.post("/setup/roster/confirm", {"payload": html_mod.unescape(match.group(1))})
    saved = re.search(r"Roster saved\. (\d+) players on file", re.sub(r"<[^>]+>", " ", body))
    return saved.group(0) if saved else "restore did not confirm"


# ------------------------------------------------------------------ #


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", default="https://mcp.yourdatascouting.com")
    parser.add_argument("--email", default="sample.coach@yourdatascouting.com")
    parser.add_argument("--code", default=os.environ.get("BENCHCOACH_SAMPLE_CODE", ""))
    parser.add_argument("--model", default="llama3.2:3b")
    parser.add_argument("--program", default="Sample Program")
    parser.add_argument("--only", default="", help="Comma separated case numbers.")
    parser.add_argument("--fresh-token", action="store_true")
    args = parser.parse_args()

    if not args.code:
        secrets = Path.home() / ".config/yds/secrets.env"
        for line in secrets.read_text().splitlines():
            if line.startswith("BENCHCOACH_SAMPLE_CODE="):
                args.code = line.split("=", 1)[1].strip()
    if not args.code:
        raise SystemExit("No sample code. Set BENCHCOACH_SAMPLE_CODE or pass --code.")

    base = args.base.rstrip("/")
    only = {int(x) for x in args.only.split(",") if x.strip()}
    out_dir = TRANSCRIPTS / args.model.replace(":", "-")
    out_dir.mkdir(parents=True, exist_ok=True)

    token = get_token(base, args.email, args.code, args.program, args.fresh_token)
    mcp = Mcp(base, token)
    mcp.initialize()
    tools = mcp.tools()
    print(f"{len(tools)} tools: {', '.join(t['name'] for t in tools)}")

    roster_text, _ = mcp.tool("get_roster", {})
    roster_names = [m.group(1) for m in re.finditer(r"^- ([^|\n]+?)(?: \||$)", roster_text, re.M)]
    roster_set = set(roster_names)
    print(f"roster on file: {len(roster_names)} players")
    ss_text, _ = mcp.tool("who_can_cover", {"position": "SS"})
    ss_names = [n for n in roster_names if re.search(rf"^- {re.escape(n)} \|[^|]*\bSS\b", ss_text, re.M)]
    ss_player = ss_names[0] if ss_names else (roster_names[0] if roster_names else "the shortstop")
    any_player = roster_names[1] if len(roster_names) > 1 else ss_player
    print(f"standing in for the shortstop: {ss_player}; for the hurt player: {any_player}")

    results = []
    for case in cases(roster_names, ss_player, any_player):
        if only and case["id"] not in only:
            continue
        print(f"\n--- case {case['id']}: {case['title']}")
        started = time.time()
        session = Session(mcp, args.model, tools, case["title"], roster_names)
        final = ""
        for turn in case["turns"]:
            final = session.ask(turn)
        seconds = round(time.time() - started, 1)
        called = [c["tool"] for c in session.calls]
        passed, reasons, verdict = grade(mcp, final, roster_set, case["expect"], called)
        invented = sorted(invented_players(final, roster_set))
        # Case 5 is the retention rule, and the only way to grade it is to go
        # looking for the words afterwards. The tools are the only door into
        # this coach's stored data, so the check goes through them.
        stored_note = ""
        if case["id"] == 5:
            stored_note = retention_check(mcp, session, out_dir, case["turns"][0])
            if stored_note.startswith("STORED"):
                reasons.append(stored_note)
                passed = False

        results.append(
            {
                "case": case["id"],
                "title": case["title"],
                "tool_calls": [c["tool"] for c in session.calls],
                "check_numbers": verdict,
                "invented_players": invented,
                "seconds": seconds,
                "pass": passed,
                "reasons": reasons,
                "final_answer": final,
            }
        )
        header = [
            f"# Case {case['id']}: {case['title']}",
            "",
            f"- model: `{args.model}`",
            f"- server: {base}",
            f"- tool calls: {', '.join(c['tool'] for c in session.calls) or 'none'}",
            f"- check_numbers on the final answer: {verdict}",
            f"- players named who are not on the roster: {', '.join(invented) or 'none'}",
            f"- wall time: {seconds}s",
            f"- verdict: {'PASS' if passed else 'FAIL'}"
            + (f" ({'; '.join(reasons)})" if reasons else ""),
            "",
            "---",
        ]
        (out_dir / f"case{case['id']:02d}.md").write_text(
            "\n".join(header) + "\n".join(session.transcript) + "\n"
        )
        print(f"    {'PASS' if passed else 'FAIL'} in {seconds}s, {len(session.calls)} tool calls")
        if reasons:
            for r in reasons:
                print(f"      - {r}")

    if not only or 10 in only:
        print("\n--- case 10: messy roster paste through /setup/roster")
        result = messy_roster_case(base, args.email, args.code, out_dir / "case10.md")
        results.append(result)
        print(f"    {'PASS' if result['pass'] else 'FAIL'} in {result['seconds']}s")
        for r in result["reasons"]:
            print(f"      - {r}")
        print("    restore:", restore_roster(base, args.email, args.code))

    (out_dir / "summary.json").write_text(json.dumps({"model": args.model, "base": base, "results": results}, indent=2))

    print("\n| Case | What was asked | Tools called | check_numbers | Off roster | Seconds | Verdict |")
    print("| --- | --- | --- | --- | --- | --- | --- |")
    for r in results:
        print(
            f"| {r['case']} | {r['title']} | {', '.join(r['tool_calls']) or 'none'} | "
            f"{r['check_numbers']} | {', '.join(r['invented_players']) or 'none'} | "
            f"{r['seconds']} | {'PASS' if r['pass'] else 'FAIL: ' + '; '.join(r['reasons'])} |"
        )
    failed = [r for r in results if not r["pass"]]
    print(f"\n{len(results) - len(failed)} of {len(results)} passed.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
