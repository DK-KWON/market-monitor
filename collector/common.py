"""공통 유틸: 경로, 시간대, JSON 저장."""
from __future__ import annotations

import json
import math
import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

KST = timezone(timedelta(hours=9))
ROOT = Path(__file__).resolve().parent.parent

# STORE: 실행 사이에 유지되는 저장소 (Actions 에서는 store 브랜치를 여기에 체크아웃)
STORE = Path(os.environ.get("STORE_DIR", ROOT / "store"))
PANEL = STORE / "panel"          # 종목 일별 패널 (parquet)
OUT = STORE / "out"              # 사이트에 배포할 JSON (매 실행마다 site/data 로 복사)


def now_kst() -> datetime:
    return datetime.now(KST)


def env(name: str, default: str | None = None) -> str | None:
    v = os.environ.get(name, default)
    return v if v not in ("", None) else default


def _clean(x):
    """NaN/inf → None, numpy 타입 → 파이썬 기본 타입."""
    if isinstance(x, dict):
        return {str(k): _clean(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_clean(v) for v in x]
    if hasattr(x, "item") and not isinstance(x, (str, bytes)):
        try:
            x = x.item()
        except (ValueError, AttributeError):
            pass
    if isinstance(x, float):
        if math.isnan(x) or math.isinf(x):
            return None
        return round(x, 4)
    return x


CACHE = STORE / "cache"         # 배포하지 않는 내부 캐시 (이름이 "_" 로 시작하는 파일)


def _path(name: str) -> Path:
    return (CACHE if name.startswith("_") else OUT) / name


def write_json(name: str, data) -> Path:
    p = _path(name)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(_clean(data), ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    return p


def read_json(name: str, default=None):
    p = _path(name)
    if not p.exists():
        return default
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        return default


def log(*a):
    print(f"[{now_kst():%H:%M:%S}]", *a, flush=True)
