(() => {
  'use strict';

  const THEME_PREF_KEY = 'savewell_theme_pref';
  const AUTO_DL_KEY = 'savewell_auto_dl_v2';
  // Explicitly clear any legacy persisted history so refresh always leaves zero memory
  try { localStorage.removeItem('savewell_history_v1'); } catch {}
  try { sessionStorage.removeItem('savewell_history_v1'); } catch {}
  const SECTION_LABELS = {
    videos: 'Video',
    shorts: 'Short / Reel',
    music: 'Music',
    photos: 'Photo',
  };

  // DOM
  const navTabs = document.querySelectorAll('.nav-tab');
  const mediaSections = document.querySelectorAll('.media-section');
  const sectionsStack = document.getElementById('sectionsStack');
  const themeToggleBtn = document.getElementById('themeToggleBtn');
  const themeIcon = document.getElementById('themeIcon');
  const themeLabel = document.getElementById('themeLabel');
  const themeColorMeta = document.getElementById('themeColorMeta');
  const localTimeNote = document.getElementById('localTimeNote');
  const enginePill = document.getElementById('enginePill');
  const engineDot = document.getElementById('engineDot');
  const engineLabel = document.getElementById('engineLabel');
  const engineBanner = document.getElementById('engineBanner');
  const copyCmdBtn = document.getElementById('copyCmdBtn');
  const dismissBannerBtn = document.getElementById('dismissBannerBtn');

  const universalForm = document.getElementById('universalForm');
  const universalInput = document.getElementById('universalInput');
  const universalSubmit = document.getElementById('universalSubmit');
  const detectedChip = document.getElementById('detectedChip');
  const clearInputBtn = document.getElementById('clearInputBtn');
  const pasteBtn = document.getElementById('pasteBtn');
  const autoDownloadToggle = document.getElementById('autoDownloadToggle');
  const statusBar = document.getElementById('statusBar');
  const resultCard = document.getElementById('resultCard');

  const openHistoryBtn = document.getElementById('openHistoryBtn');
  const closeHistoryBtn = document.getElementById('closeHistoryBtn');
  const clearHistoryBtn = document.getElementById('clearHistoryBtn');
  const historyDrawer = document.getElementById('historyDrawer');
  const drawerBackdrop = document.getElementById('drawerBackdrop');
  const historyList = document.getElementById('historyList');
  const historyCount = document.getElementById('historyCount');
  const drawerFilters = document.querySelectorAll('.filter-chip');

  const openPhoneBtn = document.getElementById('openPhoneBtn');
  const closePhoneBtn = document.getElementById('closePhoneBtn');
  const phoneModal = document.getElementById('phoneModal');
  const phoneModalBackdrop = document.getElementById('phoneModalBackdrop');
  const qrImage = document.getElementById('qrImage');
  const phoneUrlText = document.getElementById('phoneUrlText');
  const copyPhoneUrlBtn = document.getElementById('copyPhoneUrlBtn');

  let currentResult = null;
  let selectedQualityId = null;
  let activeDrawerFilter = 'all';
  // Strictly in-memory session history: persists while using the page, clears on Clear or Refresh
  let history = [];
  let phoneShareUrl = window.location.origin;

  // -------------------------------------------------------------------------
  // Timezone-Aware Light / Dark Theme (Day 06:00–18:59, Night 19:00–05:59)
  // -------------------------------------------------------------------------
  const SUN_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg>';
  const MOON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/></svg>';

  let themePref = 'auto';
  try {
    themePref = localStorage.getItem(THEME_PREF_KEY) || 'auto';
  } catch {
    themePref = 'auto';
  }

  function resolveTheme(pref) {
    if (pref === 'light' || pref === 'dark') return pref;
    const hour = new Date().getHours();
    return hour >= 6 && hour < 19 ? 'light' : 'dark';
  }

  function applyTheme() {
    const resolved = resolveTheme(themePref);
    document.documentElement.setAttribute('data-theme', resolved);
    document.documentElement.setAttribute('data-theme-pref', themePref);

    if (themeColorMeta) {
      themeColorMeta.setAttribute('content', resolved === 'dark' ? '#0b0b0a' : '#f6f5f1');
    }
    if (themeIcon) {
      themeIcon.innerHTML = resolved === 'dark' ? MOON_SVG : SUN_SVG;
    }
    if (themeLabel) {
      themeLabel.textContent = themePref === 'auto'
        ? `Auto · ${resolved === 'dark' ? 'Night' : 'Day'}`
        : resolved === 'dark' ? 'Dark' : 'Light';
    }
    if (localTimeNote) {
      const now = new Date();
      const timeStr = now.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
      const modeStr = themePref === 'auto'
        ? `${resolved === 'dark' ? 'Night' : 'Day'} theme`
        : `${resolved === 'dark' ? 'Dark' : 'Light'} (manual)`;
      localTimeNote.textContent = `${timeStr} · ${modeStr}`;
    }
  }

  themeToggleBtn?.addEventListener('click', () => {
    themePref = themePref === 'auto' ? 'light' : themePref === 'light' ? 'dark' : 'auto';
    try { localStorage.setItem(THEME_PREF_KEY, themePref); } catch {}
    applyTheme();
  });

  applyTheme();
  setInterval(applyTheme, 60000);

  // Restore auto-download toggle
  const savedAuto = localStorage.getItem(AUTO_DL_KEY);
  if (savedAuto !== null) {
    autoDownloadToggle.checked = savedAuto === 'true';
  }
  autoDownloadToggle.addEventListener('change', () => {
    localStorage.setItem(AUTO_DL_KEY, String(autoDownloadToggle.checked));
  });

  // -------------------------------------------------------------------------
  // Engine status
  // -------------------------------------------------------------------------
  async function checkEngine() {
    try {
      const res = await fetch('/api/health');
      const data = await res.json();
      const yt = data?.engine?.ytDlp?.available;
      const ff = data?.engine?.ffmpeg?.available;
      const isLocalhost = ['localhost', '127.0.0.1'].includes(window.location.hostname);
      if (isLocalhost && Array.isArray(data?.networkUrls) && data.networkUrls.length > 0) {
        phoneShareUrl = data.networkUrls[0];
      } else {
        phoneShareUrl = window.location.origin;
      }
      if (yt && ff) {
        engineDot.className = 'status-dot ready';
        engineLabel.textContent = 'All platforms ready';
        engineBanner.hidden = true;
      } else if (yt) {
        engineDot.className = 'status-dot partial';
        engineLabel.textContent = 'Ready (no ffmpeg)';
        engineBanner.hidden = true;
      } else {
        engineDot.className = 'status-dot partial';
        engineLabel.textContent = 'Direct mode';
        if (sessionStorage.getItem('savewell_banner_dismissed') !== '1') {
          engineBanner.hidden = false;
        }
      }
    } catch {
      engineDot.className = 'status-dot';
      engineLabel.textContent = 'Offline';
    }
  }

  enginePill.addEventListener('click', () => {
    sessionStorage.removeItem('savewell_banner_dismissed');
    checkEngine();
  });

  copyCmdBtn.addEventListener('click', async () => {
    const cmd = document.getElementById('installCmd').textContent;
    try {
      await navigator.clipboard.writeText(cmd);
      const prev = copyCmdBtn.textContent;
      copyCmdBtn.textContent = 'Copied';
      setTimeout(() => { copyCmdBtn.textContent = prev; }, 1400);
    } catch {
      // ignore
    }
  });

  dismissBannerBtn.addEventListener('click', () => {
    engineBanner.hidden = true;
    sessionStorage.setItem('savewell_banner_dismissed', '1');
  });

  // -------------------------------------------------------------------------
  // Section Tabs
  // -------------------------------------------------------------------------
  navTabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      const target = tab.dataset.tab;
      navTabs.forEach((t) => t.classList.toggle('active', t === tab));
      if (sectionsStack) {
        sectionsStack.classList.toggle('single-view', target !== 'all');
      }
      mediaSections.forEach((sec) => {
        sec.hidden = target !== 'all' && sec.dataset.section !== target;
      });
    });
  });

  // -------------------------------------------------------------------------
  // Client-side URL classifier (instant feedback while typing)
  // -------------------------------------------------------------------------
  function quickClassify(raw) {
    let u;
    try {
      u = new URL(raw.trim());
    } catch {
      return null;
    }
    const host = u.hostname.replace(/^www\./, '').toLowerCase();
    const path = u.pathname.toLowerCase();

    if (/\.(jpg|jpeg|png|webp|gif|avif|bmp)$/i.test(path)) return { section: 'photos', label: 'Direct Image' };
    if (/\.(mp3|m4a|wav|flac|ogg|aac|opus)$/i.test(path)) return { section: 'music', label: 'Direct Audio' };
    if (/\.(mp4|webm|mov|mkv|m4v)$/i.test(path)) return { section: 'videos', label: 'Direct Video' };

    if ((host.includes('youtube.com') || host.includes('youtu.be')) && path.includes('/shorts/')) {
      return { section: 'shorts', label: 'YouTube Short' };
    }
    if (host.includes('tiktok.com')) return { section: 'shorts', label: 'TikTok' };
    if (host.includes('instagram.com')) {
      if (path.includes('/reel')) return { section: 'shorts', label: 'Instagram Reel' };
      if (path.includes('/p/')) return { section: 'photos', label: 'Instagram Post' };
      return { section: 'shorts', label: 'Instagram' };
    }
    if (host.includes('music.youtube.com')) return { section: 'music', label: 'YouTube Music' };
    if (host.includes('soundcloud.com')) return { section: 'music', label: 'SoundCloud' };
    if (host.includes('bandcamp.com')) return { section: 'music', label: 'Bandcamp' };
    if (host.includes('pinterest.') || host.includes('pin.it')) return { section: 'photos', label: 'Pinterest' };
    if (host.includes('unsplash.com') || host.includes('pexels.com') || host.includes('imgur.com') || host.includes('i.redd.it')) {
      return { section: 'photos', label: 'Photo' };
    }
    if (host.includes('youtube.com') || host === 'youtu.be') return { section: 'videos', label: 'YouTube' };
    if (host.includes('vimeo.com')) return { section: 'videos', label: 'Vimeo' };
    if (host.includes('x.com') || host.includes('twitter.com')) return { section: 'videos', label: 'X / Twitter' };
    if (host.includes('reddit.com')) return { section: 'videos', label: 'Reddit' };
    if (host.includes('facebook.com') || host.includes('fb.watch')) {
      return path.includes('/reel') ? { section: 'shorts', label: 'FB Reel' } : { section: 'videos', label: 'Facebook' };
    }
    if (host.includes('twitch.tv')) return { section: 'videos', label: 'Twitch' };
    return null;
  }

  function updateDetectedChip() {
    const hasText = Boolean(universalInput.value.trim());
    if (clearInputBtn) clearInputBtn.hidden = !hasText;

    const info = quickClassify(universalInput.value);
    if (!info) {
      detectedChip.hidden = true;
      detectedChip.textContent = '';
      detectedChip.className = 'detected-chip';
      return;
    }
    detectedChip.textContent = info.label;
    detectedChip.className = `detected-chip ${info.section}`;
    detectedChip.hidden = false;
  }

  universalInput.addEventListener('input', updateDetectedChip);

  clearInputBtn?.addEventListener('click', () => {
    universalInput.value = '';
    updateDetectedChip();
    setStatus(null, '');
    universalInput.focus();
  });

  // Paste button (Clipboard API + legacy execCommand fallback + honest HTTP guidance)
  pasteBtn.addEventListener('click', async () => {
    let pasted = '';

    // 1. Standard Clipboard API (works on https:// and http://localhost)
    if (navigator.clipboard && typeof navigator.clipboard.readText === 'function') {
      try {
        const text = await navigator.clipboard.readText();
        if (text && text.trim()) {
          pasted = text.trim();
        }
      } catch {
        // Fall through to execCommand fallback
      }
    }

    // 2. Legacy fallback
    if (!pasted) {
      universalInput.focus();
      universalInput.select();
      try {
        const ok = document.execCommand('paste');
        if (ok && universalInput.value.trim()) {
          pasted = universalInput.value.trim();
        }
      } catch {
        // Browser blocked execCommand('paste')
      }
    }

    if (pasted) {
      universalInput.value = pasted;
      updateDetectedChip();
      setStatus(null, '');
      const prevLabel = pasteBtn.textContent;
      pasteBtn.textContent = 'Pasted';
      setTimeout(() => { pasteBtn.textContent = prevLabel; }, 1200);
      universalInput.focus();
      return;
    }

    universalInput.focus();
    const isInsecureLan = !window.isSecureContext;
    if (isInsecureLan) {
      setStatus('error', 'Browsers block one-tap clipboard reading on plain HTTP addresses. Tap inside the box and select Paste (or press ⌘V / Ctrl+V).');
    } else {
      setStatus('error', 'Clipboard is empty or permission was denied. Allow clipboard access or press ⌘V / Ctrl+V.');
    }
  });

  // Global Cmd/Ctrl+V shortcut
  document.addEventListener('paste', (e) => {
    const tag = document.activeElement?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA') return;
    const text = e.clipboardData?.getData('text')?.trim();
    if (text && /^https?:\/\//i.test(text)) {
      e.preventDefault();
      universalInput.value = text;
      updateDetectedChip();
      setStatus(null, '');
      window.scrollTo({ top: 0, behavior: 'smooth' });
      inspectAndHandle(text, 'auto', null);
    }
  });

  // -------------------------------------------------------------------------
  // Status & Result Rendering
  // -------------------------------------------------------------------------
  function setStatus(type, message) {
    if (!message) {
      statusBar.hidden = true;
      statusBar.innerHTML = '';
      statusBar.className = 'status-bar';
      return;
    }
    statusBar.hidden = false;
    statusBar.className = `status-bar ${type}`;
    if (type === 'loading') {
      statusBar.innerHTML = `<span class="spinner" aria-hidden="true"></span><span>${escapeHtml(message)}</span>`;
    } else {
      statusBar.textContent = message;
    }
  }

  function escapeHtml(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  let activeDownloadController = null;

  function formatBytes(bytes) {
    const n = Number(bytes);
    if (!Number.isFinite(n) || n <= 0) return '0 B';
    const units = ['B', 'KB', 'MB', 'GB'];
    let idx = 0;
    let val = n;
    while (val >= 1024 && idx < units.length - 1) {
      val /= 1024;
      idx++;
    }
    return `${val.toFixed(val >= 10 || idx === 0 ? 0 : 1)} ${units[idx]}`;
  }

  function getProgressEls() {
    return {
      panel: document.getElementById('progressPanel'),
      label: document.getElementById('progressLabel'),
      stats: document.getElementById('progressStats'),
      fill: document.getElementById('progressFill'),
      note: document.getElementById('progressNote'),
      cancelBtn: document.getElementById('cancelDlBtn'),
      dlBtn: document.getElementById('resultDownloadBtn'),
    };
  }

  function showProgressState({ label, stats = '', percent = null, indeterminate = false, done = false, note = '', showCancel = false }) {
    const els = getProgressEls();
    if (!els.panel) return;
    els.panel.hidden = false;
    els.label.textContent = label;
    els.stats.textContent = stats;
    els.note.textContent = note;
    els.cancelBtn.hidden = !showCancel;

    els.fill.className = 'progress-fill';
    if (done) {
      els.fill.classList.add('done');
      els.fill.style.width = '100%';
    } else if (indeterminate) {
      els.fill.classList.add('indeterminate');
      els.fill.style.width = '';
    } else {
      const clamped = Math.max(0, Math.min(100, Number(percent) || 0));
      els.fill.style.width = `${clamped}%`;
    }
  }

  async function triggerDownload(item, qualityOption, overrideDirectUrl = null, overrideTitle = null) {
    // Cancel any previous in-flight download
    if (activeDownloadController) {
      activeDownloadController.abort();
      activeDownloadController = null;
    }

    const controller = new AbortController();
    activeDownloadController = controller;

    const params = new URLSearchParams();
    params.set('url', item.url);
    if (overrideDirectUrl || item.directUrl) {
      params.set('directUrl', overrideDirectUrl || item.directUrl);
    }
    params.set('quality', qualityOption?.id || 'best');
    params.set('title', overrideTitle || item.title || 'savewell-media');
    if (qualityOption?.ext) {
      params.set('ext', qualityOption.ext);
    }

    const downloadUrl = `/api/download?${params.toString()}`;
    const els = getProgressEls();
    const displayTitle = overrideTitle || item.title || 'media';

    if (els.dlBtn) {
      els.dlBtn.disabled = true;
      els.dlBtn.querySelector('span').textContent = 'Downloading...';
    }

    setStatus(null, '');
    showProgressState({
      label: 'Preparing file...',
      stats: qualityOption?.label || 'Best',
      indeterminate: true,
      note: 'Fetching from source server. Larger videos take a few seconds before streaming starts.',
      showCancel: true,
    });

    const startTime = performance.now();

    try {
      const response = await fetch(downloadUrl, { signal: controller.signal });
      if (!response.ok) {
        let msg = 'Download failed.';
        try {
          const errData = await response.json();
          if (errData?.error) msg = errData.error;
        } catch {
          // ignore non-json error
        }
        throw new Error(msg);
      }

      const contentLengthHeader = response.headers.get('content-length');
      const totalBytes = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;
      const suggestedHeader = response.headers.get('x-suggested-filename');
      const ext = qualityOption?.ext || item.ext || 'mp4';
      const fallbackName = `${String(displayTitle).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 100) || 'savewell-media'}.${ext}`;
      const filename = suggestedHeader ? decodeURIComponent(suggestedHeader) : fallbackName;

      if (!response.body || typeof response.body.getReader !== 'function') {
        const blob = await response.blob();
        saveBlobToDevice(blob, filename);
      } else {
        const reader = response.body.getReader();
        const chunks = [];
        let receivedBytes = 0;
        let lastUiUpdate = 0;

        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
          receivedBytes += value.byteLength;

          const now = performance.now();
          if (now - lastUiUpdate > 80 || (totalBytes > 0 && receivedBytes >= totalBytes)) {
            lastUiUpdate = now;
            const elapsedSec = Math.max((now - startTime) / 1000, 0.2);
            const speed = formatBytes(receivedBytes / elapsedSec) + '/s';
            if (totalBytes > 0) {
              const pct = Math.min(100, Math.round((receivedBytes / totalBytes) * 100));
              showProgressState({
                label: `Downloading… ${pct}%`,
                stats: `${formatBytes(receivedBytes)} / ${formatBytes(totalBytes)}`,
                percent: pct,
                note: `Speed: ${speed}`,
                showCancel: true,
              });
            } else {
              showProgressState({
                label: 'Downloading…',
                stats: formatBytes(receivedBytes),
                indeterminate: true,
                note: `Speed: ${speed}`,
                showCancel: true,
              });
            }
          }
        }

        const contentType = response.headers.get('content-type') || 'application/octet-stream';
        const blob = new Blob(chunks, { type: contentType });
        saveBlobToDevice(blob, filename);
      }

      addToHistory({
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        url: item.url,
        directUrl: overrideDirectUrl || item.directUrl || null,
        title: displayTitle,
        author: item.author || item.platform || '',
        platform: item.platform || 'Web',
        section: item.section || 'videos',
        thumbnail: item.thumbnail || null,
        qualityId: qualityOption?.id || 'best',
        qualityLabel: qualityOption?.label || 'Best',
        ext: qualityOption?.ext || '',
        savedAt: new Date().toISOString(),
      });

      showProgressState({
        label: 'Download complete',
        stats: '100%',
        done: true,
        note: `Saved as ${filename}`,
        showCancel: false,
      });

      setStatus('success', `Saved "${displayTitle}".`);
    } catch (err) {
      if (err.name === 'AbortError') {
        if (els.panel) els.panel.hidden = true;
        setStatus(null, '');
      } else {
        if (els.panel) els.panel.hidden = true;
        setStatus('error', err.message || 'Download failed.');
      }
    } finally {
      if (activeDownloadController === controller) {
        activeDownloadController = null;
      }
      if (els.dlBtn) {
        els.dlBtn.disabled = false;
        els.dlBtn.querySelector('span').textContent = `Download ${qualityOption?.label || 'Best'}`;
      }
    }
  }

  function saveBlobToDevice(blob, filename) {
    const objectUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objectUrl;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      a.remove();
      URL.revokeObjectURL(objectUrl);
    }, 3000);
  }

  function renderResult(data, preferredQualityId = null) {
    currentResult = data;
    const options = Array.isArray(data.options) && data.options.length
      ? data.options
      : [{ id: 'best', label: 'Best', detail: 'Original quality', kind: 'video', ext: 'mp4' }];

    const match = preferredQualityId
      ? options.find((o) => o.id === preferredQualityId)
      : null;
    selectedQualityId = (match || options[0]).id;

    const layoutClass =
      data.section === 'shorts'
        ? 'result-layout is-short'
        : data.section === 'music'
          ? 'result-layout is-audio'
          : 'result-layout';

    const thumbHtml = data.thumbnail
      ? `<img src="${escapeHtml(data.thumbnail)}" alt="${escapeHtml(data.title)}" loading="lazy" />`
      : `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><rect width="18" height="18" x="3" y="3" rx="2"/><path d="m10 9 5 3-5 3z"/></svg>`;

    const metaParts = [
      data.platform ? `<span class="meta-pill">${escapeHtml(data.platform)}</span>` : '',
      data.duration ? `<span class="meta-pill">${escapeHtml(data.duration)}</span>` : '',
      data.sizeLabel ? `<span class="meta-pill">${escapeHtml(data.sizeLabel)}</span>` : '',
    ].filter(Boolean).join('');

    const qualityButtons = options.map((opt) => `
      <button type="button" class="quality-btn ${opt.id === selectedQualityId ? 'selected' : ''}" data-qid="${escapeHtml(opt.id)}">
        <span class="q-label">${escapeHtml(opt.label)}</span>
        <span class="q-detail">${escapeHtml(opt.detail || '')}</span>
      </button>
    `).join('');

    const galleryHtml =
      data.section === 'photos' && Array.isArray(data.mediaItems) && data.mediaItems.length > 1
        ? `<div class="photo-grid">
            ${data.mediaItems.map((m, idx) => `
              <div class="photo-item">
                <img src="/api/thumbnail?url=${encodeURIComponent(m.url)}" alt="${escapeHtml(m.title || `Photo ${idx + 1}`)}" loading="lazy" />
                <button type="button" data-photo-idx="${idx}">Save</button>
              </div>
            `).join('')}
           </div>`
        : '';

    resultCard.hidden = false;
    resultCard.innerHTML = `
      <div class="${layoutClass}">
        <div class="result-thumb">${thumbHtml}</div>
        <div class="result-body">
          <div class="result-meta-top">
            <span class="section-tag ${escapeHtml(data.section)}">${escapeHtml(SECTION_LABELS[data.section] || data.section)}</span>
            ${metaParts}
          </div>
          <h3 class="result-title">${escapeHtml(data.title)}</h3>
          ${data.author ? `<p class="result-author">${escapeHtml(data.author)}</p>` : ''}
          <div class="quality-list">${qualityButtons}</div>
          <div class="result-actions">
            <button type="button" class="result-download-btn" id="resultDownloadBtn">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <path d="M12 4v12" />
                <path d="m7 11 5 5 5-5" />
                <path d="M5 20h14" />
              </svg>
              <span>Download ${escapeHtml((match || options[0]).label)}</span>
            </button>
            <button type="button" class="btn-subtle" id="resultClearBtn">Clear</button>
          </div>
          <div class="progress-panel" id="progressPanel" hidden>
            <div class="progress-header">
              <span class="progress-label" id="progressLabel">Preparing file...</span>
              <span class="progress-stats" id="progressStats"></span>
            </div>
            <div class="progress-track">
              <div class="progress-fill" id="progressFill"></div>
            </div>
            <div class="progress-footer">
              <span id="progressNote"></span>
              <button type="button" class="cancel-dl-btn" id="cancelDlBtn" hidden>Cancel</button>
            </div>
          </div>
          ${galleryHtml}
        </div>
      </div>
    `;

    // Wire quality selector
    const dlBtn = document.getElementById('resultDownloadBtn');
    resultCard.querySelectorAll('.quality-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        selectedQualityId = btn.dataset.qid;
        resultCard.querySelectorAll('.quality-btn').forEach((b) => b.classList.toggle('selected', b === btn));
        const chosen = options.find((o) => o.id === selectedQualityId) || options[0];
        dlBtn.querySelector('span').textContent = `Download ${chosen.label}`;
      });
    });

    dlBtn.addEventListener('click', () => {
      const chosen = options.find((o) => o.id === selectedQualityId) || options[0];
      triggerDownload(data, chosen);
    });

    document.getElementById('cancelDlBtn').addEventListener('click', () => {
      if (activeDownloadController) {
        activeDownloadController.abort();
      }
    });

    document.getElementById('resultClearBtn').addEventListener('click', () => {
      if (activeDownloadController) {
        activeDownloadController.abort();
      }
      resultCard.hidden = true;
      resultCard.innerHTML = '';
      currentResult = null;
      setStatus(null, '');
    });

    resultCard.querySelectorAll('[data-photo-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.photoIdx);
        const item = data.mediaItems[idx];
        if (!item) return;
        triggerDownload(
          data,
          { id: 'original', label: 'Original', ext: item.ext || 'jpg' },
          item.url,
          `${data.title}-${idx + 1}`
        );
      });
    });
  }

  // -------------------------------------------------------------------------
  // Main Inspect & One-Click Flow
  // -------------------------------------------------------------------------
  async function inspectAndHandle(rawUrl, section = 'auto', preferredQualityId = null) {
    const url = String(rawUrl || '').trim();
    if (!url) {
      setStatus('error', 'Paste a media link first.');
      universalInput.focus();
      return;
    }

    universalSubmit.disabled = true;
    universalSubmit.querySelector('.btn-label').textContent = 'Fetching...';
    setStatus('loading', 'Inspecting link and finding the best format...');

    try {
      const res = await fetch('/api/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url, section }),
      });
      const data = await res.json();

      if (!res.ok || !data.ok) {
        resultCard.hidden = true;
        setStatus('error', data.error || 'Could not inspect this URL.');
        if (data.code === 'ENGINE_MISSING') {
          engineBanner.hidden = false;
        }
        return;
      }

      renderResult(data, preferredQualityId);
      const chosen = (data.options || []).find((o) => o.id === selectedQualityId) || data.options?.[0];

      if (autoDownloadToggle.checked && chosen) {
        triggerDownload(data, chosen);
      } else {
        setStatus(null, '');
      }

      resultCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    } catch {
      setStatus('error', 'Network error while reaching the local Savewell server.');
    } finally {
      universalSubmit.disabled = false;
      universalSubmit.querySelector('.btn-label').textContent = 'Fetch';
    }
  }

  universalForm.addEventListener('submit', (e) => {
    e.preventDefault();
    inspectAndHandle(universalInput.value, 'auto', null);
  });

  // Wire section-specific forms
  document.querySelectorAll('.section-form').forEach((form) => {
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const section = form.dataset.section;
      const input = form.querySelector('.section-input');
      const select = form.querySelector('.section-select');
      const url = input.value.trim();
      if (!url) {
        input.focus();
        return;
      }
      universalInput.value = url;
      updateDetectedChip();
      window.scrollTo({ top: 0, behavior: 'smooth' });
      inspectAndHandle(url, section, select?.value || null);
    });
  });

  // -------------------------------------------------------------------------
  // Session-only History Drawer & Inline Section Recents (clears on refresh)
  // -------------------------------------------------------------------------
  function addToHistory(entry) {
    history = [entry, ...history.filter((h) => !(h.url === entry.url && h.qualityId === entry.qualityId))].slice(0, 80);
    renderHistory();
  }

  function renderHistory() {
    if (history.length > 0) {
      historyCount.hidden = false;
      historyCount.textContent = String(history.length);
    } else {
      historyCount.hidden = true;
    }

    // Drawer list
    const filtered = activeDrawerFilter === 'all'
      ? history
      : history.filter((h) => h.section === activeDrawerFilter);

    if (!filtered.length) {
      historyList.innerHTML = `<div class="drawer-empty">No downloads in this category yet.</div>`;
    } else {
      historyList.innerHTML = filtered.map((item) => `
        <div class="mini-item">
          <div class="mini-thumb">
            ${item.thumbnail
              ? `<img src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />`
              : escapeHtml((item.ext || item.section || '').toUpperCase().slice(0, 4))}
          </div>
          <div class="mini-info">
            <div class="mini-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
            <div class="mini-meta">${escapeHtml(item.platform)} · ${escapeHtml(item.qualityLabel)}</div>
          </div>
          <button type="button" class="mini-dl" data-redownload="${escapeHtml(item.id)}">Save</button>
        </div>
      `).join('');

      historyList.querySelectorAll('[data-redownload]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = history.find((h) => h.id === btn.dataset.redownload);
          if (!found) return;
          triggerDownload(found, { id: found.qualityId, label: found.qualityLabel, ext: found.ext });
        });
      });
    }

    // Inline section recents (top 3 per section)
    document.querySelectorAll('[data-recents]').forEach((container) => {
      const sec = container.dataset.recents;
      const items = history.filter((h) => h.section === sec).slice(0, 3);
      if (!items.length) {
        container.innerHTML = '';
        return;
      }
      container.innerHTML = items.map((item) => `
        <div class="mini-item">
          <div class="mini-thumb">
            ${item.thumbnail
              ? `<img src="${escapeHtml(item.thumbnail)}" alt="" loading="lazy" />`
              : escapeHtml((item.ext || sec).toUpperCase().slice(0, 4))}
          </div>
          <div class="mini-info">
            <div class="mini-title" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</div>
            <div class="mini-meta">${escapeHtml(item.platform)} · ${escapeHtml(item.qualityLabel)}</div>
          </div>
          <button type="button" class="mini-dl" data-sec-redl="${escapeHtml(item.id)}">Again</button>
        </div>
      `).join('');

      container.querySelectorAll('[data-sec-redl]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const found = history.find((h) => h.id === btn.dataset.secRedl);
          if (!found) return;
          triggerDownload(found, { id: found.qualityId, label: found.qualityLabel, ext: found.ext });
        });
      });
    });
  }

  function openDrawer() {
    drawerBackdrop.hidden = false;
    historyDrawer.classList.add('open');
    historyDrawer.setAttribute('aria-hidden', 'false');
  }

  function closeDrawer() {
    historyDrawer.classList.remove('open');
    historyDrawer.setAttribute('aria-hidden', 'true');
    drawerBackdrop.hidden = true;
  }

  openHistoryBtn.addEventListener('click', openDrawer);
  closeHistoryBtn.addEventListener('click', closeDrawer);
  drawerBackdrop.addEventListener('click', closeDrawer);

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && historyDrawer.classList.contains('open')) {
      closeDrawer();
    }
  });

  clearHistoryBtn.addEventListener('click', () => {
    history = [];
    renderHistory();
  });

  drawerFilters.forEach((chip) => {
    chip.addEventListener('click', () => {
      activeDrawerFilter = chip.dataset.filter;
      drawerFilters.forEach((c) => c.classList.toggle('active', c === chip));
      renderHistory();
    });
  });

  // -------------------------------------------------------------------------
  // Open on Phone (QR Modal)
  // -------------------------------------------------------------------------
  function openPhoneModal() {
    phoneUrlText.textContent = phoneShareUrl;
    qrImage.src = `/api/qr?url=${encodeURIComponent(phoneShareUrl)}`;
    phoneModalBackdrop.hidden = false;
    phoneModal.hidden = false;
  }

  function closePhoneModal() {
    phoneModalBackdrop.hidden = true;
    phoneModal.hidden = true;
  }

  openPhoneBtn?.addEventListener('click', openPhoneModal);
  closePhoneBtn?.addEventListener('click', closePhoneModal);
  phoneModalBackdrop?.addEventListener('click', closePhoneModal);

  copyPhoneUrlBtn?.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(phoneShareUrl);
      const prev = copyPhoneUrlBtn.textContent;
      copyPhoneUrlBtn.textContent = 'Copied';
      setTimeout(() => { copyPhoneUrlBtn.textContent = prev; }, 1400);
    } catch {
      // ignore
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && phoneModal && !phoneModal.hidden) {
      closePhoneModal();
    }
  });

  // -------------------------------------------------------------------------
  // PWA Service Worker + Android Share Target / iOS deep-link (?url=...)
  // -------------------------------------------------------------------------
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js').catch(() => {});
    });
  }

  function handleIncomingShare() {
    const params = new URLSearchParams(window.location.search);
    const sharedUrl = params.get('url') || '';
    const sharedText = params.get('text') || '';
    const candidate = sharedUrl || (sharedText.match(/https?:\/\/[^\s]+/i)?.[0] || '');
    if (candidate) {
      universalInput.value = candidate;
      updateDetectedChip();
      window.history.replaceState({}, document.title, window.location.pathname);
      inspectAndHandle(candidate, 'auto', null);
    }
  }

  // Init
  renderHistory();
  checkEngine().then(handleIncomingShare);
})();
