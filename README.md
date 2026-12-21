# S&P 500 — 2026 Intraday High Drawdown Dashboard

Interactive HTML dashboard powered by a local Python + `yfinance` backend that tracks S&P 500 stocks trading below their highest **2026 YTD intraday price** (`High` since January 1, 2026).

**Live GitHub Pages Demo:** https://golocotv.github.io/marketwatch/

## Quick Start (Local Server with Live Refresh)

```bash
cd stock-drawdown-dashboard
.venv/bin/python server.py --open
```

Then open `http://127.0.0.1:8080` in your browser.

## Refresh Data from the CLI (Optional)

You can also refresh the cached dataset directly from the command line (or use the **Refresh Data** button in the dashboard):

```bash
cd stock-drawdown-dashboard
.venv/bin/python fetch_data.py
```

## Features

- **2026 YTD Intraday Peak Tracking**: Computes each S&P 500 stock's highest daily `High` since `2026-01-01`, the peak date, and percentage drop to the latest price.
- **Interactive Drawdown Threshold**: Smooth range slider, exact percentage input, and quick preset pills (`All`, `≥10%`, `≥15%`, `≥20%`, `≥30%`, `≥40%`, `≥50%`).
- **Search & GICS Sector Filters**: Instant filtering by ticker, company name, sub-industry, or sector.
- **Sortable Table & Stock Detail Modal**: Click any column header to sort; click any row to view its 2026 price trajectory against its intraday peak.
- **CSV Export & Light/Dark Theme**: Export the currently filtered view to CSV and switch between light and dark themes.
