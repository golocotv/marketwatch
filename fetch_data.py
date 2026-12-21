#!/usr/bin/env python3
"""Fetch S&P 500 2026 YTD intraday highs and current drawdowns via Yahoo Finance."""

from __future__ import annotations

import argparse
import csv
import io
import json
import math
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable

import pandas as pd
import requests
import yfinance as yf
from bs4 import BeautifulSoup

BASE_DIR = Path(__file__).resolve().parent
DATA_DIR = BASE_DIR / "data"
CONSTITUENTS_CACHE = DATA_DIR / "constituents.json"
OUTPUT_JSON = DATA_DIR / "stocks_data.json"
OUTPUT_JS = DATA_DIR / "stocks_data.js"

START_DATE = "2026-01-01"
WIKIPEDIA_URL = "https://en.wikipedia.org/wiki/List_of_S%26P_500_companies"
GITHUB_CSV_URL = (
    "https://raw.githubusercontent.com/datasets/s-and-p-500-companies/main/data/constituents.csv"
)
HTTP_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"
    )
}

ProgressCallback = Callable[[int, int, str], None]


def to_yf_symbol(symbol: str) -> str:
    """Convert S&P 500 ticker format (e.g., BRK.B) to Yahoo Finance format (BRK-B)."""
    return symbol.strip().upper().replace(".", "-")


def _fetch_from_wikipedia() -> list[dict[str, str]]:
    resp = requests.get(WIKIPEDIA_URL, headers=HTTP_HEADERS, timeout=20)
    resp.raise_for_status()
    soup = BeautifulSoup(resp.text, "lxml")
    table = soup.find("table", {"id": "constituents"}) or soup.find("table", class_="wikitable")
    if table is None:
        raise ValueError("Could not find S&P 500 constituents table on Wikipedia")

    rows: list[dict[str, str]] = []
    for tr in table.find_all("tr")[1:]:
        cols = [td.get_text(" ", strip=True) for td in tr.find_all(["td", "th"])]
        if len(cols) < 4:
            continue
        symbol = cols[0].strip()
        if not symbol:
            continue
        rows.append(
            {
                "symbol": symbol,
                "yf_symbol": to_yf_symbol(symbol),
                "name": cols[1].strip(),
                "sector": cols[2].strip() or "Other",
                "sub_industry": cols[3].strip() or "",
            }
        )
    if len(rows) < 400:
        raise ValueError(f"Unexpectedly small S&P 500 table ({len(rows)} rows)")
    return rows


def _fetch_from_github_csv() -> list[dict[str, str]]:
    resp = requests.get(GITHUB_CSV_URL, headers=HTTP_HEADERS, timeout=20)
    resp.raise_for_status()
    reader = csv.DictReader(io.StringIO(resp.text))
    rows: list[dict[str, str]] = []
    for rec in reader:
        symbol = (rec.get("Symbol") or "").strip()
        if not symbol:
            continue
        rows.append(
            {
                "symbol": symbol,
                "yf_symbol": to_yf_symbol(symbol),
                "name": (rec.get("Security") or rec.get("Name") or symbol).strip(),
                "sector": (rec.get("GICS Sector") or rec.get("Sector") or "Other").strip(),
                "sub_industry": (rec.get("GICS Sub-Industry") or "").strip(),
            }
        )
    if len(rows) < 400:
        raise ValueError(f"Unexpectedly small GitHub CSV ({len(rows)} rows)")
    return rows


def get_sp500_constituents(force_refresh: bool = False) -> list[dict[str, str]]:
    """Return current S&P 500 constituents, with local caching and fallback."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    if not force_refresh and CONSTITUENTS_CACHE.exists():
        age_seconds = time.time() - CONSTITUENTS_CACHE.stat().st_mtime
        if age_seconds < 7 * 86400:
            cached = json.loads(CONSTITUENTS_CACHE.read_text(encoding="utf-8"))
            if isinstance(cached, list) and len(cached) >= 400:
                return cached

    errors: list[str] = []
    for source_name, fn in (
        ("Wikipedia", _fetch_from_wikipedia),
        ("GitHub dataset", _fetch_from_github_csv),
    ):
        try:
            items = fn()
            CONSTITUENTS_CACHE.write_text(
                json.dumps(items, indent=2), encoding="utf-8"
            )
            return items
        except Exception as exc:  # noqa: BLE001
            errors.append(f"{source_name}: {exc}")

    if CONSTITUENTS_CACHE.exists():
        return json.loads(CONSTITUENTS_CACHE.read_text(encoding="utf-8"))

    raise RuntimeError(
        "Failed to load S&P 500 constituents from all sources: " + "; ".join(errors)
    )


def _extract_ticker_df(batch_df: pd.DataFrame, yf_symbol: str, batch_size: int) -> pd.DataFrame | None:
    if batch_df is None or batch_df.empty:
        return None
    if isinstance(batch_df.columns, pd.MultiIndex):
        level0 = batch_df.columns.get_level_values(0)
        if yf_symbol in level0:
            return batch_df[yf_symbol].copy()
        level1 = batch_df.columns.get_level_values(1)
        if yf_symbol in level1:
            return batch_df.xs(yf_symbol, axis=1, level=1).copy()
        return None
    if batch_size == 1:
        return batch_df.copy()
    return None


def _downsample_series(
    dates: list[str],
    closes: list[float],
    highs: list[float],
    peak_idx: int,
    max_points: int = 48,
) -> list[list[Any]]:
    n = len(dates)
    if n <= max_points:
        indices = list(range(n))
    else:
        step = (n - 1) / (max_points - 1)
        chosen = {round(i * step) for i in range(max_points)}
        chosen.add(0)
        chosen.add(n - 1)
        chosen.add(peak_idx)
        indices = sorted(i for i in chosen if 0 <= i < n)

    return [
        [dates[i], round(closes[i], 2), round(highs[i], 2)]
        for i in indices
    ]


def _process_ticker(meta: dict[str, str], df: pd.DataFrame | None) -> dict[str, Any] | None:
    if df is None or df.empty:
        return None

    required = {"High", "Close"}
    if not required.issubset(df.columns):
        return None

    clean = df.dropna(subset=["High", "Close"]).copy()
    if clean.empty:
        return None

    # Filter strictly to >= START_DATE in case timezone offsets include Dec 31, 2025
    clean = clean[clean.index >= pd.Timestamp(START_DATE)]
    if clean.empty:
        return None

    highs = pd.to_numeric(clean["High"], errors="coerce")
    closes = pd.to_numeric(clean["Close"], errors="coerce")
    lows = pd.to_numeric(clean["Low"], errors="coerce") if "Low" in clean.columns else closes
    opens = pd.to_numeric(clean["Open"], errors="coerce") if "Open" in clean.columns else closes
    volumes = pd.to_numeric(clean["Volume"], errors="coerce") if "Volume" in clean.columns else None

    valid_mask = highs.notna() & closes.notna() & (highs > 0) & (closes > 0)
    clean = clean[valid_mask]
    highs = highs[valid_mask]
    closes = closes[valid_mask]
    lows = lows[valid_mask]
    opens = opens[valid_mask]
    if volumes is not None:
        volumes = volumes[valid_mask]

    if clean.empty:
        return None

    peak_ts = highs.idxmax()
    peak_pos = int(clean.index.get_loc(peak_ts)) if isinstance(clean.index.get_loc(peak_ts), (int,)) else 0
    ytd_high = float(highs.iloc[peak_pos])
    current_price = float(closes.iloc[-1])
    last_ts = clean.index[-1]

    # Guard against rare feed quirks where Close slightly exceeds reported High
    if current_price > ytd_high:
        ytd_high = current_price
        peak_ts = last_ts
        peak_pos = len(clean) - 1

    if not math.isfinite(ytd_high) or not math.isfinite(current_price) or ytd_high <= 0:
        return None

    drop_pct = max(0.0, ((ytd_high - current_price) / ytd_high) * 100.0)
    drawdown_pct = -drop_pct

    first_ref = float(opens.iloc[0]) if pd.notna(opens.iloc[0]) and opens.iloc[0] > 0 else float(closes.iloc[0])
    ytd_return_pct = ((current_price - first_ref) / first_ref) * 100.0 if first_ref > 0 else 0.0

    valid_lows = lows.dropna()
    ytd_low = float(valid_lows.min()) if not valid_lows.empty else current_price

    latest_volume = 0
    if volumes is not None and not volumes.dropna().empty:
        v = float(volumes.dropna().iloc[-1])
        if math.isfinite(v) and v >= 0:
            latest_volume = int(v)

    peak_date_str = pd.Timestamp(peak_ts).strftime("%Y-%m-%d")
    last_date_str = pd.Timestamp(last_ts).strftime("%Y-%m-%d")
    days_since_high = max(0, (pd.Timestamp(last_ts) - pd.Timestamp(peak_ts)).days)

    date_strs = [pd.Timestamp(ts).strftime("%Y-%m-%d") for ts in clean.index]
    series = _downsample_series(
        date_strs,
        [float(x) for x in closes.tolist()],
        [float(x) for x in highs.tolist()],
        peak_pos,
    )

    return {
        "symbol": meta["symbol"],
        "yf_symbol": meta["yf_symbol"],
        "name": meta["name"],
        "sector": meta["sector"],
        "sub_industry": meta.get("sub_industry", ""),
        "current_price": round(current_price, 2),
        "ytd_intraday_high": round(ytd_high, 2),
        "ytd_high_date": peak_date_str,
        "ytd_low": round(ytd_low, 2),
        "drop_pct": round(drop_pct, 2),
        "drawdown_pct": round(drawdown_pct, 2),
        "ytd_return_pct": round(ytd_return_pct, 2),
        "days_since_high": days_since_high,
        "last_trade_date": last_date_str,
        "volume": latest_volume,
        "series": series,
    }


def fetch_sp500_drawdowns(
    batch_size: int = 80,
    limit: int | None = None,
    force_constituents: bool = False,
    progress_callback: ProgressCallback | None = None,
) -> dict[str, Any]:
    """Download 2026 daily data for S&P 500 stocks and write JSON + JS snapshots."""
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    started_at = time.time()

    if progress_callback:
        progress_callback(0, 1, "Loading S&P 500 constituents list…")

    constituents = get_sp500_constituents(force_refresh=force_constituents)
    if limit is not None and limit > 0:
        constituents = constituents[:limit]

    total = len(constituents)
    stocks: list[dict[str, Any]] = []
    failed: list[str] = []

    completed = 0
    for start_idx in range(0, total, batch_size):
        chunk = constituents[start_idx : start_idx + batch_size]
        yf_symbols = [c["yf_symbol"] for c in chunk]

        if progress_callback:
            progress_callback(
                completed,
                total,
                f"Downloading prices {start_idx + 1}–{min(start_idx + len(chunk), total)} of {total}…",
            )

        try:
            batch_df = yf.download(
                tickers=yf_symbols,
                start=START_DATE,
                interval="1d",
                auto_adjust=False,
                group_by="ticker",
                threads=True,
                progress=False,
            )
        except Exception:  # noqa: BLE001
            batch_df = None

        for meta in chunk:
            ticker_df = _extract_ticker_df(batch_df, meta["yf_symbol"], len(chunk))
            record = _process_ticker(meta, ticker_df)
            if record is not None:
                stocks.append(record)
            else:
                failed.append(meta["symbol"])

        completed += len(chunk)
        if progress_callback:
            progress_callback(
                completed,
                total,
                f"Processed {completed} of {total} tickers ({len(stocks)} loaded)…",
            )

    # Sort deepest drawdown first
    stocks.sort(key=lambda item: (-item["drop_pct"], item["symbol"]))

    sectors = sorted({s["sector"] for s in stocks if s.get("sector")})
    latest_market_date = max((s["last_trade_date"] for s in stocks), default="")

    payload: dict[str, Any] = {
        "meta": {
            "generated_at": datetime.now(timezone.utc).isoformat(),
            "start_date": START_DATE,
            "latest_market_date": latest_market_date,
            "universe": "S&P 500",
            "total_constituents": total,
            "loaded_count": len(stocks),
            "failed_count": len(failed),
            "failed_tickers": failed,
            "duration_seconds": round(time.time() - started_at, 1),
            "sectors": sectors,
        },
        "stocks": stocks,
    }

    OUTPUT_JSON.write_text(json.dumps(payload, separators=(",", ":")), encoding="utf-8")
    OUTPUT_JS.write_text(
        "window.__STOCKS_DATA__ = " + json.dumps(payload, separators=(",", ":")) + ";\n",
        encoding="utf-8",
    )

    if progress_callback:
        progress_callback(total, total, f"Done! Loaded {len(stocks)} S&P 500 stocks.")

    return payload


def main() -> None:
    parser = argparse.ArgumentParser(
        description="Fetch 2026 YTD intraday highs and drawdowns for S&P 500 stocks."
    )
    parser.add_argument("--batch-size", type=int, default=80, help="Tickers per yfinance batch")
    parser.add_argument("--limit", type=int, default=None, help="Optional limit for quick testing")
    parser.add_argument(
        "--refresh-constituents",
        action="store_true",
        help="Force re-downloading S&P 500 constituents list",
    )
    args = parser.parse_args()

    def _print_progress(done: int, total: int, message: str) -> None:
        print(f"[{done}/{total}] {message}", flush=True)

    result = fetch_sp500_drawdowns(
        batch_size=args.batch_size,
        limit=args.limit,
        force_constituents=args.refresh_constituents,
        progress_callback=_print_progress,
    )
    meta = result["meta"]
    print(
        f"Saved {meta['loaded_count']}/{meta['total_constituents']} stocks "
        f"in {meta['duration_seconds']}s -> {OUTPUT_JSON}"
    )


if __name__ == "__main__":
    main()
