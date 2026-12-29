#!/usr/bin/env python3
"""Micro-serviço de telemetria do servidor ATA (stdlib pura, Python 3.12+).

Expõe:
  - GET /healthz      -> 200 {"ok": true} (uso interno Docker HEALTHCHECK)
  - GET /api/sistema  -> snapshot em RAM autenticado (admin humano, Bearer ata1.*)
  - GET /sistema      -> alias interno de /api/sistema
"""

from __future__ import annotations

import base64
import collections
import datetime
import hashlib
import hmac
import http.server
import json
import math
import os
import re
import signal
import sys
import threading
import time
import urllib.parse
from dataclasses import dataclass
from typing import Any, Callable

# Constantes de configuracao e seguranca
DEFAULT_HOST = "0.0.0.0"
DEFAULT_PORT = 9100
DEFAULT_USERS_PATH = "/auth/usuarios-ata.json"
DEFAULT_DISK_PATH = "/app/server-metrics.py"
DEFAULT_INTERVAL_SEC = 2.0
DEFAULT_RATE_LIMIT_MAX = 60
DEFAULT_RATE_LIMIT_WINDOW_SEC = 60.0
DEFAULT_MAX_CONCURRENCY = 16
MAX_TOKEN_LEN = 4096
MAX_RATE_BUCKETS = 2048

HWMON_PRIORITY = ("coretemp", "zenpower", "cpu_thermal", "k10temp", "acpitz")
THERMAL_ZONE_PRIORITY = ("x86_pkg_temp", "cpu-thermal", "cpu_thermal", "k10temp", "acpitz")
TCTL_WARNING = "Escala relativa AMD Tctl (converge próximo de 70 °C)"

B64URL_RE = re.compile(r"^[A-Za-z0-9_-]+$")
SIG_HEX_RE = re.compile(r"^[0-9a-f]{64}$")
SAFE_NAME_RE = re.compile(r"[^A-Za-z0-9 _.-]+")
SLUG_RE = re.compile(r"[^a-z0-9]+")
SAFE_SENSOR_RE = re.compile(r"[^a-z0-9_-]+")
CPU_CORE_RE = re.compile(r"^cpu\d+\s")

FAIXA_RANK = {
    "indisponivel": 0,
    "normal": 1,
    "atencao": 2,
    "critico": 3,
}


def log_event(level: str, event: str, **fields: Any) -> None:
    """Emite log JSON estruturado em stderr sem vazar segredos/tokens."""
    record = {
        "ts": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "level": level,
        "event": event,
    }
    record.update(fields)
    try:
        sys.stderr.write(json.dumps(record, ensure_ascii=False) + "\n")
        sys.stderr.flush()
    except OSError:
        pass


class AuthStoreError(Exception):
    """Falha ao carregar ou validar o arquivo de usuarios (fail-closed)."""


class UserStore:
    """Leitura de usuarios-ata.json com cache invalidado por mtime/size/inode."""

    def __init__(self, path: str) -> None:
        self.path = path
        self._lock = threading.Lock()
        self._stat_key: tuple[int, int, int] | None = None
        self._users_by_login: dict[str, dict[str, Any]] = {}

    def lookup(self, login: str) -> dict[str, Any] | None:
        normalized = login.strip().lower()
        if not normalized:
            return None
        with self._lock:
            self._refresh_locked()
            return self._users_by_login.get(normalized)

    def _refresh_locked(self) -> None:
        try:
            st = os.stat(self.path)
        except OSError as exc:
            self._stat_key = None
            self._users_by_login = {}
            raise AuthStoreError("auth_store_unreadable") from exc

        key = (st.st_mtime_ns, st.st_size, st.st_ino)
        if key == self._stat_key:
            return

        try:
            with open(self.path, "r", encoding="utf-8") as fh:
                raw = json.load(fh)
        except (OSError, ValueError) as exc:
            self._stat_key = None
            self._users_by_login = {}
            raise AuthStoreError("auth_store_invalid_json") from exc

        if not isinstance(raw, dict) or not isinstance(raw.get("usuarios"), list):
            self._stat_key = None
            self._users_by_login = {}
            raise AuthStoreError("auth_store_invalid_schema")

        users_map: dict[str, dict[str, Any]] = {}
        for entry in raw["usuarios"]:
            if not isinstance(entry, dict):
                continue
            login = str(entry.get("usuario") or "").strip().lower()
            if login:
                users_map[login] = entry

        self._users_by_login = users_map
        self._stat_key = key


@dataclass(frozen=True)
class AuthResult:
    ok: bool
    status: int
    code: str
    message: str
    username: str | None = None


def decode_b64url_json(payload_b64: str) -> dict[str, Any] | None:
    if not payload_b64 or len(payload_b64) % 4 == 1 or not B64URL_RE.match(payload_b64):
        return None
    padded = payload_b64 + ("=" * (-len(payload_b64) % 4))
    try:
        raw = base64.urlsafe_b64decode(padded.encode("ascii"))
        parsed = json.loads(raw.decode("utf-8"))
    except (ValueError, UnicodeDecodeError):
        return None
    return parsed if isinstance(parsed, dict) else None


def verify_admin_request(
    auth_header: str | None,
    auth_secret: str,
    user_store: UserStore,
    now_fn: Callable[[], float] = time.time,
) -> AuthResult:
    """Valida Bearer ata1.<b64url>.<hmac_sha256_hex> + RBAC admin (fail-closed)."""
    secret = (auth_secret or "").strip()
    if not secret:
        return AuthResult(
            ok=False,
            status=500,
            code="SERVER_MISCONFIGURED",
            message="Serviço de telemetria sem segredo de autenticação configurado.",
        )

    header = (auth_header or "").strip()
    if len(header) < 8 or not header[:7].lower() == "bearer ":
        return AuthResult(
            ok=False,
            status=401,
            code="UNAUTHENTICATED",
            message="Sessão não autenticada. Faça login novamente.",
        )

    token = header[7:].strip()
    if not token:
        return AuthResult(
            ok=False,
            status=401,
            code="UNAUTHENTICATED",
            message="Sessão não autenticada. Faça login novamente.",
        )

    if len(token) > MAX_TOKEN_LEN:
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Token de sessão inválido.",
        )

    if token.startswith("ata_"):
        return AuthResult(
            ok=False,
            status=403,
            code="IOT_TOKEN_FORBIDDEN",
            message="Tokens de dispositivo não têm acesso à telemetria do servidor.",
        )

    parts = token.split(".")
    if len(parts) != 3 or parts[0] != "ata1" or not parts[1] or not parts[2]:
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Token de sessão inválido.",
        )

    _, payload_b64, sig = parts
    if not SIG_HEX_RE.match(sig):
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Assinatura de sessão inválida.",
        )

    expected_sig = hmac.new(
        secret.encode("utf-8"),
        payload_b64.encode("utf-8"),
        hashlib.sha256,
    ).hexdigest()

    if not hmac.compare_digest(sig.encode("ascii"), expected_sig.encode("ascii")):
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Assinatura de sessão inválida.",
        )

    claims = decode_b64url_json(payload_b64)
    if claims is None:
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Token de sessão malformado.",
        )

    sub = claims.get("sub")
    exp = claims.get("exp")
    if (
        not isinstance(sub, str)
        or not sub.strip()
        or isinstance(exp, bool)
        or not isinstance(exp, (int, float))
        or not math.isfinite(exp)
    ):
        return AuthResult(
            ok=False,
            status=401,
            code="INVALID_TOKEN",
            message="Token de sessão incompleto.",
        )

    if float(exp) <= float(now_fn()):
        return AuthResult(
            ok=False,
            status=401,
            code="SESSION_EXPIRED",
            message="Sessão expirada. Faça login novamente.",
        )

    try:
        user = user_store.lookup(sub)
    except AuthStoreError:
        return AuthResult(
            ok=False,
            status=500,
            code="SERVER_MISCONFIGURED",
            message="Base de usuários indisponível no servidor.",
        )

    if user is None or user.get("ativo") is False:
        return AuthResult(
            ok=False,
            status=401,
            code="USER_INACTIVE",
            message="Usuário desativado ou inexistente.",
        )

    perfil = str(user.get("perfil") or "morador").strip().lower()
    if perfil != "admin":
        return AuthResult(
            ok=False,
            status=403,
            code="FORBIDDEN_ROLE",
            message="Acesso restrito ao perfil administrador.",
        )

    return AuthResult(
        ok=True,
        status=200,
        code="OK",
        message="OK",
        username=str(user.get("usuario") or sub).strip().lower(),
    )


class SlidingWindowRateLimiter:
    """Rate limiter em memoria por janela deslizante."""

    def __init__(
        self,
        max_requests: int = DEFAULT_RATE_LIMIT_MAX,
        window_sec: float = DEFAULT_RATE_LIMIT_WINDOW_SEC,
        clock: Callable[[], float] = time.monotonic,
        max_buckets: int = MAX_RATE_BUCKETS,
    ) -> None:
        self.max_requests = max(1, int(max_requests))
        self.window_sec = max(1.0, float(window_sec))
        self._clock = clock
        self._max_buckets = max(16, int(max_buckets))
        self._lock = threading.Lock()
        self._buckets: dict[str, collections.deque[float]] = {}

    def allow(self, key: str) -> tuple[bool, int]:
        """Retorna (permitido, retry_after_seg)."""
        now = float(self._clock())
        cutoff = now - self.window_sec
        with self._lock:
            if key not in self._buckets and len(self._buckets) >= self._max_buckets:
                self._evict_expired_locked(cutoff)
                if len(self._buckets) >= self._max_buckets:
                    oldest_key = next(iter(self._buckets))
                    del self._buckets[oldest_key]

            bucket = self._buckets.setdefault(key, collections.deque())
            while bucket and bucket[0] <= cutoff:
                bucket.popleft()

            if len(bucket) >= self.max_requests:
                retry_after = max(1, int(math.ceil(bucket[0] + self.window_sec - now)))
                return False, retry_after

            bucket.append(now)
            return True, 0

    def _evict_expired_locked(self, cutoff: float) -> None:
        stale = [k for k, q in self._buckets.items() if not q or q[-1] <= cutoff]
        for k in stale:
            del self._buckets[k]


# ---------------------------------------------------------------------------
# Funcoes puras de parse, faixas e coleta de metricas
# ---------------------------------------------------------------------------


def classify_cpu_or_mem(pct: float) -> str:
    if pct >= 90.0:
        return "critico"
    if pct >= 80.0:
        return "atencao"
    return "normal"


def classify_disk(pct: float) -> str:
    if pct >= 92.0:
        return "critico"
    if pct >= 80.0:
        return "atencao"
    return "normal"


def classify_temperature(atual_c: float, critica_c: float | None, margem_c: float | None) -> str:
    if critica_c is not None and margem_c is not None:
        if margem_c <= 5.0:
            return "critico"
        if margem_c <= 15.0:
            return "atencao"
        return "normal"
    if atual_c >= 75.0:
        return "critico"
    if atual_c >= 65.0:
        return "atencao"
    return "normal"


def format_uptime(uptime_seg: int) -> str:
    total_min = max(0, int(uptime_seg)) // 60
    days = total_min // 1440
    hours = (total_min % 1440) // 60
    mins = total_min % 60
    if days > 0:
        return f"{days}d {hours}h"
    if hours > 0:
        return f"{hours}h {mins}m"
    return f"{mins}m"


def sanitize_disk_identity(raw_name: str, used_ids: set[str]) -> tuple[str, str] | None:
    cleaned = SAFE_NAME_RE.sub("", raw_name.strip()).strip(" .-_")
    cleaned = re.sub(r"\s+", " ", cleaned)[:32]
    if not cleaned:
        return None

    base_slug = SLUG_RE.sub("_", cleaned.lower()).strip("_")[:32]
    if not base_slug:
        base_slug = "disco"

    slug = base_slug
    suffix = 2
    while slug in used_ids:
        tail = f"_{suffix}"
        slug = f"{base_slug[: 32 - len(tail)]}{tail}"
        suffix += 1
    used_ids.add(slug)
    return slug, cleaned


def parse_extra_disks_env(raw_env: str) -> list[tuple[str, str, str]]:
    """Parseia METRICS_EXTRA_DISKS (NOME:CAMINHO;...) -> [(id, nome, caminho)]."""
    result: list[tuple[str, str, str]] = []
    used_ids: set[str] = set()
    for item in (raw_env or "").split(";"):
        entry = item.strip()
        if not entry or ":" not in entry:
            continue
        raw_name, raw_path = entry.split(":", 1)
        path = raw_path.strip()
        if not path:
            continue
        identity = sanitize_disk_identity(raw_name, used_ids)
        if identity is None:
            continue
        disk_id, disk_name = identity
        result.append((disk_id, disk_name, path))
    return result


def parse_proc_stat(text: str) -> tuple[int, int, int] | None:
    """Retorna (idle_all, total, cores_count) a partir de /proc/stat."""
    idle_all: int | None = None
    total: int | None = None
    cores = 0
    for line in text.splitlines():
        if line.startswith("cpu "):
            parts = line.split()
            try:
                # Campos Linux /proc/stat: user nice system idle iowait irq softirq steal
                # (guest e guest_nice ja estao incluidos em user e nice)
                values = [int(x) for x in parts[1:9]]
            except ValueError:
                return None
            if len(values) < 4:
                return None
            while len(values) < 8:
                values.append(0)
            idle_all = values[3] + values[4]
            total = sum(values)
        elif CPU_CORE_RE.match(line):
            cores += 1
    if idle_all is None or total is None:
        return None
    return idle_all, total, cores


def compute_cpu_delta_pct(
    prev: tuple[int, int] | None,
    curr: tuple[int, int],
) -> float:
    if prev is None:
        return 0.0
    d_total = curr[1] - prev[1]
    d_idle = curr[0] - prev[0]
    if d_total <= 0:
        return 0.0
    pct = 100.0 * (1.0 - (d_idle / d_total))
    return round(max(0.0, min(100.0, pct)), 1)


def parse_proc_meminfo(text: str) -> dict[str, Any]:
    """Calcula bloco memoria a partir do conteudo de /proc/meminfo."""
    values_kb: dict[str, int] = {}
    for line in text.splitlines():
        if ":" not in line:
            continue
        key, rest = line.split(":", 1)
        tokens = rest.strip().split()
        if not tokens:
            continue
        try:
            values_kb[key.strip()] = int(tokens[0])
        except ValueError:
            continue

    mem_total = values_kb.get("MemTotal", 0)
    if mem_total <= 0:
        return {
            "disponivel": False,
            "usada_mb": None,
            "disponivel_mb": None,
            "total_mb": None,
            "uso_pct": None,
            "swap_usada_mb": None,
            "swap_total_mb": None,
            "swap_pct": None,
            "faixa": "indisponivel",
        }

    if "MemAvailable" in values_kb:
        mem_avail = max(0, min(mem_total, values_kb["MemAvailable"]))
    else:
        fallback_avail = (
            values_kb.get("MemFree", 0)
            + values_kb.get("Buffers", 0)
            + values_kb.get("Cached", 0)
        )
        mem_avail = max(0, min(mem_total, fallback_avail))

    used_kb = max(0, mem_total - mem_avail)
    uso_pct = round(max(0.0, min(100.0, (used_kb / mem_total) * 100.0)), 1)

    swap_total = max(0, values_kb.get("SwapTotal", 0))
    swap_free = max(0, min(swap_total, values_kb.get("SwapFree", 0)))
    swap_used = max(0, swap_total - swap_free)
    swap_pct = (
        round(max(0.0, min(100.0, (swap_used / swap_total) * 100.0)), 1)
        if swap_total > 0
        else 0.0
    )

    return {
        "disponivel": True,
        "usada_mb": round(used_kb / 1024),
        "disponivel_mb": round(mem_avail / 1024),
        "total_mb": round(mem_total / 1024),
        "uso_pct": uso_pct,
        "swap_usada_mb": round(swap_used / 1024),
        "swap_total_mb": round(swap_total / 1024),
        "swap_pct": swap_pct,
        "faixa": classify_cpu_or_mem(uso_pct),
    }


def compute_statvfs_metrics(st: Any) -> dict[str, Any]:
    """Calcula usado/livre/total em GiB e uso_pct (mesma formula do df)."""
    block_size = getattr(st, "f_frsize", 0) or getattr(st, "f_bsize", 0)
    f_blocks = getattr(st, "f_blocks", 0)
    f_bfree = getattr(st, "f_bfree", 0)
    f_bavail = getattr(st, "f_bavail", 0)
    if block_size <= 0 or f_blocks <= 0:
        return {
            "disponivel": False,
            "usado_gb": None,
            "livre_gb": None,
            "total_gb": None,
            "uso_pct": None,
            "faixa": "indisponivel",
        }

    gib = float(1024 ** 3)
    total_bytes = f_blocks * block_size
    used_bytes = max(0, (f_blocks - f_bfree) * block_size)
    avail_bytes = max(0, f_bavail * block_size)
    denom = used_bytes + avail_bytes
    uso_pct = round(max(0.0, min(100.0, (used_bytes / denom) * 100.0)), 1) if denom > 0 else 0.0

    return {
        "disponivel": True,
        "usado_gb": round(used_bytes / gib, 1),
        "livre_gb": round(avail_bytes / gib, 1),
        "total_gb": round(total_bytes / gib, 1),
        "uso_pct": uso_pct,
        "faixa": classify_disk(uso_pct),
    }


def _read_text_file(path: str) -> str | None:
    try:
        with open(path, "r", encoding="utf-8", errors="replace") as fh:
            return fh.read().strip()
    except OSError:
        return None


def _parse_millidegrees(raw: str | None) -> float | None:
    if raw is None or not raw:
        return None
    try:
        val = float(raw) / 1000.0
    except ValueError:
        return None
    if not math.isfinite(val) or val < -50.0 or val > 200.0:
        return None
    return round(val, 1)


def _build_temp_payload(sensor_name: str, atual_c: float, critica_c: float | None) -> dict[str, Any]:
    clean_sensor = SAFE_SENSOR_RE.sub("", sensor_name.strip().lower())[:32] or "sensor"
    margem_c = round(critica_c - atual_c, 1) if critica_c is not None else None
    if clean_sensor == "k10temp":
        tipo = "tctl"
        aviso: str | None = TCTL_WARNING
    else:
        tipo = "absoluta"
        aviso = None
    return {
        "disponivel": True,
        "atual_c": atual_c,
        "critica_c": critica_c,
        "margem_c": margem_c,
        "sensor": clean_sensor,
        "tipo": tipo,
        "faixa": classify_temperature(atual_c, critica_c, margem_c),
        "aviso": aviso,
    }


def _unavailable_temp() -> dict[str, Any]:
    return {
        "disponivel": False,
        "atual_c": None,
        "critica_c": None,
        "margem_c": None,
        "sensor": None,
        "tipo": None,
        "faixa": "indisponivel",
        "aviso": None,
    }


def collect_temperature(sys_roots: tuple[str, ...] = ("/host/sys", "/sys")) -> dict[str, Any]:
    """Procura sensores hwmon (com prioridade) e fallback thermal_zone sem duplicar."""
    hwmon_candidates: list[tuple[int, str, float, float | None]] = []
    seen_hwmon_realpaths: set[str] = set()
    seen_hwmon_names: set[str] = set()

    for root in sys_roots:
        hwmon_base = os.path.join(root, "class", "hwmon")
        try:
            entries = sorted(os.listdir(hwmon_base))
        except OSError:
            continue

        for entry in entries:
            entry_dir = os.path.join(hwmon_base, entry)
            real = os.path.realpath(entry_dir)
            if real in seen_hwmon_realpaths:
                continue
            seen_hwmon_realpaths.add(real)

            raw_name = _read_text_file(os.path.join(entry_dir, "name"))
            if not raw_name:
                continue
            sensor = raw_name.strip().lower()
            if sensor in seen_hwmon_names:
                continue

            temp_val: float | None = None
            crit_val: float | None = None

            # Prioriza temp1_input; se ausente, busca o primeiro temp*_input valido
            input_files = ["temp1_input"]
            try:
                for fname in sorted(os.listdir(entry_dir)):
                    if fname.startswith("temp") and fname.endswith("_input") and fname != "temp1_input":
                        input_files.append(fname)
            except OSError:
                continue

            for fname in input_files:
                val = _parse_millidegrees(_read_text_file(os.path.join(entry_dir, fname)))
                if val is not None:
                    temp_val = val
                    crit_file = fname.replace("_input", "_crit")
                    crit_parsed = _parse_millidegrees(_read_text_file(os.path.join(entry_dir, crit_file)))
                    if crit_parsed is not None and crit_parsed > 0.0:
                        crit_val = crit_parsed
                    break

            if temp_val is None:
                continue

            seen_hwmon_names.add(sensor)
            prio = HWMON_PRIORITY.index(sensor) if sensor in HWMON_PRIORITY else len(HWMON_PRIORITY)
            hwmon_candidates.append((prio, sensor, temp_val, crit_val))

    if hwmon_candidates:
        hwmon_candidates.sort(key=lambda item: item[0])
        _, sensor, atual_c, critica_c = hwmon_candidates[0]
        return _build_temp_payload(sensor, atual_c, critica_c)

    # Fallback: thermal_zone*
    tz_candidates: list[tuple[int, str, float, float | None]] = []
    seen_tz_realpaths: set[str] = set()
    seen_tz_names: set[str] = set()

    for root in sys_roots:
        thermal_base = os.path.join(root, "class", "thermal")
        try:
            entries = sorted(os.listdir(thermal_base))
        except OSError:
            continue

        for entry in entries:
            if not entry.startswith("thermal_zone"):
                continue
            zone_dir = os.path.join(thermal_base, entry)
            real = os.path.realpath(zone_dir)
            if real in seen_tz_realpaths:
                continue
            seen_tz_realpaths.add(real)

            zone_type = (_read_text_file(os.path.join(zone_dir, "type")) or entry).strip().lower()
            if zone_type in seen_tz_names:
                continue
            temp_val = _parse_millidegrees(_read_text_file(os.path.join(zone_dir, "temp")))
            if temp_val is None:
                continue

            crit_val = None
            try:
                zone_files = sorted(os.listdir(zone_dir))
            except OSError:
                zone_files = []
            for fname in zone_files:
                if fname.startswith("trip_point_") and fname.endswith("_type"):
                    tp_type = (_read_text_file(os.path.join(zone_dir, fname)) or "").strip().lower()
                    if tp_type == "critical":
                        tp_temp_file = fname.replace("_type", "_temp")
                        parsed_crit = _parse_millidegrees(_read_text_file(os.path.join(zone_dir, tp_temp_file)))
                        if parsed_crit is not None and parsed_crit > 0.0:
                            crit_val = parsed_crit
                            break

            seen_tz_names.add(zone_type)
            prio = (
                THERMAL_ZONE_PRIORITY.index(zone_type)
                if zone_type in THERMAL_ZONE_PRIORITY
                else len(THERMAL_ZONE_PRIORITY)
            )
            tz_candidates.append((prio, zone_type, temp_val, crit_val))

    if tz_candidates:
        tz_candidates.sort(key=lambda item: item[0])
        _, sensor, atual_c, critica_c = tz_candidates[0]
        return _build_temp_payload(sensor, atual_c, critica_c)

    return _unavailable_temp()


def compute_overall_status(snapshot: dict[str, Any]) -> str:
    """Retorna a pior faixa entre os blocos disponiveis (critico > atencao > normal)."""
    faixas: list[str] = []
    for key in ("cpu", "memoria", "disco", "temperatura"):
        block = snapshot.get(key)
        if isinstance(block, dict) and block.get("disponivel") is True:
            faixas.append(str(block.get("faixa") or "normal"))
    for disk in snapshot.get("discos_extras") or []:
        if isinstance(disk, dict) and disk.get("disponivel") is True:
            faixas.append(str(disk.get("faixa") or "normal"))

    best = "normal"
    best_rank = FAIXA_RANK["normal"]
    for f in faixas:
        rank = FAIXA_RANK.get(f, 0)
        if rank > best_rank:
            best = f
            best_rank = rank
    return best


class MetricsCollector:
    """Thread coletora em background mantendo o ultimo snapshot em RAM."""

    def __init__(
        self,
        proc_path: str | None = None,
        sys_roots: tuple[str, ...] = ("/host/sys", "/sys"),
        root_disk_path: str = DEFAULT_DISK_PATH,
        extra_disks_env: str = "",
        interval_sec: float = DEFAULT_INTERVAL_SEC,
        warmup_sec: float = 0.15,
        stat_fn: Callable[[str], Any] = os.stat,
        statvfs_fn: Callable[[str], Any] = os.statvfs,
        cpu_count_fn: Callable[[], int | None] = os.cpu_count,
        clock_fn: Callable[[], float] = time.monotonic,
        now_utc_fn: Callable[[], datetime.datetime] | None = None,
    ) -> None:
        if proc_path is None:
            proc_path = "/host/proc" if os.path.isfile("/host/proc/stat") else "/proc"
        self.proc_path = proc_path
        self.sys_roots = sys_roots
        self.root_disk_path = root_disk_path
        self.extra_disks = parse_extra_disks_env(extra_disks_env)
        self.interval_sec = max(0.5, float(interval_sec))
        self.warmup_sec = max(0.0, float(warmup_sec))
        self._stat = stat_fn
        self._statvfs = statvfs_fn
        self._cpu_count = cpu_count_fn
        self._clock = clock_fn
        self._now_utc = now_utc_fn or (lambda: datetime.datetime.now(datetime.timezone.utc))

        self._lock = threading.Lock()
        self._stop_event = threading.Event()
        self._thread: threading.Thread | None = None
        self._prev_cpu: tuple[int, int] | None = None
        self._snapshot: dict[str, Any] | None = None
        self._collected_monotonic: float = 0.0

    def _resolve_root_disk_path(self) -> str:
        if self.root_disk_path:
            try:
                self._stat(self.root_disk_path)
                return self.root_disk_path
            except OSError:
                pass
        return "/"

    def _collect_servidor(self) -> dict[str, Any]:
        uptime_seg: int | None = None
        uptime_texto: str | None = None
        raw_uptime = _read_text_file(os.path.join(self.proc_path, "uptime"))
        if raw_uptime:
            parts = raw_uptime.split()
            if parts:
                try:
                    val = float(parts[0])
                    if math.isfinite(val) and val >= 0:
                        uptime_seg = int(val)
                        uptime_texto = format_uptime(uptime_seg)
                except ValueError:
                    pass

        load_1m: float | None = None
        raw_load = _read_text_file(os.path.join(self.proc_path, "loadavg"))
        if raw_load:
            parts = raw_load.split()
            if parts:
                try:
                    val = float(parts[0])
                    if math.isfinite(val) and val >= 0:
                        load_1m = round(val, 2)
                except ValueError:
                    pass

        return {
            "uptime_seg": uptime_seg,
            "uptime_texto": uptime_texto,
            "load_1m": load_1m,
        }

    def _collect_cpu(self) -> dict[str, Any]:
        nucleos = self._cpu_count()
        raw_stat = _read_text_file(os.path.join(self.proc_path, "stat"))
        if not raw_stat:
            return {
                "disponivel": False,
                "uso_pct": None,
                "nucleos": nucleos,
                "faixa": "indisponivel",
            }
        parsed = parse_proc_stat(raw_stat)
        if parsed is None:
            return {
                "disponivel": False,
                "uso_pct": None,
                "nucleos": nucleos,
                "faixa": "indisponivel",
            }
        idle_all, total, _ = parsed
        curr = (idle_all, total)
        uso_pct = compute_cpu_delta_pct(self._prev_cpu, curr)
        self._prev_cpu = curr
        return {
            "disponivel": True,
            "uso_pct": uso_pct,
            "nucleos": nucleos,
            "faixa": classify_cpu_or_mem(uso_pct),
        }

    def _collect_memoria(self) -> dict[str, Any]:
        raw_mem = _read_text_file(os.path.join(self.proc_path, "meminfo"))
        if not raw_mem:
            return {
                "disponivel": False,
                "usada_mb": None,
                "disponivel_mb": None,
                "total_mb": None,
                "uso_pct": None,
                "swap_usada_mb": None,
                "swap_total_mb": None,
                "swap_pct": None,
                "faixa": "indisponivel",
            }
        return parse_proc_meminfo(raw_mem)

    def _collect_disks(self) -> tuple[dict[str, Any], list[dict[str, Any]]]:
        resolved_root = self._resolve_root_disk_path()
        root_st_dev: int | None = None
        try:
            root_st_dev = self._stat(resolved_root).st_dev
        except OSError:
            root_st_dev = None

        try:
            root_vfs = self._statvfs(resolved_root)
            disco = compute_statvfs_metrics(root_vfs)
        except OSError:
            disco = {
                "disponivel": False,
                "usado_gb": None,
                "livre_gb": None,
                "total_gb": None,
                "uso_pct": None,
                "faixa": "indisponivel",
            }

        discos_extras: list[dict[str, Any]] = []
        for disk_id, disk_name, disk_path in self.extra_disks:
            unavailable_entry = {
                "id": disk_id,
                "nome": disk_name,
                "disponivel": False,
                "usado_gb": None,
                "livre_gb": None,
                "total_gb": None,
                "uso_pct": None,
                "faixa": "indisponivel",
            }
            try:
                extra_st = self._stat(disk_path)
            except OSError:
                discos_extras.append(unavailable_entry)
                continue

            if root_st_dev is not None and extra_st.st_dev == root_st_dev:
                discos_extras.append(unavailable_entry)
                continue

            try:
                extra_vfs = self._statvfs(disk_path)
            except OSError:
                discos_extras.append(unavailable_entry)
                continue

            metrics = compute_statvfs_metrics(extra_vfs)
            discos_extras.append(
                {
                    "id": disk_id,
                    "nome": disk_name,
                    **metrics,
                }
            )

        return disco, discos_extras

    def collect_once(self) -> dict[str, Any]:
        """Executa uma coleta completa e atualiza o snapshot em RAM."""
        servidor = self._collect_servidor()
        cpu = self._collect_cpu()
        memoria = self._collect_memoria()
        disco, discos_extras = self._collect_disks()
        temperatura = collect_temperature(self.sys_roots)

        snapshot: dict[str, Any] = {
            "ok": True,
            "coletado_em": self._now_utc().strftime("%Y-%m-%dT%H:%M:%SZ"),
            "idade_ms": 0,
            "status": "normal",
            "servidor": servidor,
            "cpu": cpu,
            "memoria": memoria,
            "disco": disco,
            "discos_extras": discos_extras,
            "temperatura": temperatura,
        }
        snapshot["status"] = compute_overall_status(snapshot)

        now_mono = float(self._clock())
        with self._lock:
            self._snapshot = snapshot
            self._collected_monotonic = now_mono
        return snapshot

    def start(self) -> None:
        """Faz amostra inicial de CPU + primeira coleta e inicia a thread daemon."""
        raw_stat = _read_text_file(os.path.join(self.proc_path, "stat"))
        if raw_stat:
            parsed = parse_proc_stat(raw_stat)
            if parsed is not None:
                self._prev_cpu = (parsed[0], parsed[1])
                if self.warmup_sec > 0:
                    time.sleep(self.warmup_sec)

        self.collect_once()
        self._stop_event.clear()
        self._thread = threading.Thread(
            target=self._run_loop,
            name="ata-metrics-collector",
            daemon=True,
        )
        self._thread.start()

    def stop(self) -> None:
        self._stop_event.set()
        if self._thread is not None and self._thread.is_alive():
            self._thread.join(timeout=3.0)

    def _run_loop(self) -> None:
        while not self._stop_event.wait(self.interval_sec):
            try:
                self.collect_once()
            except Exception as exc:
                log_event("error", "collector_error", error_type=type(exc).__name__)

    def get_snapshot(self) -> dict[str, Any]:
        with self._lock:
            if self._snapshot is not None:
                snap = dict(self._snapshot)
                age_ms = max(0, int((float(self._clock()) - self._collected_monotonic) * 1000))
                snap["idade_ms"] = age_ms
                return snap
        return self.collect_once()


# ---------------------------------------------------------------------------
# Servidor HTTP multithreaded
# ---------------------------------------------------------------------------


class MetricsHTTPServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True
    request_queue_size = 32

    _SERVICE_UNAVAILABLE_BODY = json.dumps(
        {
            "ok": False,
            "codigo": "SERVICE_UNAVAILABLE",
            "erro": "Serviço temporariamente sobrecarregado. Tente novamente em instantes.",
        },
        ensure_ascii=False,
        separators=(",", ":"),
    ).encode("utf-8")
    _SERVICE_UNAVAILABLE_RESPONSE = (
        b"HTTP/1.1 503 Service Unavailable\r\n"
        b"Content-Type: application/json; charset=utf-8\r\n"
        b"Cache-Control: no-store\r\n"
        b"CDN-Cache-Control: no-store\r\n"
        b"Pragma: no-cache\r\n"
        b"X-Content-Type-Options: nosniff\r\n"
        b"Retry-After: 2\r\n"
        + f"Content-Length: {len(_SERVICE_UNAVAILABLE_BODY)}\r\n".encode("ascii")
        + b"Connection: close\r\n\r\n"
        + _SERVICE_UNAVAILABLE_BODY
    )

    def __init__(
        self,
        server_address: tuple[str, int],
        collector: MetricsCollector,
        user_store: UserStore,
        auth_secret_fn: Callable[[], str],
        rate_limiter: SlidingWindowRateLimiter,
        now_fn: Callable[[], float] = time.time,
        max_concurrency: int = DEFAULT_MAX_CONCURRENCY,
    ) -> None:
        self.collector = collector
        self.user_store = user_store
        self.auth_secret_fn = auth_secret_fn
        self.rate_limiter = rate_limiter
        self.now_fn = now_fn
        self._concurrency_sem = threading.Semaphore(max(1, int(max_concurrency)))
        super().__init__(server_address, MetricsRequestHandler)

    def process_request(self, request: Any, client_address: Any) -> None:
        if not self._concurrency_sem.acquire(blocking=False):
            try:
                request.setblocking(False)
                try:
                    request.recv(4096)
                except OSError:
                    pass
                request.settimeout(1.0)
                request.sendall(self._SERVICE_UNAVAILABLE_RESPONSE)
            except OSError:
                pass
            finally:
                self.shutdown_request(request)
            return
        try:
            super().process_request(request, client_address)
        except Exception:
            self._concurrency_sem.release()
            self.shutdown_request(request)
            raise

    def process_request_thread(self, request: Any, client_address: Any) -> None:
        try:
            super().process_request_thread(request, client_address)
        finally:
            self._concurrency_sem.release()


class MetricsRequestHandler(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    timeout = 4

    def version_string(self) -> str:
        return ""

    def send_response(self, code: int, message: str | None = None) -> None:
        """Sobrescreve send_response para nao emitir header Server (fingerprint)."""
        self.send_response_only(code, message)
        self.send_header("Date", self.date_time_string())

    def log_message(self, format: str, *args: Any) -> None:
        """Silencia logs repetitivos de polling e evita vazar headers/tokens."""
        return

    def _client_ip(self) -> str:
        xff = self.headers.get("X-Forwarded-For", "").strip()
        if xff:
            parts = [p.strip() for p in xff.split(",") if p.strip()]
            if parts:
                return parts[-1][:64]
        addr = self.client_address[0] if self.client_address else "unknown"
        return str(addr)[:64]

    def _send_json(
        self,
        status: int,
        payload: dict[str, Any],
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Cache-Control", "no-store")
        self.send_header("CDN-Cache-Control", "no-store")
        self.send_header("Pragma", "no-cache")
        self.send_header("X-Content-Type-Options", "nosniff")
        if extra_headers:
            for k, v in extra_headers.items():
                self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _send_error_json(
        self,
        status: int,
        code: str,
        message: str,
        extra_headers: dict[str, str] | None = None,
    ) -> None:
        self._send_json(
            status,
            {"ok": False, "codigo": code, "erro": message},
            extra_headers=extra_headers,
        )

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        """Evita respostas HTML padrao do BaseHTTPRequestHandler."""
        if code == 501:
            self._send_error_json(
                405,
                "METHOD_NOT_ALLOWED",
                "Método HTTP não permitido.",
                extra_headers={"Allow": "GET"},
            )
            return
        self._send_error_json(code, "HTTP_ERROR", "Requisição inválida.")

    def _route_path(self) -> str:
        return urllib.parse.urlsplit(self.path).path

    def _dispatch(self) -> None:
        try:
            path = self._route_path()
            is_health = path == "/healthz"
            is_metrics = path in ("/api/sistema", "/sistema")

            if not is_health and not is_metrics:
                self._send_error_json(404, "NOT_FOUND", "Rota não encontrada.")
                return

            if self.command != "GET":
                self._send_error_json(
                    405,
                    "METHOD_NOT_ALLOWED",
                    "Método HTTP não permitido. Use GET.",
                    extra_headers={"Allow": "GET"},
                )
                return

            if is_health:
                self._send_json(200, {"ok": True})
                return

            srv: MetricsHTTPServer = self.server  # type: ignore[assignment]
            auth = verify_admin_request(
                auth_header=self.headers.get("Authorization"),
                auth_secret=srv.auth_secret_fn(),
                user_store=srv.user_store,
                now_fn=srv.now_fn,
            )

            if not auth.ok:
                if auth.status != 500:
                    allowed, retry_after = srv.rate_limiter.allow(f"unauth:{self._client_ip()}")
                    if not allowed:
                        self._send_error_json(
                            429,
                            "RATE_LIMITED",
                            "Limite de requisições excedido. Aguarde alguns segundos.",
                            extra_headers={"Retry-After": str(retry_after)},
                        )
                        return
                self._send_error_json(auth.status, auth.code, auth.message)
                return

            rate_key = f"user:{auth.username or self._client_ip()}"
            allowed, retry_after = srv.rate_limiter.allow(rate_key)
            if not allowed:
                self._send_error_json(
                    429,
                    "RATE_LIMITED",
                    "Limite de requisições excedido. Aguarde alguns segundos.",
                    extra_headers={"Retry-After": str(retry_after)},
                )
                return

            snapshot = srv.collector.get_snapshot()
            self._send_json(200, snapshot)
        except Exception as exc:
            log_event("error", "request_error", error_type=type(exc).__name__)
            try:
                self._send_error_json(500, "INTERNAL_ERROR", "Erro interno ao processar telemetria.")
            except OSError:
                pass

    def do_GET(self) -> None:
        self._dispatch()

    def do_POST(self) -> None:
        self._dispatch()

    def do_PUT(self) -> None:
        self._dispatch()

    def do_PATCH(self) -> None:
        self._dispatch()

    def do_DELETE(self) -> None:
        self._dispatch()

    def do_OPTIONS(self) -> None:
        self._dispatch()

    def do_HEAD(self) -> None:
        self._dispatch()


def _parse_int_env(name: str, default: int) -> int:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        return int(raw)
    except ValueError:
        log_event("warning", "invalid_env_int", var=name, fallback=default)
        return default


def _parse_float_env(name: str, default: float) -> float:
    raw = os.environ.get(name, "").strip()
    if not raw:
        return default
    try:
        val = float(raw)
        return val if math.isfinite(val) and val > 0 else default
    except ValueError:
        log_event("warning", "invalid_env_float", var=name, fallback=default)
        return default


def create_server_from_env() -> tuple[MetricsHTTPServer, MetricsCollector]:
    host = os.environ.get("METRICS_HOST", DEFAULT_HOST).strip() or DEFAULT_HOST
    port = _parse_int_env("METRICS_PORT", DEFAULT_PORT)
    users_path = os.environ.get("METRICS_USERS_PATH", DEFAULT_USERS_PATH).strip() or DEFAULT_USERS_PATH
    disk_path = os.environ.get("METRICS_DISK_PATH", DEFAULT_DISK_PATH).strip() or DEFAULT_DISK_PATH
    proc_path = os.environ.get("METRICS_PROC_PATH", "").strip() or None
    extra_disks_env = os.environ.get("METRICS_EXTRA_DISKS", "")
    interval_sec = _parse_float_env("METRICS_INTERVAL_SEC", DEFAULT_INTERVAL_SEC)
    rate_limit_max = _parse_int_env("METRICS_RATE_LIMIT_MAX", DEFAULT_RATE_LIMIT_MAX)
    rate_limit_window = _parse_float_env("METRICS_RATE_LIMIT_WINDOW_SEC", DEFAULT_RATE_LIMIT_WINDOW_SEC)

    collector = MetricsCollector(
        proc_path=proc_path,
        root_disk_path=disk_path,
        extra_disks_env=extra_disks_env,
        interval_sec=interval_sec,
    )
    user_store = UserStore(users_path)
    rate_limiter = SlidingWindowRateLimiter(
        max_requests=rate_limit_max,
        window_sec=rate_limit_window,
    )
    server = MetricsHTTPServer(
        server_address=(host, port),
        collector=collector,
        user_store=user_store,
        auth_secret_fn=lambda: os.environ.get("ATA_AUTH_SECRET", ""),
        rate_limiter=rate_limiter,
    )
    return server, collector


def main() -> int:
    server, collector = create_server_from_env()
    collector.start()

    def _handle_signal(signum: int, _frame: Any) -> None:
        log_event("info", "shutdown_signal", signal=signum)
        threading.Thread(target=server.shutdown, daemon=True).start()

    signal.signal(signal.SIGTERM, _handle_signal)
    signal.signal(signal.SIGINT, _handle_signal)

    host, port = server.server_address[:2]
    log_event(
        "info",
        "server_started",
        host=host,
        port=port,
        extra_disks=len(collector.extra_disks),
        auth_configured=bool(os.environ.get("ATA_AUTH_SECRET", "").strip()),
    )

    try:
        server.serve_forever(poll_interval=0.5)
    finally:
        collector.stop()
        server.server_close()
        log_event("info", "server_stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
