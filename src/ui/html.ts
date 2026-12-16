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
      margin-bottom: 20px;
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
    .check-row {
      display: flex;
      align-items: center;
      gap: 8px;
      margin: 10px 0;
      font-size: 13px;
    }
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

    <div class="banner" id="banner">
      <span id="bannerText"></span>
      <button id="bannerClose" style="padding:3px 8px;font-size:12px;">Dismiss</button>
    </div>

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
        <div class="stat-label">Active / Worktrees</div>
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
        <button class="tab" data-filter="worktrees">Worktrees</button>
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
        if (b.id) btn.id = b.id;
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

    async function handleDehydrate(p, btn) {
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Dehydrating…';
      try {
        const res = await apiPost('/api/dehydrate', { target: p.localPath });
        showBanner('Dehydrated ' + p.name + ' (' + fmtBytes(res.reclaimedBytes) + ' freed)', 'ok');
        await loadProjects();
      } catch (err) {
        showBanner('Dehydrate failed: ' + err.message, 'error');
        btn.disabled = false;
        btn.textContent = orig;
      }
    }

    async function renderShelveModal(p, opts = { createRepo: false, force: false }) {
      const plan = await apiPost('/api/shelve/plan', {
        target: p.localPath,
        createRepo: opts.createRepo,
        force: opts.force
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

      const blockersHtml = plan.blockers.length
        ? '<p style="color:var(--red);font-size:13px;"><strong>Blockers:</strong><br>' + plan.blockers.map(esc).join('<br>') + '</p>'
        : '';

      const createRepoOpt = (!plan.remoteUrl || !plan.isGitRepo)
        ? '<label class="check-row"><input type="checkbox" id="optCreateRepo" ' + (opts.createRepo ? 'checked' : '') + ' /> Initialize Git &amp; create a private GitHub repo</label>'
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

      const body =
        '<p><strong>Project:</strong> ' + esc(plan.name) + ' (' + fmtBytes(plan.localSizeBytes) + ')</p>' +
        '<p><strong>Git Action:</strong> ' + esc(plan.gitAction) + ' on branch <code>' + esc(plan.branch) + '</code></p>' +
        targetRefHtml +
        '<p><strong>Vault Secrets:</strong> ' + (plan.vaultCandidates.length ? plan.vaultCandidates.map(f => esc(f.relPath)).join(', ') : 'none') + '</p>' +
        '<p><strong>Stub:</strong> ' + (plan.willCreateStub ? 'Leave .reposhelf.json stub' : 'Remove folder completely') + '</p>' +
        ignoredHtml + oversizedHtml + noteOpt + createRepoOpt + forceOpt + blockersHtml;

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
            confirmBtn.textContent = 'Shelving…';
            try {
              const noteVal = document.getElementById('shelveNoteInput')?.value?.trim() || '';
              const res = await apiPost('/api/shelve', {
                target: p.localPath,
                createRepo: opts.createRepo,
                force: opts.force,
                note: noteVal || undefined
              });
              closeModal();
              showBanner('Shelved ' + p.name + ' (' + fmtBytes(res.freedBytes) + ' freed)', 'ok');
              await loadProjects();
            } catch (err) {
              closeModal();
              showBanner('Shelve failed: ' + err.message, 'error');
            }
          }
        }
      ]);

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
      try {
        await renderShelveModal(p, { createRepo: false, force: false });
      } catch (err) {
        showBanner('Shelve plan error: ' + err.message, 'error');
      }
    }

    async function handleWake(p, btn) {
      const orig = btn.textContent;
      btn.disabled = true;
      btn.textContent = 'Waking…';
      try {
        showBanner('Waking ' + p.name + '...', 'ok');
        const target = p.localPath || p.githubRepo || p.name;
        const res = await apiPost('/api/wake', { target });
        showBanner('Woke ' + res.name + ' at ' + res.destPath, 'ok');
        await loadProjects();
      } catch (err) {
        showBanner('Wake failed: ' + err.message, 'error');
        btn.disabled = false;
        btn.textContent = orig;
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
    window.__peek = handlePeek;

    function render() {
      const d = state.data;
      if (!d) return;

      document.getElementById('subtitle').textContent =
        'Scanning ' + d.roots.length + ' root(s)' + (d.ghUser ? ' · GitHub @' + d.ghUser : '');
      document.getElementById('statLocal').textContent = fmtBytes(d.totals.totalLocalBytes);
      document.getElementById('statBloat').textContent = fmtBytes(d.totals.totalReclaimableBytes);
      document.getElementById('statActive').textContent = d.totals.activeCount + ' / ' + (d.totals.worktreeCount || 0);
      document.getElementById('statCloud').textContent = d.totals.shelvedCount + ' / ' + d.totals.cloudCount;

      const q = state.search.trim().toLowerCase();
      const filtered = d.projects.filter((p) => {
        if (state.filter === 'worktrees') {
          if (!p.isWorktree) return false;
        } else if (state.filter !== 'all' && p.state !== state.filter) {
          return false;
        }
        if (q && !p.name.toLowerCase().includes(q) && !(p.githubRepo || '').toLowerCase().includes(q) && !(p.localPath || '').toLowerCase().includes(q)) return false;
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
        const wtPill = p.isWorktree ? '<span class="pill wt">WORKTREE</span>' : '';
        const noGitPill = !p.isGitRepo ? '<span class="pill">NO GIT</span>' : '';

        row.innerHTML =
          '<div>' +
            '<div class="project-title">' + esc(p.name) + wtPill + noGitPill + ghLinkHtml + '</div>' +
            '<div class="project-meta">' + esc(metaParts.join(' · ') || 'local folder') + '</div>' +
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
          btn.onclick = () => handleDehydrate(p, btn);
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
          btn.onclick = () => handleWake(p, btn);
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
