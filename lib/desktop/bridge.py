"""JSON bridge between Danavam and Freefall's capture/input backends.

Two shapes, same operations:

* **One shot** (``python bridge.py``): one JSON request on stdin, exactly one
  JSON response on stdout. This is what ``desktop.observe`` and ``desktop.act``
  use.
* **Serve** (``python bridge.py --serve``): newline-delimited JSON requests on
  stdin, one newline-delimited JSON response each, in order, until stdin
  closes. The capture backend, the display and the input executor are created
  once and kept, so a session can take frames many times a second instead of
  paying Python start-up per frame. This is what ``lib/desktop/session.js``
  uses to be a real Freefall v1 client.

Operations:
  observe  capture the screen once and return a JPEG (base64) plus geometry
  frame    like observe, with a session frame sequence number (serve mode)
  act      run Freefall command lines through Freefall's own SafetyGate
  exec     run wire commands a Freefall brain already gated (serve mode)
  state    pointer position and the keys or buttons currently held
  release  release every held key and mouse button
  config   report the configured provider and decider names only (no capture imports)
  info     report version, platform, displays and configured provider names

``act`` keeps its own SafetyGate because nothing else is watching: a direct
``desktop.act`` call has no brain in the loop. ``exec`` does not re-gate,
because in a v1 session the brain ran the gate and asked the user through
``confirm.request``, which Danavam answers from its own approval system. The
mode gate still applies in both: a dry-run or guide session posts nothing.

Everything else (provider keys, planning, the task loop) lives in the upstream
Freefall package.
"""

from __future__ import annotations

import asyncio
import base64
import contextlib
import io
import json
import sys
import traceback
from dataclasses import asdict


def _error(message: str) -> dict:
    return {"ok": False, "error": str(message)}


async def _deny_confirm(cmd, verdict) -> bool:
    """Danavam handles approvals at its own layer; never auto-confirm here.

    Freefall's risky targets (send, delete, pay, credentials, close/quit) are
    therefore refused for a direct ``desktop.act`` call. Danavam tells the
    model why, so it can ask the user instead of pretending the action ran.
    """
    return False


def _capture(cfg):
    from freefall.capture.backends import make_backend
    from freefall.capture.displays import pick_display

    backend = make_backend("auto", cfg.exclude_bundle_ids)
    display = pick_display(cfg.display)
    return backend, display


def _grab_frame(backend, display, cfg, clock, seq: int = 1):
    from PIL import Image
    from freefall.types import Frame

    img = backend.grab(display, cfg.max_edge)
    if img.mode != "RGB":
        img = img.convert("RGB")
    buf = io.BytesIO()
    img.save(buf, "JPEG", quality=int(cfg.jpeg_quality))
    return Frame(
        jpeg=buf.getvalue(),
        width=img.width,
        height=img.height,
        t=clock.now(),
        seq=seq,
        display=display,
    )


async def op_observe(req: dict) -> dict:
    from freefall.clock import SessionClock
    from freefall.config import load_config

    cfg = load_config()
    clock = SessionClock()
    backend, display = _capture(cfg)
    frame = _grab_frame(backend, display, cfg, clock, seq=1)
    return {
        "ok": True,
        "jpeg": base64.b64encode(frame.jpeg).decode("ascii"),
        "width": frame.width,
        "height": frame.height,
        "mime": "image/jpeg",
        "backend": getattr(backend, "name", type(backend).__name__),
        "display": {
            "id": display.display_id,
            "x": display.x,
            "y": display.y,
            "width": display.width_pt,
            "height": display.height_pt,
            "scale": display.scale,
            "main": bool(display.is_main),
        },
    }


async def op_config(req: dict) -> dict:
    """The configured provider and decider only.

    ``op_info`` also imports the capture backend and enumerates displays,
    which can take many seconds on Windows; an approval card only needs these
    two values (still through Freefall's own load_config, so the TOML/env
    precedence and untrusted working-directory rules are unchanged).
    """
    from freefall.config import load_config

    cfg = load_config()
    return {
        "ok": True,
        "provider": cfg.provider,
        "decider": cfg.decider,
    }


async def op_info(req: dict) -> dict:
    from freefall import __version__
    from freefall.capture.displays import list_displays, cursor_position
    from freefall.config import load_config

    cfg = load_config()
    displays = list_displays()
    cursor = cursor_position()
    return {
        "ok": True,
        "version": __version__,
        "platform": sys.platform,
        "python": sys.version.split()[0],
        "provider": cfg.provider,
        "decider": cfg.decider,
        "displays": [asdict(d) for d in displays],
        "cursor": {"x": cursor[0], "y": cursor[1]},
    }


async def op_act(req: dict) -> dict:
    from freefall.act.backend import make_input_backend
    from freefall.act.executor import Executor
    from freefall.clock import SessionClock
    from freefall.commands import Command, parse_line
    from freefall.config import load_config
    from freefall.decide import get_decider
    from freefall.safety import KillSwitch, SafetyGate

    raw_lines = req.get("lines")
    if isinstance(raw_lines, str):
        raw_lines = raw_lines.splitlines()
    if not isinstance(raw_lines, list) or not all(isinstance(line, str) for line in raw_lines):
        return _error("lines must be a list of strings")
    lines = [line for line in raw_lines if line.strip()]
    if not lines:
        return _error("need at least one command line")

    cfg = load_config()
    clock = SessionClock()
    killswitch = KillSwitch()
    backend, display = _capture(cfg)
    frame = _grab_frame(backend, display, cfg, clock, seq=1)

    commands = []
    for index, line in enumerate(lines, 1):
        parsed = parse_line(line, width=frame.width, height=frame.height, index=index)
        if not isinstance(parsed, Command):
            reason = getattr(parsed, "reason", None) or "not a command line"
            listed = [{"line": line, "status": "rejected", "reason": reason}]
            return {
                "ok": False,
                "error": f"invalid command batch: line {index}: {reason}",
                "results": listed,
                "frame": {"width": frame.width, "height": frame.height},
            }
        if "\n" in line or "\r" in line:
            return {"ok": False, "error": "invalid command batch: a line contains a newline", "results": []}
        commands.append(parsed)

    decider = get_decider("local", cfg)
    gate = SafetyGate(
        decider,
        threshold=cfg.risk_threshold,
        timeout_s=cfg.risk_timeout_s,
        mode="mutating",
        confirm=_deny_confirm,
        live=True,
        confirmations=True,
        fast_path=cfg.risk_fast_path,
    )
    # Carry the typed line across separate Danavam tool calls, so a dangerous
    # shell line split into several `type` calls is still caught on Return.
    gate.typed_line = str(req.get("typed_line") or "")
    gate.typed_overflow = bool(req.get("typed_overflow"))
    executor = Executor(make_input_backend(True), clock, killswitch, live=True)

    results = []
    ok = True
    denied = False
    try:
        for cmd in commands:
            verdict = await gate.check(cmd, frame, context="Danavam desktop.act")
            if verdict.action == "deny":
                denied = True
                results.append({
                    "line": cmd.as_written,
                    "status": "denied",
                    "reason": verdict.reason or "refused by Freefall safety check",
                })
                ok = False
                break
            if cmd.verb not in {
                "move", "click", "double", "drag", "scroll", "type",
                "press", "hold", "release", "wait", "say", "done",
            }:
                results.append({
                    "line": cmd.as_written,
                    "status": "error",
                    "reason": f"{cmd.verb} is not supported by Danavam desktop.act",
                })
                ok = False
                break
            if cmd.verb == "say":
                results.append({"line": cmd.as_written, "status": "ok", "say": cmd.args.get("text", "")})
                continue
            if cmd.verb == "done":
                results.append({"line": cmd.as_written, "status": "ok", "summary": cmd.args.get("text", "")})
                continue
            res = await executor.execute(cmd, frame)
            if res.error is not None:
                results.append({"line": cmd.as_written, "status": "error", "reason": res.error})
                ok = False
                break
            results.append({
                "line": cmd.as_written,
                "status": "ok",
                "injected": bool(getattr(res, "injected", False)),
            })
    finally:
        # Like Freefall's Brain: never leave a mouse button or key held down.
        executor.release_all()

    return {
        "ok": ok,
        "denied": denied,
        "results": results,
        "typed_line": gate.typed_line,
        "typed_overflow": bool(gate.typed_overflow),
        "frame": {"width": frame.width, "height": frame.height},
        "backend": getattr(backend, "name", type(backend).__name__),
        "display": {
            "id": display.display_id,
            "width": display.width_pt,
            "height": display.height_pt,
            "scale": display.scale,
        },
    }


# ---------------------------------------------------------------------------
# Serve mode: one long-lived process for a whole v1 session
# ---------------------------------------------------------------------------

# Lines a session may post. `exec` refuses anything else, so a brain cannot
# talk Danavam into running a verb this bridge was never meant to run.
SESSION_VERBS = frozenset({
    "move", "click", "double", "drag", "scroll", "type",
    "press", "hold", "release", "wait", "say", "done", "focus",
})

# Modes that never touch the mouse or keyboard, whatever the brain sends.
# `guide` explains and points; `dry-run` plans. Both post nothing.
QUIET_MODES = frozenset({"dry-run", "guide"})


class _Session:
    """Capture backend, display and input executor kept alive across requests."""

    def __init__(self, mode: str = "dry-run"):
        from freefall.act.backend import make_input_backend
        from freefall.act.executor import Executor
        from freefall.clock import SessionClock
        from freefall.config import load_config
        from freefall.safety import KillSwitch

        self.mode = str(mode or "dry-run")
        self.live = self.mode not in QUIET_MODES
        self.cfg = load_config()
        self.clock = SessionClock()
        self.killswitch = KillSwitch()
        self.backend, self.display = _capture(self.cfg)
        self.executor = Executor(make_input_backend(self.live), self.clock, self.killswitch, live=self.live)
        self.seq = 0
        self.frame = None

    def grab(self):
        self.seq += 1
        self.frame = _grab_frame(self.backend, self.display, self.cfg, self.clock, seq=self.seq)
        return self.frame

    def display_info(self) -> dict:
        d = self.display
        return {
            "id": d.display_id,
            "x": d.x,
            "y": d.y,
            "width": d.width_pt,
            "height": d.height_pt,
            "scale": d.scale,
            "main": bool(d.is_main),
        }

    def close(self):
        with contextlib.suppress(Exception):
            self.executor.release_all()


async def op_frame(session: "_Session", req: dict) -> dict:
    """One frame for the session, with its sequence number."""
    frame = session.grab()
    out = {
        "ok": True,
        "seq": frame.seq,
        "width": frame.width,
        "height": frame.height,
        "mime": "image/jpeg",
        "backend": getattr(session.backend, "name", type(session.backend).__name__),
        "display": session.display_info(),
        "captured": True,
    }
    if req.get("base64") is not False:
        out["jpeg"] = base64.b64encode(frame.jpeg).decode("ascii")
    return out


async def op_exec(session: "_Session", req: dict) -> dict:
    """Run wire commands a Freefall brain already gated and the user approved.

    Each item is ``{cmd_id, line}``. The reply mirrors the v1 CommandResult
    shape so `lib/desktop/session.js` can forward it with no translation.
    """
    from freefall.commands import Command, parse_line

    items = req.get("cmds")
    if not isinstance(items, list):
        return _error("cmds must be a list of {cmd_id, line} objects")
    frame = session.frame or session.grab()
    results = []
    for index, item in enumerate(items, 1):
        if not isinstance(item, dict):
            return _error(f"cmds[{index - 1}] must be an object")
        cmd_id = str(item.get("cmd_id") or index)
        line = item.get("line")
        if not isinstance(line, str) or not line.strip():
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": "bad_command"})
            continue
        if "\n" in line or "\r" in line:
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": "bad_command"})
            continue
        parsed = parse_line(line, width=frame.width, height=frame.height, index=index)
        if not isinstance(parsed, Command):
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": "bad_command"})
            continue
        if parsed.verb not in SESSION_VERBS:
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": "bad_command"})
            continue
        if parsed.verb in {"say", "done"}:
            results.append({
                "cmd_id": cmd_id,
                "ok": True,
                "at": session.clock.now(),
                "observed": {"via": "noop"},
                "text": parsed.args.get("text", ""),
            })
            continue
        if not session.live:
            # Dry-run and guide: the line is planned, nothing is posted.
            results.append({
                "cmd_id": cmd_id,
                "ok": True,
                "at": session.clock.now(),
                "observed": {"via": "dry-run", "planned": [parsed.as_written]},
            })
            continue
        try:
            res = await session.executor.execute(parsed, frame)
        except Exception as exc:  # a backend failure must not kill the session
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": str(exc)})
            continue
        if res.error is not None:
            results.append({"cmd_id": cmd_id, "ok": False, "at": session.clock.now(), "error": str(res.error)})
            continue
        results.append({
            "cmd_id": cmd_id,
            "ok": True,
            "at": session.clock.now(),
            "observed": {"via": "hid-events" if getattr(res, "injected", False) else "noop"},
        })
    return {"ok": True, "results": results}


async def op_state(session: "_Session", req: dict) -> dict:
    """What a v1 client reports in `client.state`: pointer and held keys."""
    from freefall.capture.displays import cursor_position

    cursor = cursor_position()
    # Freefall's HeldState carries keys in press order plus one mouse button;
    # v1 `client.state.held` is a flat list of strings, `mouse:left` included.
    state = getattr(session.executor, "held", None)
    held = []
    if state is not None:
        held = [str(key) for key in (getattr(state, "keys", None) or [])]
        button = getattr(state, "button", None)
        if button:
            held.append(f"mouse:{button}")
    return {
        "ok": True,
        "pointer": {"x": cursor[0], "y": cursor[1]},
        "held": held,
    }


async def op_release(session: "_Session", req: dict) -> dict:
    """Release every held key and button. Used on stop and on Esc-Esc."""
    session.executor.release_all()
    return {"ok": True, "released": True}


async def dispatch(req: dict) -> dict:
    op = str(req.get("op") or "").strip().lower()
    if op == "observe":
        return await op_observe(req)
    if op == "act":
        return await op_act(req)
    if op == "config":
        return await op_config(req)
    if op == "info":
        return await op_info(req)
    return _error(f"unknown operation: {op or '(none)'}")


async def dispatch_session(session: "_Session", req: dict) -> dict:
    """Serve-mode dispatch: the session ops first, then the one-shot ones."""
    op = str(req.get("op") or "").strip().lower()
    if op == "frame":
        return await op_frame(session, req)
    if op == "exec":
        return await op_exec(session, req)
    if op == "state":
        return await op_state(session, req)
    if op == "release":
        return await op_release(session, req)
    if op == "ping":
        return {"ok": True, "mode": session.mode, "live": session.live, "seq": session.seq}
    return await dispatch(req)


async def _serve(mode: str) -> int:
    """Read newline-delimited JSON requests until stdin closes."""
    loop = asyncio.get_running_loop()
    try:
        session = _Session(mode)
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        sys.stdout.write(json.dumps(_error(f"could not start the session: {exc}"), ensure_ascii=False) + "\n")
        sys.stdout.flush()
        return 1
    # Ready line: Node waits for it before sending the first request.
    sys.stdout.write(json.dumps({"ok": True, "ready": True, "mode": session.mode, "live": session.live}) + "\n")
    sys.stdout.flush()
    try:
        while True:
            line = await loop.run_in_executor(None, sys.stdin.readline)
            if not line:
                break
            text = line.strip()
            if not text:
                continue
            request_id = None
            captured = io.StringIO()
            try:
                req = json.loads(text)
                if not isinstance(req, dict):
                    raise ValueError("request must be a JSON object")
                request_id = req.get("id")
                with contextlib.redirect_stdout(captured):
                    response = await dispatch_session(session, req)
            except Exception as exc:
                traceback.print_exc(file=sys.stderr)
                response = _error(str(exc) or type(exc).__name__)
            if not isinstance(response, dict):
                response = _error("bridge returned a non-object response")
            if request_id is not None:
                response = {**response, "id": request_id}
            if captured.getvalue().strip():
                print(captured.getvalue().strip(), file=sys.stderr)
            sys.stdout.write(json.dumps(response, ensure_ascii=False) + "\n")
            sys.stdout.flush()
    finally:
        session.close()
    return 0


def main() -> int:
    argv = sys.argv[1:]
    if "--serve" in argv:
        mode = "dry-run"
        for index, arg in enumerate(argv):
            if arg == "--mode" and index + 1 < len(argv):
                mode = argv[index + 1]
            elif arg.startswith("--mode="):
                mode = arg.split("=", 1)[1]
        return asyncio.run(_serve(mode))
    try:
        raw = sys.stdin.read()
        req = json.loads(raw) if raw.strip() else {}
        if not isinstance(req, dict):
            raise ValueError("request must be a JSON object")
    except Exception as exc:
        print(json.dumps(_error(f"bad request: {exc}"), ensure_ascii=False))
        return 0

    captured = io.StringIO()
    try:
        with contextlib.redirect_stdout(captured):
            response = asyncio.run(dispatch(req))
    except Exception as exc:
        traceback.print_exc(file=sys.stderr)
        response = _error(str(exc) or type(exc).__name__)
    if not isinstance(response, dict):
        response = _error("bridge returned a non-object response")
    if captured.getvalue().strip():
        # Keep stdout protocol-clean; stray output is useful in Node logs only.
        print(captured.getvalue().strip(), file=sys.stderr)
    print(json.dumps(response, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
