export function renderDashboardHtml(sessionToken: string): string {
  const escapedToken = JSON.stringify(sessionToken);
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>RepoShelf — GitHub Smart Sync</title>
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
      max-width: 1160px;
      margin: 0 auto;
      padding: 28px 24px 64px;
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 16px;
      flex-wrap: wrap;
      margin-bottom: 24px;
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
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(190px, 1fr));
      gap: 12px;
      margin-bottom: 22px;
    }
    .stat-card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
    }
    .stat-label {
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.06em;
      color: var(--muted);
    }
    .stat-value {
      margin-top: 6px;
      font-size: 22px;
      font-weight: 700;
      font-variant-numeric: tabular-nums;
    }
    .toolbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 16px;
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
      border-color: rgba(245, 185, 66, 0.4);
      color: var(--yellow);
    }
    .controls {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    input[type="search"], select {
      background: var(--panel);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 13px;
      outline: none;
    }
    input[type="search"]:focus, select:focus {
      border-color: var(--accent);
    }
    .project-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .project-row {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 14px 16px;
      display: grid;
      grid-template-columns: 1.6fr 120px 150px auto;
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
      max-width: 680px;
      width: 100%;
      max-height: 85vh;
      overflow: auto;
      padding: 20px;
    }
    .modal h2 { margin: 0 0 12px; font-size: 18px; }
    pre {
      background: #080a0f;
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 12px;
      overflow: auto;
      font-size: 12px;
      max-height: 360px;
    }
    .toast {
      position: fixed;
      bottom: 20px;
      right: 20px;
      background: #171d2b;
      border: 1px solid var(--border);
      padding: 10px 14px;
      border-radius: 8px;
      font-size: 13px;
      display: none;
      z-index: 60;
    }
    .toast.show { display: block; }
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
        <button id="refreshBtn">Refresh GitHub</button>
      </div>
    </header>

    <section class="stats-grid">
      <div class="stat-card">
        <div class="stat-label">Local Disk Used</div>
        <div class="stat-value" id="statLocal">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Reclaimable Bloat</div>
        <div class="stat-value" style="color: var(--magenta)" id="statBloat">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Active / Dehydrated</div>
        <div class="stat-value" id="statActive">—</div>
      </div>
      <div class="stat-card">
        <div class="stat-label">Shelved / Cloud</div>
        <div class="stat-value" id="statCloud">—</div>
      </div>
    </section>

    <div class="toolbar">
      <div class="tabs" id="filterTabs">
        <button class="tab active" data-filter="all">All</button>
        <button class="tab" data-filter="active">Active</button>
        <button class="tab" data-filter="dehydrated">Dehydrated</button>
        <button class="tab" data-filter="shelved">Shelved</button>
        <button class="tab" data-filter="cloud">Cloud</button>
      </div>
      <div class="controls">
        <input type="search" id="searchInput" placeholder="Filter projects..." />
        <select id="sortSelect">
          <option value="size">Sort: Size</option>
          <option value="name">Sort: Name</option>
          <option value="recent">Sort: Recent</option>
        </select>
      </div>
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

  <div class="toast" id="toast"></div>

  <script>
    const TOKEN = ${escapedToken};
    let state = { data: null, filter: 'all', search: '', sort: 'size' };

    function fmtBytes(bytes) {
      if (!bytes || bytes <= 0) return '0 B';
      const units = ['B', 'KB', 'MB', 'GB', 'TB'];
      let v = bytes, i = 0;
      while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
      return (v >= 100 || i === 0 ? v.toFixed(0) : v.toFixed(1)) + ' ' + units[i];
    }

    function showToast(msg) {
      const el = document.getElementById('toast');
      el.textContent = msg;
      el.classList.add('show');
      setTimeout(() => el.classList.remove('show'), 3200);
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
      const res = await fetch('/api/projects?sort=' + encodeURIComponent(state.sort) + (refresh ? '&refresh=1' : ''));
      state.data = await res.json();
      render();
    }

    function openModal(title, bodyHtml, buttons) {
      document.getElementById('modalTitle').textContent = title;
      document.getElementById('modalBody').innerHTML = bodyHtml;
      const actions = document.getElementById('modalActions');
      actions.innerHTML = '';
      for (const b of buttons) {
        const btn = document.createElement('button');
        btn.textContent = b.label;
        if (b.className) btn.className = b.className;
        btn.disabled = Boolean(b.disabled);
        btn.onclick = b.onClick;
        actions.appendChild(btn);
      }
      document.getElementById('modalBackdrop').classList.add('open');
    }

    function closeModal() {
      document.getElementById('modalBackdrop').classList.remove('open');
    }

    async function handleDehydrate(p) {
      try {
        const res = await apiPost('/api/dehydrate', { target: p.localPath });
        showToast('Dehydrated ' + p.name + ' (' + fmtBytes(res.reclaimedBytes) + ' freed)');
        await loadProjects();
      } catch (err) {
        showToast('Error: ' + err.message);
      }
    }

    async function handleShelve(p) {
      try {
        const plan = await apiPost('/api/shelve/plan', { target: p.localPath });
        const blockersHtml = plan.blockers.length
          ? '<p style="color:var(--red)"><strong>Blockers:</strong><br>' + plan.blockers.map(esc).join('<br>') + '</p>'
          : '';
        const body =
          '<p><strong>Project:</strong> ' + esc(plan.name) + ' (' + fmtBytes(plan.localSizeBytes) + ')</p>' +
          '<p><strong>Git Action:</strong> ' + esc(plan.gitAction) + ' on branch <code>' + esc(plan.branch) + '</code></p>' +
          '<p><strong>Vault Secrets:</strong> ' + (plan.vaultCandidates.length ? plan.vaultCandidates.map(f => esc(f.relPath)).join(', ') : 'none') + '</p>' +
          '<p><strong>Stub:</strong> ' + (plan.willCreateStub ? 'Leave .reposhelf.json stub' : 'Remove folder completely') + '</p>' +
          blockersHtml;

        openModal('Shelve ' + p.name, body, [
          { label: 'Cancel', onClick: closeModal },
          {
            label: 'Confirm Shelve',
            className: 'warn',
            disabled: !plan.canProceed,
            onClick: async () => {
              closeModal();
              try {
                const res = await apiPost('/api/shelve', { target: p.localPath });
                showToast('Shelved ' + p.name + ' (' + fmtBytes(res.freedBytes) + ' freed)');
                await loadProjects();
              } catch (err) {
                showToast('Shelve failed: ' + err.message);
              }
            }
          }
        ]);
      } catch (err) {
        showToast('Error: ' + err.message);
      }
    }

    async function handleWake(p) {
      try {
        showToast('Waking ' + p.name + '...');
        const target = p.localPath || p.githubRepo || p.name;
        const res = await apiPost('/api/wake', { target });
        showToast('Woke ' + res.name + ' at ' + res.destPath);
        await loadProjects();
      } catch (err) {
        showToast('Wake failed: ' + err.message);
      }
    }

    async function handlePeek(repo, subpath = '') {
      try {
        const res = await fetch('/api/browse?repo=' + encodeURIComponent(repo) + '&path=' + encodeURIComponent(subpath));
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Browse failed');

        if (data.kind === 'dir') {
          const parent = subpath.includes('/') ? subpath.split('/').slice(0, -1).join('/') : '';
          let html = '<p style="color:var(--muted);font-size:12px;">' + esc(repo + '/' + subpath) + '</p>';
          if (subpath) {
            html += '<div class="browse-entry" onclick="window.__peek(' + JSON.stringify(repo) + ',' + JSON.stringify(parent) + ')">📁 ..</div>';
          }
          for (const e of data.entries) {
            const icon = e.type === 'dir' ? '📁' : '📄';
            const size = e.type === 'dir' ? '' : '<span style="color:var(--muted)">' + fmtBytes(e.size) + '</span>';
            html += '<div class="browse-entry" onclick="window.__peek(' + JSON.stringify(repo) + ',' + JSON.stringify(e.path) + ')"><span>' + icon + ' ' + esc(e.name) + '</span>' + size + '</div>';
          }
          openModal('Peek: ' + repo, html, [{ label: 'Close', onClick: closeModal }]);
        } else {
          const parent = subpath.includes('/') ? subpath.split('/').slice(0, -1).join('/') : '';
          const html = '<p style="color:var(--muted);font-size:12px;">' + esc(repo + '/' + data.path) + ' (' + fmtBytes(data.size) + ')</p><pre>' + esc(data.content) + '</pre>';
          openModal('File: ' + data.path, html, [
            { label: 'Back', onClick: () => handlePeek(repo, parent) },
            { label: 'Close', onClick: closeModal }
          ]);
        }
      } catch (err) {
        showToast('Peek error: ' + err.message);
      }
    }
    window.__peek = handlePeek;

    function render() {
      const d = state.data;
      if (!d) return;

      document.getElementById('subtitle').textContent =
        'Roots: ' + d.roots.join(', ') + (d.ghUser ? ' · GitHub @' + d.ghUser : '');
      document.getElementById('statLocal').textContent = fmtBytes(d.totals.totalLocalBytes);
      document.getElementById('statBloat').textContent = fmtBytes(d.totals.totalReclaimableBytes);
      document.getElementById('statActive').textContent = d.totals.activeCount + ' / ' + d.totals.dehydratedCount;
      document.getElementById('statCloud').textContent = d.totals.shelvedCount + ' / ' + d.totals.cloudCount;

      const q = state.search.trim().toLowerCase();
      const filtered = d.projects.filter((p) => {
        if (state.filter !== 'all' && p.state !== state.filter) return false;
        if (q && !p.name.toLowerCase().includes(q) && !(p.githubRepo || '').toLowerCase().includes(q)) return false;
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

        row.innerHTML =
          '<div>' +
            '<div class="project-title">' + esc(p.name) + '</div>' +
            '<div class="project-meta">' + esc(metaParts.join(' · ') || 'local-only') + '</div>' +
          '</div>' +
          '<div><span class="badge ' + p.state + '">' + p.state + '</span></div>' +
          '<div class="size-col">' +
            (p.sizeBytes > 0 ? fmtBytes(p.sizeBytes) : '—') +
            (p.reclaimableBytes > 0 ? '<div class="bloat">-' + fmtBytes(p.reclaimableBytes) + ' bloat</div>' : '') +
          '</div>' +
          '<div class="actions"></div>';

        const actions = row.querySelector('.actions');
        if (p.localPath && p.reclaimableBytes > 0 && p.state !== 'shelved') {
          const btn = document.createElement('button');
          btn.textContent = 'Dehydrate';
          btn.onclick = () => handleDehydrate(p);
          actions.appendChild(btn);
        }
        if (p.localPath && (p.state === 'active' || p.state === 'dehydrated')) {
          const btn = document.createElement('button');
          btn.className = 'warn';
          btn.textContent = 'Shelve';
          btn.onclick = () => handleShelve(p);
          actions.appendChild(btn);
        }
        if (p.state === 'shelved' || p.state === 'cloud') {
          const btn = document.createElement('button');
          btn.className = 'primary';
          btn.textContent = 'Wake';
          btn.onclick = () => handleWake(p);
          actions.appendChild(btn);
        }
        if (p.githubRepo) {
          const btn = document.createElement('button');
          btn.textContent = 'Peek';
          btn.onclick = () => handlePeek(p.githubRepo, '');
          actions.appendChild(btn);
        }

        list.appendChild(row);
      }
    }

    document.getElementById('filterTabs').addEventListener('click', (e) => {
      const btn = e.target.closest('.tab');
      if (!btn) return;
      document.querySelectorAll('.tab').forEach(t => t.classList.remove('active'));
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
      loadProjects();
    });
    document.getElementById('refreshBtn').addEventListener('click', () => loadProjects(true));
    document.getElementById('modalBackdrop').addEventListener('click', (e) => {
      if (e.target.id === 'modalBackdrop') closeModal();
    });

    loadProjects();
  </script>
</body>
</html>`;
}
