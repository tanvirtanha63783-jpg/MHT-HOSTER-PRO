"""
MHT HOSTER PRO - 24/7 Python Telegram Bot Worker & Process Supervisor
Runs as a separate background worker service (e.g., Render Background Worker or Docker container).
Communicates with server.js over HMAC-SHA256 signed HTTP requests.
"""

import hashlib
import hmac
import os
import re
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Dict, Any

from flask import Flask, jsonify, request

try:
    import psutil
except ImportError:
    psutil = None

app = Flask(__name__)

SHARED_SECRET = os.environ.get("WORKER_SHARED_SECRET", "mht-worker-dev-secret")
WORKER_PORT = int(os.environ.get("BOT_WORKER_PORT", "8081"))
DATA_ROOT = Path(os.environ.get("DATA_ROOT", "./mht_data")).resolve()
MAX_LOG_LINES = 500
MAX_AUTO_RESTARTS = 5

# Active bot processes keyed by botId
BOTS: Dict[str, Dict[str, Any]] = {}
LOCK = threading.Lock()


def redact_secrets(text: str) -> str:
    if not text:
        return ""
    text = re.sub(r"\b\d{6,12}:[A-Za-z0-9_-]{30,50}\b", "[REDACTED_TELEGRAM_TOKEN]", text)
    text = re.sub(r"(Bearer\s+)[A-Za-z0-9._-]{16,}", r"\1[REDACTED]", text, flags=re.IGNORECASE)
    return text


def verify_signature() -> bool:
    ts = request.headers.get("X-MHT-Timestamp", "")
    sig = request.headers.get("X-MHT-Signature", "")
    if not ts or not sig:
        return False
    try:
        if abs(time.time() - int(ts)) > 300:
            return False
    except ValueError:
        return False
    body = request.get_data(as_text=True) or ""
    expected = hmac.new(
        SHARED_SECRET.encode("utf-8"),
        f"{ts}.{body}".encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()
    return hmac.compare_digest(expected, sig)


def append_log(bot_id: str, line: str) -> None:
    clean = f"[{time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}] {redact_secrets(line.rstrip())}"
    with LOCK:
        info = BOTS.get(bot_id)
        if not info:
            return
        info["logs"].append(clean)
        if len(info["logs"]) > MAX_LOG_LINES:
            info["logs"] = info["logs"][-MAX_LOG_LINES:]


def install_requirements(work_dir: Path, bot_id: str) -> Path:
    venv_dir = work_dir / ".venv"
    python_bin = venv_dir / "bin" / "python"
    pip_bin = venv_dir / "bin" / "pip"
    if not python_bin.exists():
        append_log(bot_id, "Creating isolated Python virtual environment...")
        subprocess.run([sys.executable, "-m", "venv", str(venv_dir)], check=True, timeout=120)

    req_file = work_dir / "requirements.txt"
    if req_file.exists():
        append_log(bot_id, "Installing dependencies from requirements.txt...")
        proc = subprocess.run(
            [str(pip_bin), "install", "--no-cache-dir", "-r", str(req_file)],
            capture_output=True,
            text=True,
            timeout=180,
        )
        if proc.returncode != 0:
            append_log(bot_id, f"Dependency install error: {proc.stderr[-500:]}")
            raise RuntimeError("pip install failed")
    return python_bin


def stream_output(bot_id: str, proc: subprocess.Popen) -> None:
    assert proc.stdout is not None
    for line in iter(proc.stdout.readline, ""):
        if not line:
            break
        append_log(bot_id, line)
    proc.stdout.close()


def supervisor_loop() -> None:
    while True:
        time.sleep(5)
        with LOCK:
            bot_ids = list(BOTS.keys())
        for bot_id in bot_ids:
            with LOCK:
                info = BOTS.get(bot_id)
                if not info or info.get("intentional_stop"):
                    continue
                proc = info.get("process")
                if proc and proc.poll() is None:
                    continue
                restarts = info.get("auto_restarts", 0)
                if restarts >= MAX_AUTO_RESTARTS:
                    info["status"] = "CRASHED"
                    continue
                work_dir = info["work_dir"]
                entry_file = info["entry_file"]
                env_vars = info["env_vars"]
                python_bin = info["python_bin"]
                info["auto_restarts"] = restarts + 1

            append_log(bot_id, f"Process exited unexpectedly. Auto-restart attempt #{restarts + 1}...")
            try:
                spawn_bot_process(bot_id, work_dir, entry_file, env_vars, python_bin)
            except Exception as exc:
                append_log(bot_id, f"Auto-restart failed: {exc}")


def spawn_bot_process(bot_id: str, work_dir: Path, entry_file: str, env_vars: dict, python_bin: Path) -> None:
    env = {
        "PATH": os.environ.get("PATH", ""),
        "PYTHONUNBUFFERED": "1",
        "PYTHONDONTWRITEBYTECODE": "1",
        **env_vars,
    }
    proc = subprocess.Popen(
        [str(python_bin), str(work_dir / entry_file)],
        cwd=str(work_dir),
        env=env,
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
        text=True,
        bufsize=1,
    )
    t = threading.Thread(target=stream_output, args=(bot_id, proc), daemon=True)
    t.start()
    with LOCK:
        BOTS[bot_id]["process"] = proc
        BOTS[bot_id]["started_at"] = time.time()
        BOTS[bot_id]["status"] = "RUNNING"
        BOTS[bot_id]["intentional_stop"] = False


@app.get("/health")
def health():
    with LOCK:
        running = sum(1 for b in BOTS.values() if b.get("process") and b["process"].poll() is None)
    return jsonify({
        "status": "healthy",
        "workerType": "telegram-bot-worker",
        "activeBots": running,
        "totalTracked": len(BOTS),
        "timestamp": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    })


@app.post("/bots/start")
def start_bot():
    if not verify_signature():
        return jsonify({"error": "Unauthorized worker request"}), 401
    data = request.get_json(force=True)
    bot_id = str(data.get("botId", ""))
    work_dir = Path(str(data.get("workDir", ""))).resolve()
    entry_file = str(data.get("entryFile", "bot.py"))
    env_vars = dict(data.get("env", {}))

    if not bot_id or not work_dir.exists():
        return jsonify({"error": "Invalid botId or workDir"}), 400
    if not str(work_dir).startswith(str(DATA_ROOT)):
        return jsonify({"error": "Directory outside authorized DATA_ROOT"}), 403
    if not (work_dir / entry_file).exists():
        return jsonify({"error": f"Entry file {entry_file} not found"}), 400

    with LOCK:
        existing = BOTS.get(bot_id)
        if existing and existing.get("process") and existing["process"].poll() is None:
            return jsonify({"status": "RUNNING", "message": "Bot is already running"})
        BOTS[bot_id] = {
            "logs": [],
            "status": "STARTING",
            "work_dir": work_dir,
            "entry_file": entry_file,
            "env_vars": env_vars,
            "auto_restarts": 0,
            "intentional_stop": False,
        }

    try:
        python_bin = install_requirements(work_dir, bot_id)
        with LOCK:
            BOTS[bot_id]["python_bin"] = python_bin
        spawn_bot_process(bot_id, work_dir, entry_file, env_vars, python_bin)
        append_log(bot_id, f"Started {entry_file} successfully.")
        return jsonify({"status": "RUNNING", "botId": bot_id})
    except Exception as exc:
        append_log(bot_id, f"Start failed: {exc}")
        with LOCK:
            BOTS[bot_id]["status"] = "FAILED"
        return jsonify({"error": str(exc)}), 500


@app.post("/bots/stop")
def stop_bot():
    if not verify_signature():
        return jsonify({"error": "Unauthorized worker request"}), 401
    data = request.get_json(force=True)
    bot_id = str(data.get("botId", ""))
    with LOCK:
        info = BOTS.get(bot_id)
        if not info:
            return jsonify({"status": "STOPPED"})
        info["intentional_stop"] = True
        proc = info.get("process")
        if proc and proc.poll() is None:
            proc.terminate()
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.kill()
        info["status"] = "STOPPED"
    append_log(bot_id, "Bot stopped by user request.")
    return jsonify({"status": "STOPPED", "botId": bot_id})


@app.post("/bots/restart")
def restart_bot():
    stop_bot()
    return start_bot()


@app.get("/bots/<bot_id>/logs")
def get_logs(bot_id: str):
    if not verify_signature():
        return jsonify({"error": "Unauthorized worker request"}), 401
    with LOCK:
        info = BOTS.get(bot_id)
        if not info:
            return jsonify({"logs": "", "metrics": None})
        logs = "\n".join(info["logs"])
        proc = info.get("process")
        metrics = None
        if proc and proc.poll() is None:
            uptime = int(time.time() - info.get("started_at", time.time()))
            cpu = None
            mem_mb = None
            if psutil:
                try:
                    p = psutil.Process(proc.pid)
                    cpu = round(p.cpu_percent(interval=0.05), 1)
                    mem_mb = round(p.memory_info().rss / (1024 * 1024), 1)
                except Exception:
                    pass
            metrics = {"uptimeSeconds": uptime, "cpuPercent": cpu, "memoryMb": mem_mb, "pid": proc.pid}
    return jsonify({"logs": logs, "metrics": metrics})


threading.Thread(target=supervisor_loop, daemon=True).start()

if __name__ == "__main__":
    DATA_ROOT.mkdir(parents=True, exist_ok=True)
    app.run(host="0.0.0.0", port=WORKER_PORT, threaded=True)
