#!/usr/bin/env python3
"""Zero-dependency Linux PTY bridge for isolated tmux sessions.

Streams newline-delimited JSON frames between stdin/stdout and `tmux attach-session`.
"""

import argparse
import base64
import binascii
import contextlib
import errno
import fcntl
import json
import os
import pty
import select
import shutil
import signal
import struct
import termios


def set_winsize(fd: int, cols: int, rows: int) -> None:
    safe_cols = max(10, min(500, int(cols)))
    safe_rows = max(4, min(200, int(rows)))
    winsize = struct.pack("HHHH", safe_rows, safe_cols, 0, 0)
    with contextlib.suppress(OSError):
        fcntl.ioctl(fd, termios.TIOCSWINSZ, winsize)


def emit(payload: dict) -> None:
    line = (json.dumps(payload, separators=(",", ":")) + "\n").encode("utf-8")
    view = memoryview(line)
    written = 0
    while written < len(line):
        try:
            n = os.write(1, view[written:])
            if n <= 0:
                break
            written += n
        except OSError as exc:
            if exc.errno == errno.EINTR:
                continue
            break


def write_all(fd: int, data: bytes) -> None:
    view = memoryview(data)
    written = 0
    while written < len(data):
        try:
            n = os.write(fd, view[written:])
            if n <= 0:
                break
            written += n
        except OSError as exc:
            if exc.errno in (errno.EINTR, errno.EAGAIN):
                continue
            break


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="PTY bridge for tmux attach-session")
    parser.add_argument("--socket", required=True)
    parser.add_argument("--session", required=True)
    parser.add_argument("--cols", type=int, default=120)
    parser.add_argument("--rows", type=int, default=36)
    return parser.parse_args()


def spawn_tmux_pty(args: argparse.Namespace) -> tuple[int, int]:
    master_fd, slave_fd = pty.openpty()
    set_winsize(slave_fd, args.cols, args.rows)
    tmux_bin = shutil.which("tmux") or "/usr/bin/tmux"

    pid = os.fork()
    if pid == 0:
        os.close(master_fd)
        os.setsid()
        with contextlib.suppress(OSError):
            fcntl.ioctl(slave_fd, termios.TIOCSCTTY, 0)
        os.dup2(slave_fd, 0)
        os.dup2(slave_fd, 1)
        os.dup2(slave_fd, 2)
        if slave_fd > 2:
            os.close(slave_fd)
        env = dict(os.environ)
        env["TERM"] = "xterm-256color"
        env["COLORTERM"] = "truecolor"
        env.pop("TMUX", None)
        argv = [
            tmux_bin,
            "-u",
            "-L",
            args.socket,
            "attach-session",
            "-d",
            "-t",
            args.session,
        ]
        os.execve(tmux_bin, argv, env)  # noqa: S606  # false-positive: fixed tmux attach-session argv without shell
        os._exit(127)

    os.close(slave_fd)
    set_winsize(master_fd, args.cols, args.rows)
    return master_fd, pid


def handle_control_line(master_fd: int, line_bytes: bytes) -> bool:
    if not line_bytes.strip():
        return False
    try:
        msg = json.loads(line_bytes.decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        return False
    if not isinstance(msg, dict):
        return False
    mtype = msg.get("type")
    if mtype == "detach":
        return True
    if mtype == "resize":
        set_winsize(master_fd, msg.get("cols", 120), msg.get("rows", 36))
    elif mtype == "input":
        b64 = msg.get("data", "")
        if isinstance(b64, str) and b64:
            with contextlib.suppress(binascii.Error, ValueError):
                write_all(master_fd, base64.b64decode(b64))
    return False


def read_pty_chunk(master_fd: int) -> tuple[bool, bytes]:
    try:
        chunk = os.read(master_fd, 16384)
    except OSError as exc:
        if exc.errno == errno.EINTR:
            return True, b""
        return False, b""
    return bool(chunk), chunk


def process_stdin_bytes(master_fd: int, stdin_buf: bytes) -> tuple[bytes, bool]:
    while b"\n" in stdin_buf:
        line_bytes, stdin_buf = stdin_buf.split(b"\n", 1)
        if handle_control_line(master_fd, line_bytes):
            return stdin_buf, True
    return stdin_buf, False


def run_bridge_loop(master_fd: int, stop_flag: list[bool]) -> None:
    stdin_fd = 0
    stdin_buf = b""
    while not stop_flag[0]:
        try:
            readable, _, _ = select.select([master_fd, stdin_fd], [], [], 0.25)
        except OSError:
            continue
        if master_fd in readable:
            alive, chunk = read_pty_chunk(master_fd)
            if not alive:
                break
            if chunk:
                emit(
                    {"type": "output", "data": base64.b64encode(chunk).decode("ascii")}
                )
        if stdin_fd in readable:
            alive, raw = read_pty_chunk(stdin_fd)
            if not alive:
                break
            if raw:
                stdin_buf, detach = process_stdin_bytes(master_fd, stdin_buf + raw)
                if detach:
                    break


def cleanup_bridge(master_fd: int, pid: int) -> None:
    with contextlib.suppress(OSError):
        os.close(master_fd)
    with contextlib.suppress(OSError):
        os.kill(pid, signal.SIGHUP)
    exit_code = 0
    with contextlib.suppress(ChildProcessError):
        _, status = os.waitpid(pid, 0)
        exit_code = os.waitstatus_to_exitcode(status)
    emit({"type": "exit", "code": exit_code})


def main() -> int:
    args = parse_args()
    master_fd, pid = spawn_tmux_pty(args)
    stop_flag = [False]

    def handle_signal(_signum, _frame):
        stop_flag[0] = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    try:
        run_bridge_loop(master_fd, stop_flag)
    finally:
        cleanup_bridge(master_fd, pid)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
