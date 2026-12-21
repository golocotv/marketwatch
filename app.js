(() => {
  "use strict";

  const state = {
    meta: null,
    stocks: [],
    threshold: 20,
    search: "",
    sector: "ALL",
    sortCol: "drop_pct",
    sortDir: "descending",
    rowMap: new Map(), // symbol -> <tr>
    pollTimer: null,
  };

  const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });
  const priceFmt = new Intl.NumberFormat("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
  const intFmt = new Intl.NumberFormat("en-US");

  // DOM references
  const els = {
    metaSummary: document.getElementById("meta-summary"),
    statusDot: document.querySelector(".status-dot"),
    refreshBtn: document.getElementById("refresh-btn"),
    refreshBtnLabel: document.getElementById("refresh-btn-label"),
    exportBtn: document.getElementById("export-btn"),
    themeToggle: document.getElementById("theme-toggle"),
    themeIcon: document.getElementById("theme-icon"),
    progressBanner: document.getElementById("progress-banner"),
    progressMessage: document.getElementById("progress-message"),
    progressCount: document.getElementById("progress-count"),
    progressBar: document.getElementById("refresh-progress"),
    errorBanner: document.getElementById("error-banner"),
    errorMessage: document.getElementById("error-message"),
    slider: document.getElementById("threshold-slider"),
    numberInput: document.getElementById("threshold-number"),
    presetButtons: [...document.querySelectorAll(".preset-btn")],
    searchInput: document.getElementById("search-input"),
    sectorSelect: document.getElementById("sector-select"),
    resetBtn: document.getElementById("reset-filters-btn"),
    kpiCount: document.getElementById("kpi-count"),
    kpiCountSub: document.getElementById("kpi-count-sub"),
    kpiAvgDrop: document.getElementById("kpi-avg-drop"),
    kpiAvgSub: document.getElementById("kpi-avg-sub"),
    kpiMaxDrop: document.getElementById("kpi-max-drop"),
    kpiMaxSub: document.getElementById("kpi-max-sub"),
    kpiWorstSector: document.getElementById("kpi-worst-sector"),
    kpiWorstSectorSub: document.getElementById("kpi-worst-sector-sub"),
    visibleCountPill: document.getElementById("visible-count-pill"),
    tableStatus: document.getElementById("table-status"),
    table: document.getElementById("stocks-table"),
    tbody: document.getElementById("stocks-tbody"),
    emptyState: document.getElementById("empty-state"),
    dialog: document.getElementById("stock-dialog"),
    dialogClose: document.getElementById("dialog-close"),
    dialogTicker: document.getElementById("dialog-ticker"),
    dialogSector: document.getElementById("dialog-sector"),
    dialogTitle: document.getElementById("dialog-title"),
    dialogSubIndustry: document.getElementById("dialog-sub-industry"),
    dialogStats: document.getElementById("dialog-stats"),
    dialogChart: document.getElementById("dialog-chart-container"),
    dialogAsof: document.getElementById("dialog-asof"),
    dialogYahooLink: document.getElementById("dialog-yahoo-link"),
  };

  /* ---------------- Theme Management ---------------- */
  function initTheme() {
    const mediaQuery = window.matchMedia("(prefers-color-scheme: dark)");
    const saved = localStorage.getItem("sp500-drawdown-theme");
    if (saved === "light" || saved === "dark") {
      document.documentElement.setAttribute("data-theme", saved);
    }
    updateThemeIcon();
    mediaQuery.addEventListener("change", updateThemeIcon);
    els.themeToggle.addEventListener("click", () => {
      const current = document.documentElement.getAttribute("data-theme");
      const effectiveDark = current ? current === "dark" : mediaQuery.matches;
      const next = effectiveDark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      localStorage.setItem("sp500-drawdown-theme", next);
      updateThemeIcon();
    });
  }

  function updateThemeIcon() {
    const current = document.documentElement.getAttribute("data-theme");
    const prefersDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const isDark = current ? current === "dark" : prefersDark;
    els.themeIcon.textContent = isDark ? "☀" : "☾";
    els.themeToggle.title = isDark ? "Switch to light theme" : "Switch to dark theme";
  }

  /* ---------------- Slider & Filter Controls ---------------- */
  function syncSliderVisuals() {
    const min = Number(els.slider.min) || 0;
    const max = Number(els.slider.max) || 75;
    const clamped = Math.min(max, Math.max(min, state.threshold));
    els.slider.value = String(clamped);
    els.slider.style.setProperty("--attr-min", String(min));
    els.slider.style.setProperty("--attr-max", String(max));
    els.slider.style.setProperty("--control-value", String(clamped));
    els.slider.setAttribute(
      "aria-valuetext",
      `At least ${state.threshold} percent down from 2026 intraday high`
    );
  }

  function setThreshold(val, syncNumberInput = true) {
    const numeric = Number.isFinite(val) ? Math.max(0, Math.min(95, val)) : 0;
    state.threshold = Math.round(numeric * 10) / 10;
    if (syncNumberInput) {
      els.numberInput.value = String(state.threshold);
    }
    syncSliderVisuals();

    for (const btn of els.presetButtons) {
      const target = Number(btn.dataset.threshold);
      btn.classList.toggle("is-active", Math.abs(target - state.threshold) < 0.01);
    }

    applyFiltersAndSort();
  }

  /* ---------------- Sparkline & Detail Charts ---------------- */
  function buildSparklineSvg(stock) {
    const pts = stock.series || [];
    if (pts.length < 2) {
      return `<svg class="sparkline-svg" viewBox="0 0 96 28" aria-hidden="true"></svg>`;
    }

    const width = 96;
    const height = 28;
    const padX = 3;
    const padY = 4;

    let minVal = Infinity;
    let maxVal = -Infinity;
    let peakIdx = 0;
    for (let i = 0; i < pts.length; i++) {
      const close = pts[i][1];
      const high = pts[i][2];
      if (close < minVal) minVal = close;
      if (high > maxVal) {
        maxVal = high;
        peakIdx = i;
      }
    }
    const span = Math.max(maxVal - minVal, 0.01);
    const mapX = (i) => padX + (i / (pts.length - 1)) * (width - padX * 2);
    const mapY = (v) => padY + (1 - (v - minVal) / span) * (height - padY * 2);

    const pathD = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${mapX(i).toFixed(1)},${mapY(p[1]).toFixed(1)}`)
      .join(" ");

    const peakX = mapX(peakIdx).toFixed(1);
    const peakY = mapY(maxVal).toFixed(1);
    const lastX = mapX(pts.length - 1).toFixed(1);
    const lastY = mapY(pts[pts.length - 1][1]).toFixed(1);
    const strokeColor = stock.drop_pct >= 20 ? "var(--danger)" : "var(--brand)";

    return `
      <svg class="sparkline-svg" viewBox="0 0 ${width} ${height}" aria-hidden="true">
        <line x1="${padX}" y1="${peakY}" x2="${width - padX}" y2="${peakY}"
              stroke="var(--danger)" stroke-opacity="0.3" stroke-dasharray="2 2" stroke-width="1" />
        <path d="${pathD}" fill="none" stroke="${strokeColor}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${peakX}" cy="${peakY}" r="2.4" fill="var(--danger)" />
        <circle cx="${lastX}" cy="${lastY}" r="2.2" fill="${strokeColor}" />
      </svg>
    `;
  }

  function renderDetailChart(stock) {
    const pts = stock.series || [];
    if (pts.length < 2) {
      els.dialogChart.innerHTML = `<p class="empty-desc">Not enough price points to render chart.</p>`;
      return;
    }

    const width = 660;
    const height = 220;
    const padL = 56;
    const padR = 16;
    const padT = 22;
    const padB = 28;
    const plotW = width - padL - padR;
    const plotH = height - padT - padB;

    let minVal = Infinity;
    let maxVal = stock.ytd_intraday_high;
    let peakIdx = 0;

    for (let i = 0; i < pts.length; i++) {
      const close = pts[i][1];
      const high = pts[i][2];
      if (close < minVal) minVal = close;
      if (high >= maxVal) {
        maxVal = high;
        peakIdx = i;
      }
    }
    if (stock.ytd_low && stock.ytd_low < minVal) {
      minVal = Math.min(minVal, stock.ytd_low);
    }

    const padVal = (maxVal - minVal) * 0.08 || 1;
    const yMin = Math.max(0, minVal - padVal);
    const yMax = maxVal + padVal;
    const ySpan = Math.max(yMax - yMin, 0.01);

    const mapX = (i) => padL + (i / (pts.length - 1)) * plotW;
    const mapY = (v) => padT + (1 - (v - yMin) / ySpan) * plotH;

    const closePath = pts
      .map((p, i) => `${i === 0 ? "M" : "L"}${mapX(i).toFixed(1)},${mapY(p[1]).toFixed(1)}`)
      .join(" ");

    const areaPath =
      `${closePath} L${mapX(pts.length - 1).toFixed(1)},${(padT + plotH).toFixed(1)} ` +
      `L${mapX(0).toFixed(1)},${(padT + plotH).toFixed(1)} Z`;

    const peakX = mapX(peakIdx);
    const peakY = mapY(stock.ytd_intraday_high);
    const lastX = mapX(pts.length - 1);
    const lastY = mapY(stock.current_price);

    // 4 horizontal gridlines
    const gridLines = [];
    for (let g = 0; g <= 3; g++) {
      const val = yMin + (g / 3) * ySpan;
      const y = mapY(val);
      gridLines.push(`
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${width - padR}" y2="${y.toFixed(1)}"
              stroke="var(--border)" stroke-width="1" />
        <text x="${padL - 8}" y="${(y + 4).toFixed(1)}" text-anchor="end"
              fill="var(--text-muted)" font-size="11" font-variant-numeric="tabular-nums">
          $${val.toFixed(val >= 100 ? 0 : 2)}
        </text>
      `);
    }

    // X-axis date ticks (start, mid, end)
    const tickIndices = [0, Math.floor((pts.length - 1) / 2), pts.length - 1];
    const xTicks = tickIndices
      .map((idx) => {
        const x = mapX(idx);
        const anchor = idx === 0 ? "start" : idx === pts.length - 1 ? "end" : "middle";
        return `<text x="${x.toFixed(1)}" y="${height - 6}" text-anchor="${anchor}"
                      fill="var(--text-muted)" font-size="11">${pts[idx][0]}</text>`;
      })
      .join("");

    const labelAnchor = peakX > width * 0.68 ? "end" : "start";
    const labelOffset = labelAnchor === "end" ? -8 : 8;

    els.dialogChart.innerHTML = `
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="2026 price chart for ${stock.symbol}">
        <defs>
          <linearGradient id="areaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--brand)" stop-opacity="0.22" />
            <stop offset="100%" stop-color="var(--brand)" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        ${gridLines.join("")}
        <line x1="${padL}" y1="${peakY.toFixed(1)}" x2="${width - padR}" y2="${peakY.toFixed(1)}"
              stroke="var(--danger)" stroke-dasharray="4 4" stroke-width="1.25" stroke-opacity="0.75" />
        <path d="${areaPath}" fill="url(#areaGrad)" />
        <path d="${closePath}" fill="none" stroke="var(--brand)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
        <circle cx="${peakX.toFixed(1)}" cy="${peakY.toFixed(1)}" r="4.5" fill="var(--danger)" stroke="var(--bg-surface)" stroke-width="1.5" />
        <text x="${(peakX + labelOffset).toFixed(1)}" y="${Math.max(14, peakY - 7).toFixed(1)}"
              text-anchor="${labelAnchor}" fill="var(--danger)" font-size="11.5" font-weight="700">
          Peak ${priceFmt.format(stock.ytd_intraday_high)} (${stock.ytd_high_date})
        </text>
        <circle cx="${lastX.toFixed(1)}" cy="${lastY.toFixed(1)}" r="4" fill="var(--brand)" stroke="var(--bg-surface)" stroke-width="1.5" />
        ${xTicks}
      </svg>
    `;
  }

  function openStockDialog(stock) {
    els.dialogTicker.textContent = stock.symbol;
    els.dialogSector.textContent = stock.sector;
    els.dialogTitle.textContent = stock.name;
    els.dialogSubIndustry.textContent = stock.sub_industry || "";

    const ytdClass = stock.ytd_return_pct >= 0 ? "success-text" : "danger-text";
    const ytdPrefix = stock.ytd_return_pct >= 0 ? "+" : "";

    els.dialogStats.innerHTML = `
      <div class="dialog-stat">
        <div class="dialog-stat-label">Drop from 2026 High</div>
        <div class="dialog-stat-val tabular danger-text">-${stock.drop_pct.toFixed(2)}%</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">Current Price</div>
        <div class="dialog-stat-val tabular">${priceFmt.format(stock.current_price)}</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">2026 Intraday High</div>
        <div class="dialog-stat-val tabular">${priceFmt.format(stock.ytd_intraday_high)}</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">Peak Date</div>
        <div class="dialog-stat-val tabular">${stock.ytd_high_date}</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">2026 YTD Return</div>
        <div class="dialog-stat-val tabular ${ytdClass}">${ytdPrefix}${stock.ytd_return_pct.toFixed(2)}%</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">2026 Intraday Low</div>
        <div class="dialog-stat-val tabular">${priceFmt.format(stock.ytd_low)}</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">Days Since High</div>
        <div class="dialog-stat-val tabular">${stock.days_since_high}d</div>
      </div>
      <div class="dialog-stat">
        <div class="dialog-stat-label">Latest Volume</div>
        <div class="dialog-stat-val tabular">${intFmt.format(stock.volume || 0)}</div>
      </div>
    `;

    renderDetailChart(stock);
    els.dialogAsof.textContent = `Latest trading session: ${stock.last_trade_date}`;
    els.dialogYahooLink.href = `https://finance.yahoo.com/quote/${encodeURIComponent(stock.yf_symbol || stock.symbol)}`;

    if (typeof els.dialog.showModal === "function") {
      els.dialog.showModal();
    } else {
      els.dialog.setAttribute("open", "");
    }
  }

  /* ---------------- Table Creation & Reordering ---------------- */
  function createRowElement(stock) {
    const tr = document.createElement("tr");
    tr.dataset.symbol = stock.symbol;
    tr.tabIndex = 0;

    const sevClass =
      stock.drop_pct >= 30 ? "sev-extreme" : stock.drop_pct >= 15 ? "sev-high" : "sev-mild";
    const barWidth = Math.min(100, Math.max(2, stock.drop_pct));
    const ytdSign = stock.ytd_return_pct >= 0 ? "+" : "";
    const ytdClass = stock.ytd_return_pct >= 0 ? "success-text" : "danger-text";
    const peakEpoch = Date.parse(stock.ytd_high_date) || 0;

    tr.innerHTML = `
      <th scope="row" data-value="${escapeHtml(stock.symbol)}">
        <div class="stock-cell">
          <span class="stock-symbol">${escapeHtml(stock.symbol)}</span>
          <span class="stock-name" title="${escapeHtml(stock.name)}">${escapeHtml(stock.name)}</span>
        </div>
      </th>
      <td class="num-col" data-value="${stock.drop_pct}">
        <div class="drop-cell">
          <span class="drop-badge ${sevClass}">-${stock.drop_pct.toFixed(2)}%</span>
          <span class="drop-bar-track" aria-hidden="true">
            <span class="drop-bar-fill" style="width:${barWidth.toFixed(1)}%"></span>
          </span>
        </div>
      </td>
      <td class="num-col" data-value="${stock.current_price}">${priceFmt.format(stock.current_price)}</td>
      <td class="num-col" data-value="${stock.ytd_intraday_high}">${priceFmt.format(stock.ytd_intraday_high)}</td>
      <td class="num-col" data-value="${peakEpoch}">
        <span class="date-main">${escapeHtml(stock.ytd_high_date)}</span>
        <span class="date-sub">${stock.days_since_high}d ago</span>
      </td>
      <td class="num-col ${ytdClass}" data-value="${stock.ytd_return_pct}">${ytdSign}${stock.ytd_return_pct.toFixed(2)}%</td>
      <td data-value="${escapeHtml(stock.sector)}">
        <span class="sector-chip">${escapeHtml(stock.sector)}</span>
      </td>
      <td class="spark-col">${buildSparklineSvg(stock)}</td>
    `;

    tr.addEventListener("click", () => openStockDialog(stock));
    tr.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        openStockDialog(stock);
      }
    });

    return tr;
  }

  function escapeHtml(text) {
    return String(text ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  }

  function buildAllRows() {
    els.tbody.textContent = "";
    state.rowMap.clear();
    const frag = document.createDocumentFragment();
    for (const stock of state.stocks) {
      const tr = createRowElement(stock);
      state.rowMap.set(stock.symbol, tr);
      frag.appendChild(tr);
    }
    els.tbody.appendChild(frag);
  }

  function getFilteredStocks() {
    const q = state.search.trim().toLowerCase();
    return state.stocks.filter((s) => {
      if (s.drop_pct < state.threshold) return false;
      if (state.sector !== "ALL" && s.sector !== state.sector) return false;
      if (q) {
        const hay = `${s.symbol} ${s.name} ${s.sector} ${s.sub_industry}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function compareStocks(a, b, col, dir) {
    const factor = dir === "ascending" ? 1 : -1;
    let cmp = 0;
    if (col === "symbol" || col === "sector") {
      cmp = collator.compare(a[col], b[col]);
    } else if (col === "ytd_high_date") {
      cmp = (Date.parse(a.ytd_high_date) || 0) - (Date.parse(b.ytd_high_date) || 0);
    } else {
      cmp = (Number(a[col]) || 0) - (Number(b[col]) || 0);
    }
    if (cmp !== 0) return cmp * factor;
    return collator.compare(a.symbol, b.symbol);
  }

  function reorderRowsInPlace(orderedVisibleStocks) {
    const visibleSymbols = new Set(orderedVisibleStocks.map((s) => s.symbol));
    const useMoveBefore = typeof els.tbody.moveBefore === "function";

    // Hide non-matching rows without destroying DOM nodes
    for (const [symbol, tr] of state.rowMap.entries()) {
      tr.hidden = !visibleSymbols.has(symbol);
    }

    // Reorder existing visible <tr> nodes in sorted order
    for (const stock of orderedVisibleStocks) {
      const tr = state.rowMap.get(stock.symbol);
      if (!tr) continue;
      if (useMoveBefore) {
        els.tbody.moveBefore(tr, null);
      } else {
        els.tbody.appendChild(tr);
      }
    }
  }

  function updateKpis(filtered) {
    const total = state.stocks.length;
    const count = filtered.length;
    const pctUniverse = total > 0 ? ((count / total) * 100).toFixed(1) : "0.0";

    els.kpiCount.textContent = `${count}`;
    els.kpiCountSub.textContent = total > 0 ? `${pctUniverse}% of ${total} S&P 500 stocks` : "No data loaded";
    els.visibleCountPill.textContent = `${count} ${count === 1 ? "stock" : "stocks"}`;

    if (count === 0) {
      els.kpiAvgDrop.textContent = "—";
      els.kpiAvgSub.textContent = "Median: —";
      els.kpiMaxDrop.textContent = "—";
      els.kpiMaxSub.textContent = "No matching stocks";
      els.kpiWorstSector.textContent = "—";
      els.kpiWorstSectorSub.textContent = "—";
      return;
    }

    const drops = filtered.map((s) => s.drop_pct).sort((a, b) => a - b);
    const avg = drops.reduce((acc, v) => acc + v, 0) / drops.length;
    const mid = Math.floor(drops.length / 2);
    const median = drops.length % 2 === 0 ? (drops[mid - 1] + drops[mid]) / 2 : drops[mid];

    els.kpiAvgDrop.textContent = `-${avg.toFixed(1)}%`;
    els.kpiAvgSub.textContent = `Median: -${median.toFixed(1)}%`;

    const worst = filtered.reduce((best, cur) => (cur.drop_pct > best.drop_pct ? cur : best), filtered[0]);
    els.kpiMaxDrop.textContent = `-${worst.drop_pct.toFixed(1)}%`;
    els.kpiMaxSub.textContent = `${worst.symbol} · Peak ${priceFmt.format(worst.ytd_intraday_high)} on ${worst.ytd_high_date}`;

    const sectorCounts = new Map();
    for (const s of filtered) {
      const entry = sectorCounts.get(s.sector) || { count: 0, dropSum: 0 };
      entry.count += 1;
      entry.dropSum += s.drop_pct;
      sectorCounts.set(s.sector, entry);
    }

    let topSector = "";
    let topEntry = { count: 0, dropSum: 0 };
    for (const [sector, entry] of sectorCounts.entries()) {
      if (
        entry.count > topEntry.count ||
        (entry.count === topEntry.count && entry.dropSum / entry.count > topEntry.dropSum / Math.max(1, topEntry.count))
      ) {
        topSector = sector;
        topEntry = entry;
      }
    }

    els.kpiWorstSector.textContent = topSector;
    els.kpiWorstSectorSub.textContent = `${topEntry.count} stocks · avg -${(topEntry.dropSum / topEntry.count).toFixed(1)}%`;
  }

  function applyFiltersAndSort(announceText = null) {
    const filtered = getFilteredStocks();
    filtered.sort((a, b) => compareStocks(a, b, state.sortCol, state.sortDir));

    reorderRowsInPlace(filtered);
    updateKpis(filtered);

    els.emptyState.hidden = filtered.length > 0;
    if (announceText) {
      els.tableStatus.textContent = announceText;
    }
  }

  /* ---------------- Sort Wiring (Invoker Commands + Fallback) ---------------- */
  function sortByButton(button) {
    const th = button.closest("th");
    if (!th) return;
    const col = th.dataset.col;
    const prevSort = th.getAttribute("aria-sort");

    // Numeric metrics default to descending on first click; text defaults to ascending
    let nextDir;
    if (prevSort === "ascending") {
      nextDir = "descending";
    } else if (prevSort === "descending") {
      nextDir = "ascending";
    } else {
      nextDir = th.dataset.type === "number" ? "descending" : "ascending";
    }

    for (const header of els.table.tHead.rows[0].cells) {
      header.removeAttribute("aria-sort");
    }
    th.setAttribute("aria-sort", nextDir);

    state.sortCol = col;
    state.sortDir = nextDir;

    const filteredCount = getFilteredStocks().length;
    applyFiltersAndSort(`Sorted by ${button.textContent.trim()}, ${nextDir}, ${filteredCount} rows`);
  }

  function initTableSorting() {
    els.table.addEventListener("command", (event) => {
      if (event.command === "--sort" && event.source) {
        sortByButton(event.source);
      }
    });

    // Fallback ONLY when native Invoker Commands are unsupported
    if (!("commandForElement" in HTMLButtonElement.prototype)) {
      for (const button of els.table.tHead.querySelectorAll('button[command="--sort"]')) {
        button.addEventListener("click", () => sortByButton(button));
      }
    }
  }

  /* ---------------- Sector Dropdown & CSV Export ---------------- */
  function populateSectors() {
    const sectors = (state.meta?.sectors || []).slice().sort((a, b) => collator.compare(a, b));
    const current = state.sector;
    els.sectorSelect.innerHTML = `<option value="ALL">All Sectors (${sectors.length})</option>`;
    for (const sector of sectors) {
      const opt = document.createElement("option");
      opt.value = sector;
      opt.textContent = sector;
      els.sectorSelect.appendChild(opt);
    }
    if (sectors.includes(current)) {
      els.sectorSelect.value = current;
    } else {
      state.sector = "ALL";
      els.sectorSelect.value = "ALL";
    }
  }

  function exportFilteredCsv() {
    const rows = getFilteredStocks().sort((a, b) => compareStocks(a, b, state.sortCol, state.sortDir));
    if (rows.length === 0) return;

    const headers = [
      "Symbol",
      "Company",
      "Sector",
      "Sub-Industry",
      "Current Price",
      "2026 Intraday High",
      "Peak Date",
      "Drop %",
      "2026 YTD Return %",
      "Days Since High",
      "Latest Trade Date",
    ];

    const csvEscape = (v) => {
      const s = String(v ?? "");
      return /[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
    };

    const lines = [headers.join(",")];
    for (const r of rows) {
      lines.push(
        [
          r.symbol,
          r.name,
          r.sector,
          r.sub_industry,
          r.current_price.toFixed(2),
          r.ytd_intraday_high.toFixed(2),
          r.ytd_high_date,
          `-${r.drop_pct.toFixed(2)}`,
          r.ytd_return_pct.toFixed(2),
          r.days_since_high,
          r.last_trade_date,
        ]
          .map(csvEscape)
          .join(",")
      );
    }

    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `sp500-drawdown-ge-${state.threshold}pct.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  /* ---------------- Data Loading & Live Refresh ---------------- */
  function hydratePayload(payload) {
    state.meta = payload.meta || {};
    state.stocks = Array.isArray(payload.stocks) ? payload.stocks : [];

    const marketDate = state.meta.latest_market_date || "—";
    const generated = state.meta.generated_at
      ? new Date(state.meta.generated_at).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : "snapshot";

    els.metaSummary.textContent = `${state.stocks.length} stocks · Market date ${marketDate} · Updated ${generated}`;
    els.statusDot.classList.remove("is-loading");
    els.errorBanner.hidden = true;

    populateSectors();
    buildAllRows();
    applyFiltersAndSort();
  }

  function showError(msg) {
    els.errorBanner.hidden = false;
    els.errorMessage.textContent = msg;
    els.statusDot.classList.remove("is-loading");
  }

  function setRefreshingUi(isRefreshing, status = null) {
    els.refreshBtn.disabled = isRefreshing;
    els.refreshBtn.classList.toggle("is-spinning", isRefreshing);
    els.refreshBtnLabel.textContent = isRefreshing ? "Refreshing…" : "Refresh Data";
    els.statusDot.classList.toggle("is-loading", isRefreshing);
    els.progressBanner.hidden = !isRefreshing;

    if (status) {
      const pct = status.total > 0 ? Math.min(100, Math.round((status.completed / status.total) * 100)) : 0;
      els.progressMessage.textContent = status.message || "Fetching S&P 500 data…";
      els.progressCount.textContent = `${pct}%`;
      els.progressBar.max = 100;
      els.progressBar.value = pct;
    }
  }

  async function pollRefreshStatus() {
    clearTimeout(state.pollTimer);
    try {
      const resp = await fetch("/api/refresh/status", { cache: "no-store" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const status = await resp.json();

      if (status.running) {
        setRefreshingUi(true, status);
        state.pollTimer = setTimeout(pollRefreshStatus, 1000);
      } else {
        setRefreshingUi(false, status);
        if (status.error) {
          showError(status.error);
        } else {
          await loadData();
        }
      }
    } catch (err) {
      setRefreshingUi(false);
      showError(`Lost connection to local server while refreshing (${err.message}).`);
    }
  }

  const isLocalServer =
    window.location.protocol !== "file:" &&
    (window.location.hostname === "127.0.0.1" ||
      window.location.hostname === "localhost" ||
      window.location.hostname === "::1");

  async function triggerRefresh() {
    if (!isLocalServer) {
      showError("Live refresh runs on the local Python server: python server.py");
      return;
    }
    els.errorBanner.hidden = true;
    setRefreshingUi(true, { completed: 0, total: 500, message: "Starting live Yahoo Finance download…" });

    try {
      const resp = await fetch("/api/refresh", { method: "POST" });
      if (!resp.ok && resp.status !== 202) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      setRefreshingUi(true, data.refresh);
      pollRefreshStatus();
    } catch (err) {
      setRefreshingUi(false);
      showError(`Failed to start refresh: ${err.message}`);
    }
  }

  async function loadData() {
    if (!isLocalServer) {
      els.refreshBtn.hidden = true;
    }

    if (window.location.protocol === "file:") {
      if (window.__STOCKS_DATA__) {
        hydratePayload(window.__STOCKS_DATA__);
      } else {
        showError("No local snapshot found. Run `python fetch_data.py` or `python server.py` first.");
      }
      return;
    }

    const endpoint = isLocalServer ? "/api/stocks" : "data/stocks_data.json";
    try {
      const resp = await fetch(endpoint, { cache: "no-store" });
      if (isLocalServer && resp.status === 202) {
        const info = await resp.json();
        setRefreshingUi(true, info.refresh);
        pollRefreshStatus();
        return;
      }
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const payload = await resp.json();
      hydratePayload(payload);
    } catch (err) {
      if (window.__STOCKS_DATA__) {
        hydratePayload(window.__STOCKS_DATA__);
      } else {
        showError(`Could not fetch stock data (${err.message}).`);
      }
    }
  }

  /* ---------------- Event Binding ---------------- */
  function initEvents() {
    els.slider.addEventListener("input", () => {
      setThreshold(Number(els.slider.value), true);
    });

    els.numberInput.addEventListener("input", () => {
      const raw = els.numberInput.value.trim();
      if (raw === "") return;
      setThreshold(Number(raw), false);
    });

    els.numberInput.addEventListener("blur", () => {
      els.numberInput.value = String(state.threshold);
    });

    for (const btn of els.presetButtons) {
      btn.addEventListener("click", () => {
        setThreshold(Number(btn.dataset.threshold), true);
      });
    }

    els.searchInput.addEventListener("input", () => {
      state.search = els.searchInput.value;
      applyFiltersAndSort();
    });

    els.sectorSelect.addEventListener("change", () => {
      state.sector = els.sectorSelect.value;
      applyFiltersAndSort();
    });

    els.resetBtn.addEventListener("click", () => {
      state.search = "";
      state.sector = "ALL";
      els.searchInput.value = "";
      els.sectorSelect.value = "ALL";
      setThreshold(20, true);
    });

    els.refreshBtn.addEventListener("click", triggerRefresh);
    els.exportBtn.addEventListener("click", exportFilteredCsv);

    els.dialogClose.addEventListener("click", () => els.dialog.close());
    els.dialog.addEventListener("click", (event) => {
      if (event.target === els.dialog) {
        els.dialog.close();
      }
    });
  }

  /* ---------------- Bootstrap ---------------- */
  initTheme();
  initTableSorting();
  initEvents();
  syncSliderVisuals();
  loadData();
})();
