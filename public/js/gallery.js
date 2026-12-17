/* Live gallery wall.
   - folder tabs (one per event), live updates via SSE
   - full-screen photo viewer: swipe / arrow keys, "Save photo" (iPhone share sheet)
   - admin (after /admin login): delete photos, create folders, choose the live folder */

(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const grid = $('grid');
  const countEl = $('count');
  const emptyEl = $('empty');
  const tabsEl = $('folderTabs');
  const adminBar = $('adminBar');
  const adminLink = $('adminLink');
  const lightbox = $('lightbox');
  const lbImg = $('lbImg');
  const lbCounter = $('lbCounter');
  const lbSave = $('lbSave');
  const lbDelete = $('lbDelete');

  let photos = [];         // current folder, newest first
  let current = null;      // folder being viewed
  let live = null;         // folder new booth photos go into
  let admin = false;
  let lbIndex = -1;

  init();

  async function init() {
    await applyBranding();
    try { admin = !!(await getJSON('/api/admin/me')).admin; } catch {}
    adminBar.classList.toggle('hidden', !admin);
    adminLink.classList.toggle('hidden', admin);
    lbDelete.classList.toggle('hidden', !admin);
    const wanted = new URLSearchParams(location.search).get('folder');
    await loadFolders(wanted);
    await loadPhotos();
    connectStream();
    wireLightbox();
    wireAdmin();
  }

  function getJSON(url, opts) {
    return fetch(url, Object.assign({ cache: 'no-store', credentials: 'same-origin' }, opts || {}))
      .then((r) => r.json());
  }

  async function applyBranding() {
    let b = {};
    try { b = await getJSON('/api/branding'); } catch {}
    const c = b.colors || {};
    const root = document.documentElement.style;
    if (c.primary) root.setProperty('--primary', c.primary);
    if (c.secondary) root.setProperty('--secondary', c.secondary);
    if (c.background) root.setProperty('--bg', c.background);
    if (c.text) root.setProperty('--text', c.text);
    if (c.accent) root.setProperty('--accent', c.accent);
    if (b.background) root.setProperty('--bg-image', `url('/branding/${b.background}')`);
    const titleEl = $('eventTitle');
    titleEl.textContent = b.eventTitle || 'Gallery';
    $('eventSubtitle').textContent = b.eventSubtitle || 'Live gallery';
    if (b.logo) {
      titleEl.style.display = 'none';
      const logoEl = $('logo');
      logoEl.src = `/branding/${b.logo}`;
      logoEl.hidden = false;
    }
  }

  // ---- Folders ----
  async function loadFolders(wanted) {
    const data = await getJSON('/api/folders');
    live = data.active;
    if (!current) current = data.folders.some((f) => f.slug === wanted) ? wanted : data.active;
    tabsEl.innerHTML = '';
    data.folders.forEach((f) => {
      const b = document.createElement('button');
      b.className = 'folder-tab' + (f.slug === current ? ' active' : '');
      b.innerHTML = (f.slug === live ? '<span class="live-dot" title="New photos go here"></span>' : '') +
        escapeHtml(f.name) + `<span class="count">${f.count}</span>`;
      b.addEventListener('click', () => switchFolder(f.slug));
      tabsEl.appendChild(b);
    });
    const active = tabsEl.querySelector('.active');
    if (active) active.scrollIntoView({ inline: 'center', block: 'nearest' });
  }

  async function switchFolder(slug) {
    if (slug === current) return;
    current = slug;
    history.replaceState(null, '', '/gallery?folder=' + encodeURIComponent(slug));
    await loadFolders();
    await loadPhotos();
    window.scrollTo({ top: 0 });
  }

  // ---- Photos ----
  async function loadPhotos() {
    try {
      photos = await getJSON('/api/photos?folder=' + encodeURIComponent(current));
      render();
    } catch (err) {
      countEl.textContent = 'Could not load photos.';
      console.error(err);
    }
  }

  function render() {
    grid.innerHTML = '';
    photos.forEach((p) => grid.appendChild(makeTile(p)));
    updateCount();
  }

  function makeTile(photo) {
    const tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.id = photo.id;
    const img = document.createElement('img');
    img.loading = 'lazy';
    img.decoding = 'async';
    img.src = photo.url;
    img.alt = 'Party photo';
    tile.appendChild(img);
    tile.addEventListener('click', () => openLightbox(photos.findIndex((p) => p.id === photo.id)));
    if (admin) {
      const del = document.createElement('button');
      del.className = 'tile-delete';
      del.setAttribute('aria-label', 'Delete photo');
      del.textContent = '🗑';
      del.addEventListener('click', (e) => { e.stopPropagation(); deletePhoto(photo); });
      tile.appendChild(del);
    }
    return tile;
  }

  function updateCount() {
    const n = photos.length;
    emptyEl.classList.toggle('hidden', n > 0);
    countEl.textContent = n ? `${n} ${n === 1 ? 'photo' : 'photos'}${current === live ? ' • updating live' : ''}` : '';
  }

  function removePhoto(id) {
    const i = photos.findIndex((p) => p.id === id);
    if (i < 0) return;
    photos.splice(i, 1);
    const tile = grid.querySelector(`[data-id="${CSS.escape(id)}"]`);
    if (tile) tile.remove();
    updateCount();
    if (lightbox.classList.contains('show')) {
      if (!photos.length) closeLightbox();
      else showLightbox(Math.min(lbIndex, photos.length - 1));
    }
  }

  function connectStream() {
    const es = new EventSource('/api/stream');
    es.addEventListener('photo', (e) => {
      try {
        const p = JSON.parse(e.data);
        if ((p.folder || live) !== current || photos.some((x) => x.id === p.id)) return;
        photos.unshift(p);
        grid.insertBefore(makeTile(p), grid.firstChild);
        updateCount();
        if (lightbox.classList.contains('show')) lbIndex += 1; // keep the open photo in place
      } catch {}
    });
    es.addEventListener('delete', (e) => {
      try {
        const { id, folder } = JSON.parse(e.data);
        if (!folder || folder === current) removePhoto(id);
      } catch {}
    });
    es.addEventListener('folders', () => { loadFolders(); });
    es.addEventListener('site', (e) => {
      try {
        const { enabled } = JSON.parse(e.data);
        if (admin) showSiteState(enabled); else if (!enabled) location.reload();
      } catch {}
    });
  }

  // ---- Lightbox ----
  function openLightbox(i) {
    if (i < 0) return;
    lightbox.classList.add('show');
    document.body.classList.add('lb-open');
    showLightbox(i);
  }

  function showLightbox(i) {
    lbIndex = (i + photos.length) % photos.length;
    const p = photos[lbIndex];
    lbImg.src = p.url;
    lbCounter.textContent = `${lbIndex + 1} / ${photos.length}`;
  }

  function closeLightbox() {
    lightbox.classList.remove('show');
    document.body.classList.remove('lb-open');
    lbImg.removeAttribute('src');
    lbIndex = -1;
  }

  function step(d) { if (photos.length > 1) showLightbox(lbIndex + d); }

  function wireLightbox() {
    $('lbClose').addEventListener('click', closeLightbox);
    $('lbPrev').addEventListener('click', () => step(-1));
    $('lbNext').addEventListener('click', () => step(1));
    $('lbStage').addEventListener('click', (e) => { if (e.target.id === 'lbStage') closeLightbox(); });
    document.addEventListener('keydown', (e) => {
      if (!lightbox.classList.contains('show')) return;
      if (e.key === 'Escape') closeLightbox();
      else if (e.key === 'ArrowLeft') step(-1);
      else if (e.key === 'ArrowRight') step(1);
    });
    // swipe left/right to move between photos, swipe down to close
    let sx = 0, sy = 0;
    lightbox.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    lightbox.addEventListener('touchend', (e) => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) step(dx < 0 ? 1 : -1);
      else if (dy > 90 && Math.abs(dy) > Math.abs(dx)) closeLightbox();
    }, { passive: true });
    lbSave.addEventListener('click', savePhoto);
    lbDelete.addEventListener('click', () => deletePhoto(photos[lbIndex]));
  }

  // iPhone/Android: open the share sheet so "Save Image" puts it in Photos.
  // Desktop: normal file download.
  async function savePhoto() {
    const p = photos[lbIndex];
    if (!p) return;
    const name = `knight-knox-${p.id}`;
    try {
      const blob = await fetch(p.url).then((r) => r.blob());
      const file = new File([blob], name, { type: blob.type || 'image/jpeg' });
      if (navigator.canShare && navigator.canShare({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Knight Knox photo' });
        return;
      }
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = name;
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
    } catch (err) {
      if (err && err.name === 'AbortError') return; // user closed the share sheet
      window.open(p.url, '_blank'); // last resort: open it, then long-press to save
    }
  }

  // ---- Admin ----
  async function deletePhoto(photo) {
    if (!photo || !confirm('Delete this photo for everyone? This cannot be undone.')) return;
    const res = await fetch(`/api/photos/${encodeURIComponent(photo.folder || current)}/${encodeURIComponent(photo.id)}`,
      { method: 'DELETE', credentials: 'same-origin' });
    if (res.status === 401) { alert('Your admin login has expired — please log in again.'); location.href = '/admin'; return; }
    if (!res.ok) { alert('Could not delete the photo.'); return; }
    removePhoto(photo.id); // the server also tells every other screen
  }

  function showSiteState(enabled) {
    const box = $('siteSwitch');
    box.classList.toggle('off', !enabled);
    $('siteState').textContent = enabled
      ? 'Booth is ON for everyone'
      : 'Booth is OFF — guests can’t see, take or upload photos';
    $('siteBtn').textContent = enabled ? '⛔ Switch everything OFF' : '✅ Switch back ON';
    $('siteBtn').dataset.enabled = enabled ? '1' : '0';
  }

  function wireAdmin() {
    if (admin) getJSON('/api/site').then((s) => showSiteState(s.enabled)).catch(() => {});
    $('siteBtn').addEventListener('click', async () => {
      const turnOn = $('siteBtn').dataset.enabled === '0';
      const msg = turnOn
        ? 'Switch the photo booth back ON for everyone?'
        : 'Switch EVERYTHING off?\n\nGuests won’t be able to open the booth, gallery or slideshow, or upload photos, until you switch it back on.';
      if (!confirm(msg)) return;
      const res = await fetch('/api/site', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled: turnOn })
      });
      if (res.status === 401) { alert('Your admin login has expired — please log in again.'); location.href = '/admin'; return; }
      if (!res.ok) { alert('Could not change the switch.'); return; }
      showSiteState(turnOn);
    });
    $('logoutBtn').addEventListener('click', async () => {
      await fetch('/api/admin/logout', { method: 'POST', credentials: 'same-origin' });
      location.reload();
    });
    $('setLiveBtn').addEventListener('click', async () => {
      if (current === live) { alert('New booth photos already go into this folder.'); return; }
      if (!confirm('Save all new booth photos into this folder from now on?')) return;
      const res = await fetch('/api/folders/active', {
        method: 'PUT', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: current })
      });
      if (!res.ok) alert('Could not change the live folder.');
      await loadFolders();
      updateCount();
    });
    $('newFolderBtn').addEventListener('click', async () => {
      const name = prompt('Folder name (e.g. Summer Social 2027):');
      if (!name) return;
      const makeActive = confirm('Save new booth photos into this folder straight away?');
      const res = await fetch('/api/folders', {
        method: 'POST', credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, makeActive })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { alert(data.error || 'Could not create the folder.'); return; }
      await loadFolders();
      switchFolder(data.slug);
    });
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
})();
