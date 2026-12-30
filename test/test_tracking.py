"""Offline Python recorder checks, including a single-record CLI import."""
import asyncio
import importlib.util
import json
import os
from pathlib import Path
import stat
import subprocess
import tempfile
from types import SimpleNamespace as Obj
import unittest

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("reduce_ai_costs", ROOT / "__init__.py")
import sys
module = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = module
spec.loader.exec_module(module)
track_usage = module.track_usage


def client(create, host="openai"):
    if host == "anthropic":
        return Obj(base_url="https://api.anthropic.com/", messages=Obj(create=create))
    return Obj(base_url="https://api.openai.com/v1/", chat=Obj(completions=Obj(create=create)),
               responses=Obj(create=create), embeddings=Obj(create=create))


def answer(**overrides):
    u = {"prompt_tokens": 1500, "completion_tokens": 200, "total_tokens": 1700,
         "prompt_tokens_details": Obj(cached_tokens=500), "completion_tokens_details": Obj(reasoning_tokens=23)}
    return Obj(id="private-id", choices=["private-reply"], model="gpt-5.4-mini-2026-01-01", usage=Obj(**{**u, **overrides}))


@unittest.skipUnless(os.open in os.supports_dir_fd and hasattr(os, "O_NOFOLLOW"), "Native secure file writes required")
class TrackerTests(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.home = Path(folder.name).resolve()
        self.file = self.home / "ai-usage.jsonl"
        self.model = "gpt-5.4-mini"

    def rows(self):
        return [json.loads(line) for line in self.file.read_text().splitlines()]

    def test_default_records_once_disjoint_and_private(self):
        calls = []
        response = answer()
        def create(**kwargs):
            calls.append(kwargs)
            return response
        api = client(create)
        other = client(create)
        kwargs = {"model": self.model, "messages": [{"content": "private-prompt"}],
                  "extra_headers": {"X-Key": "private-key"}}
        before = os.getcwd()
        try:
            os.chdir(self.home)
            tracker = track_usage(api)
            self.assertIs(tracker, track_usage(api))
        finally:
            os.chdir(before)
        self.assertIs(api.chat.completions.create(**kwargs), response)
        self.assertEqual(calls, [kwargs])
        self.assertIs(other.chat.completions.create, create)
        self.assertEqual(self.rows(), [{"model": self.model, "endpoint": "chat", "provider": "openai",
                                       "usage": {"input": 1000, "output": 200, "cache_read": 500, "cache_write": 0}}])
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)
        self.assertEqual(tracker.stats(), {"recorded": 1, "skipped": 0, "dropped": 0})
        tracker.stop()
        self.assertIs(api.chat.completions.create, create)
        api.chat.completions.create(**kwargs)
        self.assertEqual(len(self.rows()), 1)

    def test_async_and_decorated_clients(self):
        async def create(**kwargs):
            return Obj(usage=Obj(input_tokens=300, input_tokens_details=Obj(cached_tokens=50), output_tokens=12))
        async def run():
            for invoke in [create, lambda **kwargs: create(**kwargs)]:
                api = client(invoke)
                tracker = track_usage(api, file=self.file)
                result = await api.responses.create(model=self.model)
                self.assertEqual(result.usage.input_tokens, 300)
                self.assertEqual(tracker.stats()["recorded"], 1)
        asyncio.run(run())
        self.assertEqual(self.rows()[0]["usage"], {"input": 250, "output": 12, "cache_read": 50, "cache_write": 0})
        self.assertEqual(self.rows()[1]["endpoint"], "responses")

    def test_anthropic_cache_writes_and_embedding(self):
        def create(**kwargs):
            return {"usage": {"input_tokens": 40, "output_tokens": 22, "cache_read_input_tokens": 70,
                              "cache_creation_input_tokens": 8, "cache_creation": {"ephemeral_5m_input_tokens": 8}}}
        api = client(create, "anthropic")
        track_usage(api, file=self.file)
        api.messages.create(model="claude-3-5-haiku")
        api = client(lambda **kw: Obj(usage=Obj(prompt_tokens=37, total_tokens=37)))
        track_usage(api, file=self.file)
        api.embeddings.create(model="text-embedding-3-small")
        first, second = self.rows()
        self.assertEqual(first["provider"], "anthropic")
        self.assertEqual(first["usage"], {"input": 40, "output": 22, "cache_read": 70, "cache_write": 8})
        self.assertEqual(second["usage"]["output"], 0)
        self.assertEqual(second["usage"]["input"], 37)

    def test_skips_unpriced_calls_secrets_custom_routes_and_streams(self):
        cases = [(answer(), {"model": "sk-private"}), (answer(), {"model": "gpt-sk-secret"}),
                 (answer(), {"model": "private prompt"}), (answer(prompt_tokens=True), {}),
                 (answer(prompt_tokens=50, total_tokens=250), {}), (answer(total_tokens=42), {}),
                 (answer(), {"service_tier": "priority"}), (answer(), {"stream": True}), (iter([1]), {}),
                 (answer(prompt_tokens_details=Obj(audio_tokens=1)), {})]
        for response, options in cases:
            api = client(lambda **kw: response)
            tracker = track_usage(api, file=self.file)
            self.assertIs(api.chat.completions.create(**options), response)
            self.assertEqual(tracker.stats()["skipped"], 1)
        api = client(lambda **kw: answer())
        tracker = track_usage(api, file=self.file)
        for base in ("https://proxy.invalid/v1", "https://api.cheaperinference.com/v1",
                     "https://api.openai.com.invalid/v1"):
            api.base_url = base
            api.chat.completions.create(model=self.model)
        self.assertEqual(tracker.stats()["skipped"], 3)
        self.assertFalse(self.file.exists())

    def test_original_exceptions_preserved(self):
        problem = RuntimeError("mock")
        def create(**kwargs):
            raise problem
        api = client(create)
        track_usage(api, file=self.file)
        with self.assertRaises(RuntimeError) as raised:
            api.responses.create(model=self.model)
        self.assertIs(raised.exception, problem)
        self.assertFalse(self.file.exists())

    def test_pilot_verification_is_opt_in_and_preserves_errors(self):
        def create(**kwargs):
            if kwargs.get("fail"):
                raise RuntimeError("private failure")
            return answer(prompt_tokens_details=None)
        api = client(create)
        api.base_url = "https://api.cheaperinference.com/v1"
        with self.assertRaises(ValueError):
            track_usage(api, path="../private.py")
        tracker = track_usage(api, file=self.file, path="src/chat.py", verify=True)
        with self.assertRaises(ValueError):
            track_usage(api, file=self.file)
        api.chat.completions.create(model=self.model)
        with self.assertRaisesRegex(RuntimeError, "private failure"):
            api.chat.completions.create(model=self.model, fail=True)
        self.assertEqual(tracker.stats()["recorded"], 2)
        self.assertNotIn("private", self.file.read_text())
        one, two = self.rows()
        self.assertTrue(one["success"])
        self.assertNotIn("cache_read", one["usage"])
        self.assertFalse(two["success"])
        for row in (one, two):
            self.assertGreaterEqual(row["latency_ms"], 0)
            self.assertEqual(row["provider"], "cheaper-inference")
            self.assertEqual(row["path"], "src/chat.py")

    def test_verify_async_failure_and_cache_zero(self):
        async def create(**kwargs):
            if kwargs.get("fail"):
                raise RuntimeError("private failure")
            return answer(prompt_tokens_details=Obj(cached_tokens=0))
        async def run():
            api = client(create)
            track_usage(api, file=self.file, verify=True)
            await api.chat.completions.create(model=self.model)
            with self.assertRaisesRegex(RuntimeError, "private failure"):
                await api.chat.completions.create(model=self.model, fail=True)
        asyncio.run(run())
        self.assertEqual(self.rows()[0]["usage"]["cache_read"], 0)
        self.assertFalse(self.rows()[1]["success"])

    def test_unsafe_files_drop_without_breaking_application(self):
        target = self.home / "original.jsonl"
        target.write_text("do not touch")
        target.chmod(0o600)
        self.file.symlink_to(target)
        link = self.home / "dir"
        link.symlink_to(self.home)
        writable = self.home / "public.jsonl"
        writable.write_text("public")
        writable.chmod(0o644)
        hard = self.home / "linked.jsonl"
        os.link(target, hard)
        response = answer()
        for path in [self.file, link / writable.name, hard, writable, self.home / "unknown" / self.file.name]:
            api = client(lambda **kw: response)
            tracker = track_usage(api, file=path)
            self.assertIs(api.chat.completions.create(model=self.model), response)
            self.assertEqual(tracker.stats()["dropped"], 1)
        self.assertEqual(target.read_text(), "do not touch")
        self.assertEqual(writable.read_text(), "public")

    def test_cli_discovers_single_record_as_sample_then_projects_days(self):
        api = client(lambda **kw: answer(prompt_tokens=1000, completion_tokens=100, total_tokens=1100,
                                         prompt_tokens_details=Obj(cached_tokens=0)))
        track_usage(api, file=self.file)
        api.chat.completions.create(model=self.model)
        (self.home / "app.py").write_text(
            'from openai import OpenAI\nfrom reduce_ai_costs import track_usage\nclient = OpenAI()\n'
            'track_usage(client)\nclient.chat.completions.create(model="gpt-5.4-mini", messages=[])\n')
        cmd = ["node", str(ROOT / "bin.mjs"), "--catalog", str(ROOT / "examples/shop/catalog.json"), "--json"]
        for flags, scale in [([], 1), (["--days", "3"], 10)]:
            report = json.loads(subprocess.check_output(cmd + flags, cwd=self.home))
            self.assertEqual(report["sampleOnly"], not flags)
            self.assertEqual(report["coverage"]["comparedRequests"], 1)
            self.assertAlmostEqual(report["totals"]["current"], 0.0012 * scale)
            self.assertAlmostEqual(report["totals"]["savings"], 0.00036 * scale)


if __name__ == "__main__":
    unittest.main()
