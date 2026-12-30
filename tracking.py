"""Opt-in local usage recording for individual Python SDK clients."""

import asyncio
import inspect
import json
import os
import re
import stat
import sys
from functools import wraps
from pathlib import Path
from threading import Lock
from time import monotonic


def _get(value, name, default=None):
    return value.get(name, default) if isinstance(value, dict) else getattr(value, name, default)


def _count(*values, default=0):
    result = None
    for n in values:
        if n is None:
            continue
        if type(n) is not int or not 0 <= n <= 2**53 - 1 or result is not None and result != n:
            raise ValueError("Invalid or conflicting token counts")
        result = n
    return default if result is None else result


def _record(client, endpoint, kwargs, response, pilot, failed):
    # Never inspect prompts, response content or request headers. A custom
    # transport may speak this SDK's protocol but charge different rates.
    provider = "anthropic" if endpoint == "messages" else "openai"
    origin = "https://api." + provider + ".com"
    if pilot:
        origin = "https://api.cheaperinference.com"
    if str(_get(client, "base_url", "")).rstrip("/") != origin + ("/v1" if provider == "openai" else ""):
        return
    if kwargs.get("stream"):
        return
    usage = _get(response, "usage")
    model = kwargs.get("model", _get(response, "model"))
    if (type(model) is not str or not re.fullmatch(r"[a-zA-Z0-9_][a-zA-Z0-9_.:/-]{0,149}", model)
            or "//" in model or re.search(r"sk-|ci_(?:live|test)_|AIza|gh[pousr]_|AKIA|eyJ|[a-zA-Z0-9]{32}", model)):
        return
    route = {"model": model, "provider": "cheaper-inference" if pilot else provider, "endpoint": endpoint}
    if usage is None:
        return {**route, "usage": {"input": 0, "output": 0}} if failed else None
    if any(_get(obj, "service_tier") not in (None, "default", "standard", "auto")
           for obj in (kwargs, response, usage)):
        return
    if _get(usage, "speed") not in (None, "standard") or _get(usage, "inference_geo") not in (None, "global"):
        return
    inputs = _get(usage, "input_tokens_details") or _get(usage, "prompt_tokens_details")
    outputs = _get(usage, "output_tokens_details") or _get(usage, "completion_tokens_details")
    creation = _get(usage, "cache_creation")
    server = _get(usage, "server_tool_use")
    if (any(_get(details, k) for details in (inputs, outputs) for k in ("image_tokens", "audio_tokens", "video_tokens"))
            or any(_get(server, k) for k in ("web_fetch_requests", "web_search_requests", "code_execution_requests"))
            or _get(creation, "ephemeral_1h_input_tokens") or _get(usage, "input_cache_write_12h_tokens")):
        return
    regular = _count(_get(usage, "prompt_tokens"), _get(usage, "input_tokens"), default=None)
    output = _count(_get(usage, "completion_tokens"), _get(usage, "output_tokens"),
                    default=0 if endpoint == "embeddings" else None)
    if regular is None or output is None:
        return
    read = _count(_get(inputs, "cached_tokens"), _get(usage, "cache_read_input_tokens"),
                  _get(usage, "input_cached_tokens"), default=None)
    write = _count(_get(inputs, "cache_write_tokens"), _get(usage, "cache_creation_input_tokens"),
                   _get(creation, "ephemeral_5m_input_tokens"), _get(usage, "input_cache_write_tokens"),
                   _get(usage, "input_cache_write_30m_tokens"))
    if provider == "openai":
        regular -= (read or 0) + write
    if regular < 0 or (not _count(regular + (read or 0) + write + output, _get(usage, "total_tokens")) and not failed):
        return
    counts = {"input": regular, "output": output, "cache_write": write}
    if read is not None:
        counts["cache_read"] = read
    return {**route, "usage": counts}


def _append(file, data):
    # Open each directory relative to its parent without following links.
    # Explicitly skip platforms that cannot enforce these file protections.
    if os.open not in os.supports_dir_fd or not hasattr(os, "O_NOFOLLOW"):
        raise OSError("No safe file descriptor support")
    dirs = os.O_RDONLY | os.O_DIRECTORY | os.O_NOFOLLOW
    directory = os.open(file.anchor, dirs)
    try:
        for part in file.parts[1:-1]:
            child = os.open(part, dirs, dir_fd=directory)
            os.close(directory)
            directory = child
        flags = os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK
        fd = os.open(file.name, flags, 0o600, dir_fd=directory)
        try:
            info = os.fstat(fd)
            if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_uid != os.geteuid()
                    or info.st_mode & 0o077 or info.st_size + len(data) > 64 * 1024 * 1024):
                raise OSError("Unsafe or oversized file")
            if os.write(fd, data) != len(data):
                raise OSError("Incomplete record")
        finally:
            os.close(fd)
    finally:
        os.close(directory)


class _Tracker:
    def __init__(self, client, file, verify, path):
        self._verify = verify
        self._path = path
        self._pilot = verify and str(_get(client, "base_url", "")).rstrip("/") in (
            "https://api.cheaperinference.com", "https://api.cheaperinference.com/v1")
        if file is None:
            file = "ai-usage.jsonl"
            if verify:
                file = "ai-usage-after.jsonl" if self._pilot else "ai-usage-before.jsonl"
        self._client = client
        self._hooks = []
        self._lock = Lock()
        self._counts = {"recorded": 0, "skipped": 0, "dropped": 0}
        self._file = None
        try:
            path = Path(file).absolute()
            # macOS maps these system paths to /private by default.
            if (sys.platform == "darwin" and len(path.parts) > 2 and path.parts[1] in ("var", "tmp")
                    and Path("/", path.parts[1]).resolve() == Path("/private", path.parts[1])):
                path = Path("/private", *path.parts[1:])
            if path.suffix == ".jsonl" and ".." not in path.parts:
                self._file = path
        except (TypeError, ValueError, OSError, RuntimeError):
            pass

    def stats(self):
        """Snapshot of recorded, skipped and dropped request counts."""
        with self._lock:
            return self._counts.copy()

    def stop(self):
        """Restore the original methods unless the application replaced them."""
        for resource, original, hook in self._hooks:
            if resource.create is hook:
                resource.create = original
        self._hooks.clear()

    def _increment(self, category):
        with self._lock:
            self._counts[category] += 1

    def _capture(self, endpoint, kwargs, response, latency, failed=False):
        try:
            failed = failed or bool(_get(response, "error")) or _get(response, "status") not in (None, "completed")
            record = None if failed and not self._verify else _record(
                self._client, endpoint, kwargs, response, self._pilot, failed)
            if record and self._path:
                record["path"] = self._path
            if record and self._verify:
                record.update(success=not failed, latency_ms=round(latency * 1000, 3))
        except Exception:
            record = None
        if record is None:
            self._increment("skipped")
            return
        try:
            _append(self._file, (json.dumps(record, separators=(",", ":")) + "\n").encode("ascii"))
        except Exception:
            self._increment("dropped")
        else:
            self._increment("recorded")

    def _instrument(self, resource, endpoint, original):
        async def complete(pending, kwargs, start):
            async def capture(response, failed):
                try:
                    await asyncio.to_thread(self._capture, endpoint, kwargs, response, monotonic() - start, failed)
                except Exception:
                    self._increment("dropped")
            try:
                response = await pending
            except Exception:
                if self._verify:
                    await capture(None, True)
                raise
            await capture(response, False)
            return response

        if inspect.iscoroutinefunction(original):
            @wraps(original)
            async def create(*args, **kwargs):
                return await complete(original(*args, **kwargs), kwargs, monotonic())
        else:
            @wraps(original)
            def create(*args, **kwargs):
                start = monotonic()
                try:
                    response = original(*args, **kwargs)
                except Exception:
                    if self._verify:
                        self._capture(endpoint, kwargs, None, monotonic() - start, True)
                    raise
                # Some SDK decorators expose async methods as sync callables.
                if inspect.iscoroutine(response):
                    return complete(response, kwargs, start)
                self._capture(endpoint, kwargs, response, monotonic() - start)
                return response

        create._reduce_ai_costs = self
        resource.create = create
        self._hooks.append((resource, original, create))


def track_usage(client, *, file=None, verify=False, path=None):
    """Record non-streaming usage locally. Returns a controller with stats() and stop()."""
    if type(verify) is not bool:
        raise ValueError("verify must be a boolean")
    if path is not None and (type(path) is not str or len(path) > 512 or not path.isascii()
                             or not re.fullmatch(r"(?:[\w@.-]+/)*[\w@.-]+\.py", path)
                             or re.search(r"(^|/)\.{1,2}/|sk-|ci_(?:live|test)_|AIza|gh[pousr]_|AKIA|eyJ", path)):
        raise ValueError("Use a public project-relative Python path")
    tracker = _Tracker(client, file, verify, path)
    for resource_path, endpoint in (("chat.completions", "chat"), ("responses", "responses"),
                           ("embeddings", "embeddings"), ("messages", "messages")):
        try:
            resource = client
            for field in resource_path.split("."):
                resource = getattr(resource, field)
            original = resource.create
            existing = getattr(original, "_reduce_ai_costs", None)
        except Exception:
            continue
        if isinstance(existing, _Tracker):
            if (existing._verify, existing._path, existing._file) != (verify, path, tracker._file):
                raise ValueError("Stop the existing recorder before changing options")
            return existing
        try:
            if callable(original):
                tracker._instrument(resource, endpoint, original)
        except Exception:
            # Older SDKs may lack a resource or refuse instance overrides.
            continue
    return tracker
