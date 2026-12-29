#!/usr/bin/env python3
"""Testes unitarios e de integracao para scripts/server-metrics.py (stdlib unittest)."""

from __future__ import annotations

import base64
import datetime
import hashlib
import hmac
import http.client
import importlib.util
import io
import json
import os
import socket
import tempfile
import threading
import time
import types
import unittest
from pathlib import Path
from unittest import mock


def _load_metrics_module() -> types.ModuleType:
    module_path = Path(__file__).resolve().parent / "server-metrics.py"
    spec = importlib.util.spec_from_file_location("server_metrics", str(module_path))
    assert spec is not None and spec.loader is not None
    mod = importlib.util.module_from_spec(spec)
    # Necessario para dataclasses com from __future__ import annotations
    import sys
    sys.modules[spec.name] = mod
    spec.loader.exec_module(mod)
    return mod


sm = _load_metrics_module()


def make_ata1_token(payload: dict, secret: str) -> str:
    """Replica fielmente o formato gerado por n8n/workflows/ata-auth.json."""
    raw_json = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    payload_b64 = base64.urlsafe_b64encode(raw_json).decode("ascii").rstrip("=")
    sig = hmac.new(secret.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256).hexdigest()
    return f"ata1.{payload_b64}.{sig}"


class FakeStat:
    def __init__(self, st_dev: int) -> None:
        self.st_dev = st_dev


class FakeStatVFS:
    def __init__(self, f_frsize: int, f_blocks: int, f_bfree: int, f_bavail: int) -> None:
        self.f_frsize = f_frsize
        self.f_bsize = f_frsize
        self.f_blocks = f_blocks
        self.f_bfree = f_bfree
        self.f_bavail = f_bavail


class TestPureMetricCalculations(unittest.TestCase):
    def test_cpu_delta_calculation_and_faixas(self) -> None:
        sample1 = (
            "cpu  1000 0 500 8000 500 0 0 0 0 0\n"
            "cpu0 500 0 250 4000 250 0 0 0 0 0\n"
            "cpu1 500 0 250 4000 250 0 0 0 0 0\n"
        )
        # Delta total = 1000, delta idle_all = (8600+550) - (8000+500) = 650 => uso = 35.0%
        sample2 = (
            "cpu  1250 0 600 8600 550 0 0 0 0 0\n"
            "cpu0 625 0 300 4300 275 0 0 0 0 0\n"
            "cpu1 625 0 300 4300 275 0 0 0 0 0\n"
        )
        p1 = sm.parse_proc_stat(sample1)
        p2 = sm.parse_proc_stat(sample2)
        assert p1 is not None and p2 is not None
        self.assertEqual(p1[2], 2)
        pct = sm.compute_cpu_delta_pct((p1[0], p1[1]), (p2[0], p2[1]))
        self.assertEqual(pct, 35.0)
        self.assertEqual(sm.classify_cpu_or_mem(79.9), "normal")
        self.assertEqual(sm.classify_cpu_or_mem(80.0), "atencao")
        self.assertEqual(sm.classify_cpu_or_mem(89.9), "atencao")
        self.assertEqual(sm.classify_cpu_or_mem(90.0), "critico")

    def test_meminfo_uses_memavailable(self) -> None:
        meminfo = "\n".join(
            [
                "MemTotal:        5233664 kB",
                "MemFree:          400000 kB",
                "MemAvailable:    2639872 kB",
                "Buffers:          150000 kB",
                "Cached:          1800000 kB",
                "SwapTotal:       2677760 kB",
                "SwapFree:        2430976 kB",
            ]
        )
        res = sm.parse_proc_meminfo(meminfo)
        self.assertTrue(res["disponivel"])
        self.assertEqual(res["total_mb"], 5111)
        self.assertEqual(res["disponivel_mb"], 2578)
        self.assertEqual(res["usada_mb"], 2533)
        self.assertEqual(res["uso_pct"], 49.6)
        self.assertEqual(res["swap_total_mb"], 2615)
        self.assertEqual(res["swap_usada_mb"], 241)
        self.assertEqual(res["swap_pct"], 9.2)
        self.assertEqual(res["faixa"], "normal")

    def test_statvfs_disk_formula_and_faixas(self) -> None:
        gib_blocks = (1024 ** 3) // 4096
        # total=219 GiB, used=39 GiB (bfree=180 GiB), bavail=169 GiB (reserved root blocks = 11 GiB)
        # df formula: 39 / (39 + 169) = 18.75% -> 18.8%
        st = FakeStatVFS(
            f_frsize=4096,
            f_blocks=219 * gib_blocks,
            f_bfree=180 * gib_blocks,
            f_bavail=169 * gib_blocks,
        )
        res = sm.compute_statvfs_metrics(st)
        self.assertTrue(res["disponivel"])
        self.assertEqual(res["usado_gb"], 39.0)
        self.assertEqual(res["livre_gb"], 169.0)
        self.assertEqual(res["total_gb"], 219.0)
        self.assertEqual(res["uso_pct"], 18.8)
        self.assertEqual(res["faixa"], "normal")

        self.assertEqual(sm.classify_disk(79.9), "normal")
        self.assertEqual(sm.classify_disk(80.0), "atencao")
        self.assertEqual(sm.classify_disk(91.9), "atencao")
        self.assertEqual(sm.classify_disk(92.0), "critico")

    def test_uptime_formatting(self) -> None:
        self.assertEqual(sm.format_uptime(30421), "8h 27m")
        self.assertEqual(sm.format_uptime(4 * 86400 + 6 * 3600 + 120), "4d 6h")
        self.assertEqual(sm.format_uptime(42 * 60 + 5), "42m")
        self.assertEqual(sm.format_uptime(30), "0m")

    def test_temperature_k10temp_and_thresholds(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            hwmon = Path(tmp) / "class" / "hwmon" / "hwmon0"
            hwmon.mkdir(parents=True)
            (hwmon / "name").write_text("k10temp\n", encoding="utf-8")
            (hwmon / "temp1_input").write_text("18000\n", encoding="utf-8")
            (hwmon / "temp1_crit").write_text("70000\n", encoding="utf-8")

            res = sm.collect_temperature(sys_roots=(tmp,))
            self.assertTrue(res["disponivel"])
            self.assertEqual(res["atual_c"], 18.0)
            self.assertEqual(res["critica_c"], 70.0)
            self.assertEqual(res["margem_c"], 52.0)
            self.assertEqual(res["sensor"], "k10temp")
            self.assertEqual(res["tipo"], "tctl")
            self.assertEqual(res["faixa"], "normal")
            self.assertEqual(res["aviso"], sm.TCTL_WARNING)

            # Atencao (margem <= 15)
            (hwmon / "temp1_input").write_text("56000\n", encoding="utf-8")
            res_warn = sm.collect_temperature(sys_roots=(tmp,))
            self.assertEqual(res_warn["margem_c"], 14.0)
            self.assertEqual(res_warn["faixa"], "atencao")

            # Critico (margem <= 5)
            (hwmon / "temp1_input").write_text("65500\n", encoding="utf-8")
            res_crit = sm.collect_temperature(sys_roots=(tmp,))
            self.assertEqual(res_crit["margem_c"], 4.5)
            self.assertEqual(res_crit["faixa"], "critico")

    def test_temperature_priority_coretemp_over_k10temp(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            hw0 = Path(tmp) / "class" / "hwmon" / "hwmon0"
            hw1 = Path(tmp) / "class" / "hwmon" / "hwmon1"
            hw0.mkdir(parents=True)
            hw1.mkdir(parents=True)
            (hw0 / "name").write_text("k10temp\n", encoding="utf-8")
            (hw0 / "temp1_input").write_text("20000\n", encoding="utf-8")
            (hw1 / "name").write_text("coretemp\n", encoding="utf-8")
            (hw1 / "temp1_input").write_text("45000\n", encoding="utf-8")
            (hw1 / "temp1_crit").write_text("100000\n", encoding="utf-8")

            res = sm.collect_temperature(sys_roots=(tmp,))
            self.assertEqual(res["sensor"], "coretemp")
            self.assertEqual(res["tipo"], "absoluta")
            self.assertIsNone(res["aviso"])
            self.assertEqual(res["atual_c"], 45.0)
            self.assertEqual(res["margem_c"], 55.0)

    def test_temperature_missing_sensor_fallback(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            res = sm.collect_temperature(sys_roots=(tmp,))
            self.assertEqual(
                res,
                {
                    "disponivel": False,
                    "atual_c": None,
                    "critica_c": None,
                    "margem_c": None,
                    "sensor": None,
                    "tipo": None,
                    "faixa": "indisponivel",
                    "aviso": None,
                },
            )

    def test_temperature_thermal_zone_without_crit(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            tz = Path(tmp) / "class" / "thermal" / "thermal_zone0"
            tz.mkdir(parents=True)
            (tz / "type").write_text("cpu-thermal\n", encoding="utf-8")
            (tz / "temp").write_text("68500\n", encoding="utf-8")

            res = sm.collect_temperature(sys_roots=(tmp,))
            self.assertTrue(res["disponivel"])
            self.assertEqual(res["atual_c"], 68.5)
            self.assertIsNone(res["critica_c"])
            self.assertIsNone(res["margem_c"])
            self.assertEqual(res["faixa"], "atencao")
            self.assertEqual(res["tipo"], "absoluta")
            self.assertIsNone(res["aviso"])

    def test_extra_disks_mounted_vs_unmounted_same_stdev(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            proc_dir = Path(tmp) / "proc"
            proc_dir.mkdir()
            (proc_dir / "stat").write_text("cpu  100 0 50 850 0 0 0 0\n", encoding="utf-8")
            (proc_dir / "meminfo").write_text(
                "MemTotal: 4096000 kB\nMemAvailable: 2048000 kB\nSwapTotal: 0 kB\nSwapFree: 0 kB\n",
                encoding="utf-8",
            )
            (proc_dir / "uptime").write_text("3600.0 7000.0\n", encoding="utf-8")
            (proc_dir / "loadavg").write_text("0.25 0.20 0.15 1/100 42\n", encoding="utf-8")

            gib_blocks = (1024 ** 3) // 4096
            stats = {
                "/fake/root": FakeStat(st_dev=100),
                "/host/disks/drive_rede": FakeStat(st_dev=200),  # montado (st_dev diferente)
                "/host/disks/desmontado": FakeStat(st_dev=100),  # mesmo st_dev da raiz!
            }
            vfs = {
                "/fake/root": FakeStatVFS(4096, 219 * gib_blocks, 180 * gib_blocks, 169 * gib_blocks),
                "/host/disks/drive_rede": FakeStatVFS(4096, 916 * gib_blocks, 744 * gib_blocks, 698 * gib_blocks),
                "/host/disks/desmontado": FakeStatVFS(4096, 219 * gib_blocks, 180 * gib_blocks, 169 * gib_blocks),
            }

            def fake_stat(p: str) -> FakeStat:
                if p not in stats:
                    raise FileNotFoundError(p)
                return stats[p]

            def fake_statvfs(p: str) -> FakeStatVFS:
                if p not in vfs:
                    raise FileNotFoundError(p)
                return vfs[p]

            collector = sm.MetricsCollector(
                proc_path=str(proc_dir),
                sys_roots=(str(Path(tmp) / "empty_sys"),),
                root_disk_path="/fake/root",
                extra_disks_env=(
                    "DRIVE_REDE:/host/disks/drive_rede;"
                    "HD_OFF:/host/disks/desmontado;"
                    "HD_MISSING:/host/disks/inexistente"
                ),
                stat_fn=fake_stat,
                statvfs_fn=fake_statvfs,
                cpu_count_fn=lambda: 2,
                warmup_sec=0.0,
            )
            snap = collector.collect_once()

            self.assertEqual(snap["status"], "normal")
            extras = {d["id"]: d for d in snap["discos_extras"]}
            self.assertEqual(set(extras.keys()), {"drive_rede", "hd_off", "hd_missing"})

            self.assertTrue(extras["drive_rede"]["disponivel"])
            self.assertEqual(extras["drive_rede"]["nome"], "DRIVE_REDE")
            self.assertEqual(extras["drive_rede"]["total_gb"], 916.0)
            self.assertEqual(extras["drive_rede"]["usado_gb"], 172.0)
            self.assertEqual(extras["drive_rede"]["livre_gb"], 698.0)
            self.assertEqual(extras["drive_rede"]["uso_pct"], 19.8)

            # Desmontado (mesmo st_dev da raiz) NAO duplica o disco raiz!
            self.assertFalse(extras["hd_off"]["disponivel"])
            self.assertIsNone(extras["hd_off"]["total_gb"])
            self.assertIsNone(extras["hd_off"]["usado_gb"])
            self.assertIsNone(extras["hd_off"]["uso_pct"])
            self.assertEqual(extras["hd_off"]["faixa"], "indisponivel")

            # Caminho ausente tambem fica indisponivel
            self.assertFalse(extras["hd_missing"]["disponivel"])
            self.assertEqual(extras["hd_missing"]["faixa"], "indisponivel")

    def test_overall_status_aggregation_ignores_indisponivel(self) -> None:
        base = {
            "cpu": {"disponivel": True, "faixa": "normal"},
            "memoria": {"disponivel": True, "faixa": "normal"},
            "disco": {"disponivel": True, "faixa": "normal"},
            "discos_extras": [{"disponivel": False, "faixa": "indisponivel"}],
            "temperatura": {"disponivel": False, "faixa": "indisponivel"},
        }
        self.assertEqual(sm.compute_overall_status(base), "normal")

        base["memoria"]["faixa"] = "atencao"
        self.assertEqual(sm.compute_overall_status(base), "atencao")

        base["discos_extras"].append({"disponivel": True, "faixa": "critico"})
        self.assertEqual(sm.compute_overall_status(base), "critico")


class TestHTTPServerAndSecurity(unittest.TestCase):
    def setUp(self) -> None:
        self.tmpdir = tempfile.TemporaryDirectory()
        self.root = Path(self.tmpdir.name)
        self.secret = "super_segredo_teste_ata_2026_abcdef1234567890"
        self.current_secret = self.secret
        self.now_ts = 1_800_000_000.0
        self.mono_ts = 100.0

        # Usuarios de teste
        self.users_file = self.root / "usuarios-ata.json"
        self._write_users(
            [
                {"usuario": "davidson", "nome": "Davidson", "perfil": "admin", "ativo": True},
                {"usuario": "maria", "nome": "Maria", "perfil": "morador", "ativo": True},
                {"usuario": "exadmin", "nome": "Ex Admin", "perfil": "admin", "ativo": False},
                {"usuario": "tablet", "nome": "Tablet", "perfil": "casa", "ativo": True, "api_token": "ata_iot_token_123"},
            ]
        )

        # Fake /proc e /sys
        proc_dir = self.root / "proc"
        proc_dir.mkdir()
        (proc_dir / "stat").write_text("cpu  1000 0 500 8500 0 0 0 0\n", encoding="utf-8")
        (proc_dir / "meminfo").write_text(
            "MemTotal: 5233664 kB\nMemAvailable: 2639872 kB\nSwapTotal: 2677760 kB\nSwapFree: 2430976 kB\n",
            encoding="utf-8",
        )
        (proc_dir / "uptime").write_text("30421.4 58120.1\n", encoding="utf-8")
        (proc_dir / "loadavg").write_text("0.17 0.20 0.15 1/120 999\n", encoding="utf-8")

        sys_dir = self.root / "sys"
        hw = sys_dir / "class" / "hwmon" / "hwmon0"
        hw.mkdir(parents=True)
        (hw / "name").write_text("k10temp\n", encoding="utf-8")
        (hw / "temp1_input").write_text("18000\n", encoding="utf-8")
        (hw / "temp1_crit").write_text("70000\n", encoding="utf-8")

        gib_blocks = (1024 ** 3) // 4096
        fake_stats = {
            "/app/server-metrics.py": FakeStat(st_dev=10),
            "/media/arievilo/DRIVE_REDE": FakeStat(st_dev=20),
        }
        fake_vfs = {
            "/app/server-metrics.py": FakeStatVFS(4096, 219 * gib_blocks, 180 * gib_blocks, 169 * gib_blocks),
            "/media/arievilo/DRIVE_REDE": FakeStatVFS(4096, 916 * gib_blocks, 744 * gib_blocks, 698 * gib_blocks),
        }

        self.collector = sm.MetricsCollector(
            proc_path=str(proc_dir),
            sys_roots=(str(sys_dir),),
            root_disk_path="/app/server-metrics.py",
            extra_disks_env="DRIVE_REDE:/media/arievilo/DRIVE_REDE",
            stat_fn=lambda p: fake_stats[p],
            statvfs_fn=lambda p: fake_vfs[p],
            cpu_count_fn=lambda: 2,
            clock_fn=lambda: self.mono_ts,
            now_utc_fn=lambda: datetime.datetime(2026, 12, 29, 20, 30, 0, tzinfo=datetime.timezone.utc),
            warmup_sec=0.0,
        )
        # Duas coletas para simular delta de CPU (12.5%)
        self.collector.collect_once()
        (proc_dir / "stat").write_text("cpu  1100 0 525 9375 0 0 0 0\n", encoding="utf-8")
        self.collector.collect_once()
        self.mono_ts = 100.42  # idade_ms = 420

        self.rate_limiter = sm.SlidingWindowRateLimiter(
            max_requests=5,
            window_sec=60.0,
            clock=lambda: self.mono_ts,
        )
        self.user_store = sm.UserStore(str(self.users_file))
        self.server = sm.MetricsHTTPServer(
            server_address=("127.0.0.1", 0),
            collector=self.collector,
            user_store=self.user_store,
            auth_secret_fn=lambda: self.current_secret,
            rate_limiter=self.rate_limiter,
            now_fn=lambda: self.now_ts,
        )
        self.port = self.server.server_address[1]
        self.thread = threading.Thread(target=self.server.serve_forever, kwargs={"poll_interval": 0.05}, daemon=True)
        self.thread.start()

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.thread.join(timeout=2.0)
        self.tmpdir.cleanup()

    def _write_users(self, usuarios: list[dict]) -> None:
        self.users_file.write_text(json.dumps({"usuarios": usuarios}), encoding="utf-8")

    def _request(
        self,
        method: str,
        path: str,
        headers: dict[str, str] | None = None,
    ) -> tuple[int, dict[str, str], dict]:
        conn = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        try:
            conn.request(method, path, headers=headers or {})
            resp = conn.getresponse()
            raw = resp.read().decode("utf-8")
            hdrs = {k.lower(): v for k, v in resp.getheaders()}
            return resp.status, hdrs, json.loads(raw) if raw else {}
        finally:
            conn.close()

    def _assert_security_headers(self, hdrs: dict[str, str]) -> None:
        self.assertEqual(hdrs.get("content-type"), "application/json; charset=utf-8")
        self.assertEqual(hdrs.get("cache-control"), "no-store")
        self.assertEqual(hdrs.get("cdn-cache-control"), "no-store")
        self.assertEqual(hdrs.get("pragma"), "no-cache")
        self.assertEqual(hdrs.get("x-content-type-options"), "nosniff")
        self.assertNotIn("server", hdrs)

    def test_healthz_without_auth(self) -> None:
        status, hdrs, body = self._request("GET", "/healthz")
        self.assertEqual(status, 200)
        self.assertEqual(body, {"ok": True})
        self._assert_security_headers(hdrs)

    def test_admin_valid_token_and_no_leakage(self) -> None:
        token = make_ata1_token(
            {"sub": "Davidson", "nome": "Davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        status, hdrs, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {token}"})
        self.assertEqual(status, 200)
        self._assert_security_headers(hdrs)

        self.assertTrue(body["ok"])
        self.assertEqual(body["coletado_em"], "2026-12-29T20:30:00Z")
        self.assertEqual(body["idade_ms"], 420)
        self.assertEqual(body["status"], "normal")
        self.assertEqual(body["servidor"], {"uptime_seg": 30421, "uptime_texto": "8h 27m", "load_1m": 0.17})
        self.assertEqual(body["cpu"], {"disponivel": True, "uso_pct": 12.5, "nucleos": 2, "faixa": "normal"})
        self.assertEqual(body["disco"]["total_gb"], 219.0)
        self.assertEqual(len(body["discos_extras"]), 1)
        self.assertEqual(body["discos_extras"][0]["id"], "drive_rede")
        self.assertEqual(body["temperatura"]["tipo"], "tctl")

        # Alias /sistema tambem responde 200
        status_alias, _, body_alias = self._request("GET", "/sistema", {"Authorization": f"Bearer {token}"})
        self.assertEqual(status_alias, 200)
        self.assertTrue(body_alias["ok"])

        # Verificacao CWE-200: sem hostname real, caminhos de mount, segredo ou token
        serialized = json.dumps(body, ensure_ascii=False)
        hostname = socket.gethostname()
        if hostname and len(hostname) > 2:
            self.assertNotIn(hostname, serialized)
        for forbidden in ("/media/", "/host/", "/app/", "/dev/", self.secret, token, "davidson"):
            self.assertNotIn(forbidden, serialized)

    def test_unauthenticated_and_invalid_tokens(self) -> None:
        # Sem header
        st, hdrs, body = self._request("GET", "/api/sistema")
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "UNAUTHENTICATED")
        self._assert_security_headers(hdrs)

        # Header nao-Bearer
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": "Basic dXNlcjpwYXNz"})
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "UNAUTHENTICATED")

        # Assinatura invalida
        bad_sig = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            "outro_segredo_errado",
        )
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {bad_sig}"})
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "INVALID_TOKEN")

        # Formato invalido (2 partes)
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": "Bearer ata1.apenasduas"})
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "INVALID_TOKEN")

    def test_iot_token_forbidden(self) -> None:
        st, hdrs, body = self._request("GET", "/api/sistema", {"Authorization": "Bearer ata_iot_token_123"})
        self.assertEqual(st, 403)
        self.assertEqual(body["codigo"], "IOT_TOKEN_FORBIDDEN")
        self._assert_security_headers(hdrs)

    def test_expired_token(self) -> None:
        expired = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) - 1},
            self.secret,
        )
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {expired}"})
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "SESSION_EXPIRED")

    def test_inactive_user_and_morador_rbac(self) -> None:
        inactive_tok = make_ata1_token(
            {"sub": "exadmin", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {inactive_tok}"})
        self.assertEqual(st, 401)
        self.assertEqual(body["codigo"], "USER_INACTIVE")

        # Mesmo que o token forje claim perfil=admin, o RBAC consulta usuarios-ata.json!
        morador_tok = make_ata1_token(
            {"sub": "maria", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {morador_tok}"})
        self.assertEqual(st, 403)
        self.assertEqual(body["codigo"], "FORBIDDEN_ROLE")

    def test_user_store_hot_reload_on_demotion(self) -> None:
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        st, _, _ = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st, 200)

        # Rebaixa perfil no arquivo sem reiniciar servidor
        self._write_users(
            [{"usuario": "davidson", "nome": "Davidson", "perfil": "morador", "ativo": True}]
        )
        st2, _, body2 = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st2, 403)
        self.assertEqual(body2["codigo"], "FORBIDDEN_ROLE")

    def test_missing_secret_returns_500(self) -> None:
        self.current_secret = ""
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        st, hdrs, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st, 500)
        self.assertEqual(body["codigo"], "SERVER_MISCONFIGURED")
        self._assert_security_headers(hdrs)

    def test_method_not_allowed_and_not_found(self) -> None:
        st, hdrs, body = self._request("POST", "/api/sistema")
        self.assertEqual(st, 405)
        self.assertEqual(body["codigo"], "METHOD_NOT_ALLOWED")
        self.assertEqual(hdrs.get("allow"), "GET")
        self._assert_security_headers(hdrs)

        st2, hdrs2, body2 = self._request("GET", "/rota/inexistente")
        self.assertEqual(st2, 404)
        self.assertEqual(body2["codigo"], "NOT_FOUND")
        self._assert_security_headers(hdrs2)

    def test_rate_limit_429_and_window_reset(self) -> None:
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        headers = {"Authorization": f"Bearer {tok}"}
        for _ in range(5):
            st, _, _ = self._request("GET", "/api/sistema", headers)
            self.assertEqual(st, 200)

        st_limit, hdrs_limit, body_limit = self._request("GET", "/api/sistema", headers)
        self.assertEqual(st_limit, 429)
        self.assertEqual(body_limit["codigo"], "RATE_LIMITED")
        self.assertIn("retry-after", hdrs_limit)
        self._assert_security_headers(hdrs_limit)

        # Avanca janela deslizante 61s -> libera novamente
        self.mono_ts += 61.0
        st_after, _, _ = self._request("GET", "/api/sistema", headers)
        self.assertEqual(st_after, 200)

    def test_unauth_flood_does_not_block_admin(self) -> None:
        for _ in range(5):
            st, _, body = self._request("GET", "/api/sistema")
            self.assertEqual(st, 401)
            self.assertEqual(body["codigo"], "UNAUTHENTICATED")

        st_rl, _, body_rl = self._request("GET", "/api/sistema")
        self.assertEqual(st_rl, 429)
        self.assertEqual(body_rl["codigo"], "RATE_LIMITED")

        # Admin autenticado continua funcionando normalmente
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        st_ok, _, body_ok = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st_ok, 200)
        self.assertTrue(body_ok["ok"])

    def test_corrupt_and_missing_user_store_fail_closed(self) -> None:
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        self.users_file.write_text("{invalido", encoding="utf-8")
        st, _, body = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st, 500)
        self.assertEqual(body["codigo"], "SERVER_MISCONFIGURED")

        self.users_file.unlink()
        st2, _, body2 = self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
        self.assertEqual(st2, 500)
        self.assertEqual(body2["codigo"], "SERVER_MISCONFIGURED")

    def test_non_ascii_signature_returns_401_and_counts_unauth_rate_limit(self) -> None:
        # SEC-001: bytes 0x80-0xFF (ex.: \xe9) na assinatura nao podem gerar TypeError/500
        payload_b64 = base64.urlsafe_b64encode(b'{"sub":"davidson","exp":1900000000}').decode("ascii").rstrip("=")
        non_ascii_sig = "\xe9" * 64
        headers = {"Authorization": f"Bearer ata1.{payload_b64}.{non_ascii_sig}"}

        for _ in range(5):
            st, hdrs, body = self._request("GET", "/api/sistema", headers)
            self.assertEqual(st, 401)
            self.assertEqual(body["codigo"], "INVALID_TOKEN")
            self._assert_security_headers(hdrs)

        # 6a tentativa contabilizada no bucket unauth -> 429 RATE_LIMITED
        st_rl, hdrs_rl, body_rl = self._request("GET", "/api/sistema", headers)
        self.assertEqual(st_rl, 429)
        self.assertEqual(body_rl["codigo"], "RATE_LIMITED")
        self._assert_security_headers(hdrs_rl)

    def test_concurrency_semaphore_saturated_returns_503(self) -> None:
        # SEC-003: backlog, timeout do handler e semaforo de concorrencia
        self.assertEqual(self.server.request_queue_size, 32)
        self.assertEqual(sm.MetricsRequestHandler.timeout, 4)

        acquired = 0
        while self.server._concurrency_sem.acquire(blocking=False):
            acquired += 1
        self.assertEqual(acquired, sm.DEFAULT_MAX_CONCURRENCY)

        try:
            st, hdrs, body = self._request("GET", "/api/sistema")
            self.assertEqual(st, 503)
            self.assertEqual(body["ok"], False)
            self.assertEqual(body["codigo"], "SERVICE_UNAVAILABLE")
            self.assertEqual(hdrs.get("retry-after"), "2")
            self._assert_security_headers(hdrs)
        finally:
            for _ in range(acquired):
                self.server._concurrency_sem.release()

        # Apos liberar o semaforo, volta a responder normalmente
        st_ok, _, body_ok = self._request("GET", "/healthz")
        self.assertEqual(st_ok, 200)
        self.assertEqual(body_ok, {"ok": True})

    def test_logs_never_leak_tokens(self) -> None:
        stderr_buf = io.StringIO()
        tok = make_ata1_token(
            {"sub": "davidson", "perfil": "admin", "exp": int(self.now_ts) + 3600},
            self.secret,
        )
        with mock.patch("sys.stderr", stderr_buf):
            self._request("GET", "/api/sistema", {"Authorization": f"Bearer {tok}"})
            self._request("GET", "/api/sistema", {"Authorization": "Bearer ata_segredo_iot"})
        logs = stderr_buf.getvalue()
        self.assertNotIn(tok, logs)
        self.assertNotIn("ata_segredo_iot", logs)
        self.assertNotIn(self.secret, logs)


if __name__ == "__main__":
    unittest.main()
