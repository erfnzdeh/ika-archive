"""Reading the flight board of ikac.ir.

The board page loads its flights from an endpoint that answers with JSON, but the flights inside
that JSON are not JSON. The ``data`` field is an HTML ``<script>`` that assigns a JavaScript object
literal (unquoted keys, single-quoted strings, trailing commas) to ``window.flightsJSON``::

    {"data": "<script> window.flightsJSON = { arrivals: [ { id: '27561', ... }, ], departures: [ ] } </script>",
     "itemsCount": 1}

``itemsCount`` is always 1, whatever the board holds. The endpoint only serves the current day:
flights leave the board once they are done, and the ``date`` parameter returns empty lists for
every other day. A board with no flights still has both lists, so a response without them is
reported as a ``LayoutError``.

The site has spells of answering "no records found" while the board is full of flights, which is a
``NoRecordsError``. They often outlast the retries, so the English board is then also looked for in the
board page, which has the same ``window.flightsJSON`` in its HTML (in English, also on the Persian page).
The ``date`` parameter is not used for this: it may leave out delayed flights of the day before,
which would then look as if they had left the board.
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


class NoRecordsError(BoardError):
    """The site answered "no records found" instead of the flights, which is trouble on its side."""

    def __init__(self) -> None:
        super().__init__("ikac.ir answered 'no records found' instead of the flights")


def fetch_board(lang: str, *, timeout: float = 30.0, retries: int = 3, backoff: float = 5.0) -> Board:
    """Download and parse the board in one language (``en`` or ``fa``).

    Every attempt that fails is logged. After a "no records found", the English board is looked for in
    the page at the next attempt.
    """
    if lang not in LANGUAGES:
        raise ValueError(f"unknown language {lang!r}")
    query = urllib.parse.urlencode({"lang": lang, "terminal": "", "date": ""})
    error: Exception | None = None
    from_page = False
    for attempt in range(retries):
        if attempt:
            time.sleep(backoff * 2 ** (attempt - 1))
        from_page = lang == "en" and not from_page and isinstance(error, NoRecordsError)
        answer = ""
        try:
            with _open(_request(PAGE_URL if from_page else f"{BOARD_URL}?{query}", html=from_page), timeout) as response:
                body = response.read().decode("utf-8")
                answer = f"; HTTP {response.status}, {len(body)} characters: {_excerpt(body)}"
            board = parse_page(body) if from_page else parse_response(body)
            if from_page:
                print(f"read the {lang} board from the page instead", file=sys.stderr, flush=True)
            return board
        except (BoardError, urllib.error.URLError, TimeoutError, ConnectionError) as failure:
            error = failure
        place = "page" if from_page else "board"
        print(
            f"attempt {attempt + 1} of {retries}, {lang} {place}: {_without_addresses(str(error))}{answer}",
            file=sys.stderr,
            flush=True,
        )
        # A 4xx other than 429 will not get better by asking again.
        if isinstance(error, urllib.error.HTTPError) and 400 <= error.code < 500 and error.code != 429:
            break
    if isinstance(error, BoardError):
        raise error
    raise FetchError(f"could not fetch the {lang} board: {_without_addresses(str(error))}")


def _request(url: str, *, html: bool) -> urllib.request.Request:
    return urllib.request.Request(
        url,
        headers={
            "User-Agent": os.environ.get("IKA_ARCHIVE_USER_AGENT") or DEFAULT_USER_AGENT,
            "Accept": "text/html" if html else "application/json",
            "Referer": PAGE_URL,
        },
    )


class _SameSiteRedirects(urllib.request.HTTPRedirectHandler):
    """Refuses redirects to another host or port, and says where they lead.

    The proxy only opens tunnels to www.ikac.ir on the usual port, so following one fails with an
    error about the proxy that hides what the site did.
    """

    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[no-untyped-def]
        old, new = urllib.parse.urlsplit(req.full_url), urllib.parse.urlsplit(newurl)
        if (old.scheme, old.netloc) != (new.scheme, new.netloc):
            raise urllib.error.URLError(f"HTTP {code} redirect to {new.scheme}://{new.netloc}{new.path}")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _open(request: urllib.request.Request, timeout: float):  # type: ignore[no-untyped-def]
    return urllib.request.build_opener(_SameSiteRedirects).open(request, timeout=timeout)


_IP_ADDRESS = re.compile(r"\b\d{1,3}(?:\.\d{1,3}){3}\b|(?<![\w:])(?:[0-9a-f]{0,4}:){3,7}[0-9a-f]{0,4}(?![\w:])", re.I)


def _without_addresses(text: str) -> str:
    """A text on one line without IP addresses, for the log.

    The logs of the workflows are public and an error page may name the address that asked, which is
    the proxy's.
    """
    return _IP_ADDRESS.sub("[IP]", " ".join(text.split()))


def _excerpt(body: str, limit: int = 500) -> str:
    """The start of a response, for the log."""
    return ascii(_without_addresses(body)[:limit])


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


def parse_page(html: str) -> Board:
    """Parse the board in the HTML of the board page, which is only read after a "no records found".

    Empty lists are then taken for the same trouble: stored as a reading, they would make every
    flight look gone.
    """
    board = parse_script(html)
    if not any(board.values()):
        raise NoRecordsError
    return board


_ASSIGNMENT = re.compile(r"flightsJSON\s*=\s*")
_NO_RECORDS = "رکوردی یافت نشد"


def parse_script(script: str) -> Board:
    """Parse the ``<script>`` that assigns ``window.flightsJSON``."""
    match = _ASSIGNMENT.search(script)
    if not match:
        if _NO_RECORDS in script:
            raise NoRecordsError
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
