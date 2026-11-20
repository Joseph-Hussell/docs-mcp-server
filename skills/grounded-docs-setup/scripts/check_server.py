#!/usr/bin/env python3
"""Checks a running Grounded Docs server, step by step, with the Python standard library only.

    python check_server.py                                   # health, MCP handshake, tools
    python check_server.py --index                           # also index one small page and search it
    python check_server.py --url http://localhost:6280 --library my-lib --query "how do I ..."

Steps, each printed as OK / FAIL with what was seen:
  1. GET /api/ping answers 200.
  2. An MCP client can connect to /mcp; prints the server's name, version and instruction length.
  3. The tools include search_docs; prints the list.
  4. (--index) scrape_docs indexes one page into the library `setup-check`; waits for the job.
  5. (--index or --query) search_docs answers; prints the header lines and the first result.

Exit code 0 when every step that ran passed.
"""
import argparse
import json
import re
import sys
import time
import urllib.error
import urllib.request

CHECK_LIBRARY = "setup-check"
CHECK_PAGE = "https://docs.python.org/3/library/json.html"
CHECK_QUERY = "how do I turn a Python object into a JSON string"


class Mcp:
    """A minimal client for the MCP Streamable HTTP endpoint."""

    def __init__(self, base_url, timeout):
        self.url = base_url.rstrip("/") + "/mcp"
        self.timeout = timeout
        self.session = None
        self.next_id = 1
        self.init = self.rpc("initialize", {
            "protocolVersion": "2025-06-18",
            "capabilities": {},
            "clientInfo": {"name": "grounded-docs-setup-check", "version": "1"},
        })
        self.rpc("notifications/initialized", None, notify=True)

    def rpc(self, method, params, notify=False):
        body = {"jsonrpc": "2.0", "method": method}
        if not notify:
            body["id"] = self.next_id
            self.next_id += 1
        if params is not None:
            body["params"] = params
        headers = {
            "Content-Type": "application/json",
            "Accept": "application/json, text/event-stream",
            "MCP-Protocol-Version": "2025-06-18",
        }
        if self.session:
            headers["Mcp-Session-Id"] = self.session
        request = urllib.request.Request(self.url, data=json.dumps(body).encode(), headers=headers)
        with urllib.request.urlopen(request, timeout=self.timeout) as response:
            self.session = response.headers.get("Mcp-Session-Id") or self.session
            raw = response.read().decode("utf-8", errors="replace")
            content_type = response.headers.get("Content-Type", "")
        if notify or not raw.strip():
            return {}
        if content_type.startswith("text/event-stream"):
            raw = "".join(line[5:].strip() for line in raw.splitlines() if line.startswith("data:"))
        reply = json.loads(raw)
        if "error" in reply:
            raise RuntimeError(json.dumps(reply["error"]))
        return reply.get("result", {})

    def call(self, tool, arguments):
        result = self.rpc("tools/call", {"name": tool, "arguments": arguments})
        text = "\n".join(c.get("text", "") for c in result.get("content", []) if c.get("type") == "text")
        if result.get("isError"):
            raise RuntimeError(text[:500])
        return text


def step(number, title, ok, detail=""):
    print(f"{'OK  ' if ok else 'FAIL'} {number}. {title}{': ' + detail if detail else ''}")
    return ok


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--url", default="http://localhost:6280", help="the server's base URL")
    parser.add_argument("--index", action="store_true", help=f"index {CHECK_PAGE} as library '{CHECK_LIBRARY}' and search it")
    parser.add_argument("--library", help="search this library instead of the check library")
    parser.add_argument("--query", help="the question to search for")
    parser.add_argument("--timeout", type=int, default=300, help="seconds to wait for a request or the index job")
    args = parser.parse_args()
    base = args.url.rstrip("/")
    passed = True

    try:
        with urllib.request.urlopen(base + "/api/ping", timeout=10) as response:
            passed &= step(1, "health check /api/ping", response.status == 200, f"HTTP {response.status}")
    except (urllib.error.URLError, OSError) as error:
        step(1, "health check /api/ping", False, f"{error} (is the container running? docker compose ps)")
        return 1

    try:
        mcp = Mcp(base, args.timeout)
        info = mcp.init.get("serverInfo", {})
        words = len(mcp.init.get("instructions", "").split())
        passed &= step(2, "MCP handshake at /mcp", True, f"{info.get('name')} {info.get('version')}, instructions {words} words")
    except Exception as error:  # noqa: BLE001 - report anything the handshake raises
        step(2, "MCP handshake at /mcp", False, str(error)[:300])
        return 1

    tools = sorted(tool["name"] for tool in mcp.rpc("tools/list", {}).get("tools", []))
    passed &= step(3, "tools", "search_docs" in tools, ", ".join(tools))
    if "scrape_docs" not in tools and args.index:
        step(4, "index a page", False, "scrape_docs is not offered: the server runs read-only")
        return 1

    library = args.library or (CHECK_LIBRARY if args.index else None)
    if args.index:
        started = time.time()
        try:
            text = mcp.call("scrape_docs", {"library": CHECK_LIBRARY, "url": CHECK_PAGE, "maxPages": 1, "maxDepth": 0})
            job = re.search(r"[0-9a-f]{8}-[0-9a-f-]{27}", text)
            status = "?"
            while job and time.time() - started < args.timeout:
                info = mcp.call("get_job_info", {"jobId": job.group(0)})
                status = (re.search(r"Status:\s*(\S+)", info) or [None, "?"])[1].lower()
                if status in ("completed", "failed", "cancelled"):
                    break
                time.sleep(2)
            passed &= step(4, "index one page", status == "completed", f"job {status} after {time.time() - started:.0f} s")
            if status != "completed":
                print("     The server log says why: docker compose logs --tail 50 grounded-docs")
        except Exception as error:  # noqa: BLE001
            passed &= step(4, "index one page", False, str(error)[:300])

    if library:
        query = args.query or CHECK_QUERY
        try:
            text = mcp.call("search_docs", {"library": library, "query": query, "limit": 3})
            header = [line for line in text.splitlines()[:8] if re.match(r"^[A-Z_]+: ", line)]
            first = re.search(r"^Result 1: (\S+)", text, re.M)
            answered = text.lstrip().startswith(("MODE: answer", "STATUS:")) or "STATUS:" in text[:400]
            found = bool(first) or answered
            detail = (" | ".join(header) or "no header (no models configured)") + (f" | result 1: {first.group(1)}" if first else "")
            passed &= step(5, f"search_docs in '{library}'", found, detail)
        except Exception as error:  # noqa: BLE001
            passed &= step(5, f"search_docs in '{library}'", False, str(error)[:300])

    print("All checks passed." if passed else "Some checks failed.")
    return 0 if passed else 1


if __name__ == "__main__":
    sys.exit(main())
