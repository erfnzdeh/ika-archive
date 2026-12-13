"""Reading the flight board of ikac.ir.

The board page loads its flights from an endpoint that answers with JSON, but the flights inside
that JSON are not JSON. The ``data`` field is an HTML ``<script>`` that assigns a JavaScript object
literal (unquoted keys, single-quoted strings, trailing commas) to ``window.flightsJSON``::

    {"data": "<script> window.flightsJSON = { arrivals: [ { id: '27561', ... }, ], departures: [ ] } </script>",
     "itemsCount": 1}

``itemsCount`` is always 1, whatever the board holds. The endpoint only serves the current day:
flights leave the board once they are done, and the ``date`` parameter returns empty lists for
every other day. A board with no flights still has both lists, so a response without them is
reported as a ``LayoutError``. Either the site changed, or it is in one of its spells of answering
without the flights, so such a response is logged and asked for again first.
"""

from __future__ import annotations

import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

PAGE_URL = "https://www.ikac.ir/fa-IR/airport.ikac/5257/page/%D9%84%DB%8C%D8%B3%D8%AA-%D9%BE%D8%B1%D9%88%D8%A7%D8%B2-%D9%87%D8%A7"
BOARD_URL = "https://www.ikac.ir/fa-IR/airport.ikac/5257/16027/Modules/ModuleViewer/Render"

# The endpoint only has English and Persian.
LANGUAGES = ("en", "fa")
DIRECTIONS = ("arrivals", "departures")

# A neutral default. Set IKA_ARCHIVE_USER_AGENT to identify a deployment (for example with a contact URL).
DEFAULT_USER_AGENT = "Mozilla/5.0 (compatible; flight-board-archiver/1.0)"

# {"arrivals": [{"id": "27561", "airline": "IRAN AIRTOUR", ...}, ...], "departures": [...]}
Board = dict[str, list[dict[str, str]]]


class BoardError(Exception):
    """The board could not be read."""


class FetchError(BoardError):
    """The board could not be downloaded (network trouble or an HTTP error)."""


class LayoutError(BoardError):
    """The response no longer has the layout this module expects."""


def fetch_board(lang: str, *, timeout: float = 30.0, retries: int = 3, backoff: float = 5.0) -> Board:
    """Download and parse the board in one language (``en`` or ``fa``)."""
    if lang not in LANGUAGES:
        raise ValueError(f"unknown language {lang!r}")
    query = urllib.parse.urlencode({"lang": lang, "terminal": "", "date": ""})
    request = urllib.request.Request(
        f"{BOARD_URL}?{query}",
        headers={
            "User-Agent": os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT,
            "Accept": "application/json",
            "Referer": PAGE_URL,
        },
    )
    error: Exception | None = None
    for attempt in range(retries):
        if attempt:
            time.sleep(backoff * 2 ** (attempt - 1))
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read().decode("utf-8")
            try:
                return parse_response(body)
            except LayoutError as layout_error:
                error = layout_error
                print(
                    f"attempt {attempt + 1} of {retries}, {lang} board: {layout_error}; "
                    f"HTTP {response.status}, {len(body)} characters: {_excerpt(body)}",
                    file=sys.stderr,
                    flush=True,
                )
        except urllib.error.HTTPError as http_error:
            error = http_error
            # A 4xx other than 429 will not get better by asking again.
            if 400 <= http_error.code < 500 and http_error.code != 429:
                break
        except (urllib.error.URLError, TimeoutError, ConnectionError) as network_error:
            error = network_error
    if isinstance(error, LayoutError):
        raise error
    raise FetchError(f"could not fetch the {lang} board: {error}")


_IP_ADDRESS = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b|(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])", re.I)


def _excerpt(body: str, limit: int = 500) -> str:
    """The start of a response on one line, for the log.

    The logs of the workflows are public and an error page may name the address that asked, which is
    the proxy's, so IP addresses are left out.
    """
    return ascii(_IP_ADDRESS.sub("[IP]", " ".join(body.split()))[:limit])


def parse_response(body: str) -> Board:
    """Parse the endpoint's JSON response."""
    try:
        envelope = json.loads(body)
    except json.JSONDecodeError as error:
        raise LayoutError(f"the response is not JSON: {error}") from None
    script = envelope.get("data") if isinstance(envelope, dict) else None
    if not isinstance(script, str):
        raise LayoutError("the response has no 'data' string")
    return parse_script(script)


_ASSIGNMENT = re.compile(r"flightsJSON\s*=\s*")


def parse_script(script: str) -> Board:
    """Parse the ``<script>`` that assigns ``window.flightsJSON``."""
    match = _ASSIGNMENT.search(script)
    if not match:
        raise LayoutError("the response has no flightsJSON")
    try:
        value = json.loads(js_to_json(_object_literal(script, match.end())))
    except (json.JSONDecodeError, ValueError) as error:
        raise LayoutError(f"flightsJSON could not be read: {error}") from None
    if not isinstance(value, dict):
        raise LayoutError("flightsJSON is not an object")

    board: Board = {}
    for direction in DIRECTIONS:
        rows = value.get(direction)
        if not isinstance(rows, list) or not all(isinstance(row, dict) for row in rows):
            raise LayoutError(f"flightsJSON has no {direction} list")
        board[direction] = [{str(key): _text(item) for key, item in row.items()} for row in rows]
        for row in board[direction]:
            if not row.get("id"):
                raise LayoutError(f"a flight in {direction} has no id")
    return board


def _text(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, bool):
        return "true" if value else "false"
    return str(value).strip()


def _object_literal(text: str, start: int) -> str:
    """The ``{...}`` that starts at or after ``start``, matched with quotes taken into account."""
    begin = text.find("{", start)
    if begin < 0:
        raise ValueError("no object after flightsJSON =")
    depth = 0
    index = begin
    while index < len(text):
        char = text[index]
        if char in "'\"`":
            index = _skip_string(text, index)
            continue
        if char in "{[":
            depth += 1
        elif char in "}]":
            depth -= 1
            if depth == 0:
                return text[begin : index + 1]
        index += 1
    raise ValueError("flightsJSON is not closed")


def _skip_string(text: str, start: int) -> int:
    """The index just past the string literal that opens at ``start``."""
    quote = text[start]
    index = start + 1
    while index < len(text):
        if text[index] == "\\":
            index += 2
            continue
        if text[index] == quote:
            return index + 1
        index += 1
    raise ValueError("a string is not closed")


_ESCAPES = {"n": "\n", "t": "\t", "r": "\r", "b": "\b", "f": "\f", "v": "\v", "0": "\0"}


def _read_string(text: str, start: int) -> tuple[str, int]:
    """Decode the string literal that opens at ``start``. Returns its value and the index past it."""
    quote = text[start]
    chars: list[str] = []
    index = start + 1
    while index < len(text):
        char = text[index]
        if char == quote:
            return "".join(chars), index + 1
        if char != "\\":
            chars.append(char)
            index += 1
            continue
        escaped = text[index + 1 : index + 2]
        if escaped == "u" and re.fullmatch(r"[0-9a-fA-F]{4}", text[index + 2 : index + 6]):
            chars.append(chr(int(text[index + 2 : index + 6], 16)))
            index += 6
        elif escaped == "x" and re.fullmatch(r"[0-9a-fA-F]{2}", text[index + 2 : index + 4]):
            chars.append(chr(int(text[index + 2 : index + 4], 16)))
            index += 4
        elif escaped in ("\n", "\r"):
            # A backslash at the end of a line continues the string.
            index += 2
        else:
            chars.append(_ESCAPES.get(escaped, escaped))
            index += 2
    raise ValueError("a string is not closed")


def js_to_json(literal: str) -> str:
    """Rewrite a JavaScript object literal of plain data as JSON.

    Handles what the board uses: unquoted keys, single- or double-quoted strings, trailing commas,
    numbers, ``true``, ``false`` and ``null``. Any other bare word becomes a string.
    """
    out: list[str] = []
    index = 0
    while index < len(literal):
        char = literal[index]
        if char in "'\"`":
            value, index = _read_string(literal, index)
            out.append(json.dumps(value, ensure_ascii=False))
        elif char.isalpha() or char in "_$":
            end = index
            while end < len(literal) and (literal[end].isalnum() or literal[end] in "_$"):
                end += 1
            word = literal[index:end]
            out.append(word if word in ("true", "false", "null") else json.dumps(word, ensure_ascii=False))
            index = end
        elif char == ",":
            following = index + 1
            while following < len(literal) and literal[following].isspace():
                following += 1
            if following >= len(literal) or literal[following] not in "}]":
                out.append(char)
            index += 1
        else:
            out.append(char)
            index += 1
    return "".join(out)
