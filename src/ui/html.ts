export function renderDashboardHtml(sessionToken: string): string {
  const escapedToken = JSON.stringify(sessionToken);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>RepoShelf — System Storage & GitHub Smart Sync</title>
  <style>
    :root {
      --bg: #0b0d12;
      --panel: #121620;
      --panel-hover: #171c29;
      --border: #232a3b;
      --text: #e6ebf5;
      --muted: #8a94a8;
      --accent: #6ea8fe;
      --green: #3dd68c;
      --cyan: #38bdf8;
      --yellow: #f5b942;
      --red: #f87171;
      --magenta: #d982f8;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      padding: 24px 24px 64px;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 18px;
    }
    .brand h1 {
      margin: 0;
      font-size: 22px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .brand p {
      margin: 4px 0 0;
      font-size: 13px;
      color: var(--muted);
    }
    .banner {
      display: none;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      background: #171d2b;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 14px;
      margin-bottom: 16px;
      font-size: 13px;
    }
    .banner.show { display: flex; }
    .banner.error { border-color: rgba(248, 113, 113, 0.5); color: var(--red); }
    .banner.ok { border-color: rgba(61, 214, 140, 0.45); color: var(--green); }

    /* Storage Pie Hero */
    .pie-hero {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 14px;
      padding: 20px;
      margin-bottom: 20px;
      display: grid;
      grid-template-columns: 320px 1fr;
      gap: 24px;
      align-items: center;
    }
    @media (max-width: 860px) {
      .pie-hero { grid-template-columns: 1fr; }
    }
    .pie-left {
      display: flex;
      flex-direction: column;
      align-items: center;
      gap: 12px;
    }
    .pie-mode-toggle {
      display: inline-flex;
      background: #0c0f17;
      border: 1px solid var(--border);
      border-radius: 9px;
      padding: 3px;
      gap: 3px;
    }
    .pie-mode-btn {
      background: transparent;
      border: none;
      color: var(--muted);
      padding: 5px 11px;
      border-radius: 6px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .pie-mode-btn.active {
      background: #1d263b;
      color: var(--text);
    }
    .pie-wrap {
      position: relative;
      width: 280px;
      height: 280px;
    }
    .pie-wrap svg {
      width: 100%;
      height: 100%;
      overflow: visible;
    }
    .pie-slice {
      cursor: pointer;
      transition: transform 0.16s ease, opacity 0.16s ease;
      transform-origin: 140px 140px;
    }
    .pie-slice:hover, .pie-slice.selected {
      transform: scale(1.035);
    }
    .pie-center {
      position: absolute;
      inset: 0;
      display: flex;
      flex-direction: column;
      align-items: center;
      justify-content: center;
      text-align: center;
      pointer-events: none;
      padding: 46px;
    }
    .pie-center-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
      max-width: 150px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pie-center-value {
      font-size: 22px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
      margin: 2px 0;
    }
    .pie-center-sub {
      font-size: 11px;
      color: var(--muted);
      max-width: 155px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .pie-right {
      display: flex;
      flex-direction: column;
      gap: 14px;
      min-width: 0;
    }
    .pie-header-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .pie-header-row h2 {
      margin: 0;
      font-size: 15px;
      font-weight: 600;
    }
    .pie-cta-row {
      display: flex;
      gap: 8px;
      flex-wrap: wrap;
    }
    .legend-list {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(260px, 1fr));
      gap: 6px 12px;
      max-height: 220px;
      overflow-y: auto;
      padding-right: 4px;
    }
    .legend-item {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding: 6px 8px;
      border-radius: 8px;
      border: 1px solid transparent;
      background: #0e121b;
      cursor: pointer;
      font-size: 12px;
      min-width: 0;
    }
    .legend-item:hover, .legend-item.selected {
      background: var(--panel-hover);
      border-color: var(--border);
    }
    .legend-left {
      display: flex;
      align-items: center;
      gap: 8px;
      min-width: 0;
      flex: 1;
    }
    .swatch {
      width: 10px;
      height: 10px;
      border-radius: 3px;
      flex-shrink: 0;
    }
    .legend-name {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      font-weight: 500;
    }
    .legend-branch {
      color: var(--muted);
      font-size: 11px;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .legend-right {
      display: flex;
      align-items: center;
      gap: 6px;
      flex-shrink: 0;
      font-variant-numeric: tabular-nums;
      color: var(--muted);
    }

    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(180px, 1fr));
      gap: 12px;
      margin-bottom: 18px;
    }
    .stat-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 12px 14px;
    }
    .stat-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .stat-value {
      margin-top: 5px;
      font-size: 20px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .guide-strip {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 10px;
      margin-bottom: 18px;
    }
    .guide-card {
      background: #101420;
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 12px;
      line-height: 1.45;
      color: var(--muted);
    }
    .guide-card strong {
      color: var(--text);
      display: inline-block;
      margin-bottom: 3px;
    }
    .guide-card code {
      font-size: 11px;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 14px;
    }
    .tabs {
      display: flex;
      gap: 6px;
      flex-wrap: wrap;
    }
    .tab, button {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 13px;
      cursor: pointer;
      transition: background 0.15s, border-color 0.15s;
    }
    .tab:hover, button:hover:not(:disabled) {
      background: var(--panel-hover);
      border-color: #36415c;
    }
    .tab.active {
      background: #1c2436;
      border-color: var(--accent);
      color: #fff;
    }
    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    button.primary {
      background: #1d4ed8;
      border-color: #2563eb;
      color: #fff;
    }
    button.primary:hover:not(:disabled) {
      background: #2563eb;
    }
    button.warn {
      border-color: rgba(245, 185, 66, 0.45);
      color: var(--yellow);
    }
    .star-btn {
      background: transparent;
      border: none;
      padding: 2px 5px;
      font-size: 15px;
      line-height: 1;
      color: var(--muted);
      cursor: pointer;
    }
    .star-btn.starred {
      color: var(--yellow);
    }
    .controls {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    input[type="search"], input[type="text"], select {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 13px;
      outline: none;
    }
    input[type="search"]:focus, input[type="text"]:focus, select:focus {
      border-color: var(--accent);
    }
    .slice-chip {
      display: none;
      align-items: center;
      gap: 6px;
      background: rgba(110, 168, 254, 0.15);
      border: 1px solid rgba(110, 168, 254, 0.4);
      color: var(--accent);
      border-radius: 999px;
      padding: 4px 10px;
      font-size: 12px;
      margin-bottom: 12px;
    }
    .slice-chip.show { display: inline-flex; }
    .project-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .project-row {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 13px 16px;
      display: grid;
      grid-template-columns: minmax(260px, 1fr) 120px 130px 260px;
      gap: 14px;
      align-items: center;
    }
    @media (max-width: 820px) {
      .project-row {
        grid-template-columns: 1fr;
      }
    }
    .project-title {
      display: flex;
      align-items: center;
      gap: 8px;
      font-weight: 600;
      font-size: 15px;
      flex-wrap: wrap;
    }
    .gh-link {
      color: var(--muted);
      text-decoration: none;
      font-size: 12px;
      font-weight: 500;
    }
    .gh-link:hover { color: var(--accent); }
    .pill {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 6px;
      border-radius: 6px;
      background: rgba(138, 148, 168, 0.16);
      color: var(--muted);
      letter-spacing: 0.04em;
    }
    .pill.wt {
      background: rgba(110, 168, 254, 0.16);
      color: var(--accent);
    }
    .project-meta {
      margin-top: 4px;
      font-size: 12px;
      color: var(--muted);
      display: flex;
      gap: 10px;
      flex-wrap: wrap;
    }
    .badge {
      font-size: 11px;
      font-weight: 600;
      padding: 3px 8px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      display: inline-block;
      text-align: center;
    }
    .badge.active { background: rgba(61, 214, 140, 0.14); color: var(--green); }
    .badge.dehydrated { background: rgba(56, 189, 248, 0.14); color: var(--cyan); }
    .badge.shelved { background: rgba(245, 185, 66, 0.14); color: var(--yellow); }
    .badge.cloud { background: rgba(138, 148, 168, 0.14); color: var(--muted); }
    .danger-badge {
      font-size: 10px;
      font-weight: 700;
      padding: 2px 7px;
      border-radius: 999px;
      text-transform: uppercase;
      letter-spacing: 0.04em;
      display: inline-block;
    }
    .danger-badge.safe { background: rgba(61, 214, 140, 0.16); color: var(--green); }
    .danger-badge.low { background: rgba(56, 189, 248, 0.16); color: var(--cyan); }
    .danger-badge.medium { background: rgba(245, 185, 66, 0.16); color: var(--yellow); }
    .danger-badge.high { background: rgba(248, 113, 113, 0.18); color: var(--red); }
    .held-pill {
      font-size: 10px;
      font-weight: 600;
      padding: 2px 7px;
      border-radius: 999px;
      background: rgba(245, 185, 66, 0.12);
      border: 1px solid rgba(245, 185, 66, 0.35);
      color: var(--yellow);
    }
    .artifact-diag-card {
      background: #0c0f17;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      margin-bottom: 8px;
      font-size: 12px;
    }
    .artifact-diag-head {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 8px;
      flex-wrap: wrap;
      margin-bottom: 4px;
    }
    .artifact-diag-detail {
      color: var(--muted);
      margin: 3px 0;
      line-height: 1.4;
    }
    .artifact-diag-cmd {
      margin-top: 5px;
      font-size: 11px;
      color: var(--cyan);
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .plan-meta-box {
      background: #0e1320;
      border: 1px solid #263147;
      border-radius: 8px;
      padding: 9px 11px;
      font-size: 12px;
      margin-bottom: 10px;
      display: flex;
      justify-content: space-between;
      gap: 10px;
      flex-wrap: wrap;
    }
    .size-col {
      font-variant-numeric: tabular-nums;
      font-size: 13px;
    }
    .bloat { color: var(--magenta); font-size: 12px; }
    .actions {
      display: flex;
      gap: 6px;
      justify-content: flex-end;
      flex-wrap: wrap;
    }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(5, 7, 12, 0.78);
      display: none;
      align-items: center;
      justify-content: center;
      padding: 20px;
      z-index: 50;
    }
    .modal-backdrop.open { display: flex; }
    .modal {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      max-width: 740px;
      width: 100%;
      max-height: 88vh;
      overflow: auto;
      padding: 20px;
    }
    .modal h2 { margin: 0 0 12px; font-size: 18px; }
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 8px 0;
      font-size: 13px;
    }
    .batch-list {
      max-height: 240px;
      overflow-y: auto;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #0c0f17;
      margin: 10px 0;
    }
    .batch-item {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 10px;
      padding: 8px 10px;
      border-bottom: 1px solid #181e2c;
      font-size: 12px;
    }
    .batch-item:last-child { border-bottom: none; }
    .batch-group-header {
      padding: 6px 10px;
      font-size: 11px;
      font-weight: 700;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      background: #131826;
      border-bottom: 1px solid #1e2536;
      position: sticky;
      top: 0;
    }
    .batch-group-hint {
      font-weight: 400;
      text-transform: none;
      letter-spacing: 0;
      color: var(--muted);
      margin-left: 6px;
    }
    .batch-status-ready { color: var(--green); font-weight: 600; }
    .batch-status-blocked { color: var(--yellow); font-weight: 600; }
    button:active:not(:disabled) { transform: scale(0.98); }
    @keyframes spin { to { transform: rotate(360deg); } }
    @keyframes stripeMove { from { background-position: 0 0; } to { background-position: 28px 0; } }
    .btn-spinner {
      display: inline-block;
      width: 12px;
      height: 12px;
      border: 2px solid currentColor;
      border-right-color: transparent;
      border-radius: 50%;
      animation: spin 0.7s linear infinite;
      vertical-align: -2px;
      margin-right: 6px;
    }
    .top-loading-bar {
      height: 3px;
      width: 100%;
      border-radius: 999px;
      margin-bottom: 12px;
      background: repeating-linear-gradient(
        90deg,
        var(--accent) 0 35%,
        var(--green) 35% 70%,
        var(--accent) 70% 100%
      );
      background-size: 200% 100%;
      animation: stripeMove 1.1s linear infinite;
      display: none;
    }
    .top-loading-bar.show { display: block; }
    .progress-track {
      width: 100%;
      height: 10px;
      background: #0c0f17;
      border: 1px solid var(--border);
      border-radius: 999px;
      overflow: hidden;
      margin: 10px 0;
    }
    .progress-fill {
      height: 100%;
      width: 0%;
      background: linear-gradient(90deg, var(--accent), var(--green));
      transition: width 0.25s ease;
    }
    .progress-fill.running {
      background-image:
        repeating-linear-gradient(
          -45deg,
          rgba(255, 255, 255, 0.16) 0 8px,
          transparent 8px 16px
        ),
        linear-gradient(90deg, var(--accent), var(--green));
      background-size: 28px 28px, 100% 100%;
      animation: stripeMove 0.8s linear infinite;
    }
    .live-active {
      font-size: 13px;
      padding: 8px 10px;
      border-radius: 8px;
      background: #131926;
      border: 1px solid #263147;
      margin-bottom: 10px;
      color: var(--accent);
    }
    .live-log {
      max-height: 250px;
      overflow-y: auto;
      border: 1px solid var(--border);
      border-radius: 8px;
      background: #090b10;
      padding: 6px 10px;
      font-size: 12px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    }
    .live-log-row {
      display: flex;
      justify-content: space-between;
      gap: 8px;
      padding: 4px 0;
      border-bottom: 1px solid #141925;
    }
    .live-log-row:last-child { border-bottom: none; }
    pre {
      background: #080a0f;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      overflow: auto;
      font-size: 12px;
      max-height: 360px;
    }
    .browse-entry {
      display: flex;
      justify-content: space-between;
      padding: 6px 10px;
      border-radius: 6px;
      cursor: pointer;
      font-size: 13px;
    }
    .browse-entry:hover { background: var(--panel-hover); }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <div class="brand">
        <h1>RepoShelf</h1>
        <p id="subtitle">Loading workspace...</p>
      </div>
      <div class="controls">
        <button id="addRootBtn">Add Root</button>
        <button id="refreshBtn">Refresh GitHub</button>
      </div>
    </header>

    <div class="top-loading-bar" id="topLoadingBar"></div>

    <div class="banner" id="banner">
      <span id="bannerText"></span>
      <button id="bannerClose" style="padding:3px 8px;font-size:12px;">Dismiss</button>
    </div>

    <section class="pie-hero">
      <div class="pie-left">
        <div class="pie-mode-toggle">
          <button class="pie-mode-btn active" id="modeWholeBtn">Whole Disk</button>
          <button class="pie-mode-btn" id="modeLocalBtn">Local Branches</button>
        </div>
        <div class="pie-wrap">
          <svg id="pieSvg" viewBox="0 0 280 280" aria-label="Storage distribution pie chart"></svg>
          <div class="pie-center">
            <div class="pie-center-label" id="pieCenterLabel">System Storage</div>
            <div class="pie-center-value" id="pieCenterValue">—</div>
            <div class="pie-center-sub" id="pieCenterSub">Loading...</div>
          </div>
        </div>
      </div>
      <div class="pie-right">
        <div class="pie-header-row">
          <h2 id="legendTitle">Disk Slices by Local Branch</h2>
          <div class="pie-cta-row">
            <button id="dehydrateAllBtn" title="Strip gitignored build/dependency caches across all local projects — keeps source code, .git, and .env keys local">Dehydrate All Bloat</button>
            <button class="warn" id="batchOffloadBtn" title="Push selected local branches + dirty WIP to private GitHub dehydrated/... branches and free Mac SSD space — secrets stay local">Batch Offload to GitHub</button>
          </div>
        </div>
        <div class="legend-list" id="pieLegend"></div>
      </div>
    </section>

    <section class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Local Branches Used</div>
        <div class="stat-value" id="statLocal">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Reclaimable Bloat</div>
        <div class="stat-value" style="color: var(--magenta)" id="statBloat">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Active / Worktrees</div>
        <div class="stat-value" id="statActive">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Shelved / Cloud</div>
        <div class="stat-value" id="statCloud">—</div>
      </div>
    </section>

    <section class="guide-strip" aria-label="How RepoShelf actions work">
      <div class="guide-card">
        <strong>Dehydrate: Reversible Local Cache Cleanup</strong><br>
        Moves only gitignored rebuildable caches (<code>node_modules</code>, <code>target</code>, <code>.next</code>, <code>Pods</code>, <code>.venv</code>) to OS Trash by default, with 4-tier risk badges and 7-day active cache holdback. Keeps source code, <code>.git</code>, and <code>.env</code> keys intact.
      </div>
      <div class="guide-card">
        <strong>Shelve: Offload to GitHub</strong><br>
        Pushes code + uncommitted WIP (<code>REPOSHELF_HANDOFF.md</code>) to a private <code>dehydrated/...</code> branch, verifies remote SHA, and frees SSD space. <code>.env</code>/<code>.p8</code> keys stay local and are never uploaded.
      </div>
      <div class="guide-card">
        <strong>Wake: Restore on Demand</strong><br>
        Restores a shelved or cloud repo via fast partial clone, replays uncommitted WIP, and merges your local keys back into the folder.
      </div>
    </section>

    <div class="toolbar">
      <div class="tabs" id="filterTabs">
        <button class="tab active" data-filter="all">All</button>
        <button class="tab" data-filter="starred">★ Starred</button>
        <button class="tab" data-filter="active">Active</button>
        <button class="tab" data-filter="worktrees">Worktrees</button>
        <button class="tab" data-filter="dehydrated">Dehydrated</button>
        <button class="tab" data-filter="shelved">Shelved</button>
        <button class="tab" data-filter="cloud">Cloud</button>
      </div>
      <div class="controls">
        <input type="search" id="searchInput" placeholder="Filter projects or branches..." />
        <select id="sortSelect">
          <option value="size">Sort: Size</option>
          <option value="name">Sort: Name</option>
          <option value="recent">Sort: Recent</option>
        </select>
      </div>
    </div>

    <div class="slice-chip" id="sliceChip">
      <span id="sliceChipText"></span>
      <button id="sliceChipClear" style="padding:1px 6px;font-size:11px;border-radius:999px;">✕</button>
    </div>

    <div class="project-list" id="projectList"></div>
  </div>

  <div class="modal-backdrop" id="modalBackdrop">
    <div class="modal">
      <h2 id="modalTitle">Modal</h2>
      <div id="modalBody"></div>
      <div class="actions" style="margin-top: 16px;" id="modalActions"></div>
    </div>
  </div>

  <script>
    const TOKEN = ${escapedToken};
    const PALETTE = [
      '#6ea8fe', '#3dd68c', '#f5b942', '#d982f8',
      '#38bdf8', '#fb7185', '#a78bfa', '#34d399',
      '#f97316', '#22d3ee', '#f472b6', '#84cc16'
    ];
    let state = {
      data: null,
      filter: 'all',
      search: '',
      sort: 'size',
      pieMode: 'whole',
      selectedSliceId: null,
      selectedSlicePaths: null,
      hoveredSlice: null
    };

    function fmtBytes(bytes) {
      if (!bytes || bytes <= 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let v = bytes, i = 0;
      while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
      return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
    }

    function showBanner(msg, type = 'ok') {
      const el = document.getElementById('banner');
      el.className = 'banner show ' + type;
      document.getElementById('bannerText').textContent = msg;
    }

    function hideBanner() {
      document.getElementById('banner').className = 'banner';
    }

    function esc(str) {
      return String(str ?? '').replace(/[&<>"']/g, (m) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
      }[m]));
    }

    async function apiPost(path, body) {
      const res = await fetch(path, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Reposhelf-Token': TOKEN
        },
        body: JSON.stringify(body)
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || 'Request failed');
      return json;
    }

    async function loadProjects(refresh = false) {
      const topBar = document.getElementById('topLoadingBar');
      const refreshBtn = document.getElementById('refreshBtn');
      const origRefresh = refreshBtn ? refreshBtn.textContent : 'Refresh GitHub';
      if (topBar) topBar.classList.add('show');
      if (refresh && refreshBtn) {
        refreshBtn.disabled = true;
        refreshBtn.innerHTML = '<span class="btn-spinner"></span>Refreshing…';
      }
      try {
        const res = await fetch('/api/projects?respectRecentDays=7&sort=' + encodeURIComponent(state.sort) + (refresh ? '&refresh=1' : ''));
        state.data = await res.json();
        sortProjectsInMemory();
        render();
      } finally {
        if (topBar) topBar.classList.remove('show');
        if (refreshBtn) {
          refreshBtn.disabled = false;
          refreshBtn.textContent = origRefresh;
        }
      }
    }

    function sortProjectsInMemory() {
      if (!state.data || !Array.isArray(state.data.projects)) return;
      state.data.projects.sort((a, b) => {
        if (state.sort === 'name') {
          return (a.name || '').localeCompare(b.name || '');
        }
        if (state.sort === 'recent') {
          return String(b.lastModifiedAt || '').localeCompare(String(a.lastModifiedAt || ''));
        }
        return (b.sizeBytes || 0) - (a.sizeBytes || 0);
      });
    }

    function openModal(title, bodyHtml, buttons) {
      document.getElementById('modalTitle').textContent = title;
      document.getElementById('modalBody').innerHTML = bodyHtml;
      const actions = document.getElementById('modalActions');
      actions.innerHTML = '';
      for (const b of buttons) {
        const btn = document.createElement('button');
        btn.textContent = b.label;
        if (b.id) btn.id = b.id;
        if (b.className) btn.className = b.className;
        btn.disabled = Boolean(b.disabled);
        btn.onclick = b.onClick;
        actions.appendChild(btn);
      }
      document.getElementById('modalBackdrop').classList.add('open');
    }

    function closeModal() {
      if (typeof state.modalCleanup === 'function') {
        try { state.modalCleanup(); } catch {}
        state.modalCleanup = null;
      }
      document.getElementById('modalBackdrop').classList.remove('open');
    }

    function polarToCartesian(cx, cy, r, angleDeg) {
      const rad = (angleDeg - 90) * Math.PI / 180;
      return { x: cx + r * Math.cos(rad), y: cy + r * Math.sin(rad) };
    }

    function describeArc(cx, cy, rOuter, rInner, startAngle, endAngle) {
      const sweep = Math.min(endAngle - startAngle, 359.999);
      const end = startAngle + sweep;
      const largeArc = sweep > 180 ? 1 : 0;
      const p1 = polarToCartesian(cx, cy, rOuter, startAngle);
      const p2 = polarToCartesian(cx, cy, rOuter, end);
      const p3 = polarToCartesian(cx, cy, rInner, end);
      const p4 = polarToCartesian(cx, cy, rInner, startAngle);
      return [
        'M', p1.x.toFixed(2), p1.y.toFixed(2),
        'A', rOuter, rOuter, 0, largeArc, 1, p2.x.toFixed(2), p2.y.toFixed(2),
        'L', p3.x.toFixed(2), p3.y.toFixed(2),
        'A', rInner, rInner, 0, largeArc, 0, p4.x.toFixed(2), p4.y.toFixed(2),
        'Z'
      ].join(' ');
    }

    function buildPieSlices() {
      const d = state.data;
      if (!d) return { slices: [], total: 0 };

      const localBranches = d.projects
        .filter((p) => p.localPath && p.sizeBytes > 0)
        .sort((a, b) => b.sizeBytes - a.sizeBytes);

      const topCount = 10;
      const top = localBranches.slice(0, topCount);
      const rest = localBranches.slice(topCount);
      const restBytes = rest.reduce((acc, p) => acc + p.sizeBytes, 0);

      const slices = top.map((p, idx) => ({
        id: 'branch:' + p.localPath,
        label: p.name,
        sub: p.branch || 'no-git',
        bytes: p.sizeBytes,
        color: PALETTE[idx % PALETTE.length],
        starred: p.starred,
        starKey: p.localPath || p.repoKey,
        paths: [p.localPath],
        isProject: true
      }));

      if (restBytes > 0) {
        slices.push({
          id: 'other-branches',
          label: 'Other ' + rest.length + ' Local Branches',
          sub: 'smaller repos & worktrees',
          bytes: restBytes,
          color: '#64748b',
          starred: false,
          starKey: null,
          paths: rest.map((p) => p.localPath),
          isProject: false
        });
      }

      if (state.pieMode === 'whole' && d.disk && d.disk.totalBytes > 0) {
        const localTotal = d.totals.totalLocalBytes;
        const otherSystem = Math.max(0, d.disk.usedBytes - localTotal);
        if (otherSystem > 0) {
          slices.push({
            id: 'system-other',
            label: 'Other System Files',
            sub: 'macOS, apps & caches',
            bytes: otherSystem,
            color: '#2a3347',
            starred: false,
            starKey: null,
            paths: null,
            isProject: false
          });
        }
        if (d.disk.availableBytes > 0) {
          slices.push({
            id: 'system-free',
            label: 'Free Disk Space',
            sub: 'available on SSD',
            bytes: d.disk.availableBytes,
            color: '#16202e',
            starred: false,
            starKey: null,
            paths: null,
            isProject: false
          });
        }
        return { slices, total: d.disk.totalBytes };
      }

      const total = slices.reduce((acc, s) => acc + s.bytes, 0);
      return { slices, total };
    }

    function updatePieCenter(slices, total) {
      const labelEl = document.getElementById('pieCenterLabel');
      const valEl = document.getElementById('pieCenterValue');
      const subEl = document.getElementById('pieCenterSub');

      if (state.hoveredSlice) {
        const pct = total > 0 ? ((state.hoveredSlice.bytes / total) * 100).toFixed(1) : '0';
        labelEl.textContent = (state.hoveredSlice.starred ? '★ ' : '') + state.hoveredSlice.label;
        valEl.textContent = fmtBytes(state.hoveredSlice.bytes);
        subEl.textContent = pct + '% · ' + state.hoveredSlice.sub;
        return;
      }

      if (state.pieMode === 'whole' && state.data?.disk) {
        labelEl.textContent = 'System SSD';
        valEl.textContent = fmtBytes(state.data.disk.usedBytes);
        subEl.textContent = 'of ' + fmtBytes(state.data.disk.totalBytes) + ' (' + fmtBytes(state.data.disk.availableBytes) + ' free)';
      } else {
        labelEl.textContent = 'Local Branches';
        valEl.textContent = fmtBytes(total);
        subEl.textContent = state.data.totals.activeCount + ' active · ' + (state.data.totals.worktreeCount || 0) + ' worktrees';
      }
    }

    function renderPie() {
      const svg = document.getElementById('pieSvg');
      const legend = document.getElementById('pieLegend');
      svg.innerHTML = '';
      legend.innerHTML = '';

      const { slices, total } = buildPieSlices();
      updatePieCenter(slices, total);

      if (total <= 0 || slices.length === 0) {
        legend.innerHTML = '<div style="color:var(--muted);font-size:12px;">No local storage data.</div>';
        return;
      }

      // Ensure tiny slices remain visible & clickable (min 1.5 deg visual floor if > 0)
      const minDeg = 1.6;
      const rawDegs = slices.map((s) => (s.bytes / total) * 360);
      const adjustedDegs = rawDegs.map((deg) => (deg > 0 && deg < minDeg ? minDeg : deg));
      const degSum = adjustedDegs.reduce((a, b) => a + b, 0);
      const scale = degSum > 0 ? 360 / degSum : 1;

      let angle = 0;
      const ns = 'http://www.w3.org/2000/svg';

      slices.forEach((s, idx) => {
        const span = adjustedDegs[idx] * scale;
        const start = angle;
        const end = angle + span;
        angle = end;

        const gap = slices.length > 1 && span > 3 ? 0.9 : 0;
        const pathD = describeArc(140, 140, 126, 78, start + gap / 2, end - gap / 2);

        const g = document.createElementNS(ns, 'g');
        g.setAttribute('class', 'pie-slice' + (state.selectedSliceId === s.id ? ' selected' : ''));

        const p = document.createElementNS(ns, 'path');
        p.setAttribute('d', pathD);
        p.setAttribute('fill', s.color);
        g.appendChild(p);

        if (s.starred) {
          const starArc = describeArc(140, 140, 132, 128, start + gap / 2, end - gap / 2);
          const sp = document.createElementNS(ns, 'path');
          sp.setAttribute('d', starArc);
          sp.setAttribute('fill', '#f5b942');
          g.appendChild(sp);
        }

        g.addEventListener('mouseenter', () => {
          state.hoveredSlice = s;
          updatePieCenter(slices, total);
        });
        g.addEventListener('mouseleave', () => {
          state.hoveredSlice = null;
          updatePieCenter(slices, total);
        });
        g.addEventListener('click', () => {
          if (!s.paths) return;
          if (state.selectedSliceId === s.id) {
            state.selectedSliceId = null;
            state.selectedSlicePaths = null;
          } else {
            state.selectedSliceId = s.id;
            state.selectedSlicePaths = new Set(s.paths);
            state.selectedSliceLabel = s.label;
          }
          render();
        });

        svg.appendChild(g);

        // Legend row
        const item = document.createElement('div');
        item.className = 'legend-item' + (state.selectedSliceId === s.id ? ' selected' : '');
        const pct = ((s.bytes / total) * 100).toFixed(1);

        const left = document.createElement('div');
        left.className = 'legend-left';
        left.innerHTML =
          '<span class="swatch" style="background:' + s.color + '"></span>' +
          '<div style="min-width:0;">' +
            '<div class="legend-name">' + esc(s.label) + '</div>' +
            '<div class="legend-branch">' + esc(s.sub) + '</div>' +
          '</div>';

        const right = document.createElement('div');
        right.className = 'legend-right';
        right.innerHTML = '<span>' + fmtBytes(s.bytes) + ' (' + pct + '%)</span>';

        if (s.starKey) {
          const starBtn = document.createElement('button');
          starBtn.className = 'star-btn' + (s.starred ? ' starred' : '');
          starBtn.title = s.starred ? 'Unstar (allow batch offload)' : 'Star (keep local)';
          starBtn.textContent = s.starred ? '★' : '☆';
          starBtn.addEventListener('click', (e) => {
            e.stopPropagation();
            handleToggleStar(s.starKey, !s.starred);
          });
          right.appendChild(starBtn);
        }

        item.appendChild(left);
        item.appendChild(right);
        item.addEventListener('mouseenter', () => {
          state.hoveredSlice = s;
          updatePieCenter(slices, total);
        });
        item.addEventListener('mouseleave', () => {
          state.hoveredSlice = null;
          updatePieCenter(slices, total);
        });
        item.addEventListener('click', () => {
          if (!s.paths) return;
          if (state.selectedSliceId === s.id) {
            state.selectedSliceId = null;
            state.selectedSlicePaths = null;
          } else {
            state.selectedSliceId = s.id;
            state.selectedSlicePaths = new Set(s.paths);
            state.selectedSliceLabel = s.label;
          }
          render();
        });

        legend.appendChild(item);
      });
    }

    async function handleToggleStar(key, nextState) {
      const touched = [];
      if (state.data && Array.isArray(state.data.projects)) {
        for (const p of state.data.projects) {
          if ((p.localPath || p.repoKey) === key) {
            touched.push({ p, prev: p.starred });
            p.starred = nextState;
          }
        }
        render();
      }
      try {
        await apiPost('/api/star', { key, starred: nextState });
      } catch (err) {
        for (const t of touched) t.p.starred = t.prev;
        render();
        showBanner('Star toggle failed: ' + err.message, 'error');
      }
    }

    function openLiveJobModal(title, jobIdOrPromise, onDone, opts = { mode: 'shelve' }) {
      const isWake = opts && opts.mode === 'wake';
      const body =
        '<div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;gap:8px;">' +
          '<span id="liveCount">' + (isWake ? 'Starting wake…' : 'Starting…') + '</span>' +
          '<span style="display:flex;gap:10px;align-items:center;">' +
            '<span id="liveElapsed" style="color:var(--muted);font-variant-numeric:tabular-nums;">0:00</span>' +
            '<span id="liveFreed" style="color:var(--green);font-weight:600;">' + (isWake ? 'Downloading…' : '0 B freed') + '</span>' +
          '</span>' +
        '</div>' +
        '<div class="progress-track"><div class="progress-fill running" id="liveBar" style="width:4%"></div></div>' +
        '<div class="live-active" id="liveActive"><span class="btn-spinner"></span>Initializing…</div>' +
        '<div class="live-log" id="liveLog"></div>';

      openModal(title, body, [
        { label: 'Running…', id: 'liveCloseBtn', disabled: true, onClick: closeModal }
      ]);

      let total = 1;
      let freedSoFar = 0;
      let restoredSoFar = 0;
      let doneCount = 0;
      let lastPct = 4;
      let lastLogPhase = '';
      let es = null;
      const startedAt = Date.now();

      function fmtElapsed(ms) {
        const secs = Math.max(0, Math.floor(ms / 1000));
        const m = Math.floor(secs / 60);
        const s = secs % 60;
        return m + ':' + (s < 10 ? '0' : '') + s;
      }

      const elapsedTimer = setInterval(() => {
        const el = document.getElementById('liveElapsed');
        if (el) el.textContent = fmtElapsed(Date.now() - startedAt);
      }, 500);

      state.modalCleanup = () => {
        clearInterval(elapsedTimer);
        if (es) {
          try { es.close(); } catch {}
          es = null;
        }
      };

      function appendLog(html) {
        const log = document.getElementById('liveLog');
        if (!log) return;
        const row = document.createElement('div');
        row.className = 'live-log-row';
        row.innerHTML = html;
        log.appendChild(row);
        log.scrollTop = log.scrollHeight;
      }

      function setBarPercent(pct) {
        const clamped = Math.max(lastPct, Math.min(100, Math.round(pct)));
        lastPct = clamped;
        const barEl = document.getElementById('liveBar');
        if (barEl) barEl.style.width = clamped + '%';
        return clamped;
      }

      function attachStream(jobId) {
        es = new EventSource('/api/jobs/' + encodeURIComponent(jobId) + '/events');

        es.onmessage = async (e) => {
          const ev = JSON.parse(e.data);
          const countEl = document.getElementById('liveCount');
          const freedEl = document.getElementById('liveFreed');
          const barEl = document.getElementById('liveBar');
          const activeEl = document.getElementById('liveActive');
          const closeBtn = document.getElementById('liveCloseBtn');

          if (ev.type === 'start') {
            total = Math.max(1, ev.total || 1);
            if (countEl) {
              countEl.textContent = isWake ? 'Connecting to GitHub…' : ('0 / ' + ev.total + ' processed');
            }
          } else if (ev.type === 'item-start') {
            if (activeEl) {
              activeEl.innerHTML = '<span class="btn-spinner"></span>' + esc((isWake ? 'Waking ' : '[' + ev.index + '/' + ev.total + '] ') + ev.name + (ev.branch ? ' (' + ev.branch + ')' : '') + ' — Preparing…');
            }
          } else if (ev.type === 'step') {
            const pct = typeof ev.percent === 'number' ? setBarPercent(ev.percent) : lastPct;
            if (countEl && typeof ev.percent === 'number') {
              countEl.textContent = (isWake ? 'Progress: ' : doneCount + ' / ' + total + ' · ') + pct + '%';
            }
            if (activeEl) {
              activeEl.innerHTML = '<span class="btn-spinner"></span>' + esc((typeof ev.percent === 'number' ? pct + '% · ' : '') + ev.message);
            }
            const phaseKey = ev.phase || ev.message;
            if (phaseKey && phaseKey !== lastLogPhase) {
              lastLogPhase = phaseKey;
              appendLog(
                '<span>• ' + esc(ev.message) + '</span>' +
                '<span style="color:var(--muted)">' + (typeof ev.percent === 'number' ? pct + '%' : '') + '</span>'
              );
            }
          } else if (ev.type === 'item-done') {
            doneCount += 1;
            freedSoFar += ev.freedBytes || 0;
            restoredSoFar += ev.sizeBytes || 0;
            const pct = setBarPercent(Math.round((doneCount / total) * 100));
            if (countEl) {
              countEl.textContent = isWake
                ? 'Restored (' + pct + '%)'
                : (doneCount + ' / ' + total + ' processed (' + pct + '%)');
            }
            if (freedEl) {
              freedEl.textContent = isWake ? (fmtBytes(restoredSoFar) + ' restored') : (fmtBytes(freedSoFar) + ' freed');
            }

            if (ev.status === 'ok') {
              appendLog(
                '<span style="color:var(--green)">✓ ' + esc(ev.name) + (ev.branch ? ' (' + esc(ev.branch) + ')' : '') + '</span>' +
                '<span style="color:var(--muted)">' + fmtBytes(isWake ? (ev.sizeBytes || 0) : (ev.freedBytes || 0)) + '</span>'
              );
            } else if (ev.status === 'skipped') {
              appendLog(
                '<span style="color:var(--yellow)">⏭ ' + esc(ev.name) + ' — ' + esc(ev.message || 'Skipped') + '</span>' +
                '<span style="color:var(--muted)">skipped</span>'
              );
            } else {
              appendLog(
                '<span style="color:var(--red)">✖ ' + esc(ev.name) + ' — ' + esc(ev.message || 'Failed') + '</span>' +
                '<span style="color:var(--red)">error</span>'
              );
            }
          } else if (ev.type === 'done' || ev.type === 'error') {
            if (es) { es.close(); es = null; }
            clearInterval(elapsedTimer);
            if (barEl) {
              barEl.classList.remove('running');
              barEl.style.width = '100%';
            }
            if (activeEl) {
              activeEl.style.color = ev.type === 'error' ? 'var(--red)' : 'var(--green)';
              if (ev.type === 'error') {
                activeEl.textContent = '✖ Finished with error: ' + (ev.error || 'Unknown error');
              } else if (isWake && ev.result) {
                activeEl.textContent = '✓ Woke ' + ev.result.name + ' at ' + ev.result.destPath;
              } else {
                activeEl.textContent = '✓ Completed! ' + fmtBytes(freedSoFar) + ' freed.';
              }
            }
            if (onDone) {
              if (closeBtn) closeBtn.textContent = 'Refreshing workspace…';
              try { await onDone(ev); } catch {}
            }
            if (closeBtn) {
              closeBtn.disabled = false;
              closeBtn.textContent = 'Done';
              closeBtn.className = 'primary';
            }
          }
        };

        es.onerror = () => {
          if (es) { es.close(); es = null; }
          clearInterval(elapsedTimer);
          const barEl = document.getElementById('liveBar');
          if (barEl) barEl.classList.remove('running');
          const closeBtn = document.getElementById('liveCloseBtn');
          if (closeBtn) {
            closeBtn.disabled = false;
            closeBtn.textContent = 'Close';
          }
        };
      }

      Promise.resolve(jobIdOrPromise)
        .then((val) => {
          const id = typeof val === 'string' ? val : val?.jobId;
          if (!id) throw new Error('Missing jobId');
          attachStream(id);
        })
        .catch((err) => {
          clearInterval(elapsedTimer);
          const barEl = document.getElementById('liveBar');
          if (barEl) barEl.classList.remove('running');
          const activeEl = document.getElementById('liveActive');
          if (activeEl) {
            activeEl.style.color = 'var(--red)';
            activeEl.textContent = '✖ Failed to start: ' + (err?.message || String(err));
          }
          const closeBtn = document.getElementById('liveCloseBtn');
          if (closeBtn) {
            closeBtn.disabled = false;
            closeBtn.textContent = 'Close';
          }
        });
    }

    async function handleDehydrateAll(btn) {
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Starting…';
      try {
        const { jobId } = await apiPost('/api/dehydrate/all/start', {
          deletionMode: 'trash',
          respectRecentDays: 7
        });
        openLiveJobModal('Dehydrating Stale Build Bloat (OS Trash)', jobId, async (ev) => {
          if (ev.result) {
            const heldMsg = ev.result.heldBackCount > 0
              ? ' (' + ev.result.heldBackCount + ' recent <7d cache(s) held back safely)'
              : '';
            showBanner('Dehydrated ' + ev.result.count + ' repo(s) to OS Trash: reclaimed ' + fmtBytes(ev.result.totalReclaimedBytes) + heldMsg, 'ok');
          }
          await loadProjects();
        });
      } catch (err) {
        showBanner('Dehydrate all failed: ' + err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = orig;
      }
    }

    async function renderBatchModal(opts = { scope: 'unstarred', createRepo: true, force: false, largeFileStrategy: 'block', secretStrategy: 'keep-local', note: '' }) {
      const secretStrat = opts.secretStrategy || 'keep-local';
      openModal('Batch Offload to GitHub', '<p style="color:var(--muted)">Running dry-run preflight across local branches…</p>', [
        { label: 'Cancel', onClick: closeModal }
      ]);

      const plan = await apiPost('/api/shelve/batch/plan', {
        scope: opts.scope,
        createRepo: opts.createRepo,
        force: opts.force,
        largeFileStrategy: opts.largeFileStrategy,
        secretStrategy: secretStrat
      });

      const readyGroup = [];
      const noRemoteGroup = [];
      const ignoredGroup = [];
      const oversizedGroup = [];

      for (const item of plan.items) {
        const kinds = item.plan.blockerKinds || [];
        if (item.plan.canProceed) {
          readyGroup.push(item);
        } else if (kinds.includes('oversized')) {
          oversizedGroup.push(item);
        } else if (kinds.includes('no-remote') && !kinds.includes('unaccounted-ignored')) {
          noRemoteGroup.push(item);
        } else if (kinds.includes('unaccounted-ignored')) {
          ignoredGroup.push(item);
        } else {
          noRemoteGroup.push(item);
        }
      }

      function renderBatchGroup(title, hint, colorCss, groupItems, kind) {
        if (groupItems.length === 0) return '';
        let html =
          '<div class="batch-group-header" style="color:' + colorCss + ';">' +
            esc(title) + ' (' + groupItems.length + ')' +
            (hint ? '<span class="batch-group-hint">' + esc(hint) + '</span>' : '') +
          '</div>';

        for (const item of groupItems) {
          let detail = '';
          let badge = '<span class="batch-status-ready">READY</span>';
          if (kind === 'ready') {
            const newRepoTag = item.plan.gitAction === 'create-and-push'
              ? ' · <span style="color:var(--cyan);font-weight:600;">NEW PRIVATE REPO</span>'
              : '';
            const vaultTag = item.plan.vaultCandidates.length
              ? ' · 🔐 ' + item.plan.vaultCandidates.length + ' vaulted'
              : '';
            const largeTag = item.plan.oversizedFiles.length
              ? (opts.largeFileStrategy === 'release'
                  ? ' · 📦 ' + item.plan.oversizedFiles.length + ' → GitHub Release'
                  : opts.largeFileStrategy === 'exclude'
                    ? ' · ✂️ ' + item.plan.oversizedFiles.length + ' large excluded'
                    : '')
              : '';
            detail = esc(item.plan.targetDehydratedRef || item.plan.gitAction) + newRepoTag + vaultTag + largeTag;
          } else if (kind === 'no-remote') {
            badge = '<span class="batch-status-blocked" style="color:var(--cyan)">NEEDS REPO</span>';
            detail = 'No GitHub remote configured yet';
          } else if (kind === 'ignored') {
            badge = '<span class="batch-status-blocked">UNBACKED-UP</span>';
            const files = item.plan.unaccountedIgnored.slice(0, 4).map(f => f.relPath).join(', ');
            const more = item.plan.unaccountedIgnored.length > 4
              ? ' +' + (item.plan.unaccountedIgnored.length - 4) + ' more'
              : '';
            detail = esc(files + more);
          } else if (kind === 'oversized') {
            badge = '<span class="batch-status-blocked" style="color:var(--red)">TOO LARGE</span>';
            detail = esc(item.plan.oversizedFiles.map(f => f.relPath + ' (' + fmtBytes(f.sizeBytes) + ')').join(', '));
          }

          html +=
            '<div class="batch-item">' +
              '<div style="min-width:0;flex:1;">' +
                '<div><strong>' + (item.isStarred ? '★ ' : '') + esc(item.name) + '</strong> <span style="color:var(--muted)">(' + esc(item.branch) + ')</span></div>' +
                '<div style="color:var(--muted);font-size:11px;margin-top:2px;">' + detail + '</div>' +
              '</div>' +
              '<div style="text-align:right;flex-shrink:0;">' +
                '<div>' + fmtBytes(item.sizeBytes) + '</div>' +
                badge +
              '</div>' +
            '</div>';
        }
        return html;
      }

      const itemsHtml = plan.items.length === 0
        ? '<div class="batch-item" style="color:var(--muted)">No matching local branches in this scope.</div>'
        : renderBatchGroup('Ready to Offload', 'Pushes to refs/heads/dehydrated/...', 'var(--green)', readyGroup, 'ready') +
          renderBatchGroup('Needs New Private GitHub Repo', 'Check "Auto-create private GitHub repos" below', 'var(--cyan)', noRemoteGroup, 'no-remote') +
          renderBatchGroup('Has Unbacked-Up Ignored Files', 'Star ★ to keep local, or check "Discard ignored" below', 'var(--yellow)', ignoredGroup, 'ignored') +
          renderBatchGroup('Too Large for GitHub (>95 MB)', 'GitHub rejects files over 100 MB', 'var(--red)', oversizedGroup, 'oversized');

      const body =
        '<div class="tabs" id="batchScopeTabs" style="margin-bottom:12px;">' +
          '<button class="tab ' + (opts.scope === 'unstarred' ? 'active' : '') + '" data-scope="unstarred">All Unstarred (keep ★ local)</button>' +
          '<button class="tab ' + (opts.scope === 'starred' ? 'active' : '') + '" data-scope="starred">All Starred ★</button>' +
          '<button class="tab ' + (opts.scope === 'all' ? 'active' : '') + '" data-scope="all">All Eligible Local</button>' +
        '</div>' +
        '<p style="font-size:13px;margin:8px 0;">' +
          '<strong style="color:var(--green)">' + plan.readyCount + ' ready</strong> · ' +
          '<strong style="color:var(--yellow)">' + plan.blockedCount + ' paused for review</strong> · ' +
          '<strong>' + fmtBytes(plan.totalFreeableBytes) + '</strong> will be freed' +
        '</p>' +
        '<div class="batch-list">' + itemsHtml + '</div>' +
        '<div style="margin:10px 0 6px;">' +
          '<label for="batchNoteInput" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Shared handoff note for AI agents (written to <code>REPOSHELF_HANDOFF.md</code> on every offloaded branch)</label>' +
          '<input type="text" id="batchNoteInput" value="' + esc(opts.note || '') + '" placeholder="e.g. Offloading inactive branches; pick up from REPOSHELF_HANDOFF.md" style="width:100%;" />' +
        '</div>' +
        '<div style="margin:10px 0 6px;padding:8px 10px;border-radius:8px;background:#111927;border:1px solid #263147;font-size:12px;color:var(--green);">' +
          '🔒 <strong>Secrets stay 100% local on this Mac</strong> — <code>.env</code>, <code>.p8</code>, and key files are <strong>NEVER uploaded to GitHub</strong> (not even encrypted).' +
        '</div>' +
        '<div style="margin:10px 0 6px;">' +
          '<label for="batchSecretStrategy" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Local secrets &amp; keys</label>' +
          '<select id="batchSecretStrategy" style="width:100%;">' +
            '<option value="keep-local" ' + (secretStrat === 'keep-local' ? 'selected' : '') + '>Keep secrets untouched in this folder (Recommended — local only)</option>' +
            '<option value="vault" ' + (secretStrat === 'vault' ? 'selected' : '') + '>Encrypt into local ~/.reposhelf/vault (Mac Keychain — local only)</option>' +
          '</select>' +
        '</div>' +
        '<div style="margin:10px 0 6px;">' +
          '<label for="batchLargeStrategy" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Large files (&gt;95 MB)</label>' +
          '<select id="batchLargeStrategy" style="width:100%;">' +
            '<option value="block" ' + (opts.largeFileStrategy === 'block' ? 'selected' : '') + '>Block &gt;95 MB files (safest)</option>' +
            '<option value="release" ' + (opts.largeFileStrategy === 'release' ? 'selected' : '') + '>Upload &gt;95 MB files to GitHub Release (up to 2 GB/file)</option>' +
            '<option value="exclude" ' + (opts.largeFileStrategy === 'exclude' ? 'selected' : '') + '>Exclude &amp; discard &gt;95 MB scratch files</option>' +
          '</select>' +
        '</div>' +
        '<label class="check-row"><input type="checkbox" id="batchCreateRepo" ' + (opts.createRepo ? 'checked' : '') + ' /> Auto-create private GitHub repos for local-only repos (private by default)</label>' +
        '<label class="check-row"><input type="checkbox" id="batchForce" ' + (opts.force ? 'checked' : '') + ' /> Discard unaccounted ignored files (e.g. local SQLite/assets)</label>';

      openModal('Batch Offload to GitHub', body, [
        { label: 'Cancel', onClick: closeModal },
        {
          label: 'Confirm Offload ' + plan.readyCount + ' Ready Branch(es)',
          id: 'confirmBatchBtn',
          className: 'warn',
          disabled: plan.readyCount === 0,
          onClick: async () => {
            const noteVal = document.getElementById('batchNoteInput')?.value?.trim() || '';
            const btn = document.getElementById('confirmBatchBtn');
            btn.disabled = true;
            btn.textContent = 'Starting…';
            try {
              const { jobId } = await apiPost('/api/shelve/batch/start', {
                scope: opts.scope,
                createRepo: opts.createRepo,
                force: opts.force,
                largeFileStrategy: opts.largeFileStrategy,
                secretStrategy: secretStrat,
                note: noteVal || undefined
              });
              openLiveJobModal('Offloading Branches to GitHub', jobId, async (ev) => {
                if (ev.result) {
                  const res = ev.result;
                  showBanner(
                    'Batch offloaded ' + res.succeeded.length + ' branch(es) (' + fmtBytes(res.totalFreedBytes) + ' freed), skipped ' + res.skipped.length + ', failed ' + res.failed.length,
                    res.failed.length > 0 ? 'error' : 'ok'
                  );
                }
                await loadProjects();
              });
            } catch (err) {
              closeModal();
              showBanner('Batch offload failed: ' + err.message, 'error');
            }
          }
        }
      ]);

      document.querySelectorAll('#batchScopeTabs .tab').forEach((t) => {
        t.addEventListener('click', () => {
          const noteVal = document.getElementById('batchNoteInput')?.value || '';
          renderBatchModal({ ...opts, scope: t.dataset.scope, note: noteVal });
        });
      });
      document.getElementById('batchSecretStrategy').addEventListener('change', (e) => {
        const noteVal = document.getElementById('batchNoteInput')?.value || '';
        renderBatchModal({ ...opts, secretStrategy: e.target.value, note: noteVal });
      });
      document.getElementById('batchLargeStrategy').addEventListener('change', (e) => {
        const noteVal = document.getElementById('batchNoteInput')?.value || '';
        renderBatchModal({ ...opts, largeFileStrategy: e.target.value, note: noteVal });
      });
      document.getElementById('batchCreateRepo').addEventListener('change', (e) => {
        const noteVal = document.getElementById('batchNoteInput')?.value || '';
        renderBatchModal({ ...opts, createRepo: e.target.checked, note: noteVal });
      });
      document.getElementById('batchForce').addEventListener('change', (e) => {
        const noteVal = document.getElementById('batchNoteInput')?.value || '';
        renderBatchModal({ ...opts, force: e.target.checked, note: noteVal });
      });
    }

    async function handleAddRoot() {
      const html =
        '<p style="color:var(--muted);font-size:13px;">Add a local folder containing your coding projects:</p>' +
        '<input type="text" id="newRootInput" placeholder="/Users/you/Documents/projects" style="width:100%;" />';
      openModal('Add Workspace Root', html, [
        { label: 'Cancel', onClick: closeModal },
        {
          label: 'Add Root',
          className: 'primary',
          onClick: async () => {
            const dir = document.getElementById('newRootInput').value.trim();
            if (!dir) return;
            try {
              await apiPost('/api/roots', { dir });
              closeModal();
              showBanner('Added workspace root: ' + dir, 'ok');
              await loadProjects();
            } catch (err) {
              showBanner('Add root failed: ' + err.message, 'error');
            }
          }
        }
      ]);
    }

    function dangerBadgeHtml(danger) {
      if (!danger) return '';
      const cls = String(danger).toLowerCase();
      return '<span class="danger-badge ' + esc(cls) + '">' + esc(danger) + '</span>';
    }

    function renderArtifactDiagCards(items, isHeldBackSection) {
      if (!items || items.length === 0) return '';
      return items.map((art) => (
        '<div class="artifact-diag-card">' +
          '<div class="artifact-diag-head">' +
            '<div>' +
              dangerBadgeHtml(art.danger) + ' ' +
              '<strong><code>' + esc(art.relPath) + '</code></strong> ' +
              '<span style="color:var(--muted)">(' + esc(art.label) + ')</span>' +
              (isHeldBackSection ? ' <span class="held-pill">Held back (&lt;7d)</span>' : '') +
            '</div>' +
            '<strong style="font-variant-numeric:tabular-nums;">' + fmtBytes(art.sizeBytes) + '</strong>' +
          '</div>' +
          '<div class="artifact-diag-detail"><strong>What it is:</strong> ' + esc(art.whatItIs) + '</div>' +
          '<div class="artifact-diag-detail"><strong>On delete:</strong> ' + esc(art.whatHappensOnDelete) + '</div>' +
          (art.heldBackReason ? '<div class="artifact-diag-detail" style="color:var(--yellow)">' + esc(art.heldBackReason) + '</div>' : '') +
          '<div class="artifact-diag-cmd">Rebuild: ' + esc(art.rebuildCommand) + '</div>' +
        '</div>'
      )).join('');
    }

    async function renderDehydrateModal(p, opts = { deletionMode: 'trash', includeHeldBack: false }) {
      const mode = opts.deletionMode === 'permanent' ? 'permanent' : 'trash';
      const includeHeldBack = Boolean(opts.includeHeldBack);
      openModal(
        'Dehydrate ' + p.name,
        '<p style="color:var(--muted)"><span class="btn-spinner"></span>Building confirmed dehydrate plan &amp; verifying git-tracked files…</p>',
        [{ label: 'Cancel', onClick: closeModal }]
      );

      let plan;
      try {
        plan = await apiPost('/api/dehydrate/plan', {
          target: p.localPath,
          deletionMode: mode,
          respectRecentDays: includeHeldBack ? 0 : 7,
          includeHeldBack
        });
      } catch (err) {
        closeModal();
        showBanner('Dehydrate plan failed: ' + err.message, 'error');
        return;
      }

      const eligibleHtml = plan.artifacts.length > 0
        ? '<p style="font-size:12px;color:var(--muted);margin:8px 0 6px;"><strong>Selected for dehydration (' + plan.artifacts.length + '):</strong></p>' +
          renderArtifactDiagCards(plan.artifacts, false)
        : '<p style="font-size:12px;color:var(--muted);">No stale caches eligible right now. Recently modified caches below are held back for safety.</p>';

      const heldHtml = plan.heldBackArtifacts.length > 0
        ? '<p style="font-size:12px;color:var(--yellow);margin:10px 0 6px;"><strong>Held Back (&lt;7 days active, excluded from totals):</strong> ' +
          plan.heldBackArtifacts.length + ' item(s), ' + fmtBytes(plan.heldBackBytes) + '</p>' +
          renderArtifactDiagCards(plan.heldBackArtifacts, true)
        : '';

      const planMetaHtml =
        '<div class="plan-meta-box">' +
          '<div><strong>Plan:</strong> <code>' + esc(plan.planId) + '</code> (hash <code>' + esc(plan.planHash.slice(0, 12)) + '</code>, 15m TTL)</div>' +
          '<div><strong>Highest risk:</strong> ' + (plan.highestDanger ? dangerBadgeHtml(plan.highestDanger) : '<span style="color:var(--muted)">None</span>') + ' · <strong>' + fmtBytes(plan.reclaimBytes) + '</strong></div>' +
        '</div>';

      const controlsHtml =
        '<div style="margin:10px 0 6px;">' +
          '<label for="dehydrateModeSelect" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Deletion Mode</label>' +
          '<select id="dehydrateModeSelect" style="width:100%;">' +
            '<option value="trash" ' + (mode === 'trash' ? 'selected' : '') + '>Move to OS Trash (Reversible, Recommended)</option>' +
            '<option value="permanent" ' + (mode === 'permanent' ? 'selected' : '') + '>Permanent Delete (Faster, cannot undo)</option>' +
          '</select>' +
        '</div>' +
        (plan.heldBackArtifacts.length > 0 || includeHeldBack
          ? '<label class="check-row"><input type="checkbox" id="dehydrateIncludeRecent" ' + (includeHeldBack ? 'checked' : '') + ' /> Include caches modified within the last 7 days</label>'
          : '');

      const body =
        '<p style="color:var(--muted);font-size:12px;margin-top:0;">Source code, <code>.git</code>, and <code>.env</code>/<code>.p8</code> keys are strictly protected by canonical path &amp; symlink guards.</p>' +
        planMetaHtml +
        controlsHtml +
        eligibleHtml +
        heldHtml;

      openModal('Dehydrate Plan: ' + p.name, body, [
        { label: 'Cancel', onClick: closeModal },
        {
          label: (mode === 'trash' ? 'Move ' : 'Permanently Delete ') + plan.itemCount + ' Item(s) (' + fmtBytes(plan.reclaimBytes) + ')',
          id: 'confirmDehydrateBtn',
          className: mode === 'permanent' ? 'warn' : 'primary',
          disabled: plan.itemCount === 0,
          onClick: async () => {
            const confirmBtn = document.getElementById('confirmDehydrateBtn');
            confirmBtn.disabled = true;
            confirmBtn.textContent = mode === 'trash' ? 'Moving to Trash…' : 'Deleting…';
            try {
              const res = await apiPost('/api/dehydrate', {
                target: p.localPath,
                planId: plan.planId,
                deletionMode: mode
              });
              closeModal();
              const modeLabel = res.deletionMode === 'trash' ? 'moved to OS Trash' : 'permanently deleted';
              showBanner('Dehydrated ' + p.name + ' (' + fmtBytes(res.reclaimedBytes) + ' ' + modeLabel + ')', 'ok');
              await loadProjects();
            } catch (err) {
              closeModal();
              showBanner('Dehydrate failed: ' + err.message, 'error');
            }
          }
        }
      ]);

      const modeEl = document.getElementById('dehydrateModeSelect');
      if (modeEl) {
        modeEl.onchange = () => renderDehydrateModal(p, { deletionMode: modeEl.value, includeHeldBack });
      }
      const incEl = document.getElementById('dehydrateIncludeRecent');
      if (incEl) {
        incEl.onchange = () => renderDehydrateModal(p, { deletionMode: mode, includeHeldBack: incEl.checked });
      }
    }

    async function handleDehydrate(p) {
      await renderDehydrateModal(p, { deletionMode: 'trash', includeHeldBack: false });
    }

    async function renderShelveModal(p, opts = { createRepo: true, force: false, largeFileStrategy: 'block', secretStrategy: 'keep-local' }) {
      const secretStrat = opts.secretStrategy || 'keep-local';
      const plan = await apiPost('/api/shelve/plan', {
        target: p.localPath,
        createRepo: opts.createRepo,
        force: opts.force,
        largeFileStrategy: opts.largeFileStrategy,
        secretStrategy: secretStrat
      });

      const ignoredHtml = plan.unaccountedIgnored.length
        ? '<p style="font-size:12px;color:var(--muted)"><strong>Unaccounted ignored:</strong> ' +
          plan.unaccountedIgnored.slice(0, 6).map(f => esc(f.relPath) + ' (' + fmtBytes(f.sizeBytes) + ')').join(', ') +
          '</p>'
        : '';

      const oversizedHtml = plan.oversizedFiles.length
        ? '<p style="font-size:12px;color:var(--red)"><strong>Oversized files:</strong> ' +
          plan.oversizedFiles.map(f => esc(f.relPath) + ' (' + fmtBytes(f.sizeBytes) + ')').join(', ') +
          '</p>'
        : '';

      const friendlyBlockers = [];
      const kinds = plan.blockerKinds || [];
      if (kinds.includes('no-remote')) {
        friendlyBlockers.push('No GitHub remote configured yet — check "Initialize Git & create a private GitHub repo" above to push and shelve.');
      }
      if (kinds.includes('unaccounted-ignored')) {
        friendlyBlockers.push(plan.unaccountedIgnored.length + ' ignored item(s) are not backed up to GitHub — check "Discard unaccounted ignored files" above if you do not need them.');
      }
      if (kinds.includes('oversized')) {
        friendlyBlockers.push('Contains file(s) over 95 MB (GitHub rejects files over 100 MB).');
      }
      const blockersHtml = friendlyBlockers.length
        ? '<p style="color:var(--yellow);font-size:13px;"><strong>Needs Review:</strong><br>' + friendlyBlockers.map(esc).join('<br>') + '</p>'
        : '';

      const largeStrategyOpt = plan.oversizedFiles.length > 0
        ? '<div style="margin:10px 0 6px;">' +
            '<label for="optLargeStrategy" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Large files (&gt;95 MB)</label>' +
            '<select id="optLargeStrategy" style="width:100%;">' +
              '<option value="block" ' + (opts.largeFileStrategy === 'block' ? 'selected' : '') + '>Block &gt;95 MB files (safest)</option>' +
              '<option value="release" ' + (opts.largeFileStrategy === 'release' ? 'selected' : '') + '>Upload &gt;95 MB files to GitHub Release (up to 2 GB/file)</option>' +
              '<option value="exclude" ' + (opts.largeFileStrategy === 'exclude' ? 'selected' : '') + '>Exclude &amp; discard &gt;95 MB scratch files</option>' +
            '</select>' +
          '</div>'
        : '';

      const createRepoOpt = (!plan.remoteUrl || !plan.isGitRepo)
        ? '<label class="check-row"><input type="checkbox" id="optCreateRepo" ' + (opts.createRepo ? 'checked' : '') + ' /> Initialize Git &amp; create a private GitHub repo (private by default)</label>'
        : '';

      const forceOpt = plan.unaccountedIgnored.length > 0
        ? '<label class="check-row"><input type="checkbox" id="optForce" ' + (opts.force ? 'checked' : '') + ' /> Force discard unaccounted ignored files</label>'
        : '';

      const targetRefHtml = plan.targetDehydratedRef
        ? '<p><strong>Target Ref:</strong> <code>' + esc(plan.targetDehydratedRef) + '</code> <span style="color:var(--muted)">(keeps main &amp; dev clean)</span></p>'
        : '';

      const noteOpt =
        '<div style="margin:12px 0 6px;">' +
        '<label for="shelveNoteInput" style="display:block;font-size:12px;color:var(--muted);margin-bottom:5px;">' +
        'Handoff note for AI agents / future you (written to <code>REPOSHELF_HANDOFF.md</code>)' +
        '</label>' +
        '<input type="text" id="shelveNoteInput" placeholder="e.g. Paused mid-refactor on armor hitboxes..." style="width:100%;" />' +
        '</div>';

      const secretOpt =
        '<div style="margin:10px 0 6px;padding:8px 10px;border-radius:8px;background:#111927;border:1px solid #263147;font-size:12px;color:var(--green);">' +
          '🔒 <strong>Secrets stay 100% local on this Mac</strong> — <code>.env</code>, <code>.p8</code>, and key files are <strong>NEVER uploaded to GitHub</strong> (not even encrypted).' +
        '</div>' +
        '<div style="margin:10px 0 6px;">' +
          '<label for="optSecretStrategy" style="display:block;font-size:12px;color:var(--muted);margin-bottom:4px;">Local secrets &amp; keys</label>' +
          '<select id="optSecretStrategy" style="width:100%;">' +
            '<option value="keep-local" ' + (secretStrat === 'keep-local' ? 'selected' : '') + '>Keep secrets untouched in this folder (Recommended — local only)</option>' +
            '<option value="vault" ' + (secretStrat === 'vault' ? 'selected' : '') + '>Encrypt into local ~/.reposhelf/vault (Mac Keychain — local only)</option>' +
          '</select>' +
        '</div>';

      const body =
        '<p style="color:var(--muted);font-size:12px;">Shelve pushes your code + uncommitted WIP to GitHub and removes the local folder (unlike Dehydrate, which only deletes caches like <code>node_modules</code>).</p>' +
        '<p><strong>Project:</strong> ' + esc(plan.name) + ' (' + fmtBytes(plan.localSizeBytes) + ')</p>' +
        '<p><strong>Git Action:</strong> ' + esc(plan.gitAction) + ' on branch <code>' + esc(plan.branch) + '</code></p>' +
        targetRefHtml +
        '<p><strong>Local Secrets Detected:</strong> ' + (plan.vaultCandidates.length ? plan.vaultCandidates.map(f => esc(f.relPath)).join(', ') : 'none') + '</p>' +
        '<p><strong>Stub:</strong> ' + (plan.willCreateStub ? 'Leave .reposhelf.json stub' : 'Remove folder completely') + '</p>' +
        secretOpt + ignoredHtml + oversizedHtml + largeStrategyOpt + noteOpt + createRepoOpt + forceOpt + blockersHtml;

      openModal('Shelve ' + p.name, body, [
        { label: 'Cancel', onClick: closeModal },
        {
          label: 'Confirm Shelve',
          id: 'confirmShelveBtn',
          className: 'warn',
          disabled: !plan.canProceed,
          onClick: async () => {
            const confirmBtn = document.getElementById('confirmShelveBtn');
            confirmBtn.disabled = true;
            confirmBtn.textContent = 'Starting…';
            try {
              const noteVal = document.getElementById('shelveNoteInput')?.value?.trim() || '';
              const { jobId } = await apiPost('/api/shelve/start', {
                target: p.localPath,
                createRepo: opts.createRepo,
                force: opts.force,
                largeFileStrategy: opts.largeFileStrategy,
                secretStrategy: secretStrat,
                note: noteVal || undefined
              });
              openLiveJobModal('Shelving ' + p.name + ' to GitHub', jobId, async (ev) => {
                if (ev.result) {
                  showBanner('Shelved ' + p.name + ' (' + fmtBytes(ev.result.freedBytes) + ' freed)', 'ok');
                }
                await loadProjects();
              });
            } catch (err) {
              closeModal();
              showBanner('Shelve failed: ' + err.message, 'error');
            }
          }
        }
      ]);

      const ssEl = document.getElementById('optSecretStrategy');
      if (ssEl) {
        ssEl.onchange = () => renderShelveModal(p, { ...opts, secretStrategy: ssEl.value });
      }
      const lsEl = document.getElementById('optLargeStrategy');
      if (lsEl) {
        lsEl.onchange = () => renderShelveModal(p, { ...opts, largeFileStrategy: lsEl.value });
      }
      const crEl = document.getElementById('optCreateRepo');
      if (crEl) {
        crEl.onchange = () => renderShelveModal(p, { ...opts, createRepo: crEl.checked });
      }
      const forceEl = document.getElementById('optForce');
      if (forceEl) {
        forceEl.onchange = () => renderShelveModal(p, { ...opts, force: forceEl.checked });
      }
    }

    async function handleShelve(p) {
      openModal(
        'Shelve ' + p.name,
        '<p style="color:var(--muted)"><span class="btn-spinner"></span>Inspecting repository &amp; checking GitHub…</p>',
        [{ label: 'Cancel', onClick: closeModal }]
      );
      try {
        await renderShelveModal(p, { createRepo: true, force: false, largeFileStrategy: 'block', secretStrategy: 'keep-local' });
      } catch (err) {
        closeModal();
        showBanner('Shelve plan error: ' + err.message, 'error');
      }
    }

    async function handleWake(p, btn) {
      const orig = btn.textContent;
      btn.disabled = true;
      btn.innerHTML = '<span class="btn-spinner"></span>Waking…';
      const target = p.localPath || p.githubRepo || p.name;
      const startPromise = apiPost('/api/wake/start', { target }).catch((err) => {
        btn.disabled = false;
        btn.textContent = orig;
        showBanner('Wake failed: ' + err.message, 'error');
        throw err;
      });
      openLiveJobModal(
        'Waking ' + p.name,
        startPromise,
        async (ev) => {
          if (ev.type === 'done' && ev.result) {
            showBanner('Woke ' + ev.result.name + ' at ' + ev.result.destPath, 'ok');
            await loadProjects();
          } else if (ev.type === 'error') {
            showBanner('Wake failed: ' + (ev.error || 'Unknown error'), 'error');
            btn.disabled = false;
            btn.textContent = orig;
          }
        },
        { mode: 'wake' }
      );
    }

    async function handlePeek(repo, subpath = '') {
      openModal(
        'Peek: ' + repo,
        '<p style="color:var(--muted)"><span class="btn-spinner"></span>Loading files from GitHub…</p>',
        [{ label: 'Close', onClick: closeModal }]
      );
      try {
        const res = await fetch('/api/browse?repo=' + encodeURIComponent(repo) + '&path=' + encodeURIComponent(subpath));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Browse failed');

        if (data.kind === 'dir') {
          const parent = subpath.includes('/') ? subpath.split('/').slice(0, -1).join('/') : '';
          let html = '<p style="color:var(--muted);font-size:12px;">' + esc(repo + '/' + subpath) + '</p>';
          if (subpath) {
            html += '<div class="browse-entry" data-repo="' + esc(repo) + '" data-path="' + esc(parent) + '">📁 ..</div>';
          }
          for (const e of data.entries) {
            const icon = e.type === 'dir' ? '📁' : '📄';
            const size = e.type === 'dir' ? '' : '<span style="color:var(--muted)">' + fmtBytes(e.size) + '</span>';
            html += '<div class="browse-entry" data-repo="' + esc(repo) + '" data-path="' + esc(e.path) + '"><span>' + icon + ' ' + esc(e.name) + '</span>' + size + '</div>';
          }
          openModal('Peek: ' + repo, html, [{ label: 'Close', onClick: closeModal }]);
          document.querySelectorAll('#modalBody .browse-entry').forEach((el) => {
            el.addEventListener('click', () => handlePeek(el.dataset.repo, el.dataset.path));
          });
        } else {
          const parent = subpath.includes('/') ? subpath.split('/').slice(0, -1).join('/') : '';
          const html = '<p style="color:var(--muted);font-size:12px;">' + esc(repo + '/' + data.path) + ' (' + fmtBytes(data.size) + ')</p><pre>' + esc(data.content) + '</pre>';
          openModal('File: ' + data.path, html, [
            { label: 'Back', onClick: () => handlePeek(repo, parent) },
            { label: 'Close', onClick: closeModal }
          ]);
        }
      } catch (err) {
        showBanner('Peek error: ' + err.message, 'error');
      }
    }

    function render() {
      const d = state.data;
      if (!d) return;

      document.getElementById('subtitle').textContent =
        'Scanning ' + d.roots.length + ' root(s)' +
        (d.ghUser ? ' · GitHub @' + d.ghUser : '') +
        (d.acceleratedBy === 'rust' ? ' · ⚡ Rust' : '');
      document.getElementById('statLocal').textContent = fmtBytes(d.totals.totalLocalBytes);
      document.getElementById('statBloat').textContent = fmtBytes(d.totals.totalReclaimableBytes);
      document.getElementById('statActive').textContent = d.totals.activeCount + ' / ' + (d.totals.worktreeCount || 0);
      document.getElementById('statCloud').textContent = d.totals.shelvedCount + ' / ' + d.totals.cloudCount;

      renderPie();

      const chip = document.getElementById('sliceChip');
      if (state.selectedSlicePaths) {
        chip.classList.add('show');
        document.getElementById('sliceChipText').textContent = 'Filtered to slice: ' + (state.selectedSliceLabel || '');
      } else {
        chip.classList.remove('show');
      }

      const q = state.search.trim().toLowerCase();
      const filtered = d.projects.filter((p) => {
        if (state.selectedSlicePaths && (!p.localPath || !state.selectedSlicePaths.has(p.localPath))) {
          return false;
        }
        if (state.filter === 'starred') {
          if (!p.starred) return false;
        } else if (state.filter === 'worktrees') {
          if (!p.isWorktree) return false;
        } else if (state.filter !== 'all' && p.state !== state.filter) {
          return false;
        }
        if (
          q &&
          !p.name.toLowerCase().includes(q) &&
          !(p.branch || '').toLowerCase().includes(q) &&
          !(p.githubRepo || '').toLowerCase().includes(q) &&
          !(p.localPath || '').toLowerCase().includes(q)
        ) {
          return false;
        }
        return true;
      });

      const list = document.getElementById('projectList');
      list.innerHTML = '';

      if (filtered.length === 0) {
        list.innerHTML = '<div class="stat-card" style="color:var(--muted)">No matching projects.</div>';
        return;
      }

      for (const p of filtered) {
        const row = document.createElement('div');
        row.className = 'project-row';

        const metaParts = [];
        if (p.githubRepo) metaParts.push(p.githubRepo);
        if (p.branch) metaParts.push('branch: ' + p.branch);
        if (p.dirtySummary) metaParts.push('⚠ ' + p.dirtySummary);
        if (p.hasVault) metaParts.push('🔐 ' + p.vaultFileCount + ' vaulted');
        if (p.localPath) metaParts.push(p.localPath.replace(/^[/]Users[/][^/]+/, '~'));

        const ghLinkHtml = p.githubRepo
          ? '<a class="gh-link" href="https://github.com/' + esc(p.githubRepo) + '" target="_blank" rel="noreferrer">↗</a>'
          : '';
        const wtPill = p.isAgentWorktree
          ? '<span class="pill wt">AGENT WT</span>'
          : (p.isWorktree ? '<span class="pill wt">WORKTREE</span>' : '');
        const noGitPill = !p.isGitRepo ? '<span class="pill">NO GIT</span>' : '';

        const dangerPill = p.highestDanger && (p.reclaimableBytes > 0 || (p.heldBackCount || 0) > 0)
          ? dangerBadgeHtml(p.highestDanger)
          : '';
        const heldPill = (p.heldBackCount || 0) > 0
          ? '<span class="held-pill" title="Modified within the last 7 days; excluded from bulk dehydrate">' + p.heldBackCount + ' recent held back (' + fmtBytes(p.heldBackBytes || 0) + ')</span>'
          : '';

        row.innerHTML =
          '<div>' +
            '<div class="project-title">' +
              '<button class="star-btn ' + (p.starred ? 'starred' : '') + '" title="' + (p.starred ? 'Unstar' : 'Star as important') + '">' + (p.starred ? '★' : '☆') + '</button>' +
              esc(p.name) + wtPill + noGitPill + dangerPill + heldPill + ghLinkHtml +
            '</div>' +
            '<div class="project-meta">' + esc(metaParts.join(' · ') || 'local folder') + '</div>' +
          '</div>' +
          '<div><span class="badge ' + p.state + '">' + p.state + '</span></div>' +
          '<div class="size-col">' +
            (p.sizeBytes > 0 ? fmtBytes(p.sizeBytes) : '—') +
            (p.reclaimableBytes > 0 ? '<div class="bloat">-' + fmtBytes(p.reclaimableBytes) + ' bloat</div>' : '') +
            ((p.heldBackBytes || 0) > 0 ? '<div style="color:var(--yellow);font-size:11px;">' + fmtBytes(p.heldBackBytes) + ' held (&lt;7d)</div>' : '') +
          '</div>' +
          '<div class="actions"></div>';

        const starBtn = row.querySelector('.star-btn');
        starBtn.addEventListener('click', () => handleToggleStar(p.localPath || p.repoKey, !p.starred));

        const actions = row.querySelector('.actions');
        if (p.localPath && (p.reclaimableBytes > 0 || (p.heldBackCount || 0) > 0) && p.state !== 'shelved') {
          const btn = document.createElement('button');
          btn.textContent = 'Dehydrate';
          btn.title = 'Review plain-English risk diagnostics, rebuild commands, and move stale caches to OS Trash.';
          btn.onclick = () => handleDehydrate(p);
          actions.appendChild(btn);
        }
        if (p.localPath && (p.state === 'active' || p.state === 'dehydrated')) {
          const btn = document.createElement('button');
          btn.className = 'warn';
          btn.textContent = 'Shelve';
          btn.title = 'Push code + uncommitted WIP to a private GitHub dehydrated/... branch, verify SHA, and free local SSD space (keys stay local).';
          btn.onclick = () => handleShelve(p);
          actions.appendChild(btn);
        }
        if (p.state === 'shelved' || p.state === 'cloud') {
          const btn = document.createElement('button');
          btn.className = 'primary';
          btn.textContent = 'Wake';
          btn.title = 'Clone repo from GitHub, replay any saved WIP snapshot, and restore your local .env/key files.';
          btn.onclick = () => handleWake(p, btn);
          actions.appendChild(btn);
        }
        if (p.githubRepo) {
          const btn = document.createElement('button');
          btn.textContent = 'Peek';
          btn.title = 'Browse files in this GitHub repository without cloning it locally.';
          btn.onclick = () => handlePeek(p.githubRepo, '');
          actions.appendChild(btn);
        }

        list.appendChild(row);
      }
    }

    document.getElementById('modeWholeBtn').addEventListener('click', () => {
      state.pieMode = 'whole';
      document.getElementById('modeWholeBtn').classList.add('active');
      document.getElementById('modeLocalBtn').classList.remove('active');
      document.getElementById('legendTitle').textContent = 'System Disk Slices by Local Branch';
      renderPie();
    });
    document.getElementById('modeLocalBtn').addEventListener('click', () => {
      state.pieMode = 'local';
      document.getElementById('modeLocalBtn').classList.add('active');
      document.getElementById('modeWholeBtn').classList.remove('active');
      document.getElementById('legendTitle').textContent = 'Local Branches Breakdown';
      renderPie();
    });
    document.getElementById('sliceChipClear').addEventListener('click', () => {
      state.selectedSliceId = null;
      state.selectedSlicePaths = null;
      render();
    });
    document.getElementById('dehydrateAllBtn').addEventListener('click', (e) => handleDehydrateAll(e.target));
    document.getElementById('batchOffloadBtn').addEventListener('click', () => renderBatchModal());

    document.getElementById('filterTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab');
      if (!btn) return;
      document.querySelectorAll('#filterTabs .tab').forEach(t => t.classList.remove('active'));
      btn.classList.add('active');
      state.filter = btn.dataset.filter;
      render();
    });
    document.getElementById('searchInput').addEventListener('input', (e) => {
      state.search = e.target.value;
      render();
    });
    document.getElementById('sortSelect').addEventListener('change', (e) => {
      state.sort = e.target.value;
      sortProjectsInMemory();
      render();
    });
    document.getElementById('refreshBtn').addEventListener('click', () => loadProjects(true));
    document.getElementById('addRootBtn').addEventListener('click', handleAddRoot);
    document.getElementById('bannerClose').addEventListener('click', hideBanner);
    document.getElementById('modalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modalBackdrop') closeModal();
    });

    loadProjects();
  </script>
</body>
</html>`;
}
