/* Photo frames for the booth.
   Each frame paints the whole Polaroid card (border + caption strip + decorations) onto a
   canvas, leaving the photo window transparent. The same canvas is used as the live overlay
   in the booth and is drawn on top of the photo when it is captured, so the preview always
   matches the saved picture.

   Exposes window.BoothFrames. */

window.BoothFrames = (function () {
  'use strict';

  const CARD_W = 1080;
  const PAD = 50;
  const PHOTO = CARD_W - PAD * 2;      // 980
  const CAPTION_H = 300;
  const CARD_H = PAD + PHOTO + CAPTION_H; // 1330
  const SCRIPT_FONT = '"Mountains of Christmas", "Poppins", Georgia, serif';

  const FRAMES = [
    { key: 'christmas', label: 'Merry Christmas', emoji: '🎄' },
    { key: 'snowy', label: 'Snowy Night', emoji: '❄️' },
    { key: 'candycane', label: 'Candy Cane', emoji: '🍬' },
    { key: 'classic', label: 'Classic', emoji: '⬜' }
  ];

  // ---- small helpers ----
  function rng(seed) {
    let s = seed >>> 0;
    return () => {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    };
  }

  function clearWindow(ctx) {
    ctx.clearRect(PAD, PAD, PHOTO, PHOTO);
  }

  function windowEdge(ctx) {
    ctx.strokeStyle = 'rgba(0,0,0,0.10)';
    ctx.lineWidth = 2;
    ctx.strokeRect(PAD + 1, PAD + 1, PHOTO - 2, PHOTO - 2);
  }

  function drawLogo(ctx, logo, cx, cy, width) {
    if (!logo || !logo.complete || !logo.naturalWidth) return 0;
    const h = width * (logo.naturalHeight / logo.naturalWidth);
    ctx.drawImage(logo, cx - width / 2, cy - h / 2, width, h);
    return h;
  }

  function snowflake(ctx, x, y, r, color, alpha) {
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = alpha;
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(1.5, r / 7);
    ctx.lineCap = 'round';
    for (let i = 0; i < 6; i++) {
      ctx.rotate(Math.PI / 3);
      ctx.beginPath();
      ctx.moveTo(0, 0); ctx.lineTo(0, -r);
      ctx.moveTo(0, -r * 0.55); ctx.lineTo(-r * 0.25, -r * 0.8);
      ctx.moveTo(0, -r * 0.55); ctx.lineTo(r * 0.25, -r * 0.8);
      ctx.stroke();
    }
    ctx.restore();
  }

  function snowfall(ctx, seed, count, color, region) {
    const r = rng(seed);
    for (let i = 0; i < count; i++) {
      const x = region.x + r() * region.w;
      const y = region.y + r() * region.h;
      if (r() < 0.35) snowflake(ctx, x, y, 8 + r() * 14, color, 0.35 + r() * 0.45);
      else {
        ctx.globalAlpha = 0.35 + r() * 0.5;
        ctx.fillStyle = color;
        ctx.beginPath();
        ctx.arc(x, y, 2 + r() * 4.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }
    }
  }

  // Skip the photo window when scattering decorations over the border.
  function borderRegions() {
    return [
      { x: 0, y: 0, w: CARD_W, h: PAD },
      { x: 0, y: PAD, w: PAD, h: PHOTO },
      { x: CARD_W - PAD, y: PAD, w: PAD, h: PHOTO },
      { x: 0, y: PAD + PHOTO, w: CARD_W, h: CAPTION_H }
    ];
  }

  function hollyLeaf(ctx, len, wid, fill, vein) {
    // A spiky holly leaf pointing along +x, base at the origin.
    const spikes = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    for (let i = 1; i <= spikes; i++) {
      const t = i / spikes;
      const x = len * t;
      const bulge = Math.sin(Math.PI * t) * wid;
      ctx.quadraticCurveTo(x - len / spikes / 2, -bulge * 0.62, x, -bulge - (i < spikes ? wid * 0.18 : 0));
    }
    for (let i = spikes - 1; i >= 0; i--) {
      const t = i / spikes;
      const x = len * t;
      const bulge = Math.sin(Math.PI * t) * wid;
      ctx.quadraticCurveTo(x + len / spikes / 2, bulge * 0.62, x, bulge + (i > 0 ? wid * 0.18 : 0));
    }
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = vein;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(4, 0);
    ctx.lineTo(len * 0.92, 0);
    ctx.stroke();
  }

  function holly(ctx, x, y, size, rot) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.shadowColor = 'rgba(0,0,0,0.28)';
    ctx.shadowBlur = size * 0.08;
    ctx.shadowOffsetY = size * 0.03;
    ctx.save(); ctx.rotate(-0.55); hollyLeaf(ctx, size, size * 0.3, '#1f7a3a', '#145a29'); ctx.restore();
    ctx.save(); ctx.rotate(0.55); hollyLeaf(ctx, size * 0.95, size * 0.29, '#279146', '#176a31'); ctx.restore();
    ctx.save(); ctx.rotate(Math.PI); hollyLeaf(ctx, size * 0.7, size * 0.24, '#1c6e35', '#134f26'); ctx.restore();
    const berries = [[-size * 0.06, -size * 0.1], [size * 0.1, -size * 0.04], [0, size * 0.1]];
    berries.forEach(([bx, by]) => {
      ctx.fillStyle = '#d61f2c';
      ctx.beginPath(); ctx.arc(bx, by, size * 0.095, 0, Math.PI * 2); ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.beginPath(); ctx.arc(bx - size * 0.03, by - size * 0.03, size * 0.028, 0, Math.PI * 2); ctx.fill();
      ctx.shadowColor = 'rgba(0,0,0,0.28)';
    });
    ctx.restore();
  }

  function fairyLights(ctx, y, sag, seed) {
    const colors = ['#ff4d4d', '#ffd23f', '#3ddc84', '#4da6ff', '#ff7ad9'];
    const r = rng(seed);
    ctx.strokeStyle = '#1b1b1b';
    ctx.lineWidth = 4;
    ctx.beginPath();
    const n = 9;
    const seg = CARD_W / n;
    const pts = [];
    ctx.moveTo(0, y);
    for (let i = 0; i < n; i++) {
      const x0 = i * seg;
      ctx.quadraticCurveTo(x0 + seg / 2, y + sag, x0 + seg, y);
      for (let k = 1; k <= 2; k++) {
        const t = k / 3;
        const px = x0 + seg * t;
        const py = (1 - t) * (1 - t) * y + 2 * (1 - t) * t * (y + sag) + t * t * y;
        pts.push([px, py]);
      }
    }
    ctx.stroke();
    pts.forEach(([px, py], i) => {
      const c = colors[(i + Math.floor(r() * 2)) % colors.length];
      ctx.save();
      ctx.translate(px, py);
      ctx.shadowColor = c;
      ctx.shadowBlur = 26;
      ctx.fillStyle = c;
      ctx.beginPath();
      ctx.ellipse(0, 22, 10, 17, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
      ctx.fillStyle = '#2b2b2b';
      ctx.fillRect(-7, 0, 14, 9);
      ctx.restore();
    });
  }

  function captionText(ctx, text, y, color, size) {
    ctx.save();
    ctx.fillStyle = color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    // shrink to fit inside the card with a comfortable margin
    let px = size;
    ctx.font = `700 ${px}px ${SCRIPT_FONT}`;
    const maxW = CARD_W - 2 * PAD - 80;
    while (ctx.measureText(text).width > maxW && px > 40) {
      px -= 4;
      ctx.font = `700 ${px}px ${SCRIPT_FONT}`;
    }
    ctx.shadowColor = 'rgba(0,0,0,0.25)';
    ctx.shadowBlur = 6;
    ctx.shadowOffsetY = 2;
    ctx.fillText(text, CARD_W / 2, y);
    ctx.restore();
  }

  // ---- frames ----
  function classic(ctx, logos) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    clearWindow(ctx);
    windowEdge(ctx);
    drawLogo(ctx, logos.grey, CARD_W / 2, PAD + PHOTO + CAPTION_H / 2, CARD_W * 0.5);
  }

  function christmas(ctx, logos, year) {
    const g = ctx.createLinearGradient(0, 0, 0, CARD_H);
    g.addColorStop(0, '#c8102e');
    g.addColorStop(1, '#8e0c22');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    borderRegions().forEach((reg, i) => snowfall(ctx, 11 + i, Math.round((reg.w * reg.h) / 3800), '#ffffff', reg));
    clearWindow(ctx);
    ctx.strokeStyle = '#f3d27a';
    ctx.lineWidth = 6;
    ctx.strokeRect(PAD - 3, PAD - 3, PHOTO + 6, PHOTO + 6);
    holly(ctx, PAD + 34, PAD + 34, 150, Math.PI * 0.25);
    holly(ctx, CARD_W - PAD - 34, PAD + PHOTO - 34, 150, Math.PI * 1.25);
    const capTop = PAD + PHOTO;
    captionText(ctx, `Merry Christmas ${year}`, capTop + 118, '#ffffff', 104);
    drawLogo(ctx, logos.white, CARD_W / 2, capTop + 228, CARD_W * 0.34);
  }

  function snowy(ctx, logos, year) {
    const g = ctx.createLinearGradient(0, 0, 0, CARD_H);
    g.addColorStop(0, '#0d1b3a');
    g.addColorStop(1, '#1d3463');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    borderRegions().forEach((reg, i) => snowfall(ctx, 41 + i, Math.round((reg.w * reg.h) / 2600), '#ffffff', reg));
    // snow drift along the bottom
    ctx.fillStyle = '#f4f8ff';
    ctx.beginPath();
    ctx.moveTo(0, CARD_H);
    ctx.lineTo(0, CARD_H - 26);
    ctx.bezierCurveTo(200, CARD_H - 50, 380, CARD_H - 10, 560, CARD_H - 32);
    ctx.bezierCurveTo(740, CARD_H - 54, 900, CARD_H - 14, CARD_W, CARD_H - 36);
    ctx.lineTo(CARD_W, CARD_H);
    ctx.closePath();
    ctx.fill();
    clearWindow(ctx);
    windowEdge(ctx);
    fairyLights(ctx, 14, 44, 7);
    const capTop = PAD + PHOTO;
    captionText(ctx, "Season's Greetings", capTop + 100, '#ffffff', 98);
    drawLogo(ctx, logos.white, CARD_W / 2, capTop + 196, CARD_W * 0.32);
  }

  function candycane(ctx, logos, year) {
    // diagonal red/white stripes on the border
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, CARD_W, CARD_H);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, 0, CARD_W, CARD_H);
    ctx.rect(PAD + 22, PAD + 22, PHOTO - 44, PHOTO + CAPTION_H - 44);
    ctx.clip('evenodd');
    ctx.fillStyle = '#d7192c';
    for (let x = -CARD_H; x < CARD_W + CARD_H; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + 32, 0);
      ctx.lineTo(x + 32 + CARD_H, CARD_H);
      ctx.lineTo(x + CARD_H, CARD_H);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
    // white caption panel inside the striped border
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(PAD + 22, PAD + PHOTO, PHOTO - 44, CAPTION_H - 72);
    clearWindow(ctx);
    windowEdge(ctx);
    const capTop = PAD + PHOTO;
    holly(ctx, PAD + 120, capTop + 178, 92, -Math.PI * 0.1);
    holly(ctx, CARD_W - PAD - 120, capTop + 178, 92, Math.PI * 1.1);
    captionText(ctx, 'Happy Holidays', capTop + 92, '#c8102e', 92);
    drawLogo(ctx, logos.grey, CARD_W / 2, capTop + 182, CARD_W * 0.3);
  }

  const PAINTERS = { classic, christmas, snowy, candycane };
  const cache = {};

  function render(key, logos) {
    const painter = PAINTERS[key] || classic;
    const c = document.createElement('canvas');
    c.width = CARD_W;
    c.height = CARD_H;
    const ctx = c.getContext('2d');
    painter(ctx, logos || {}, new Date().getFullYear());
    return c;
  }

  return {
    FRAMES,
    CARD_W, CARD_H, PAD, PHOTO, CAPTION_H,
    has: (key) => !!PAINTERS[key],
    // Canvas for a frame. Cached per key; call clearCache() once fonts/logos finish loading.
    get(key, logos) {
      if (!cache[key]) cache[key] = render(key, logos);
      return cache[key];
    },
    clearCache() { Object.keys(cache).forEach((k) => delete cache[k]); },
    fontsReady() {
      if (!document.fonts || !document.fonts.load) return Promise.resolve();
      return Promise.all([
        document.fonts.load(`700 100px "Mountains of Christmas"`),
        document.fonts.load('800 40px "Poppins"')
      ]).catch(() => {});
    }
  };
})();
