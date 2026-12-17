/* Live gallery wall.
   Loads existing photos, then listens for new ones in real time via SSE. */

(() => {
  'use strict';

  const grid = document.getElementById('grid');
  const countEl = document.getElementById('count');
  const emptyEl = document.getElementById('empty');
  const lightbox = document.getElementById('lightbox');
  const lbImg = document.getElementById('lbImg');
  const lbDownload = document.getElementById('lbDownload');
  const lbClose = document.getElementById('lbClose');
  const lbDelete = document.getElementById('lbDelete');
  const tabsEl = document.getElementById('folderTabs');
  const adminBar = document.getElementById('adminBar');

  const seen = new Set();
  let total = 0;
  let current = null;      // folder being viewed
  let live = null;         // folder new photos go into
  let admin = false;
  let lbPhoto = null;

  init();

  async function init() {
    await applyBranding();
    try { admin = (await fetch('/api/admin/me').then((r) => r.json())).admin; } catch {}
    adminBar.classList.toggle('hidden', !admin);
    lbDelete.classList.toggle('hidden', !admin);
    document.body.classList.toggle('is-admin', admin);
    const wanted = new URLSearchParams(location.search).get('folder');
    await loadFolders(wanted);
    await loadInitial();
    connectStream();
    wireLightbox();
    wireAdmin();
  }

  async function loadFolders(wanted) {
    const data = await fetch('/api/folders').then((r) => r.json());
    live = data.active;
    if (!current) current = data.folders.some((f) => f.slug === wanted) ? wanted : data.active;
    tabsEl.innerHTML = '';
    data.folders.forEach((f) => {
      const b = document.createElement('button');
      b.className = 'folder-tab' + (f.slug === current ? ' active' : '');
      b.textContent = f.name + (f.slug === live ? ' • live' : '');
      b.title = f.count + ' photos';
      b.addEventListener('click', () => switchFolder(f.slug));
      tabsEl.appendChild(b);
    });
  }

  async function switchFolder(slug) {
    if (slug === current) return;
    current = slug;
    history.replaceState(null, '', '/gallery?folder=' + encodeURIComponent(slug));
    grid.innerHTML = '';
    seen.clear();
    total = 0;
    await loadFolders();
    await loadInitial();
  }

  async function applyBranding() {
    let b = {};
    try {
      b = await fetch('/api/branding').then((r) => r.json());
    } catch {
      /* defaults are fine */
    }
    const c = b.colors || {};
    const root = document.documentElement.style;
    if (c.primary) root.setProperty('--primary', c.primary);
    if (c.secondary) root.setProperty('--secondary', c.secondary);
    if (c.background) root.setProperty('--bg', c.background);
    if (c.text) root.setProperty('--text', c.text);
    if (c.accent) root.setProperty('--accent', c.accent);
    if (b.background) root.setProperty('--bg-image', `url('/branding/${b.background}')`);

    const titleEl = document.getElementById('eventTitle');
    titleEl.textContent = b.eventTitle || 'Gallery';
    document.getElementById('eventSubtitle').textContent = b.eventSubtitle || 'Live gallery';
    if (b.logo) {
      // Logo is the wordmark — hide the duplicate text title, keep the tagline.
      titleEl.style.display = 'none';
      const logoEl = document.getElementById('logo');
      logoEl.src = `/branding/${b.logo}`;
      logoEl.hidden = false;
    }
  }

  async function loadInitial() {
    try {
      const photos = await fetch('/api/photos?folder=' + encodeURIComponent(current)).then((r) => r.json());
      photos.forEach((p) => addTile(p, false));
      updateCount();
    } catch (err) {
      countEl.textContent = 'Could not load photos.';
      console.error(err);
    }
  }

  function connectStream() {
    const es = new EventSource('/api/stream');
    es.addEventListener('photo', (e) => {
      try {
        const p = JSON.parse(e.data);
        if (p.folder && p.folder !== current) return;
        addTile(p, true);
        updateCount();
      } catch {}
    });
    es.addEventListener('folders', () => { loadFolders(); });
    es.addEventListener('delete', (e) => {
      try {
        const { id, folder } = JSON.parse(e.data);
        if (folder && folder !== current) return;
        const tile = grid.querySelector(`[data-id="${CSS.escape(id)}"]`);
        if (tile) {
          tile.remove();
          total = Math.max(0, total - 1);
          seen.delete(id);
          updateCount();
        }
      } catch {}
    });
    es.onerror = () => {
      // EventSource auto-reconnects; nothing to do.
    };
  }

  function addTile(photo, prepend) {
    if (!photo || !photo.id || seen.has(photo.id)) return;
    seen.add(photo.id);
    total += 1;

    const tile = document.createElement('div');
    tile.className = 'tile';
    tile.dataset.id = photo.id;

    const img = document.createElement('img');
    img.loading = 'lazy';
    img.src = photo.url;
    img.alt = 'Party photo';
    tile.appendChild(img);

    tile.addEventListener('click', () => openLightbox(photo));

    if (admin) {
      const del = document.createElement('button');
      del.className = 'tile-delete';
      del.title = 'Delete photo';
      del.textContent = '🗑';
      del.addEventListener('click', (e) => { e.stopPropagation(); deletePhoto(photo); });
      tile.appendChild(del);
    }

    if (prepend && grid.firstChild) {
      grid.insertBefore(tile, grid.firstChild);
    } else {
      grid.appendChild(tile);
    }
    emptyEl.classList.add('hidden');
  }

  function updateCount() {
    if (total === 0) {
      countEl.textContent = '';
      emptyEl.classList.remove('hidden');
    } else {
      countEl.textContent = `${total} ${total === 1 ? 'photo' : 'photos'} • updating live`;
    }
  }

  // ---- Lightbox ----
  function wireLightbox() {
    lbClose.addEventListener('click', closeLightbox);
    lightbox.addEventListener('click', (e) => {
      if (e.target === lightbox) closeLightbox();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') closeLightbox();
    });
  }
  function openLightbox(photo) {
    lbPhoto = photo;
    lbImg.src = photo.url;
    lbDownload.href = photo.url;
    lightbox.classList.add('show');
  }
  function closeLightbox() {
    lightbox.classList.remove('show');
    lbImg.src = '';
    lbPhoto = null;
  }

  // ---- Admin ----
  async function deletePhoto(photo) {
    if (!photo || !confirm('Delete this photo for everyone? This cannot be undone.')) return;
    const res = await fetch(`/api/photos/${encodeURIComponent(photo.folder || current)}/${encodeURIComponent(photo.id)}`, { method: 'DELETE' });
    if (res.status === 401) { alert('Your admin login has expired — please log in again.'); location.href = '/admin'; return; }
    if (!res.ok) { alert('Could not delete the photo.'); return; }
    closeLightbox();
    // the 'delete' event from the server removes the tile everywhere
  }

  function wireAdmin() {
    lbDelete.addEventListener('click', () => deletePhoto(lbPhoto));
    document.getElementById('logoutBtn').addEventListener('click', async () => {
      await fetch('/api/admin/logout', { method: 'POST' });
      location.reload();
    });
    document.getElementById('setLiveBtn').addEventListener('click', async () => {
      if (current === live) { alert('New photos already go into this folder.'); return; }
      if (!confirm('Save all new booth photos into this folder from now on?')) return;
      const res = await fetch('/api/folders/active', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ slug: current })
      });
      if (!res.ok) alert('Could not change the live folder.');
      await loadFolders();
    });
    document.getElementById('newFolderBtn').addEventListener('click', async () => {
      const name = prompt('Folder name (e.g. Summer Social 2027):');
      if (!name) return;
      const makeActive = confirm('Use this new folder for new booth photos straight away?');
      const res = await fetch('/api/folders', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name, makeActive })
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { alert(data.error || 'Could not create the folder.'); return; }
      await loadFolders();
      switchFolder(data.slug);
    });
  }
})();
