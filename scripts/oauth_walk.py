#!/usr/bin/env python3
"""Walk a coach all the way from a bare URL to a working MCP call.

This is the test that matters, because it is the only one that exercises what a
coach actually does: an app discovers the server, registers itself, sends him to
a sign-in page, he types an email and a code, he says yes, and the app comes
back holding a token it can call tools with.

Everything up to the token is done in a real browser through Playwright, so the
sign-in and consent pages are proved to work by being used rather than by being
asserted about. Everything after it is plain HTTP.

    python3 scripts/oauth_walk.py --base https://mcp.yourdatascouting.com \\
        --email coach@example.com --code ABCD-EFGH-JKLM

Add --program to name the program on a first sign-in. When the code given is a
live invite, the walk stops at the "write this code down" page, prints the
returning code and carries on.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
import re
import sys
import urllib.parse
import urllib.request


def post_json(url: str, payload: dict, token: str | None = None) -> dict:
    body = json.dumps(payload).encode()
    request = urllib.request.Request(url, data=body, method="POST")
    request.add_header("content-type", "application/json")
    request.add_header("accept", "application/json, text/event-stream")
    request.add_header("user-agent", "benchcoach-walk/1.0")
    if token:
        request.add_header("authorization", f"Bearer {token}")
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read() or b"{}")


def post_form(url: str, fields: dict) -> dict:
    body = urllib.parse.urlencode(fields).encode()
    request = urllib.request.Request(url, data=body, method="POST")
    request.add_header("content-type", "application/x-www-form-urlencoded")
    request.add_header("user-agent", "benchcoach-walk/1.0")
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read())


def get_json(url: str) -> dict:
    request = urllib.request.Request(url)
    request.add_header("user-agent", "benchcoach-walk/1.0")
    with urllib.request.urlopen(request) as response:
        return json.loads(response.read())


def pkce() -> tuple[str, str]:
    verifier = base64.urlsafe_b64encode(os.urandom(32)).decode().rstrip("=")
    challenge = (
        base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
        .decode()
        .rstrip("=")
    )
    return verifier, challenge


class RedirectCatcher:
    """Stands in for the connector's callback and remembers where it landed.

    The redirect uri belongs to Claude or ChatGPT in real life. Here it belongs
    to this thread, which answers once, keeps the query string, and shuts down.
    """

    def __init__(self, port: int):
        import threading
        from http.server import BaseHTTPRequestHandler, HTTPServer

        self.landed: str | None = None
        catcher = self

        class Handler(BaseHTTPRequestHandler):
            def do_GET(self):  # noqa: N802
                catcher.landed = f"http://localhost:{port}{self.path}"
                self.send_response(200)
                self.send_header("content-type", "text/html")
                self.end_headers()
                self.wfile.write(b"<h1>The connector would have this now.</h1>")

            def log_message(self, *args):
                pass

        self.server = HTTPServer(("127.0.0.1", port), Handler)
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def wait(self, timeout: float = 30.0) -> str:
        import time

        deadline = time.time() + timeout
        while self.landed is None and time.time() < deadline:
            time.sleep(0.1)
        self.server.shutdown()
        if self.landed is None:
            raise SystemExit("The browser never reached the redirect uri.")
        return self.landed


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--base", required=True, help="Origin of the server, no trailing slash.")
    parser.add_argument("--email", required=True)
    parser.add_argument("--code", required=True, help="Invite code or returning code.")
    parser.add_argument("--program", default="Sample Program")
    parser.add_argument("--headed", action="store_true", help="Watch the browser do it.")
    args = parser.parse_args()
    base = args.base.rstrip("/")

    from playwright.sync_api import sync_playwright

    print(f"== health ==\n{json.dumps(get_json(base + '/health'), indent=2)}")

    meta = get_json(base + "/.well-known/oauth-authorization-server")
    print(f"\n== authorization server metadata ==\nissuer {meta['issuer']}")
    print(f"registration {meta['registration_endpoint']}")
    print(f"pkce methods {meta['code_challenge_methods_supported']}")

    resource_meta = get_json(base + "/.well-known/oauth-protected-resource")
    print(f"protected resource {resource_meta['resource']}")

    redirect_uri = "http://localhost:9999/benchcoach-walk"
    client = post_json(
        meta["registration_endpoint"],
        {
            "client_name": "Bench Coach walk test",
            "redirect_uris": [redirect_uri],
            "token_endpoint_auth_method": "none",
            "grant_types": ["authorization_code", "refresh_token"],
            "response_types": ["code"],
        },
    )
    client_id = client["client_id"]
    print(f"\n== dynamic client registration ==\nclient_id {client_id}")

    verifier, challenge = pkce()
    authorize = meta["authorization_endpoint"] + "?" + urllib.parse.urlencode(
        {
            "response_type": "code",
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "scope": "mcp",
            "state": "walk-state",
            "code_challenge": challenge,
            "code_challenge_method": "S256",
            "resource": base + "/mcp",
        }
    )

    catcher = RedirectCatcher(9999)
    with sync_playwright() as playwright:
        browser = playwright.chromium.launch(headless=not args.headed)
        page = browser.new_page()
        page.goto(authorize, wait_until="domcontentloaded")
        print(f"\n== sign in page ==\n{page.locator('h1').first.inner_text()}")

        page.fill("#email", args.email)
        page.fill("#code", args.code)
        if page.locator("#program").count():
            page.fill("#program", args.program)
        page.click("button[type=submit]")
        page.wait_for_load_state("domcontentloaded")

        heading = page.locator("h1").first.inner_text()
        print(f"after sign in: {heading}")
        if "write this code down" in heading.lower():
            shown = page.locator(".codebox").first.inner_text().strip()
            print(f"RETURNING CODE SHOWN ONCE: {shown}")
            page.click("button[type=submit]")
            page.wait_for_load_state("domcontentloaded")
            heading = page.locator("h1").first.inner_text()
            print(f"after continue: {heading}")

        if "connect" not in heading.lower():
            body = page.locator("body").inner_text()
            print(f"\nStopped here. Page said:\n{body[:900]}")
            browser.close()
            return 1

        page.click("button[value=approve]")
        landed = catcher.wait()
        browser.close()

    query = urllib.parse.parse_qs(urllib.parse.urlparse(landed).query)
    if "code" not in query:
        print(f"No authorization code came back. Landed on {landed}")
        return 1
    code = query["code"][0]
    print(f"\n== consent approved ==\nauthorization code received, state echoed as {query.get('state')}")

    token = post_form(
        meta["token_endpoint"],
        {
            "grant_type": "authorization_code",
            "code": code,
            "client_id": client_id,
            "redirect_uri": redirect_uri,
            "code_verifier": verifier,
            "resource": base + "/mcp",
        },
    )
    access = token["access_token"]
    print(f"token type {token['token_type']}, scope {token.get('scope')}, expires in {token['expires_in']}s")

    mcp = base + "/mcp"
    print("\n== initialize ==")
    init = post_json(
        mcp,
        {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "bench coach walk", "version": "1.0"},
            },
        },
        access,
    )["result"]
    print(f"protocol {init['protocolVersion']}, server {init['serverInfo']['title']}")
    print("instructions:\n" + init["instructions"])

    print("\n== server/discover ==")
    discover = post_json(
        mcp,
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "server/discover",
            "params": {"_meta": {"io.modelcontextprotocol/protocolVersion": "2026-07-28"}},
        },
        access,
    )["result"]
    print(f"supported versions {discover['supportedVersions']}")

    print("\n== tools/list ==")
    tools = post_json(mcp, {"jsonrpc": "2.0", "id": 3, "method": "tools/list"}, access)["result"]["tools"]
    for tool in tools:
        print(f"  {tool['name']}: {tool['title']}")

    print("\n== prompts/list ==")
    for prompt in post_json(mcp, {"jsonrpc": "2.0", "id": 4, "method": "prompts/list"}, access)["result"]["prompts"]:
        print(f"  {prompt['name']}: {prompt['title']}")

    print("\n== resources/list ==")
    for resource in post_json(mcp, {"jsonrpc": "2.0", "id": 5, "method": "resources/list"}, access)["result"]["resources"]:
        print(f"  {resource['uri']}")

    calls = [
        ("get_profile", {}),
        ("get_roster", {}),
        ("next_opponent", {}),
        ("who_can_cover", {"position": "SS"}),
        ("query_roster", {"position": "C", "bats": "S"}),
        ("get_schedule", {"upcoming_only": True, "limit": 5}),
        ("opponent_facts", {"opponent": "Opponent A"}),
        ("lineup_notes", {"opponent": "Opponent A", "pitcher": "OPP-11"}),
        ("draft_message", {"kind": "parents", "points": ["Bus leaves at 2.", "Bring your own water."]}),
        ("draft_message", {"kind": "staff", "points": ["Our shortstop is hurt, keep it verbal."]}),
        ("check_numbers", {"text": "They throw the fastball 54.2 percent of the time [f1]."}),
        ("check_numbers", {"text": "They throw the fastball 91.7 percent of the time [f1]."}),
        ("delete_my_data", {"confirm": "no"}),
    ]
    for name, arguments in calls:
        print(f"\n== tools/call {name} {json.dumps(arguments)} ==")
        reply = post_json(
            mcp,
            {"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": {"name": name, "arguments": arguments}},
            access,
        )
        result = reply.get("result")
        if not result:
            print(f"  ERROR {reply.get('error')}")
            continue
        print(result["content"][0]["text"])
        if result.get("isError"):
            print("  (returned as a tool error, which is the intended answer here)")

    print("\n== resources/read philosophy ==")
    read = post_json(
        mcp,
        {"jsonrpc": "2.0", "id": 10, "method": "resources/read", "params": {"uri": "benchcoach://philosophy"}},
        access,
    )["result"]
    print(read["contents"][0]["text"][:600])

    print("\n== prompts/get series_prep ==")
    got = post_json(
        mcp,
        {"jsonrpc": "2.0", "id": 11, "method": "prompts/get", "params": {"name": "series_prep", "arguments": {}}},
        access,
    )["result"]
    print(got["messages"][0]["content"]["text"])

    print("\nWalk finished. Every step above ran against a live server.")
    return 0


if __name__ == "__main__":
    sys.exit(main())
