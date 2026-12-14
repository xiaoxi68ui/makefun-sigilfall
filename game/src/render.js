/* SIGILFALL render: all canvas drawing. No assets, no network.
   globalThis.SigilfallRender = { draw(ctx, view), LAYOUT, tileAt,
   tileCenter, burst, floater, shakeIt, setReducedMotion, kindLabel }
   view = { screen, state, time, ui } — ui carries selection, highlights,
   forecast, coach text, overlays; draw() fills ui.buttons for hit-testing. */
(function () {
  'use strict';

  var W = 1280, H = 720;
  var TILE = 92, BX = 16, BY = 46, COLS = 9, ROWS = 7;
  var PANEL_X = 856, PANEL_W = 408;
  var SERIF = 'Georgia, "Times New Roman", serif';
  var SANS = '"Segoe UI", system-ui, Arial, sans-serif';

  var C = {
    ink: '#16223c', slate: '#26365a', slate2: '#324a78', stone: '#4a6696',
    line: '#6d88b8', text: '#f7f8ee', dim: '#cbd8ec', faint: '#9db0cf',
    amber: '#ffb02e', amberHot: '#ffd23e', ember: '#ff6a2a',
    red: '#ff3b57', magenta: '#ff2e88', cyan: '#37d5e8', green: '#4ade80',
    violet: '#a78bfa', gold: '#f5c451'
  };
  var HERO_COLORS = {
    warden: '#37d5e8', pyre: '#ff7a2a', mender: '#4ade80', skirmisher: '#c084fc'
  };
  var SIGIL_COLORS = {
    frost: '#59e3ff', burn: '#ff7a2a', shock: '#ffe14d', ward: '#4ade80'
  };
  var KIND_LABEL = {
    warden: 'Warden', pyre: 'Pyre', mender: 'Mender', skirmisher: 'Skirmisher',
    husk: 'Husk', skitter: 'Skitter', spitter: 'Spitter', brute: 'Brute',
    lancer: 'Lancer', hexer: 'Hexer', bulwark: 'Bulwark', mortar: 'Mortar',
    bellkeeper: 'Bellkeeper', chainhook: 'Chainhook',
    unchained: 'Unchained', gravekeeper: 'Gravekeeper'
  };

  var reducedMotion = false;
  var flashCanvas = null;
  var particles = [];
  var floaters = [];
  var shakeMag = 0;
  var lastTime = 0;

  /* ---------- small helpers ---------- */
  function clamp(v, a, b) { return v < a ? a : (v > b ? b : v); }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function hash(x, y) {
    var n = Math.sin(x * 127.1 + y * 311.7) * 43758.5453;
    return n - Math.floor(n);
  }
  function rr(ctx, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }
  function text(ctx, s, x, y, font, color, align) {
    ctx.font = font;
    ctx.fillStyle = color;
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(s), x, y);
  }
  function wrap(ctx, s, x, y, maxW, lineH, font, color, align, maxLines) {
    ctx.font = font;
    var words = String(s || '').split(/\s+/);
    var lines = [], cur = '';
    for (var i = 0; i < words.length; i++) {
      var trial = cur ? cur + ' ' + words[i] : words[i];
      if (ctx.measureText(trial).width > maxW && cur) {
        lines.push(cur); cur = words[i];
      } else cur = trial;
    }
    if (cur) lines.push(cur);
    if (maxLines && lines.length > maxLines) lines = lines.slice(0, maxLines);
    for (var j = 0; j < lines.length; j++) {
      text(ctx, lines[j], x, y + j * lineH, font, color, align);
    }
    return lines.length;
  }

  /* ---------- defensive state accessors ---------- */
  function units(state) {
    if (!state) return [];
    var u = state.units || state.combatants || state.actors || [];
    return Array.isArray(u) ? u : [];
  }
  function kindOf(u) {
    return String(u.kind || u.cls || u.class || u.heroClass || u.type || 'husk')
      .toLowerCase();
  }
  function sideOf(u) {
    var s = String(u.side || u.team || u.faction || '').toLowerCase();
    if (s === 'hero' || s === 'player' || s === 'ally' || s === 'heroes') return 'hero';
    if (s === 'enemy' || s === 'enemies' || s === 'foe') return 'enemy';
    return HERO_COLORS[kindOf(u)] ? 'hero' : 'enemy';
  }
  function posOf(u) {
    if (typeof u.x === 'number') return { x: u.x, y: u.y };
    if (u.pos) return { x: u.pos.x, y: u.pos.y };
    if (u.tile) return { x: u.tile.x, y: u.tile.y };
    return { x: 0, y: 0 };
  }
  function hpOf(u) { return typeof u.hp === 'number' ? u.hp : 0; }
  function maxHpOf(u) { return u.maxHp || u.maxHP || u.hpMax || hpOf(u) || 1; }
  function blockOf(u) { return u.block || u.shield || 0; }
  function alive(u) { return hpOf(u) > 0 && !u.dead && !u.downed && u.alive !== false; }
  function idOf(u) { return u ? (u.uid || u.id) : null; }
  function actedOf(u) { return !!(u.acted || u.hasActed || u.done || u.exhausted); }
  function nameOf(u) { return u.name || KIND_LABEL[kindOf(u)] || kindOf(u); }
  function gridRows(state) {
    if (!state) return null;
    var g = state.grid || state.map || state.terrain || state.tiles || state.board;
    if (!g) return null;
    if (g.rows) g = g.rows;
    return Array.isArray(g) ? g : null;
  }
  function terrainAt(state, x, y) {
    var g = gridRows(state);
    if (!g || !g[y]) return '.';
    var row = g[y];
    var cell = typeof row === 'string' ? row.charAt(x) : row[x];
    if (!cell) return '.';
    if (typeof cell === 'object') cell = cell.terrain || cell.type || cell.char || '.';
    return String(cell).charAt(0) || '.';
  }
  function sigilsOf(state) {
    var s = (state && (state.sigils || state.runes)) || [];
    return Array.isArray(s) ? s : [];
  }
  function sigilElement(s) {
    return String(s.element || s.kind || s.type || s.sigil || 'burn').toLowerCase();
  }
  function intentsOf(state) {
    var out = [];
    if (!state) return out;
    var list = state.intents || state.telegraphs;
    if (Array.isArray(list)) {
      list.forEach(function (it) { if (it) out.push(it); });
    }
    units(state).forEach(function (u) {
      if (sideOf(u) === 'enemy' && u.intent && alive(u)) {
        var found = false;
        out.forEach(function (it) {
          if ((it.enemyId || it.unitId || it.actorId) === idOf(u)) found = true;
        });
        if (!found) {
          var copy = {};
          for (var k in u.intent) copy[k] = u.intent[k];
          if (!copy.enemyId) copy.enemyId = idOf(u);
          out.push(copy);
        }
      }
    });
    return out;
  }
  function intentTarget(it, state) {
    /* AoE intents (mortar) telegraph a fixed tile: the blast cross
       must stay there even after the marked hero walks away. */
    if (it.aoe && it.targetTile)
      return { unit: null, tile: { x: it.targetTile.x, y: it.targetTile.y } };
    var tid = it.targetId || it.targetUnitId;
    if (tid) {
      var us = units(state);
      for (var i = 0; i < us.length; i++) {
        if (idOf(us[i]) === tid) return { unit: us[i], tile: posOf(us[i]) };
      }
    }
    var tt = it.targetTile || it.tile || it.target || null;
    var tx = (typeof it.x === 'number') ? it.x :
      (typeof it.tx === 'number' ? it.tx : (tt ? tt.x : null));
    var ty = (typeof it.y === 'number') ? it.y :
      (typeof it.ty === 'number' ? it.ty : (tt ? tt.y : null));
    if (tx === null || ty === null) return null;
    var occ = null;
    units(state).forEach(function (u) {
      var p = posOf(u);
      if (alive(u) && p.x === tx && p.y === ty) occ = u;
    });
    return { unit: occ, tile: { x: tx, y: ty } };
  }
  function tileCenter(x, y) {
    return { x: BX + x * TILE + TILE / 2, y: BY + y * TILE + TILE / 2 };
  }
  function tileAt(px, py) {
    var x = Math.floor((px - BX) / TILE);
    var y = Math.floor((py - BY) / TILE);
    if (x < 0 || y < 0 || x >= COLS || y >= ROWS) return null;
    return { x: x, y: y };
  }

  /* ---------- fx ---------- */
  function burst(px, py, color, n, speed) {
    if (reducedMotion) return;
    n = n || 16; speed = speed || 190;
    for (var i = 0; i < n; i++) {
      var a = Math.random() * Math.PI * 2;
      var v = speed * (0.3 + Math.random() * 0.9);
      particles.push({
        x: px, y: py, vx: Math.cos(a) * v, vy: Math.sin(a) * v - 60,
        life: 0, ttl: 0.45 + Math.random() * 0.55,
        r: 2 + Math.random() * 3.4, color: color
      });
    }
    if (particles.length > 420) particles.splice(0, particles.length - 420);
  }
  function floater(px, py, str, color, big) {
    var stack = 0;
    floaters.forEach(function (f) {
      if (Math.abs(f.x - px) < 80 && Math.abs(f.y - py) < 46) stack++;
    });
    py -= Math.min(stack, 3) * (big ? 46 : 34);
    floaters.push({
      x: px, y: py, str: String(str), color: color || C.text,
      big: !!big, life: 0, ttl: big ? 1.5 : 1.05
    });
    if (floaters.length > 40) floaters.shift();
  }
  function shakeIt(mag) { if (!reducedMotion) shakeMag = Math.max(shakeMag, mag || 8); }
  function updateFx(dt) {
    var i;
    for (i = particles.length - 1; i >= 0; i--) {
      var p = particles[i];
      p.life += dt;
      if (p.life >= p.ttl) { particles.splice(i, 1); continue; }
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vy += 420 * dt; p.vx *= (1 - 2.2 * dt);
    }
    for (i = floaters.length - 1; i >= 0; i--) {
      var f = floaters[i];
      f.life += dt;
      if (f.life >= f.ttl) floaters.splice(i, 1);
    }
    shakeMag *= Math.pow(0.0015, dt);
    if (shakeMag < 0.15) shakeMag = 0;
  }
  function drawFx(ctx) {
    particles.forEach(function (p) {
      var a = 1 - p.life / p.ttl;
      ctx.globalAlpha = a;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r * a + 0.6, 0, Math.PI * 2);
      ctx.fill();
    });
    ctx.globalAlpha = 1;
    floaters.forEach(function (f) {
      var t = f.life / f.ttl;
      var rise = reducedMotion ? 8 : 52;
      var y = f.y - rise * (1 - Math.pow(1 - t, 2));
      var scale = f.big ? (t < 0.16 ? 0.6 + 2.6 * t : 1.02) : 1;
      ctx.save();
      ctx.translate(f.x, y);
      ctx.scale(scale, scale);
      ctx.globalAlpha = t > 0.72 ? 1 - (t - 0.72) / 0.28 : 1;
      ctx.font = '900 ' + (f.big ? 54 : 30) + 'px ' + SANS;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = f.big ? 9 : 6;
      ctx.strokeStyle = 'rgba(5,6,12,0.92)';
      ctx.strokeText(f.str, 0, 0);
      ctx.fillStyle = f.color;
      ctx.fillText(f.str, 0, 0);
      ctx.restore();
    });
    ctx.globalAlpha = 1;
  }

  /* ---------- background ---------- */
  function drawBackground(ctx, time, warm) {
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, '#5d7f8c');
    g.addColorStop(0.55, '#3d5f6d');
    g.addColorStop(1, '#2b4757');
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);
    /* ruined towers silhouette */
    ctx.fillStyle = 'rgba(74,105,105,0.72)';
    var towers = [
      [-30, 300, 90, 420], [70, 380, 60, 340], [1120, 260, 80, 460],
      [1210, 360, 90, 360], [1040, 430, 54, 290], [150, 470, 46, 250]
    ];
    towers.forEach(function (t, i) {
      ctx.beginPath();
      ctx.moveTo(t[0], H);
      ctx.lineTo(t[0], t[1] + 26);
      ctx.lineTo(t[0] + t[2] * 0.35, t[1]);
      ctx.lineTo(t[0] + t[2] * 0.62, t[1] + 18 + hash(i, 7) * 30);
      ctx.lineTo(t[0] + t[2], t[1] + 8);
      ctx.lineTo(t[0] + t[2], H);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = 'rgba(255,176,46,0.5)';
      for (var k = 0; k < 4; k++) {
        if (hash(i * 9 + k, 3) > 0.45) {
          ctx.fillRect(t[0] + 10 + hash(k, i) * (t[2] - 22),
            t[1] + 60 + k * 74, 5, 8);
        }
      }
      ctx.fillStyle = 'rgba(74,105,105,0.72)';
    });
    /* ember glow low center */
    var rg = ctx.createRadialGradient(440, 700, 40, 440, 700, 620);
    rg.addColorStop(0, warm ? 'rgba(255,106,42,0.20)' : 'rgba(255,140,40,0.12)');
    rg.addColorStop(1, 'rgba(255,106,42,0)');
    ctx.fillStyle = rg;
    ctx.fillRect(0, 0, W, H);
    /* drifting embers */
    if (!reducedMotion) {
      for (var i = 0; i < 42; i++) {
        var ex = (hash(i, 11) * W + time * (6 + hash(i, 5) * 14)) % W;
        var ey = H - ((hash(i, 13) * H + time * (16 + hash(i, 17) * 26)) % H);
        var tw = 0.35 + 0.65 * Math.abs(Math.sin(time * 1.7 + i * 2.3));
        ctx.globalAlpha = 0.5 * tw;
        ctx.fillStyle = i % 5 === 0 ? C.amberHot : C.ember;
        ctx.beginPath();
        ctx.arc(ex, ey, 1.4 + hash(i, 19) * 1.8, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.globalAlpha = 1;
    }
    /* vignette */
    var vg = ctx.createRadialGradient(640, 350, 380, 640, 360, 880);
    vg.addColorStop(0, 'rgba(0,0,0,0)');
    vg.addColorStop(1, 'rgba(0,0,0,0.26)');
    ctx.fillStyle = vg;
    ctx.fillRect(0, 0, W, H);
  }

  /* ---------- terrain ---------- */
  function drawTile(ctx, state, x, y, time) {
    var px = BX + x * TILE, py = BY + y * TILE;
    var t = terrainAt(state, x, y);
    var h1 = hash(x, y), h2 = hash(y, x + 40);
    var base = (x + y) % 2 === 0 ? '#9db98a' : '#8cab7c';
    if (t === 'H') base = '#c2b280';
    if (t === 'E') base = '#6e4453';
    if (t === 'G') base = '#3f7264';
    var g = ctx.createLinearGradient(px, py, px, py + TILE);
    g.addColorStop(0, base);
    g.addColorStop(1, '#74936e');
    ctx.fillStyle = g;
    ctx.fillRect(px, py, TILE, TILE);
    /* stone speckle + cracks */
    ctx.fillStyle = 'rgba(255,255,255,0.14)';
    for (var i = 0; i < 5; i++) {
      ctx.fillRect(px + hash(x * 7 + i, y) * (TILE - 8),
        py + hash(x, y * 7 + i) * (TILE - 8), 5, 2.4);
    }
    /* per-tile slab seams + tint patches so no two tiles stamp alike */
    var seamX = px + 26 + h1 * 40, seamY = py + 24 + h2 * 44;
    ctx.strokeStyle = 'rgba(0,0,0,0.20)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(seamX, py + 2); ctx.lineTo(seamX + (h2 - 0.5) * 10, py + TILE - 2);
    ctx.moveTo(px + 2, seamY); ctx.lineTo(px + TILE - 2, seamY + (h1 - 0.5) * 10);
    ctx.stroke();
    if (h1 > 0.55) { /* moss / ash patch in a corner */
      ctx.fillStyle = h1 > 0.8 ? 'rgba(110,220,130,0.22)' : 'rgba(210,225,250,0.10)';
      ctx.beginPath();
      ctx.ellipse(px + 14 + h2 * 60, py + 12 + h1 * 62, 16 + h2 * 12, 8, h1 * 3, 0, Math.PI * 2);
      ctx.fill();
    }
    if (h2 > 0.62 && t === '.') { /* faint worn rune ring */
      ctx.strokeStyle = 'rgba(255,244,196,0.42)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px + TILE / 2, py + TILE / 2, 24 + h1 * 8, h1 * 6, h1 * 6 + 4.2);
      ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(0,0,0,0.25)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    var cx0 = px + 12 + h1 * 60, cy0 = py + 10 + h2 * 30;
    ctx.moveTo(cx0, cy0);
    ctx.lineTo(cx0 + 14 - h2 * 26, cy0 + 18);
    ctx.lineTo(cx0 + 4 + h1 * 16, cy0 + 34);
    ctx.stroke();
    if (t === '.' && h1 > 0.42) { /* corner rubble / candle / grass props */
      var rx0 = px + (h2 > 0.5 ? TILE - 18 : 10), ry0 = py + TILE - 12;
      if (h2 > 0.72) {
        ctx.fillStyle = 'rgba(255,190,90,0.63)';
        ctx.beginPath(); ctx.arc(rx0 + 4, ry0 - 9, 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#d8cdb2';
        ctx.fillRect(rx0 + 1.5, ry0 - 7, 5, 8);
        ctx.fillRect(rx0 + 9, ry0 - 4, 4, 5);
      } else {
        ctx.fillStyle = 'rgba(120,135,170,0.39)';
        ctx.beginPath();
        ctx.moveTo(rx0, ry0); ctx.lineTo(rx0 + 7, ry0 - 7); ctx.lineTo(rx0 + 15, ry0);
        ctx.closePath(); ctx.fill();
        ctx.beginPath(); ctx.arc(rx0 + 18, ry0 - 2, 3.4, 0, Math.PI * 2); ctx.fill();
      }
    }
    if (t === '.' && h2 < 0.55) { /* moss grass tufts: no bare slab */
      ctx.strokeStyle = 'rgba(120,225,140,0.50)';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      for (var gi = 0; gi < 3; gi++) {
        var gx0 = px + 12 + hash(x * 3 + gi, y * 5) * (TILE - 24);
        var gy0 = py + TILE - 8 - hash(y * 3 + gi, x) * 14;
        ctx.beginPath();
        ctx.moveTo(gx0, gy0); ctx.lineTo(gx0 - 3, gy0 - 9);
        ctx.moveTo(gx0 + 3, gy0); ctx.lineTo(gx0 + 4, gy0 - 11);
        ctx.moveTo(gx0 + 6, gy0); ctx.lineTo(gx0 + 10, gy0 - 8);
        ctx.stroke();
      }
      ctx.lineCap = 'butt';
    }
    ctx.strokeStyle = 'rgba(52,78,58,0.55)';
    ctx.lineWidth = 1;
    ctx.strokeRect(px + 0.5, py + 0.5, TILE - 1, TILE - 1);

    var cx = px + TILE / 2, cy = py + TILE / 2;
    if (t === '#') {
      /* raised wall block */
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.fillRect(px + 6, py + 16, TILE - 8, TILE - 12);
      var wg = ctx.createLinearGradient(px, py, px, py + TILE);
      wg.addColorStop(0, '#b7a37e');
      wg.addColorStop(0.28, '#97835f');
      wg.addColorStop(1, '#6d5b40');
      ctx.fillStyle = wg;
      rr(ctx, px + 4, py + 6, TILE - 8, TILE - 10, 5); ctx.fill();
      ctx.fillStyle = '#d8c49a';
      rr(ctx, px + 4, py + 6, TILE - 8, 20, 5); ctx.fill();
      ctx.strokeStyle = 'rgba(0,0,0,0.4)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(px + 4, py + 42); ctx.lineTo(px + TILE - 4, py + 42);
      ctx.moveTo(px + 34, py + 26); ctx.lineTo(px + 34, py + 42);
      ctx.moveTo(px + 62, py + 42); ctx.lineTo(px + 62, py + TILE - 6);
      ctx.stroke();
      ctx.fillStyle = 'rgba(255,176,46,0.16)';
      ctx.fillRect(px + 4, py + 6, TILE - 8, 3);
    } else if (t === 'C') {
      /* broken cover pillar: height, lean and break profile vary per tile */
      var lean = (h1 - 0.5) * 12, topY = py + 12 + h2 * 20;
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath(); ctx.ellipse(cx, py + TILE - 12, 30, 8, 0, 0, Math.PI * 2); ctx.fill();
      var cg = ctx.createLinearGradient(px + 24, py, px + 68, py);
      cg.addColorStop(0, '#a99a7d'); cg.addColorStop(0.5, '#d6c8a6'); cg.addColorStop(1, '#7c6c50');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.moveTo(cx - 21, py + TILE - 10);
      ctx.lineTo(cx - 17 + lean, topY + 16);
      ctx.lineTo(cx - 8 + lean, topY + h1 * 8);
      ctx.lineTo(cx + 2 + lean, topY + 12 - h2 * 8);
      ctx.lineTo(cx + 13 + lean, topY + 4 + h1 * 10);
      ctx.lineTo(cx + 19, py + TILE - 10);
      ctx.closePath(); ctx.fill();
      ctx.strokeStyle = 'rgba(10,14,24,0.5)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.moveTo(cx - 6 + lean * 0.5, topY + 22);
      ctx.lineTo(cx + 2, topY + 40);
      ctx.lineTo(cx - 4, py + TILE - 26);
      ctx.stroke();
      if (h2 > 0.45) { /* carved shield emblem on some pillars */
        ctx.strokeStyle = 'rgba(190,215,255,0.39)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(cx + lean * 0.4, topY + 26);
        ctx.lineTo(cx + 9 + lean * 0.4, topY + 30);
        ctx.lineTo(cx + 9 + lean * 0.4, topY + 42);
        ctx.quadraticCurveTo(cx + lean * 0.4, topY + 50, cx - 9 + lean * 0.4, topY + 42);
        ctx.lineTo(cx - 9 + lean * 0.4, topY + 30);
        ctx.closePath(); ctx.stroke();
      }
      ctx.fillStyle = '#a9bede';
      ctx.fillRect(cx - 25, py + TILE - 18, 50, 9);
      ctx.fillStyle = 'rgba(120,135,170,0.7)';
      ctx.beginPath(); ctx.arc(cx - 28 + h1 * 8, py + TILE - 8, 4, 0, Math.PI * 2); ctx.fill();
      ctx.beginPath(); ctx.arc(cx + 24 + h2 * 8, py + TILE - 7, 3, 0, Math.PI * 2); ctx.fill();
      /* stamped on the tile at 50% alpha, no pill: terrain is context,
         decision numbers (DMG/HP/net) keep the only big pills */
      text(ctx, 'COVER', cx, py + TILE - 25, '800 10px ' + SANS, 'rgba(52,42,24,0.62)', 'center');
    } else if (t === 'E') {
      var pulse = reducedMotion ? 0.75 : 0.65 + 0.35 * Math.sin(time * 3.4 + x * 1.7 + y);
      var eg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 48);
      eg.addColorStop(0, 'rgba(255,150,40,' + (0.39 * pulse) + ')');
      eg.addColorStop(0.55, 'rgba(255,80,25,' + (0.21 * pulse) + ')');
      eg.addColorStop(1, 'rgba(255,60,20,0)');
      ctx.fillStyle = eg;
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = 'rgba(255,170,60,' + (0.6 * pulse) + ')';
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.moveTo(px + 14, py + 62); ctx.lineTo(px + 36, py + 44);
      ctx.lineTo(px + 52, py + 58); ctx.lineTo(px + 76, py + 36);
      ctx.moveTo(px + 36, py + 44); ctx.lineTo(px + 44, py + 24);
      ctx.stroke();
      text(ctx, '2', cx + 30, py + 20, '900 15px ' + SANS, 'rgba(255,176,46,0.55)', 'center');
    } else if (t === 'H') {
      ctx.fillStyle = h1 > 0.5 ? '#8a7a52' : '#7d6e49';
      rr(ctx, px + 7, py + 9, TILE - 14, TILE - 16, 6); ctx.fill();
      ctx.strokeStyle = 'rgba(245,196,81,0.53)';
      ctx.lineWidth = 2.4;
      rr(ctx, px + 7, py + 9, TILE - 14, TILE - 16, 6); ctx.stroke();
      /* stacked chevrons: count/offset vary so stamps differ per tile */
      var chevs = 1 + Math.floor(h2 * 3);
      ctx.fillStyle = C.gold;
      for (var ci = 0; ci < chevs; ci++) {
        var chy = py + 15 + ci * 11, chw = 12 - ci * 2;
        ctx.globalAlpha = 0.7 - ci * 0.15;
        ctx.beginPath();
        ctx.moveTo(cx, chy); ctx.lineTo(cx + chw, chy + 10);
        ctx.lineTo(cx + chw - 5, chy + 10); ctx.lineTo(cx, chy + 4);
        ctx.lineTo(cx - chw + 5, chy + 10); ctx.lineTo(cx - chw, chy + 10);
        ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
      ctx.fillStyle = 'rgba(245,196,81,0.56)';
      [[px + 13, py + 15], [px + TILE - 13, py + 15],
       [px + 13, py + TILE - 21], [px + TILE - 13, py + TILE - 21]].forEach(function (p) {
        ctx.beginPath(); ctx.arc(p[0], p[1], 2.2, 0, Math.PI * 2); ctx.fill();
      });
      text(ctx, '+1 DMG', cx, py + TILE - 15, '800 11px ' + SANS, 'rgba(245,196,81,0.5)', 'center');
    } else if (t === 'B') {
      /* bell sits high in its tile; label at the tile foot, never clipped
         by the top bar even when the bell is on row 0 */
      drawBell(ctx, cx, cy - 2, 0.92, time);
      var bellHp = state && (state.bellHp != null ? state.bellHp :
        (state.objective && state.objective.bellHp));
      var defend = state && state.objective && state.objective.type === 'defend';
      ctx.fillStyle = 'rgba(9,12,20,0.72)';
      rr(ctx, cx - 34, py + TILE - 24, 68, 17, 5); ctx.fill();
      if (defend && typeof bellHp === 'number' && bellHp < 900) {
        text(ctx, 'BELL ' + bellHp, cx, py + TILE - 15.5, '900 13px ' + SANS, C.amberHot, 'center');
      } else {
        text(ctx, 'BELL', cx, py + TILE - 15.5, '900 12px ' + SANS, 'rgba(245,196,81,0.9)', 'center');
      }
    } else if (t === 'G') {
      var gg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 52);
      gg.addColorStop(0, 'rgba(120,255,220,0.35)');
      gg.addColorStop(1, 'rgba(60,220,190,0)');
      ctx.fillStyle = gg;
      ctx.fillRect(px, py, TILE, TILE);
      ctx.strokeStyle = '#5eead4';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx - 24, py + TILE - 10);
      ctx.lineTo(cx - 24, py + 34);
      ctx.quadraticCurveTo(cx, py + 6, cx + 24, py + 34);
      ctx.lineTo(cx + 24, py + TILE - 10);
      ctx.stroke();
      text(ctx, 'GATE', cx, py + TILE - 20, '900 13px ' + SANS, '#5eead4', 'center');
    } else if (t === 'S') {
      var sp = reducedMotion ? 0.8 : 0.6 + 0.4 * Math.sin(time * 5 + x + y);
      ctx.strokeStyle = 'rgba(255,46,136,' + sp + ')';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.arc(cx, cy - 6, 27, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      text(ctx, '!', cx, cy - 5, '900 34px ' + SANS, C.magenta, 'center');
      ctx.fillStyle = 'rgba(80,6,38,0.85)';
      rr(ctx, cx - 27, cy + 24, 54, 16, 5); ctx.fill();
      text(ctx, 'SPAWN', cx, cy + 32.5, '900 11px ' + SANS, '#ffb3d1', 'center');
    }
  }

  function drawBell(ctx, cx, cy, scale, time) {
    var sway = reducedMotion ? 0 : Math.sin(time * 1.4) * 0.045;
    ctx.save();
    ctx.translate(cx, cy - 34 * scale);
    ctx.rotate(sway);
    ctx.scale(scale, scale);
    ctx.fillStyle = '#3a2c14';
    ctx.fillRect(-30, -8, 60, 8);
    var bg = ctx.createLinearGradient(-26, 0, 26, 0);
    bg.addColorStop(0, '#8a6420');
    bg.addColorStop(0.38, '#f5c451');
    bg.addColorStop(0.62, '#ffdf8a');
    bg.addColorStop(1, '#7c5a1c');
    ctx.fillStyle = bg;
    ctx.beginPath();
    ctx.moveTo(-7, 0);
    ctx.quadraticCurveTo(-24, 10, -25, 34);
    ctx.lineTo(-30, 48);
    ctx.quadraticCurveTo(0, 56, 30, 48);
    ctx.lineTo(25, 34);
    ctx.quadraticCurveTo(24, 10, 7, 0);
    ctx.closePath(); ctx.fill();
    ctx.strokeStyle = 'rgba(60,40,8,0.65)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-26, 38); ctx.quadraticCurveTo(0, 46, 26, 38);
    ctx.stroke();
    ctx.fillStyle = '#5c4312';
    ctx.beginPath(); ctx.arc(0, 54, 6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /* distinct vector glyph per relic id; size = half-extent */
  var RELIC_COLORS = {
    emberHeart: '#ff7a2a', frostbrand: '#59e3ff', stormCoil: '#ffe14d',
    wardstone: '#4ade80', ironBoots: '#a8b4cc', bellRope: '#f5c451',
    cinderBoots: '#ffb02e', highBanner: '#ff3b57', longArm: '#c084fc',
    secondWind: '#5eead4', sigilInk: '#a78bfa', warDrum: '#ff8a5c',
    shatterplate: '#9fd8e8', longFuse: '#ff9a3d', bloodLedger: '#e5484d',
    graveTithe: '#b8c4a8', metronome: '#ffd23e', vigilCandle: '#ffe9b8',
    counterweight: '#f2b33d', thornWard: '#7ee787',
    pilgrimStep: '#fde68a', lodestone: '#93c5fd',
    anchorChain: '#cbd5e1', stillwater: '#38bdf8'
  };
  function drawRelicIcon(ctx, id, cx, cy, size, time) {
    var col = RELIC_COLORS[id] || C.amber;
    var u = size / 20;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(u, u);
    ctx.fillStyle = col;
    ctx.strokeStyle = col;
    ctx.lineWidth = 3.2;
    ctx.lineCap = 'round';
    switch (id) {
      case 'emberHeart': /* heart */
        ctx.beginPath();
        ctx.moveTo(0, 15);
        ctx.bezierCurveTo(-19, 2, -13, -14, -5, -14);
        ctx.bezierCurveTo(-1, -14, 0, -10, 0, -7);
        ctx.bezierCurveTo(0, -10, 1, -14, 5, -14);
        ctx.bezierCurveTo(13, -14, 19, 2, 0, 15);
        ctx.fill();
        ctx.fillStyle = '#ffd23e';
        ctx.beginPath(); ctx.arc(0, -1, 4.2, 0, Math.PI * 2); ctx.fill();
        break;
      case 'frostbrand': { /* frost sword: blade, guard, grip, ice shards */
        ctx.save();
        ctx.rotate(0.7);
        var blg = ctx.createLinearGradient(-5, 0, 5, 0);
        blg.addColorStop(0, '#bfefff'); blg.addColorStop(0.5, '#59e3ff');
        blg.addColorStop(1, '#2a8fb8');
        ctx.fillStyle = blg;
        ctx.beginPath();
        ctx.moveTo(0, -19); ctx.lineTo(4.6, -11); ctx.lineTo(3.4, 6);
        ctx.lineTo(-3.4, 6); ctx.lineTo(-4.6, -11);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(230,250,255,0.9)'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(0, -16); ctx.lineTo(0, 5); ctx.stroke();
        ctx.fillStyle = '#f5c451'; /* crossguard */
        rr(ctx, -10, 6, 20, 4.4, 2); ctx.fill();
        ctx.fillStyle = '#2c3852'; /* grip */
        rr(ctx, -2.6, 10.4, 5.2, 7.5, 2); ctx.fill();
        ctx.fillStyle = '#59e3ff'; /* pommel gem */
        ctx.beginPath(); ctx.arc(0, 20, 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        /* ice shards at the tip */
        ctx.fillStyle = '#dff6ff';
        [[-13, -13, 5], [12, -16, 4], [-16, -4, 3.4]].forEach(function (s) {
          ctx.beginPath();
          ctx.moveTo(s[0], s[1] - s[2]); ctx.lineTo(s[0] + s[2] * 0.55, s[1]);
          ctx.lineTo(s[0], s[1] + s[2]); ctx.lineTo(s[0] - s[2] * 0.55, s[1]);
          ctx.closePath(); ctx.fill();
        });
        break;
      }
      case 'stormCoil': /* bolt in coil ring */
        ctx.beginPath(); ctx.arc(0, 0, 16, 0.6, Math.PI * 1.75); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(4, -15); ctx.lineTo(-7, 2); ctx.lineTo(-1, 2);
        ctx.lineTo(-4, 15); ctx.lineTo(8, -3); ctx.lineTo(2, -3);
        ctx.closePath(); ctx.fill();
        break;
      case 'wardstone': /* shield */
        ctx.beginPath();
        ctx.moveTo(0, -16); ctx.lineTo(13, -10); ctx.lineTo(13, 3);
        ctx.quadraticCurveTo(13, 13, 0, 17);
        ctx.quadraticCurveTo(-13, 13, -13, 3);
        ctx.lineTo(-13, -10); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#12351f';
        ctx.fillRect(-2.4, -9, 4.8, 17);
        ctx.fillRect(-7.5, -4, 15, 4.8);
        break;
      case 'ironBoots': case 'cinderBoots': /* boot */
        ctx.beginPath();
        ctx.moveTo(-9, -16); ctx.lineTo(3, -16); ctx.lineTo(3, 3);
        ctx.lineTo(15, 9); ctx.lineTo(15, 15); ctx.lineTo(-9, 15);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(10,12,20,0.55)';
        ctx.fillRect(-9, 11, 24, 4);
        if (id === 'cinderBoots') {
          ctx.fillStyle = '#ff5a1e';
          ctx.beginPath();
          ctx.moveTo(9, 8); ctx.quadraticCurveTo(16, 0, 13, -9);
          ctx.quadraticCurveTo(18, -3, 17, 5); ctx.quadraticCurveTo(15, 10, 9, 8);
          ctx.fill();
        } else {
          ctx.fillStyle = '#e8ecf4';
          ctx.beginPath(); ctx.arc(-3, -9, 2.6, 0, Math.PI * 2); ctx.fill();
          ctx.beginPath(); ctx.arc(-3, -1, 2.6, 0, Math.PI * 2); ctx.fill();
        }
        break;
      case 'bellRope': /* bell on rope */
        ctx.strokeStyle = '#d8c8a0';
        ctx.beginPath(); ctx.moveTo(0, -18); ctx.lineTo(0, -9); ctx.stroke();
        drawBell(ctx, 0, 8, 0.52, time || 0);
        break;
      case 'highBanner': /* flag */
        ctx.strokeStyle = '#d8e2f2';
        ctx.beginPath(); ctx.moveTo(-10, -17); ctx.lineTo(-10, 17); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-10, -16); ctx.lineTo(16, -10); ctx.lineTo(-10, -3);
        ctx.closePath(); ctx.fill();
        break;
      case 'longArm': /* long arrow */
        ctx.beginPath(); ctx.moveTo(-16, 12); ctx.lineTo(10, -12); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(17, -16); ctx.lineTo(3, -14); ctx.lineTo(12, -3);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-16, 12); ctx.lineTo(-16, 3); ctx.lineTo(-8, 10);
        ctx.closePath(); ctx.fill();
        break;
      case 'secondWind': /* wind swirl */
        ctx.beginPath(); ctx.arc(2, -4, 10, Math.PI * 0.9, Math.PI * 2.25); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-16, 8); ctx.lineTo(8, 8);
        ctx.quadraticCurveTo(16, 8, 14, 1); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-13, 15); ctx.lineTo(4, 15); ctx.stroke();
        break;
      case 'sigilInk': /* ink drop in ring */
        ctx.beginPath(); ctx.arc(0, 1, 16, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -12);
        ctx.quadraticCurveTo(9, 1, 7, 7);
        ctx.quadraticCurveTo(5, 12, 0, 12);
        ctx.quadraticCurveTo(-5, 12, -7, 7);
        ctx.quadraticCurveTo(-9, 1, 0, -12);
        ctx.fill();
        break;
      case 'warDrum': { /* war drum: hide head, rope-laced shell, sticks */
        /* drumsticks crossed above the head */
        ctx.strokeStyle = '#d8b98a'; ctx.lineWidth = 3; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-15, -18); ctx.lineTo(-3, -9); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(15, -18); ctx.lineTo(3, -9); ctx.stroke();
        ctx.fillStyle = '#f2e3c2';
        ctx.beginPath(); ctx.arc(-16, -19, 3.6, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(16, -19, 3.6, 0, Math.PI * 2); ctx.fill();
        /* shell */
        var shg = ctx.createLinearGradient(-15, 0, 15, 0);
        shg.addColorStop(0, '#8a3a1e'); shg.addColorStop(0.5, '#c65a2e');
        shg.addColorStop(1, '#6e2c14');
        ctx.fillStyle = shg;
        ctx.beginPath();
        ctx.moveTo(-15, -7); ctx.lineTo(15, -7); ctx.lineTo(13, 13);
        ctx.quadraticCurveTo(0, 18, -13, 13);
        ctx.closePath(); ctx.fill();
        /* rope lacing: W zigzag between the rims */
        ctx.strokeStyle = '#ffe1a1'; ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-13, -4); ctx.lineTo(-6.5, 10); ctx.lineTo(0, -4);
        ctx.lineTo(6.5, 10); ctx.lineTo(13, -4);
        ctx.stroke();
        /* rims + hide head */
        ctx.fillStyle = '#5c2a14';
        ctx.fillRect(-15.5, -8.5, 31, 3.4);
        ctx.fillStyle = '#f2e3c2';
        ctx.beginPath(); ctx.ellipse(0, -8.5, 15.5, 5, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#b89a6a'; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.ellipse(0, -8.5, 10, 3.2, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#5c2a14';
        ctx.beginPath(); ctx.ellipse(0, 13.5, 13, 4, 0, 0, Math.PI); ctx.fill();
        break;
      }
      case 'shatterplate': { /* cracked plate: shield split by a jagged crack */
        ctx.beginPath();
        ctx.moveTo(0, -16); ctx.lineTo(13, -11); ctx.lineTo(13, 3);
        ctx.quadraticCurveTo(13, 13, 0, 17);
        ctx.quadraticCurveTo(-13, 13, -13, 3);
        ctx.lineTo(-13, -11); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#0e2430'; ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(2, -15); ctx.lineTo(-3, -6); ctx.lineTo(4, 0);
        ctx.lineTo(-2, 8); ctx.lineTo(2, 16);
        ctx.moveTo(-3, -6); ctx.lineTo(-11, -9);
        ctx.moveTo(4, 0); ctx.lineTo(12, -3);
        ctx.stroke();
        ctx.fillStyle = '#eaf7ff';
        [[-8, -13], [9, 9], [-9, 6]].forEach(function (q) {
          ctx.beginPath(); ctx.arc(q[0], q[1], 1.9, 0, Math.PI * 2); ctx.fill();
        });
        break;
      }
      case 'longFuse': { /* round bomb, fuse curling far out to a spark */
        ctx.beginPath(); ctx.arc(-3, 6, 12.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.55)';
        ctx.beginPath(); ctx.arc(-8, 1, 3.6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#d8b98a'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(2, -4);
        ctx.quadraticCurveTo(10, -14, 4, -17);
        ctx.quadraticCurveTo(-2, -20, 5, -19);
        ctx.stroke();
        ctx.fillStyle = '#ffd23e';
        for (var fi = 0; fi < 6; fi++) {
          var fa = fi * Math.PI / 3;
          ctx.beginPath();
          ctx.moveTo(7 + Math.cos(fa) * 3, -19 + Math.sin(fa) * 3);
          ctx.lineTo(7 + Math.cos(fa) * 7.5, -19 + Math.sin(fa) * 7.5);
          ctx.lineWidth = 2.2; ctx.strokeStyle = '#ffd23e'; ctx.stroke();
        }
        ctx.beginPath(); ctx.arc(7, -19, 3, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'bloodLedger': { /* open ledger, red drop over ruled lines */
        ctx.beginPath();
        ctx.moveTo(0, -12);
        ctx.quadraticCurveTo(-9, -16, -16, -13);
        ctx.lineTo(-16, 13);
        ctx.quadraticCurveTo(-8, 10, 0, 14);
        ctx.quadraticCurveTo(8, 10, 16, 13);
        ctx.lineTo(16, -13);
        ctx.quadraticCurveTo(9, -16, 0, -12);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(60,8,12,0.75)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, -12); ctx.lineTo(0, 14); ctx.stroke();
        ctx.lineWidth = 1.7;
        [-6, 0, 6].forEach(function (ly) {
          ctx.beginPath();
          ctx.moveTo(-12, ly); ctx.lineTo(-4, ly + 1.4);
          ctx.moveTo(4, ly + 1.4); ctx.lineTo(12, ly);
          ctx.stroke();
        });
        ctx.fillStyle = '#ff2233';
        ctx.beginPath();
        ctx.moveTo(0, -15);
        ctx.quadraticCurveTo(5, -7, 4, -3);
        ctx.quadraticCurveTo(3, 0, 0, 0);
        ctx.quadraticCurveTo(-3, 0, -4, -3);
        ctx.quadraticCurveTo(-5, -7, 0, -15);
        ctx.fill();
        break;
      }
      case 'graveTithe': { /* tombstone with a tithe coin at its foot */
        ctx.beginPath();
        ctx.moveTo(-11, 14); ctx.lineTo(-11, -6);
        ctx.quadraticCurveTo(-11, -17, 0, -17);
        ctx.quadraticCurveTo(11, -17, 11, -6);
        ctx.lineTo(11, 14); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(24,32,20,0.8)'; ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(0, -11); ctx.lineTo(0, 3);
        ctx.moveTo(-5, -6); ctx.lineTo(5, -6);
        ctx.stroke();
        ctx.fillStyle = '#f5c451';
        ctx.beginPath(); ctx.arc(10, 12, 6.4, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#8a6420'; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(10, 12, 4, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = 'rgba(24,32,20,0.65)';
        ctx.fillRect(-16, 14, 32, 3.4);
        break;
      }
      case 'metronome': { /* pyramid case, pendulum swung off-centre */
        ctx.beginPath();
        ctx.moveTo(-6, -16); ctx.lineTo(6, -16);
        ctx.lineTo(14, 15); ctx.lineTo(-14, 15);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(40,28,4,0.8)';
        ctx.beginPath();
        ctx.moveTo(-3.4, -11); ctx.lineTo(3.4, -11);
        ctx.lineTo(8.6, 11); ctx.lineTo(-8.6, 11);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#ffe9b8'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.moveTo(0, 11); ctx.lineTo(7.5, -9); ctx.stroke();
        ctx.fillStyle = '#ffe9b8';
        ctx.fillRect(4.4, -8, 6.4, 4.6);
        ctx.beginPath(); ctx.arc(0, 11, 2.6, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'vigilCandle': { /* tall candle, haloed flame, wax drips */
        var vg3 = ctx.createRadialGradient(0, -11, 1, 0, -11, 17);
        vg3.addColorStop(0, 'rgba(255,233,184,0.85)');
        vg3.addColorStop(1, 'rgba(255,190,80,0)');
        ctx.fillStyle = vg3;
        ctx.beginPath(); ctx.arc(0, -11, 17, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#ffb02e';
        ctx.beginPath();
        ctx.moveTo(0, -19);
        ctx.quadraticCurveTo(5.4, -11, 3.4, -6);
        ctx.quadraticCurveTo(1.6, -3.4, 0, -3.4);
        ctx.quadraticCurveTo(-3.4, -5, -3.2, -9);
        ctx.quadraticCurveTo(-3, -14, 0, -19);
        ctx.fill();
        ctx.fillStyle = '#fff6dd';
        ctx.beginPath(); ctx.arc(0, -8, 2.1, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = col;
        rr(ctx, -6.4, -3, 12.8, 19, 2.4); ctx.fill();
        ctx.fillStyle = 'rgba(190,150,80,0.85)';
        ctx.beginPath();
        ctx.moveTo(-6.4, 0); ctx.quadraticCurveTo(-3, 7, -1.4, 0);
        ctx.quadraticCurveTo(1.4, 10, 3.4, 0);
        ctx.quadraticCurveTo(5.4, 5, 6.4, 0);
        ctx.lineTo(6.4, -3); ctx.lineTo(-6.4, -3);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#8a6420';
        ctx.fillRect(-11, 16, 22, 3.2);
        break;
      }
      case 'counterweight': { /* hanging weight on a beam, arrow east */
        ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.moveTo(-16, -14); ctx.lineTo(16, -14); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-10, -14); ctx.lineTo(-10, -2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-17, 12); ctx.lineTo(-3, 12); ctx.lineTo(-6, -2);
        ctx.lineTo(-14, -2); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#ffe1a1'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(2, 4); ctx.lineTo(15, 4); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(15, -2); ctx.lineTo(21, 4); ctx.lineTo(15, 10);
        ctx.closePath(); ctx.fillStyle = '#ffe1a1'; ctx.fill();
        break;
      }
      case 'thornWard': { /* shield sprouting thorns */
        ctx.beginPath();
        ctx.moveTo(0, -17); ctx.lineTo(13, -11); ctx.lineTo(13, 3);
        ctx.quadraticCurveTo(13, 13, 0, 18);
        ctx.quadraticCurveTo(-13, 13, -13, 3);
        ctx.lineTo(-13, -11); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#d9f99d'; ctx.lineWidth = 3;
        [[-13,-6,-21,-11],[13,-6,21,-11],[-12,6,-20,5],[12,6,20,5],[0,-17,0,-22]]
          .forEach(function (t) {
            ctx.beginPath(); ctx.moveTo(t[0], t[1]); ctx.lineTo(t[2], t[3]);
            ctx.stroke();
          });
        ctx.fillStyle = 'rgba(20,40,24,0.75)';
        ctx.beginPath(); ctx.arc(0, 0, 5.5, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'pilgrimStep': { /* footprint trail passing a foe diamond */
        ctx.beginPath();
        ctx.moveTo(0, -16); ctx.lineTo(11, -5); ctx.lineTo(0, 6);
        ctx.lineTo(-11, -5); ctx.closePath(); ctx.fill();
        ctx.fillStyle = 'rgba(20,16,4,0.8)';
        ctx.beginPath(); ctx.arc(0, -5, 3.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = col;
        [[-13, 8], [-4, 14], [6, 10], [14, 16]].forEach(function (q) {
          ctx.save(); ctx.translate(q[0], q[1]); ctx.rotate(0.5);
          ctx.beginPath(); ctx.ellipse(0, 0, 3.2, 5, 0, 0, Math.PI * 2);
          ctx.fill(); ctx.restore();
        });
        break;
      }
      case 'lodestone': { /* magnet holding a sigil ring */
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.arc(0, -4, 12, Math.PI, 0);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-12, -4); ctx.lineTo(-12, 8);
        ctx.moveTo(12, -4); ctx.lineTo(12, 8);
        ctx.stroke();
        ctx.fillStyle = '#e8ecf4';
        ctx.fillRect(-16, 8, 8, 6); ctx.fillRect(8, 8, 8, 6);
        ctx.strokeStyle = col; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.ellipse(0, 17, 13, 4, 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      case 'anchorChain': { /* anchor: ring, shank, flukes, chain links */
        ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.arc(0, -13, 4.6, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(0, -8); ctx.lineTo(0, 13);
        ctx.moveTo(-9, -3); ctx.lineTo(9, -3);
        ctx.stroke();
        ctx.lineWidth = 4.2;
        ctx.beginPath();
        ctx.moveTo(-14, 3);
        ctx.quadraticCurveTo(-13, 14, 0, 14);
        ctx.quadraticCurveTo(13, 14, 14, 3);
        ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-14, -3); ctx.lineTo(-9.5, 5); ctx.lineTo(-18, 5);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(14, -3); ctx.lineTo(9.5, 5); ctx.lineTo(18, 5);
        ctx.closePath(); ctx.fill();
        break;
      }
      case 'stillwater': { /* droplet over still ripples */
        ctx.beginPath();
        ctx.moveTo(0, -17);
        ctx.quadraticCurveTo(10, -3, 8.5, 4);
        ctx.quadraticCurveTo(7, 10, 0, 10);
        ctx.quadraticCurveTo(-7, 10, -8.5, 4);
        ctx.quadraticCurveTo(-10, -3, 0, -17);
        ctx.fill();
        ctx.fillStyle = 'rgba(230,248,255,0.9)';
        ctx.beginPath(); ctx.arc(-3, 2, 2.6, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = col; ctx.lineWidth = 2.8;
        ctx.beginPath(); ctx.ellipse(0, 15, 14, 3.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        break;
      }
      default: /* generic sigil diamond */
        ctx.beginPath();
        ctx.moveTo(0, -16); ctx.lineTo(12, 0); ctx.lineTo(0, 16);
        ctx.lineTo(-12, 0); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#141a28';
        ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  var showSigilLabels = false;
  function sigilLabelVisible(s, ui) {
    if (showSigilLabels) return true;
    if (!ui) return false;
    if (ui.showSigilLabels || ui.staging || ui.tutorial || ui.coachMode) return true;
    var p = posOf(s);
    return !!(ui.hover && ui.hover.x === p.x && ui.hover.y === p.y);
  }
  function drawSigil(ctx, s, time, ui, round) {
    var p = posOf(s);
    var c = tileCenter(p.x, p.y);
    var el = sigilElement(s);
    var color = SIGIL_COLORS[el] || C.amber;
    var pulse = reducedMotion ? 0.85 : 0.72 + 0.28 * Math.sin(time * 3.6 + p.x * 2.1 + p.y);
    var g = ctx.createRadialGradient(c.x, c.y, 2, c.x, c.y, 44);
    g.addColorStop(0, color + '55');
    g.addColorStop(1, color + '00');
    ctx.fillStyle = g;
    ctx.fillRect(c.x - TILE / 2, c.y - TILE / 2, TILE, TILE);
    ctx.save();
    ctx.translate(c.x, c.y + 8);
    ctx.scale(1, 0.62);
    ctx.strokeStyle = color;
    ctx.globalAlpha = pulse;
    ctx.lineWidth = 3.4;
    ctx.beginPath(); ctx.arc(0, 0, 31, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = 1.8;
    ctx.beginPath(); ctx.arc(0, 0, 23, 0, Math.PI * 2); ctx.stroke();
    ctx.rotate(reducedMotion ? 0.4 : time * 0.55 + p.x);
    for (var i = 0; i < 4; i++) {
      ctx.rotate(Math.PI / 2);
      ctx.beginPath();
      ctx.moveTo(23, 0); ctx.lineTo(31, 0);
      ctx.stroke();
    }
    ctx.restore();
    ctx.globalAlpha = 1;
    /* element glyph */
    ctx.save();
    ctx.translate(c.x, c.y + 8);
    ctx.fillStyle = color;
    ctx.strokeStyle = color;
    if (el === 'frost') {
      ctx.lineWidth = 3;
      for (var k = 0; k < 3; k++) {
        var a = k * Math.PI / 3;
        ctx.beginPath();
        ctx.moveTo(-Math.cos(a) * 11, -Math.sin(a) * 11);
        ctx.lineTo(Math.cos(a) * 11, Math.sin(a) * 11);
        ctx.stroke();
      }
    } else if (el === 'burn') {
      ctx.beginPath();
      ctx.moveTo(0, -14);
      ctx.quadraticCurveTo(10, -2, 6, 8);
      ctx.quadraticCurveTo(3, 14, 0, 14);
      ctx.quadraticCurveTo(-8, 10, -7, 0);
      ctx.quadraticCurveTo(-6, -7, 0, -14);
      ctx.fill();
    } else if (el === 'shock') {
      ctx.beginPath();
      ctx.moveTo(3, -15); ctx.lineTo(-8, 2); ctx.lineTo(-1, 2);
      ctx.lineTo(-4, 15); ctx.lineTo(9, -3); ctx.lineTo(2, -3);
      ctx.closePath(); ctx.fill();
    } else { /* ward */
      ctx.lineWidth = 3.4;
      ctx.beginPath();
      ctx.moveTo(0, -13); ctx.lineTo(10, -8); ctx.lineTo(10, 3);
      ctx.quadraticCurveTo(10, 11, 0, 15);
      ctx.quadraticCurveTo(-10, 11, -10, 3);
      ctx.lineTo(-10, -8); ctx.closePath(); ctx.stroke();
    }
    ctx.restore();
    if (round != null && s.anchoredRound === round) {
      /* lodestone-held: pale dashed anchor ring, spent this round */
      ctx.save();
      ctx.translate(c.x, c.y + 8);
      ctx.scale(1, 0.62);
      ctx.strokeStyle = 'rgba(232,236,244,0.9)';
      ctx.lineWidth = 2.6;
      ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.arc(0, 0, 38, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
      ctx.fillStyle = '#e8ecf4';
      ctx.fillRect(c.x - 6, c.y - 26, 4, 12);
      ctx.fillRect(c.x + 2, c.y - 26, 4, 12);
    }
    if (sigilLabelVisible(s, ui)) drawSigilLabel(ctx, s);
  }
  /* tiny element label pill at the sigil tile foot, redrawn after units
     in drawBattle so it stays readable in battle screenshots */
  function drawSigilLabel(ctx, s) {
    var p = posOf(s);
    var c = tileCenter(p.x, p.y);
    var el = sigilElement(s);
    var color = SIGIL_COLORS[el] || C.amber;
    var label = el.toUpperCase();
    ctx.font = '900 10.5px ' + SANS;
    var tw = ctx.measureText(label).width + 14;
    ctx.fillStyle = 'rgba(7,9,15,0.88)';
    rr(ctx, c.x - tw / 2, c.y - 45, tw, 16, 8); ctx.fill();
    ctx.strokeStyle = color;
    ctx.lineWidth = 1.4;
    rr(ctx, c.x - tw / 2, c.y - 45, tw, 16, 8); ctx.stroke();
    text(ctx, label, c.x, c.y - 36.6, '900 10.5px ' + SANS, color, 'center');
  }

  /* ---------- units: big vector silhouettes ---------- */
  var PALETTES = {
    /* heroes: bright saturated color blocks; enemies: dark + magenta/red */
    warden:     { cloak: '#25a3c9', cloak2: '#14607e', trim: '#37d5e8', skin: '#e8c39a' },
    pyre:       { cloak: '#dd5a24', cloak2: '#8f3414', trim: '#ffb02e', skin: '#f0c8a0' },
    mender:     { cloak: '#45b876', cloak2: '#276b44', trim: '#a7f3c9', skin: '#eecfae' },
    skirmisher: { cloak: '#8550c4', cloak2: '#4e2c80', trim: '#c084fc', skin: '#e3b98f' },
    husk:       { cloak: '#585866', cloak2: '#353542', trim: '#9a9aad', skin: '#b8b4a4' },
    skitter:    { cloak: '#4c3468', cloak2: '#2c1e44', trim: '#ff2e88', skin: '#c9a8d8' },
    spitter:    { cloak: '#5c722c', cloak2: '#3a4c1a', trim: '#b5e048', skin: '#cfd89a' },
    brute:      { cloak: '#a04030', cloak2: '#66261c', trim: '#ff7a5c', skin: '#c98a6a' },
    lancer:     { cloak: '#4c5a80', cloak2: '#303e5e', trim: '#ff3b57', skin: '#b9b3a8' },
    hexer:      { cloak: '#3e206e', cloak2: '#281248', trim: '#ff2e88', skin: '#d8c8e8' },
    bulwark:    { cloak: '#556270', cloak2: '#37424e', trim: '#8fb4d8', skin: '#a8a294' },
    mortar:     { cloak: '#74603c', cloak2: '#4e3e26', trim: '#ffb02e', skin: '#c4a87e' },
    bellkeeper: { cloak: '#6b4e1a', cloak2: '#42300e', trim: '#f5c451', skin: '#e8d8b0' },
    chainhook:  { cloak: '#544234', cloak2: '#382a20', trim: '#ffb02e', skin: '#c4a888' },
    unchained:  { cloak: '#3c4c60', cloak2: '#263442', trim: '#9fd8e8', skin: '#c9d4e2' },
    gravekeeper:{ cloak: '#44543e', cloak2: '#2c3a28', trim: '#b8c4a8', skin: '#cdbfa4' }
  };

  /* hem: flat | point | torn | round | none (raised, legs show).
     opts: {hem, shoulder (width factor), pear (wide low skirt)} */
  function cloakBody(ctx, pal, w, h, opts) {
    opts = opts || {};
    var hem = opts.hem || 'flat';
    var sw = w * 0.42 * (opts.shoulder || 1);
    var bw = w * 0.92;
    var hemY = hem === 'none' ? -15 : 0;
    var g = ctx.createLinearGradient(-w, -h, w, 0);
    g.addColorStop(0, pal.cloak);
    g.addColorStop(1, pal.cloak2);
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.moveTo(-sw, -h);
    if (opts.pear) {
      ctx.quadraticCurveTo(-w * 0.72, -h * 0.62, -bw, hemY - 6);
    } else {
      ctx.quadraticCurveTo(-w, -h * 0.55, -bw, hemY - (hem === 'point' ? 9 : 2));
    }
    if (hem === 'point') {
      ctx.lineTo(0, 1);
      ctx.lineTo(bw, hemY - 9);
    } else if (hem === 'torn') {
      var teeth = 6;
      for (var ti = 1; ti < teeth; ti++) {
        var tx = -bw + (2 * bw * ti) / teeth;
        ctx.lineTo(tx - bw / teeth, hemY - 9 - (ti % 2) * 4);
        ctx.lineTo(tx, hemY);
      }
      ctx.lineTo(bw, hemY);
    } else if (hem === 'round') {
      ctx.quadraticCurveTo(0, hemY + 7, bw, hemY - 6);
    } else { /* flat / none */
      ctx.lineTo(-bw * 0.4, hemY - 3);
      ctx.lineTo(0, hemY);
      ctx.lineTo(bw * 0.42, hemY - 3);
      ctx.lineTo(bw, hemY);
    }
    if (opts.pear) {
      ctx.quadraticCurveTo(w * 0.72, -h * 0.62, sw, -h);
    } else {
      ctx.quadraticCurveTo(w, -h * 0.55, sw, -h);
    }
    ctx.quadraticCurveTo(0, -h * 1.08, -sw, -h);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.lineWidth = 2;
    ctx.stroke();
    /* rim light */
    ctx.strokeStyle = pal.trim;
    ctx.globalAlpha = 0.55;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.moveTo(-sw, -h);
    ctx.quadraticCurveTo(-w, -h * 0.55, -bw, hemY - 2);
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
  function hoodHead(ctx, pal, r, eyeColor) {
    ctx.fillStyle = pal.cloak2;
    ctx.beginPath();
    ctx.moveTo(-r * 1.15, r * 0.9);
    ctx.quadraticCurveTo(-r * 1.25, -r * 1.1, 0, -r * 1.35);
    ctx.quadraticCurveTo(r * 1.25, -r * 1.1, r * 1.15, r * 0.9);
    ctx.quadraticCurveTo(0, r * 0.35, -r * 1.15, r * 0.9);
    ctx.closePath(); ctx.fill();
    ctx.fillStyle = pal.skin;
    ctx.beginPath(); ctx.arc(0, -r * 0.12, r * 0.72, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.beginPath(); ctx.arc(0, -r * 0.42, r * 0.72, Math.PI, Math.PI * 2); ctx.fill();
    ctx.fillStyle = eyeColor || '#14100c';
    ctx.beginPath(); ctx.arc(-r * 0.27, -r * 0.1, r * 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(r * 0.27, -r * 0.1, r * 0.1, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = pal.trim;
    ctx.lineWidth = 2.2;
    ctx.beginPath();
    ctx.moveTo(-r * 1.15, r * 0.9);
    ctx.quadraticCurveTo(-r * 1.25, -r * 1.1, 0, -r * 1.35);
    ctx.stroke();
  }
  function glowEyes(ctx, r, color) {
    ctx.save();
    ctx.shadowColor = color;
    ctx.shadowBlur = 9;
    ctx.fillStyle = color;
    ctx.beginPath(); ctx.arc(-r * 0.3, 0, r * 0.13, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(r * 0.3, 0, r * 0.13, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  /* Silhouette proportions per kind: readable in pure black-and-white.
     sx/sy scale about the feet anchor, lean tilts the whole figure,
     hem/shoulder feed cloakBody, top = approx head/weapon extent for
     portrait fitting. */
  var SHAPE = {
    warden:     { sx: 1.16, sy: 0.92, lean: 0,     hem: 'flat',  shoulder: 1.35, top: 92 },
    pyre:       { sx: 0.86, sy: 1.10, lean: -0.02, hem: 'point', shoulder: 0.75, top: 118 },
    mender:     { sx: 1.08, sy: 0.98, lean: 0,     hem: 'round', shoulder: 0.85, top: 86, pear: true },
    skirmisher: { sx: 0.90, sy: 0.88, lean: 0.175, hem: 'point', shoulder: 0.80, top: 78 },
    husk:       { sx: 1.00, sy: 0.94, lean: 0.13,  hem: 'torn',  shoulder: 1.00, top: 74 },
    skitter:    { sx: 1.24, sy: 0.74, lean: 0,     hem: 'flat',  shoulder: 1.20, top: 52 },
    spitter:    { sx: 1.06, sy: 0.96, lean: 0.06,  hem: 'round', shoulder: 0.90, top: 84 },
    brute:      { sx: 1.02, sy: 1.04, lean: 0.03,  hem: 'torn',  shoulder: 1.50, top: 102 },
    lancer:     { sx: 0.82, sy: 1.13, lean: -0.03, hem: 'point', shoulder: 0.80, top: 124 },
    hexer:      { sx: 0.84, sy: 1.11, lean: 0.05,  hem: 'point', shoulder: 0.75, top: 128 },
    bulwark:    { sx: 1.14, sy: 0.98, lean: 0,     hem: 'flat',  shoulder: 1.30, top: 80 },
    mortar:     { sx: 1.04, sy: 0.94, lean: 0,     hem: 'flat',  shoulder: 1.00, top: 96 },
    bellkeeper: { sx: 1.05, sy: 1.05, lean: 0,     hem: 'torn',  shoulder: 1.20, top: 132 },
    chainhook:  { sx: 0.96, sy: 0.94, lean: 0.16,  hem: 'torn',  shoulder: 0.90, top: 92 },
    unchained:  { sx: 0.92, sy: 1.08, lean: -0.04, hem: 'none',  shoulder: 0.85, top: 96 },
    gravekeeper:{ sx: 1.08, sy: 1.00, lean: 0.09,  hem: 'torn',  shoulder: 1.10, top: 104 }
  };
  function shapeOf(kind) { return SHAPE[kind] || SHAPE.husk; }
  /* scale that fits a figure's full height into maxH (portraits/clips) */
  function figureFit(kind, maxH, cap) {
    return Math.min(cap || 1, maxH / (shapeOf(kind).top * shapeOf(kind).sy));
  }
  function drawFigure(ctx, kind, time, seed) {
    var pal = PALETTES[kind] || PALETTES.husk;
    var shape = shapeOf(kind);
    var bob = reducedMotion ? 0 : Math.sin(time * 2.3 + seed * 1.9) * 2.2;
    ctx.translate(0, bob);
    ctx.rotate(shape.lean);
    ctx.scale(shape.sx, shape.sy);
    var i;
    switch (kind) {
      case 'warden': {
        cloakBody(ctx, pal, 34, 48, shape);
        /* tower shield front-left */
        var sg = ctx.createLinearGradient(-34, -58, -6, -4);
        sg.addColorStop(0, '#2b7d99'); sg.addColorStop(1, '#123c4d');
        ctx.fillStyle = sg;
        ctx.beginPath();
        ctx.moveTo(-40, -64); ctx.lineTo(-4, -64); ctx.lineTo(-4, -20);
        ctx.quadraticCurveTo(-4, -5, -22, -1);
        ctx.quadraticCurveTo(-40, -5, -40, -20);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = C.cyan; ctx.lineWidth = 2.6; ctx.stroke();
        drawBell(ctx, -22, -32, 0.5, time);
        /* hammer raised overhead, right */
        ctx.strokeStyle = '#8a93a8'; ctx.lineWidth = 5.4; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(22, -40); ctx.lineTo(36, -76); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.save(); ctx.translate(39, -82); ctx.rotate(0.5);
        ctx.fillStyle = '#c7d2e8';
        rr(ctx, -14, -8, 28, 16, 3); ctx.fill();
        ctx.fillStyle = C.cyan;
        ctx.beginPath(); ctx.arc(0, 0, 4, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        /* square helm: flat top, straight sides, eye slit */
        ctx.fillStyle = '#2b7d99';
        rr(ctx, -3, -78, 27, 30, 2); ctx.fill();
        ctx.strokeStyle = C.cyan; ctx.lineWidth = 2.4;
        rr(ctx, -3, -78, 27, 30, 2); ctx.stroke();
        ctx.fillStyle = '#0d2c3a';
        ctx.fillRect(0, -66, 21, 6);
        ctx.fillStyle = '#bff3ff';
        ctx.fillRect(4, -64.4, 4.6, 2.8);
        ctx.fillRect(13, -64.4, 4.6, 2.8);
        ctx.fillStyle = C.cyan; /* flat crest bar */
        ctx.fillRect(1, -84, 19, 6);
        break;
      }
      case 'pyre': {
        cloakBody(ctx, pal, 22, 56, shape);
        /* flame hair */
        var fl = reducedMotion ? 0 : Math.sin(time * 7 + seed) * 3;
        ctx.fillStyle = '#ff7a2a';
        ctx.beginPath();
        ctx.moveTo(-14, -68);
        ctx.quadraticCurveTo(-19, -94, -6 + fl, -106);
        ctx.quadraticCurveTo(-1, -92, 4 + fl, -112);
        ctx.quadraticCurveTo(16, -94, 14, -68);
        ctx.quadraticCurveTo(0, -59, -14, -68);
        ctx.fill();
        ctx.fillStyle = '#ffd23e';
        ctx.beginPath();
        ctx.moveTo(-7, -68);
        ctx.quadraticCurveTo(-6, -84, 2 + fl, -90);
        ctx.quadraticCurveTo(8, -80, 7, -68);
        ctx.quadraticCurveTo(0, -62, -7, -68);
        ctx.fill();
        ctx.save(); ctx.translate(0, -60); hoodHead(ctx, pal, 12, '#5c1e08'); ctx.restore();
        /* staff with ember orb */
        ctx.strokeStyle = '#5c3a20'; ctx.lineWidth = 4.4;
        ctx.beginPath(); ctx.moveTo(24, -2); ctx.lineTo(31, -88); ctx.stroke();
        var og = ctx.createRadialGradient(32, -96, 2, 32, -96, 20);
        og.addColorStop(0, 'rgba(255,210,62,0.95)');
        og.addColorStop(0.4, 'rgba(255,122,42,0.8)');
        og.addColorStop(1, 'rgba(255,80,20,0)');
        ctx.fillStyle = og;
        ctx.beginPath(); ctx.arc(32, -96, 20, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#fff3c4';
        ctx.beginPath(); ctx.arc(32, -96, 6.4, 0, Math.PI * 2); ctx.fill();
        /* ember sash */
        ctx.strokeStyle = C.amber; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(-16, -44); ctx.lineTo(16, -26); ctx.stroke();
        break;
      }
      case 'mender': {
        cloakBody(ctx, pal, 31, 50, shape);
        ctx.fillStyle = '#5c3a20'; /* big hair bun behind the head */
        ctx.beginPath(); ctx.arc(0, -76, 11, 0, Math.PI * 2); ctx.fill();
        ctx.save(); ctx.translate(0, -61); hoodHead(ctx, pal, 12.5, '#12351f'); ctx.restore();
        /* bloom crown */
        for (i = 0; i < 5; i++) {
          var a = -Math.PI * 0.85 + i * (Math.PI * 0.7 / 4);
          ctx.fillStyle = i % 2 ? '#f9a8d4' : '#fde68a';
          ctx.beginPath();
          ctx.arc(Math.cos(a) * 13, -72 + Math.sin(a) * 7, 4.6, 0, Math.PI * 2);
          ctx.fill();
        }
        /* lantern left */
        ctx.strokeStyle = '#8a93a8'; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(-20, -44); ctx.lineTo(-32, -34); ctx.stroke();
        var lg = ctx.createRadialGradient(-33, -22, 2, -33, -22, 26);
        lg.addColorStop(0, 'rgba(190,255,200,0.85)');
        lg.addColorStop(1, 'rgba(74,222,128,0)');
        ctx.fillStyle = lg;
        ctx.beginPath(); ctx.arc(-33, -22, 26, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#243528';
        rr(ctx, -45, -40, 24, 34, 4); ctx.fill();
        ctx.strokeStyle = '#a7f3c9'; ctx.lineWidth = 2.4; ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(-45, -29); ctx.lineTo(-21, -29);
        ctx.moveTo(-45, -17); ctx.lineTo(-21, -17);
        ctx.stroke();
        ctx.fillStyle = '#d9ffe2';
        ctx.beginPath(); ctx.arc(-33, -23, 7.4, 0, Math.PI * 2); ctx.fill();
        /* ward cross on chest */
        ctx.fillStyle = '#d9ffe2';
        ctx.fillRect(-2.6, -46, 5.2, 18);
        ctx.fillRect(-8.5, -40.5, 17, 5.2);
        break;
      }
      case 'skirmisher': {
        cloakBody(ctx, pal, 20, 44, shape);
        ctx.save(); ctx.translate(0, -58); hoodHead(ctx, pal, 11.5, '#24103d'); ctx.restore();
        /* scarf flowing */
        var sw = reducedMotion ? 0 : Math.sin(time * 3.4 + seed) * 4;
        ctx.fillStyle = '#c084fc';
        ctx.beginPath();
        ctx.moveTo(-8, -52);
        ctx.quadraticCurveTo(-42, -50 + sw, -54, -24 + sw);
        ctx.quadraticCurveTo(-34, -30, -10, -38);
        ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-10, -44);
        ctx.quadraticCurveTo(-38, -36 + sw, -46, -12 + sw);
        ctx.quadraticCurveTo(-28, -20, -12, -32);
        ctx.closePath(); ctx.fill();
        /* twin knives crossed in an X in front of the chest */
        ctx.fillStyle = '#c7d2e8';
        ctx.strokeStyle = 'rgba(20,14,36,0.65)'; ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.moveTo(-17, -16); ctx.lineTo(23, -52); ctx.lineTo(28, -44);
        ctx.lineTo(-9, -11);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.beginPath();
        ctx.moveTo(17, -16); ctx.lineTo(-23, -52); ctx.lineTo(-28, -44);
        ctx.lineTo(9, -11);
        ctx.closePath(); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = '#f5c451'; ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.moveTo(18, -38); ctx.lineTo(24, -30); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-18, -32); ctx.lineTo(-24, -24); ctx.stroke();
        /* shock bolt emblem */
        ctx.fillStyle = '#ffe14d';
        ctx.beginPath();
        ctx.moveTo(2, -44); ctx.lineTo(-5, -32); ctx.lineTo(0, -32);
        ctx.lineTo(-3, -22); ctx.lineTo(6, -35); ctx.lineTo(1, -35);
        ctx.closePath(); ctx.fill();
        break;
      }
      case 'husk': {
        cloakBody(ctx, pal, 27, 44, shape);
        ctx.save(); ctx.translate(7, -48); ctx.rotate(0.34);
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, 0, 12, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.beginPath(); ctx.arc(0, -5, 12, Math.PI, Math.PI * 2); ctx.fill();
        glowEyes(ctx, 12, '#ffb02e');
        ctx.strokeStyle = '#3a382e'; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.moveTo(-5, 7); ctx.lineTo(6, 6); ctx.stroke();
        ctx.restore();
        /* long dragging claw arms, knuckles near the ground */
        ctx.strokeStyle = pal.skin; ctx.lineWidth = 7; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-16, -36); ctx.lineTo(-34, -8); ctx.stroke();
        ctx.lineWidth = 3;
        for (i = -1; i <= 1; i++) {
          ctx.beginPath();
          ctx.moveTo(-34, -8); ctx.lineTo(-40 + i * 5, 1);
          ctx.stroke();
        }
        ctx.lineWidth = 7;
        ctx.beginPath(); ctx.moveTo(18, -38); ctx.lineTo(34, -14); ctx.stroke();
        ctx.lineWidth = 3;
        for (i = -1; i <= 1; i++) {
          ctx.beginPath();
          ctx.moveTo(34, -14); ctx.lineTo(40 + i * 5, -4);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
        break;
      }
      case 'skitter': {
        /* low many-legged body */
        ctx.strokeStyle = '#241838'; ctx.lineWidth = 5; ctx.lineCap = 'round';
        for (i = 0; i < 4; i++) {
          var lx = -30 + i * 19;
          var wig = reducedMotion ? 0 : Math.sin(time * 9 + i * 1.7 + seed) * 3;
          ctx.beginPath();
          ctx.moveTo(lx, -18);
          ctx.lineTo(lx - 12, -8 + wig);
          ctx.lineTo(lx - 16, 0);
          ctx.stroke();
          ctx.beginPath();
          ctx.moveTo(lx + 6, -18);
          ctx.lineTo(lx + 18, -8 - wig);
          ctx.lineTo(lx + 22, 0);
          ctx.stroke();
        }
        ctx.lineCap = 'butt';
        var bg2 = ctx.createRadialGradient(-6, -34, 4, 0, -26, 38);
        bg2.addColorStop(0, '#5b3a7d'); bg2.addColorStop(1, '#241838');
        ctx.fillStyle = bg2;
        ctx.beginPath(); ctx.ellipse(0, -22, 37, 16, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = C.magenta; ctx.lineWidth = 2.4;
        ctx.beginPath(); ctx.ellipse(0, -22, 37, 16, 0, Math.PI * 1.05, Math.PI * 1.75); ctx.stroke();
        ctx.fillStyle = '#ff2e88';
        ctx.beginPath(); ctx.arc(-10, -38, 4, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(8, -42, 3, 0, Math.PI * 2); ctx.fill();
        ctx.save(); ctx.translate(16, -30); glowEyes(ctx, 13, '#ff2e88'); ctx.restore();
        /* fangs */
        ctx.fillStyle = '#e8ecf4';
        ctx.beginPath();
        ctx.moveTo(24, -22); ctx.lineTo(28, -12); ctx.lineTo(31, -22);
        ctx.moveTo(12, -20); ctx.lineTo(15, -11); ctx.lineTo(18, -20);
        ctx.fill();
        break;
      }
      case 'spitter': {
        cloakBody(ctx, pal, 24, 42, shape);
        /* bulbous throat sac */
        var sacPulse = reducedMotion ? 1 : 1 + Math.sin(time * 2.8 + seed) * 0.07;
        var sg2 = ctx.createRadialGradient(0, -40, 3, 0, -40, 24);
        sg2.addColorStop(0, '#d8f07a'); sg2.addColorStop(1, '#6d8a26');
        ctx.fillStyle = sg2;
        ctx.beginPath();
        ctx.ellipse(0, -36, 21 * sacPulse, 25 * sacPulse, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.5)';
        ctx.beginPath(); ctx.arc(-6, -50, 4.4, 0, Math.PI * 2); ctx.fill();
        ctx.save(); ctx.translate(0, -68);
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill();
        glowEyes(ctx, 11, '#b5e048');
        ctx.fillStyle = '#2f3a16';
        ctx.beginPath(); ctx.ellipse(0, 6.4, 5.4, 3.4, 0, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        /* back spines */
        ctx.fillStyle = '#b5e048';
        for (i = 0; i < 3; i++) {
          ctx.beginPath();
          ctx.moveTo(-24 + i * 4, -52 + i * 12);
          ctx.lineTo(-36 + i * 3, -58 + i * 12);
          ctx.lineTo(-22 + i * 4, -42 + i * 12);
          ctx.closePath(); ctx.fill();
        }
        break;
      }
      case 'brute': {
        cloakBody(ctx, pal, 36, 54, shape);
        /* massive shoulders */
        ctx.fillStyle = '#8a3a2e';
        ctx.beginPath(); ctx.arc(-36, -52, 20, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.arc(36, -52, 20, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#ff7a5c'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.arc(-36, -52, 20, Math.PI * 0.9, Math.PI * 1.7); ctx.stroke();
        ctx.beginPath(); ctx.arc(36, -52, 20, Math.PI * 1.3, Math.PI * 2.1); ctx.stroke();
        /* horned head */
        ctx.fillStyle = '#e8dcc4';
        ctx.beginPath();
        ctx.moveTo(-12, -72); ctx.quadraticCurveTo(-30, -84, -34, -68);
        ctx.quadraticCurveTo(-22, -66, -13, -62); ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(12, -72); ctx.quadraticCurveTo(30, -84, 34, -68);
        ctx.quadraticCurveTo(22, -66, 13, -62); ctx.closePath(); ctx.fill();
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, -57, 13, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.35)';
        ctx.fillRect(-13, -70, 26, 9);
        ctx.save(); ctx.translate(0, -57); glowEyes(ctx, 13, '#ff3b57'); ctx.restore();
        ctx.fillStyle = '#e8ecf4';
        ctx.beginPath();
        ctx.moveTo(-7, -47); ctx.lineTo(-4, -39); ctx.lineTo(-1, -47);
        ctx.moveTo(2, -47); ctx.lineTo(5, -39); ctx.lineTo(8, -47);
        ctx.fill();
        /* club */
        ctx.strokeStyle = '#5c3a20'; ctx.lineWidth = 8; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(36, -44); ctx.lineTo(52, -86); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.fillStyle = '#7a5230';
        ctx.beginPath(); ctx.ellipse(54, -94, 12, 17, 0.5, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'lancer': {
        cloakBody(ctx, pal, 20, 58, shape);
        ctx.save(); ctx.translate(0, -64);
        ctx.fillStyle = '#4a5878';
        ctx.beginPath();
        ctx.moveTo(-11, 8); ctx.lineTo(-11, -6);
        ctx.quadraticCurveTo(0, -18, 11, -6);
        ctx.lineTo(11, 8); ctx.closePath(); ctx.fill();
        ctx.fillStyle = '#141a28';
        ctx.fillRect(-9, -3, 18, 4.6);
        ctx.save(); ctx.translate(0, -0.6); glowEyes(ctx, 11, '#ff3b57'); ctx.restore();
        ctx.fillStyle = C.red; /* long plume streaming back */
        ctx.beginPath();
        ctx.moveTo(0, -16); ctx.quadraticCurveTo(24, -30, 38, -12);
        ctx.quadraticCurveTo(18, -12, 0, -9); ctx.closePath(); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(2, -13); ctx.quadraticCurveTo(22, -20, 32, -6);
        ctx.quadraticCurveTo(16, -7, 2, -7); ctx.closePath(); ctx.fill();
        ctx.restore();
        /* long spear diagonal */
        ctx.strokeStyle = '#a8b4cc'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.moveTo(-36, 0); ctx.lineTo(42, -104); ctx.stroke();
        ctx.fillStyle = '#e8ecf4';
        ctx.beginPath();
        ctx.moveTo(42, -104); ctx.lineTo(56, -120); ctx.lineTo(49, -98);
        ctx.closePath(); ctx.fill();
        ctx.fillStyle = C.red;
        ctx.beginPath();
        ctx.moveTo(34, -92); ctx.lineTo(52, -84); ctx.lineTo(36, -74);
        ctx.closePath(); ctx.fill();
        break;
      }
      case 'hexer': {
        cloakBody(ctx, pal, 21, 58, shape);
        /* tall crooked hat */
        ctx.fillStyle = '#1e0d40';
        ctx.beginPath();
        ctx.moveTo(-16, -70);
        ctx.quadraticCurveTo(-12, -110, 14, -124);
        ctx.quadraticCurveTo(6, -104, 16, -70);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = C.magenta; ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(-16, -70); ctx.quadraticCurveTo(-12, -110, 14, -124);
        ctx.stroke();
        ctx.fillStyle = '#3e206e';
        ctx.beginPath(); ctx.ellipse(0, -69, 21, 5.6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.save(); ctx.translate(0, -60);
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, 0, 11, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(20,6,40,0.55)';
        ctx.beginPath(); ctx.arc(0, -4, 11, Math.PI, Math.PI * 2); ctx.fill();
        glowEyes(ctx, 11, '#ff2e88');
        ctx.restore();
        /* floating eye orb */
        var oy = -58 + (reducedMotion ? 0 : Math.sin(time * 2.6 + seed) * 4);
        var og2 = ctx.createRadialGradient(44, oy, 2, 44, oy, 20);
        og2.addColorStop(0, 'rgba(255,120,200,0.9)');
        og2.addColorStop(1, 'rgba(255,46,136,0)');
        ctx.fillStyle = og2;
        ctx.beginPath(); ctx.arc(44, oy, 20, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#f5e8ff';
        ctx.beginPath(); ctx.arc(44, oy, 8.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = C.magenta;
        ctx.beginPath(); ctx.arc(44, oy, 4.2, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = '#14061f';
        ctx.beginPath(); ctx.arc(44, oy, 1.9, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'bulwark': {
        /* the shield is the body: one big rectangle, only an eye slit */
        var bsg = ctx.createLinearGradient(-34, -74, 34, 0);
        bsg.addColorStop(0, '#5b6b82'); bsg.addColorStop(0.5, '#3c475a'); bsg.addColorStop(1, '#232c3a');
        ctx.fillStyle = bsg;
        rr(ctx, -34, -74, 68, 74, 4); ctx.fill();
        ctx.strokeStyle = '#8fb4d8'; ctx.lineWidth = 3.4;
        rr(ctx, -34, -74, 68, 74, 4); ctx.stroke();
        ctx.strokeStyle = 'rgba(0,0,0,0.45)'; ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.moveTo(-34, -38); ctx.lineTo(34, -38);
        ctx.moveTo(0, -74); ctx.lineTo(0, 0);
        ctx.stroke();
        ctx.fillStyle = '#c7d2e8';
        [[-26, -66], [26, -66], [-26, -10], [26, -10], [-26, -38], [26, -38]]
          .forEach(function (q) {
            ctx.beginPath(); ctx.arc(q[0], q[1], 3.2, 0, Math.PI * 2); ctx.fill();
          });
        /* eye slit: the only sign of a wearer */
        ctx.fillStyle = '#0a0e16';
        rr(ctx, -17, -60, 34, 9, 4); ctx.fill();
        ctx.save();
        ctx.shadowColor = '#8fb4d8'; ctx.shadowBlur = 8;
        ctx.fillStyle = '#cfe8ff';
        ctx.fillRect(-11, -57.4, 7, 3.6);
        ctx.fillRect(4, -57.4, 7, 3.6);
        ctx.restore();
        /* feet stubs under the slab */
        ctx.fillStyle = '#1a212e';
        ctx.fillRect(-24, -2, 15, 4);
        ctx.fillRect(9, -2, 15, 4);
        break;
      }
      case 'mortar': {
        cloakBody(ctx, pal, 26, 44, shape);
        ctx.save(); ctx.translate(-14, -56); hoodHead(ctx, pal, 11, '#3a2a10'); ctx.restore();
        /* tripod tube */
        ctx.strokeStyle = '#3c3428'; ctx.lineWidth = 5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(16, -34); ctx.lineTo(2, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(16, -34); ctx.lineTo(34, 0); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.save();
        ctx.translate(16, -36); ctx.rotate(0.62);
        var mg = ctx.createLinearGradient(-11, 0, 11, 0);
        mg.addColorStop(0, '#6b5a3a'); mg.addColorStop(0.5, '#9a7f52'); mg.addColorStop(1, '#4a3d26');
        ctx.fillStyle = mg;
        rr(ctx, -15, -68, 30, 70, 7); ctx.fill();
        ctx.fillStyle = '#14100a';
        ctx.beginPath(); ctx.ellipse(0, -68, 13.5, 6, 0, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = C.amber; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.moveTo(-15, -50); ctx.lineTo(15, -50); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(-15, -24); ctx.lineTo(15, -24); ctx.stroke();
        ctx.restore();
        /* ember shell in hand */
        ctx.fillStyle = '#2c2c35';
        ctx.beginPath(); ctx.arc(-30, -30, 8.4, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = C.ember;
        ctx.beginPath(); ctx.arc(-30, -30, 3.6, 0, Math.PI * 2); ctx.fill();
        break;
      }
      case 'bellkeeper': {
        /* Tall bell-helm executioner: one flared golden helm over a
           shadowed face (amber slit eyes, no googly bells), long dark
           coat, bell-headed hammer in the right hand, toll chain with
           a single small bell in the left. */
        var sway2 = reducedMotion ? 0 : Math.sin(time * 1.6 + seed) * 2;
        /* left arm + hanging chain */
        ctx.strokeStyle = '#241806'; ctx.lineWidth = 10; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-26, -62); ctx.lineTo(-44, -34); ctx.stroke();
        ctx.strokeStyle = '#8a93a8'; ctx.lineWidth = 2.6;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(-44, -32);
        ctx.quadraticCurveTo(-50 + sway2, -14, -46 + sway2, 0);
        ctx.stroke();
        ctx.setLineDash([]);
        drawBell(ctx, -46 + sway2, 4, 0.34, time);
        /* right arm raised with bell hammer */
        ctx.strokeStyle = '#241806'; ctx.lineWidth = 10;
        ctx.beginPath(); ctx.moveTo(26, -64); ctx.lineTo(46, -86); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.strokeStyle = '#5c3a20'; ctx.lineWidth = 6; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(42, -78); ctx.lineTo(56, -112); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.save();
        ctx.translate(58, -112); ctx.rotate(0.5);
        var hhg = ctx.createLinearGradient(-14, 0, 14, 0);
        hhg.addColorStop(0, '#8a6420'); hhg.addColorStop(0.45, '#f5c451');
        hhg.addColorStop(1, '#7c5a1c');
        ctx.fillStyle = hhg;
        ctx.beginPath();
        ctx.moveTo(-6, -14);
        ctx.quadraticCurveTo(-15, -4, -16, 10);
        ctx.lineTo(-19, 18); ctx.quadraticCurveTo(0, 24, 19, 18);
        ctx.lineTo(16, 10);
        ctx.quadraticCurveTo(15, -4, 6, -14);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(60,40,8,0.7)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(-17, 12); ctx.quadraticCurveTo(0, 18, 17, 12); ctx.stroke();
        ctx.fillStyle = '#3a2a0c';
        ctx.beginPath(); ctx.arc(0, 21, 4.6, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        /* long coat body, narrower than the old bell blob */
        cloakBody(ctx, pal, 35, 66, shape);
        /* torn gold sash + chest toll-ring */
        ctx.strokeStyle = '#c9973a'; ctx.lineWidth = 5;
        ctx.beginPath(); ctx.moveTo(-18, -52); ctx.lineTo(16, -30); ctx.stroke();
        ctx.strokeStyle = '#f5c451'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.arc(0, -44, 8, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = '#f5c451';
        ctx.beginPath(); ctx.arc(0, -44, 2.6, 0, Math.PI * 2); ctx.fill();
        /* pauldrons */
        ctx.fillStyle = '#6e5218';
        ctx.beginPath(); ctx.arc(-27, -62, 12, Math.PI, 0); ctx.fill();
        ctx.beginPath(); ctx.arc(27, -62, 12, Math.PI, 0); ctx.fill();
        ctx.strokeStyle = '#f5c451'; ctx.lineWidth = 2.2;
        ctx.beginPath(); ctx.arc(-27, -62, 12, Math.PI * 1.05, Math.PI * 1.8); ctx.stroke();
        ctx.beginPath(); ctx.arc(27, -62, 12, Math.PI * 1.2, Math.PI * 1.95); ctx.stroke();
        /* shadow face under the helm brim */
        ctx.fillStyle = '#0d0903';
        ctx.beginPath(); ctx.ellipse(0, -72, 13, 16, 0, 0, Math.PI * 2); ctx.fill();
        ctx.save();
        ctx.shadowColor = '#ffb02e'; ctx.shadowBlur = 8;
        ctx.fillStyle = '#ffd23e';
        ctx.beginPath(); ctx.ellipse(-5.4, -74, 3.4, 1.7, -0.25, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath(); ctx.ellipse(5.4, -74, 3.4, 1.7, 0.25, 0, Math.PI * 2); ctx.fill();
        ctx.restore();
        /* bell helm: tall dome, flared brim, crown loop */
        var hg2 = ctx.createLinearGradient(-24, -118, 24, -66);
        hg2.addColorStop(0, '#a87c28'); hg2.addColorStop(0.42, '#f5c451');
        hg2.addColorStop(0.68, '#ffdf8a'); hg2.addColorStop(1, '#7c5a1c');
        ctx.fillStyle = hg2;
        ctx.beginPath();
        ctx.moveTo(-13, -82);
        ctx.quadraticCurveTo(-16, -108, -5, -116);
        ctx.quadraticCurveTo(0, -119, 5, -116);
        ctx.quadraticCurveTo(16, -108, 13, -82);
        ctx.lineTo(24, -70);
        ctx.quadraticCurveTo(0, -62, -24, -70);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(60,40,8,0.65)'; ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.moveTo(-20, -76); ctx.quadraticCurveTo(0, -69, 20, -76);
        ctx.moveTo(-14, -92); ctx.quadraticCurveTo(0, -87, 14, -92);
        ctx.stroke();
        ctx.strokeStyle = '#8a6420'; ctx.lineWidth = 3.4;
        ctx.beginPath(); ctx.arc(0, -120, 5.5, Math.PI, 0); ctx.stroke();
        /* crack down the helm */
        ctx.strokeStyle = 'rgba(40,26,4,0.8)'; ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(7, -114); ctx.lineTo(4, -102); ctx.lineTo(9, -94);
        ctx.lineTo(6, -84);
        ctx.stroke();
        /* toll rings */
        if (!reducedMotion) {
          var rt = (time * 0.5 + seed) % 1;
          ctx.strokeStyle = 'rgba(245,196,81,' + (0.3 * (1 - rt)) + ')';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.arc(0, -62, 46 + rt * 40, 0, Math.PI * 2);
          ctx.stroke();
        }
        break;
      }
      case 'chainhook': {
        /* hunched hauler: chain over the shoulder ending in a big hook */
        cloakBody(ctx, pal, 25, 46, shape);
        ctx.save(); ctx.translate(6, -52); ctx.rotate(0.3);
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, 0, 11.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(0,0,0,0.4)';
        ctx.beginPath(); ctx.arc(0, -5, 11.5, Math.PI, Math.PI * 2); ctx.fill();
        glowEyes(ctx, 11.5, '#ffb02e');
        ctx.restore();
        /* chain: dashed links from the back hand up to the hook */
        var sway3 = reducedMotion ? 0 : Math.sin(time * 2.2 + seed) * 3;
        ctx.strokeStyle = '#a8b4cc'; ctx.lineWidth = 3.4;
        ctx.setLineDash([5, 4]);
        ctx.beginPath();
        ctx.moveTo(-24, -18);
        ctx.quadraticCurveTo(-38, -52, -14, -66);
        ctx.quadraticCurveTo(14, -82, 34 + sway3, -70);
        ctx.stroke();
        ctx.setLineDash([]);
        /* the hook itself, oversized */
        ctx.strokeStyle = '#e8ecf4'; ctx.lineWidth = 6; ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(34 + sway3, -70);
        ctx.quadraticCurveTo(52 + sway3, -66, 50 + sway3, -48);
        ctx.quadraticCurveTo(48 + sway3, -34, 36 + sway3, -36);
        ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.fillStyle = '#e8ecf4';
        ctx.beginPath();
        ctx.moveTo(36 + sway3, -36); ctx.lineTo(27 + sway3, -28);
        ctx.lineTo(40 + sway3, -27);
        ctx.closePath(); ctx.fill();
        /* hauling arm forward, low */
        ctx.strokeStyle = pal.skin; ctx.lineWidth = 7; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(16, -36); ctx.lineTo(36, -22); ctx.stroke();
        ctx.lineCap = 'butt';
        /* spare chain coiled at the feet */
        ctx.strokeStyle = 'rgba(168,180,204,0.8)'; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.ellipse(-20, -3, 13, 4.6, 0, 0, Math.PI * 2); ctx.stroke();
        ctx.beginPath(); ctx.ellipse(-20, -6, 9, 3.4, 0, 0, Math.PI * 2); ctx.stroke();
        break;
      }
      case 'unchained': {
        /* no hem: raised coat, bare legs, broken chain links orbiting */
        ctx.strokeStyle = pal.skin; ctx.lineWidth = 7; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-8, -16); ctx.lineTo(-11, 0); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(8, -16); ctx.lineTo(13, 0); ctx.stroke();
        ctx.lineCap = 'butt';
        cloakBody(ctx, pal, 23, 54, shape);
        ctx.save(); ctx.translate(0, -64);
        ctx.fillStyle = pal.skin;
        ctx.beginPath(); ctx.arc(0, 0, 11.5, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(10,16,24,0.55)';
        ctx.beginPath(); ctx.arc(0, -5, 11.5, Math.PI, Math.PI * 2); ctx.fill();
        glowEyes(ctx, 11.5, '#9fd8e8');
        ctx.restore();
        /* snapped manacle on each wrist */
        ctx.strokeStyle = '#a8b4cc'; ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(-30, -34, 7, 0.7, Math.PI * 1.85); ctx.stroke();
        ctx.beginPath(); ctx.arc(30, -40, 7, Math.PI * 1.15, Math.PI * 2.3); ctx.stroke();
        ctx.strokeStyle = pal.skin; ctx.lineWidth = 6.4; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(-16, -46); ctx.lineTo(-29, -36); ctx.stroke();
        ctx.beginPath(); ctx.moveTo(16, -48); ctx.lineTo(29, -42); ctx.stroke();
        ctx.lineCap = 'butt';
        /* broken links floating in a ring around the body */
        for (i = 0; i < 6; i++) {
          var la = i * Math.PI / 3 + (reducedMotion ? 0.4 : time * 0.7 + seed);
          var lx2 = Math.cos(la) * 40, ly2 = -38 + Math.sin(la) * 30;
          ctx.save();
          ctx.translate(lx2, ly2);
          ctx.rotate(la + Math.PI / 2);
          ctx.strokeStyle = i % 2 ? '#9fd8e8' : '#a8b4cc';
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.ellipse(0, 0, 5.4, 8, 0, 0.5, Math.PI * 1.8);
          ctx.stroke();
          ctx.restore();
        }
        break;
      }
      case 'gravekeeper': {
        /* shovel over one shoulder, tombstone strapped to the back */
        /* tombstone back-piece, taller than the head */
        ctx.fillStyle = '#5a6656';
        ctx.beginPath();
        ctx.moveTo(-34, -6); ctx.lineTo(-34, -72);
        ctx.quadraticCurveTo(-34, -92, -19, -92);
        ctx.quadraticCurveTo(-4, -92, -4, -72);
        ctx.lineTo(-4, -6); ctx.closePath(); ctx.fill();
        ctx.strokeStyle = '#b8c4a8'; ctx.lineWidth = 2.4; ctx.stroke();
        ctx.strokeStyle = 'rgba(20,28,18,0.85)'; ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(-19, -82); ctx.lineTo(-19, -58);
        ctx.moveTo(-27, -74); ctx.lineTo(-11, -74);
        ctx.stroke();
        cloakBody(ctx, pal, 26, 50, shape);
        ctx.save(); ctx.translate(4, -60); hoodHead(ctx, pal, 12, '#2c3a28'); ctx.restore();
        /* wide-brim hat */
        ctx.fillStyle = '#24301f';
        ctx.beginPath(); ctx.ellipse(4, -70, 22, 5.4, -0.06, 0, Math.PI * 2); ctx.fill();
        ctx.beginPath();
        ctx.moveTo(-8, -70); ctx.quadraticCurveTo(4, -86, 16, -70);
        ctx.closePath(); ctx.fill();
        /* shovel: long shaft diagonal, blade high right */
        ctx.strokeStyle = '#7a5a34'; ctx.lineWidth = 5; ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(14, -8); ctx.lineTo(40, -74); ctx.stroke();
        ctx.lineCap = 'butt';
        ctx.save(); ctx.translate(44, -84); ctx.rotate(0.42);
        var shg2 = ctx.createLinearGradient(-11, 0, 11, 0);
        shg2.addColorStop(0, '#8a97a8'); shg2.addColorStop(0.5, '#c7d2e8');
        shg2.addColorStop(1, '#6a7688');
        ctx.fillStyle = shg2;
        ctx.beginPath();
        ctx.moveTo(-11, -14); ctx.lineTo(11, -14); ctx.lineTo(9, 6);
        ctx.quadraticCurveTo(0, 16, -9, 6);
        ctx.closePath(); ctx.fill();
        ctx.strokeStyle = 'rgba(20,26,36,0.6)'; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.moveTo(0, -14); ctx.lineTo(0, 12); ctx.stroke();
        ctx.restore();
        /* lantern of grave-light at the hip */
        ctx.fillStyle = 'rgba(184,255,190,0.85)';
        ctx.beginPath(); ctx.arc(-30, -26, 5, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#b8c4a8'; ctx.lineWidth = 2;
        rr(ctx, -37, -36, 14, 19, 3); ctx.stroke();
        break;
      }
      default: {
        cloakBody(ctx, pal, 26, 50, shape);
        ctx.save(); ctx.translate(0, -60); hoodHead(ctx, pal, 12); ctx.restore();
      }
    }
  }

  function statusChips(u) {
    var chips = [];
    var st = u.status || u.statuses || u.effects || {};
    function has(k) {
      if (Array.isArray(st)) return st.indexOf(k) >= 0;
      return !!(st[k] || u[k]);
    }
    if (has('burn') || has('burning')) chips.push(['BURN', '#ff7a2a']);
    if (has('root') || has('rooted')) chips.push(['ROOT', '#59e3ff']);
    if (has('stun') || has('stunned')) chips.push(['STUN', '#ffe14d']);
    if (has('poison') || has('poisoned')) chips.push(['PSN', '#b5e048']);
    if (has('curse') || has('cursed')) chips.push(['HEX', '#ff2e88']);
    return chips;
  }

  function drawUnit(ctx, u, px, py, time, ui, incoming) {
    var kind = kindOf(u);
    var side = sideOf(u);
    var boss = kind === 'bellkeeper';
    var scale = boss ? 1.58 : (kind === 'brute' ? 1.44 :
      (kind === 'bulwark' ? 1.36 : 1.28));
    var feetY = py + 33;
    var seed = hash(px, py) * 6.28;
    /* ground shadow */
    ctx.fillStyle = 'rgba(0,0,0,0.5)';
    ctx.beginPath();
    ctx.ellipse(px, feetY + 2, 27 * scale, 8.5, 0, 0, Math.PI * 2);
    ctx.fill();
    /* side ring: smooth bright ring = hero, spiked red ring = enemy */
    var ringColor = side === 'hero' ? (HERO_COLORS[kind] || C.amber) : 'rgba(255,59,87,0.9)';
    ctx.strokeStyle = ringColor;
    ctx.globalAlpha = actedOf(u) && side === 'hero' ? 0.35 : 0.95;
    ctx.lineWidth = side === 'hero' ? 4 : 3.2;
    ctx.beginPath();
    if (side === 'hero') {
      ctx.ellipse(px, feetY + 2, 30 * scale, 10, 0, 0, Math.PI * 2);
    } else {
      /* enemy base is a diamond, hero base a ring: side reads by
         shape alone, not only colour */
      var dw = 33 * scale;
      ctx.moveTo(px, feetY - 8);
      ctx.lineTo(px + dw, feetY + 2);
      ctx.lineTo(px, feetY + 12);
      ctx.lineTo(px - dw, feetY + 2);
      ctx.closePath();
    }
    ctx.stroke();
    if (side === 'enemy') {
      ctx.fillStyle = ringColor;
      for (var spi = 0; spi < 8; spi++) {
        var sa = spi * Math.PI / 4 + 0.4;
        var sxp = px + Math.cos(sa) * 32 * scale;
        var syp = feetY + 2 + Math.sin(sa) * 11;
        ctx.beginPath();
        ctx.moveTo(sxp, syp - 5); ctx.lineTo(sxp + 4, syp + 3);
        ctx.lineTo(sxp - 4, syp + 3);
        ctx.closePath(); ctx.fill();
      }
    }
    ctx.globalAlpha = 1;
    if (ui && ui.selectedId === idOf(u)) {
      var sp = reducedMotion ? 0.9 : 0.7 + 0.3 * Math.sin(time * 6);
      ctx.strokeStyle = C.amberHot;
      ctx.globalAlpha = sp;
      ctx.lineWidth = 4.4;
      ctx.beginPath();
      ctx.ellipse(px, feetY + 2, 40, 14, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = 1;
      /* bouncing chevron */
      var cyOff = reducedMotion ? 0 : Math.sin(time * 5) * 4;
      ctx.fillStyle = C.amberHot;
      var chevY = feetY - shapeOf(kind).top * shapeOf(kind).sy * scale - 16;
      ctx.beginPath();
      ctx.moveTo(px - 11, chevY + cyOff);
      ctx.lineTo(px + 11, chevY + cyOff);
      ctx.lineTo(px, chevY + 14 + cyOff);
      ctx.closePath(); ctx.fill();
    }
    ctx.save();
    ctx.translate(px, feetY);
    var ov = ui && ui.overrides && ui.overrides[idOf(u)];
    if (ov && ov.rot) ctx.rotate(ov.rot);
    ctx.scale(scale * ((ov && ov.sx) || 1), scale * ((ov && ov.sy) || 1));
    if (ov && ov.alpha != null) ctx.globalAlpha = ov.alpha;
    else if (actedOf(u) && side === 'hero') ctx.globalAlpha = 0.72;
    var flash = ui && ui.flash && ui.flash[idOf(u)] && ui.flash[idOf(u)] > time;
    ctx.save();
    ctx.shadowColor = side === 'hero' ? 'rgba(55,213,232,0.55)' : 'rgba(0,0,0,0.85)';
    ctx.shadowBlur = side === 'hero' ? 9 : 6;
    ctx.shadowOffsetY = 3;
    drawFigure(ctx, kind, time, seed);
    ctx.restore();
    if (flash) {
      /* white silhouette of the figure itself (offscreen + source-in),
         never a source-atop wash over the whole tile block */
      if (typeof document !== 'undefined' && document.createElement) {
        if (!flashCanvas) {
          flashCanvas = document.createElement('canvas');
          flashCanvas.width = 220; flashCanvas.height = 300;
        }
        var fc = flashCanvas.getContext('2d');
        fc.clearRect(0, 0, 220, 300);
        fc.save();
        fc.translate(110, 282);
        drawFigure(fc, kind, time, seed);
        fc.restore();
        fc.globalCompositeOperation = 'source-in';
        fc.fillStyle = '#ffffff';
        fc.fillRect(0, 0, 220, 300);
        fc.globalCompositeOperation = 'source-over';
        ctx.save();
        ctx.globalAlpha = 0.72;
        ctx.drawImage(flashCanvas, -110, -282);
        ctx.restore();
      } else {
        ctx.save();
        ctx.shadowColor = '#ffffff';
        ctx.shadowBlur = 16;
        ctx.globalAlpha = 0.65;
        drawFigure(ctx, kind, time, seed);
        ctx.restore();
      }
    }
    ctx.restore();
    ctx.globalAlpha = 1;

    /* HP bar (boss: wide bar, hp/max, 66%/33% TOLL threshold ticks) */
    var hp = hpOf(u), maxHp = maxHpOf(u), blk = blockOf(u);
    var barW = boss ? 140 : 70;
    var barX = px - barW / 2;
    var barY = boss ? feetY + 13 : py + 34;
    var barH = boss ? 16 : 10.5;
    ctx.fillStyle = 'rgba(5,7,12,0.88)';
    rr(ctx, barX - 2, barY - 2, barW + 4, barH + 4, 4); ctx.fill();
    if (boss) {
      ctx.strokeStyle = 'rgba(245,196,81,0.8)';
      ctx.lineWidth = 1.6;
      rr(ctx, barX - 2, barY - 2, barW + 4, barH + 4, 4); ctx.stroke();
    }
    var frac = clamp(hp / maxHp, 0, 1);
    ctx.fillStyle = side === 'hero'
      ? (frac > 0.5 ? '#4ade80' : (frac > 0.25 ? '#ffb02e' : '#ff3b57'))
      : (boss ? '#f5c451' : '#ff3b57');
    if (frac > 0) { rr(ctx, barX, barY, barW * frac, barH, 3); ctx.fill(); }
    if (blk > 0) {
      var blkW = clamp(blk / maxHp, 0, 1) * barW;
      ctx.fillStyle = '#7dd3fc';
      rr(ctx, barX + Math.min(barW * frac, barW - blkW), barY, blkW, barH, 3);
      ctx.fill();
    }
    if (boss) {
      [0.66, 0.33].forEach(function (tf) {
        var tx = barX + barW * tf;
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 2.4;
        ctx.beginPath();
        ctx.moveTo(tx, barY - 4); ctx.lineTo(tx, barY + barH + 4);
        ctx.stroke();
      });
    }
    if (boss) {
      ctx.font = '900 14px ' + SANS;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.lineWidth = 4; ctx.strokeStyle = 'rgba(20,12,2,0.85)';
      ctx.strokeText(hp + ' / ' + maxHp + ' HP', px, barY + barH / 2 + 0.6);
      ctx.fillStyle = '#ffffff';
      ctx.fillText(hp + ' / ' + maxHp + ' HP', px, barY + barH / 2 + 0.6);
    } else {
      text(ctx, hp + (blk > 0 ? ' +' + blk + ' BLK' : ' HP'), px,
        barY + barH / 2 + 0.6, '900 11.5px ' + SANS, '#ffffff', 'center');
    }
    /* status chips */
    var chips = statusChips(u);
    chips.forEach(function (chip, i) {
      var chipX = px + 9, chipY = py - 44 + i * 16;
      ctx.fillStyle = 'rgba(5,7,12,0.9)';
      rr(ctx, chipX, chipY, 36, 14, 4); ctx.fill();
      ctx.strokeStyle = chip[1]; ctx.lineWidth = 1.4; ctx.stroke();
      text(ctx, chip[0], chipX + 18, chipY + 7.4, '800 9.5px ' + SANS, chip[1], 'center');
    });
    /* No floating incoming badge: the FORECAST panel shows IN vs BLK,
       and the E# DMG chips on the arrows sum to that IN value. */
  }

  /* ---------- highlights & intents ---------- */
  function drawHighlights(ctx, ui, time, state) {
    var pulse = reducedMotion ? 0.8 : 0.62 + 0.38 * Math.sin(time * 5);
    /* attack-range outline around the selected hero (dashed red tiles) */
    var sel = null;
    units(state).forEach(function (u) { if (idOf(u) === ui.selectedId) sel = u; });
    if (sel && sideOf(sel) === 'hero' && !actedOf(sel) && (ui.targets || []).length) {
      var sp = posOf(sel), rng = (sel.range || 1) +
        ((state.relics || []).indexOf('longArm') >= 0 && sel.range > 1 ? 1 : 0);
      for (var ry = 0; ry < ROWS; ry++) {
        for (var rx = 0; rx < COLS; rx++) {
          var dist = Math.abs(rx - sp.x) + Math.abs(ry - sp.y);
          if (dist === 0 || dist > rng) continue;
          var terr = terrainAt(state, rx, ry);
          if (terr === '#' || terr === 'C' || terr === 'B') continue;
          ctx.strokeStyle = 'rgba(255,90,110,0.4)';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([6, 6]);
          ctx.strokeRect(BX + rx * TILE + 6, BY + ry * TILE + 6, TILE - 12, TILE - 12);
          ctx.setLineDash([]);
        }
      }
    }
    (ui.moves || []).forEach(function (m) {
      var px = BX + m.x * TILE, py = BY + m.y * TILE;
      ctx.fillStyle = 'rgba(55,213,232,' + (0.24 * pulse + 0.12) + ')';
      ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 4);
      ctx.strokeStyle = 'rgba(120,235,255,' + (0.75 * pulse + 0.2) + ')';
      ctx.lineWidth = 2.6;
      ctx.strokeRect(px + 3, py + 3, TILE - 6, TILE - 6);
      ctx.fillStyle = 'rgba(190,248,255,0.95)';
      ctx.beginPath();
      ctx.arc(px + TILE / 2, py + TILE / 2, 6, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(20,90,110,0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(px + TILE / 2, py + TILE / 2, 11, 0, Math.PI * 2);
      ctx.stroke();
    });
    (ui.targets || []).forEach(function (t) {
      var px = BX + t.x * TILE, py = BY + t.y * TILE;
      ctx.fillStyle = 'rgba(255,59,87,' + (0.2 * pulse + 0.08) + ')';
      ctx.fillRect(px + 2, py + 2, TILE - 4, TILE - 4);
      ctx.strokeStyle = C.red;
      ctx.lineWidth = 3.4;
      var L = 18, inset = 5;
      ctx.beginPath();
      ctx.moveTo(px + inset, py + inset + L); ctx.lineTo(px + inset, py + inset);
      ctx.lineTo(px + inset + L, py + inset);
      ctx.moveTo(px + TILE - inset - L, py + inset);
      ctx.lineTo(px + TILE - inset, py + inset);
      ctx.lineTo(px + TILE - inset, py + inset + L);
      ctx.moveTo(px + TILE - inset, py + TILE - inset - L);
      ctx.lineTo(px + TILE - inset, py + TILE - inset);
      ctx.lineTo(px + TILE - inset - L, py + TILE - inset);
      ctx.moveTo(px + inset + L, py + TILE - inset);
      ctx.lineTo(px + inset, py + TILE - inset);
      ctx.lineTo(px + inset, py + TILE - inset - L);
      ctx.stroke();
      /* crosshair so the attack target reads at thumbnail size */
      ctx.strokeStyle = 'rgba(255,140,160,0.9)';
      ctx.lineWidth = 2.4;
      ctx.beginPath();
      ctx.arc(px + TILE / 2, py + TILE / 2, 17, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(px + TILE / 2 - 24, py + TILE / 2);
      ctx.lineTo(px + TILE / 2 - 10, py + TILE / 2);
      ctx.moveTo(px + TILE / 2 + 10, py + TILE / 2);
      ctx.lineTo(px + TILE / 2 + 24, py + TILE / 2);
      ctx.stroke();
    });
    if (ui.hover) {
      ctx.strokeStyle = 'rgba(255,255,255,0.85)';
      ctx.lineWidth = 2.4;
      ctx.strokeRect(BX + ui.hover.x * TILE + 2, BY + ui.hover.y * TILE + 2,
        TILE - 4, TILE - 4);
    }
    if (ui.cursor && ui.showCursor) {
      ctx.strokeStyle = C.amberHot;
      ctx.lineWidth = 3;
      ctx.setLineDash([9, 6]);
      ctx.strokeRect(BX + ui.cursor.x * TILE + 4, BY + ui.cursor.y * TILE + 4,
        TILE - 8, TILE - 8);
      ctx.setLineDash([]);
    }
  }

  function enemyNumbers(state) {
    var map = {}, n = 0;
    intentsOf(state).forEach(function (it) {
      var id = it.enemyId || it.unitId || it.actorId;
      if (id != null && map[id] == null) map[id] = ++n;
    });
    units(state).forEach(function (u) {
      if (sideOf(u) === 'enemy' && alive(u) && map[idOf(u)] == null) {
        map[idOf(u)] = ++n;
      }
    });
    return map;
  }
  function drawIntents(ctx, state, time, ui, layer) {
    var placedChips = [];
    var intents = intentsOf(state);
    var byId = {};
    units(state).forEach(function (u) { byId[idOf(u)] = u; });
    var eNums = enemyNumbers(state);
    intents.forEach(function (it, idx) {
      var src = byId[it.enemyId || it.unitId || it.actorId];
      if (!src || !alive(src)) return;
      var tgt = intentTarget(it, state);
      if (!tgt) return;
      var sp = posOf(src);
      var a = tileCenter(sp.x, sp.y);
      var b = tileCenter(tgt.tile.x, tgt.tile.y);
      if (ui && ui.overrides && ui.overrides[idOf(src)]) a = ui.overrides[idOf(src)];
      var dmg = it.dmg != null ? it.dmg : (it.damage != null ? it.damage : null);
      var isAoe = it.aoe || String(it.type || '').toLowerCase().indexOf('aoe') >= 0 ||
        kindOf(src) === 'mortar';
      /* planned path dots */
      var path = it.path || it.plannedPath || it.movePath;
      if (Array.isArray(path) && path.length) {
        ctx.fillStyle = 'rgba(255,120,150,0.75)';
        path.forEach(function (step) {
          var sx = typeof step.x === 'number' ? step.x : step[0];
          var sy = typeof step.y === 'number' ? step.y : step[1];
          if (typeof sx !== 'number') return;
          var c = tileCenter(sx, sy);
          ctx.beginPath(); ctx.arc(c.x, c.y + 26, 4.4, 0, Math.PI * 2); ctx.fill();
        });
      }
      var isPull = it.type === 'attack' &&
        (String(it.type || '').toLowerCase().indexOf('pull') >= 0 ||
         (typeof it.pull === 'number' && it.pull > 0) ||
         kindOf(src) === 'chainhook');
      if (it.type && it.type !== 'attack' && !isPull) return;
      if (it.cancelled) return;
      if (isAoe) {
        /* telegraphed blast cross */
        var pulse = reducedMotion ? 0.85 : 0.65 + 0.35 * Math.sin(time * 6);
        [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]].forEach(function (o) {
          var tx = tgt.tile.x + o[0], ty = tgt.tile.y + o[1];
          if (tx < 0 || ty < 0 || tx >= COLS || ty >= ROWS) return;
          ctx.fillStyle = 'rgba(255,46,136,' + (0.22 * pulse) + ')';
          ctx.fillRect(BX + tx * TILE + 2, BY + ty * TILE + 2, TILE - 4, TILE - 4);
          ctx.strokeStyle = 'rgba(255,46,136,' + pulse + ')';
          ctx.lineWidth = 2;
          ctx.strokeRect(BX + tx * TILE + 3, BY + ty * TILE + 3, TILE - 6, TILE - 6);
        });
      }
      var num = eNums[idOf(src)] || (idx + 1);
      var mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2 - 48 - (idx % 3) * 10;
      if (layer === 'badges') {
        /* badge-only pass, drawn over units below */
      } else {
      /* curved arrow, numbered at the source to match its badge */
      var dashOff = reducedMotion ? 0 : -time * 46;
      ctx.save();
      ctx.strokeStyle = 'rgba(255,46,136,' + (ui && ui.shotClean ? 0.5 : 0.95) + ')';
      ctx.lineWidth = 4.4;
      ctx.setLineDash([11, 8]);
      ctx.lineDashOffset = dashOff;
      ctx.shadowColor = 'rgba(255,46,136,0.7)';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.moveTo(a.x, a.y - 34);
      ctx.quadraticCurveTo(mx, my, b.x, b.y - 38);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.shadowBlur = 0;
      ctx.restore();
      }
      if (layer === 'arrows') return;
      /* big arrowhead with a pale outline, over units, readable small */
      var ang = Math.atan2((b.y - 38) - my, b.x - mx);
      ctx.fillStyle = C.magenta;
      ctx.strokeStyle = '#ffd7ea';
      ctx.lineWidth = 2.2;
      ctx.beginPath();
      ctx.moveTo(b.x + Math.cos(ang) * 7, b.y - 38 + Math.sin(ang) * 7);
      ctx.lineTo(b.x + Math.cos(ang + 2.62) * 23, b.y - 38 + Math.sin(ang + 2.62) * 23);
      ctx.lineTo(b.x + Math.cos(ang - 2.62) * 23, b.y - 38 + Math.sin(ang - 2.62) * 23);
      ctx.closePath(); ctx.fill(); ctx.stroke();
      /* source marker at the feet: red ring + E# badge. The number
         matches the midpoint chip, the top-bar E# chip and the
         forecast legend (E1, E2, ... = enemy number). */
      /* E# badge in the enemy tile's top-left corner: clear of the
         HP bar at the foot and of the figure's head */
      ctx.fillStyle = '#8f0f3d';
      ctx.beginPath(); ctx.arc(a.x - 34, a.y - 34, 12.5, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffd7ea'; ctx.lineWidth = 2; ctx.stroke();
      text(ctx, 'E' + num, a.x - 34, a.y - 33.4, '900 11.5px ' + SANS, '#ffffff', 'center');
      /* one decision pill at the arrow midpoint: "E1 \u00b7 9" (the DMG
         word is dropped; chip = damage to the marked target).
         Chainhook shows its pull instead: "E2 \u00b7 PULL 1". */
      var contrib = null;
      ((ui && ui.forecastPerEnemy) || []).forEach(function (pe) {
        if (pe.enemyId === idOf(src)) contrib = pe;
      });
      var chipDmg = dmg;
      if (contrib && contrib.targets) {
        /* damage this enemy will deal to its marked target only;
           mortar splash on neighbours and bell damage belong to
           their own rows, so the chip reconciles with the arrow */
        chipDmg = contrib.targets.reduce(function (sum, t) {
          return sum + (t.unitId === it.targetId ? t.dmg : 0);
        }, 0);
      } else if (contrib) {
        chipDmg = contrib.total != null ? contrib.total
          : (contrib.dmg || 0) + (contrib.bellDmg || 0);
      }
      var totalDmg = contrib
        ? (contrib.total != null ? contrib.total
          : (contrib.dmg || 0) + (contrib.bellDmg || 0)) : chipDmg;
      var chipText = isPull
        ? 'E' + num + ' \u00b7 ' + (totalDmg ? totalDmg + ' ' : '') +
          'PULL ' + (typeof it.pull === 'number' ? it.pull : 1)
        : (chipDmg > 0 ? 'E' + num + ' \u00b7 ' + chipDmg
          : (totalDmg > 0 ? 'E' + num + ' \u00b7 SPLASH ' + totalDmg
            : 'E' + num + ' \u00b7 WHIFF'));
      if (chipText) {
        var qx = 0.25 * a.x + 0.5 * mx + 0.25 * b.x;
        var qy = 0.25 * (a.y - 34) + 0.5 * my + 0.25 * (b.y - 38);
        var chipLabel = chipText;
        ctx.font = '900 16px ' + SANS;
        var chipW2 = ctx.measureText(chipLabel).width + 26;
        qx = clamp(qx, BX + chipW2 / 2 + 4, BX + COLS * TILE - chipW2 / 2 - 4);
        qy = clamp(qy, BY + 22, BY + ROWS * TILE - 22);
        /* declutter: nudge the pill off unit heads and other pills;
           first offset with no overlap wins, original spot is last
           resort so the chip never vanishes */
        var unitRects = units(state).filter(alive).map(function (uu) {
          var c2 = tileCenter(posOf(uu).x, posOf(uu).y);
          return { x: c2.x - 34, y: c2.y - 76, w: 68, h: 124 };
        });
        /* lethal equation chips are drawn after intents: keep clear */
        ((ui && ui.lethal && ui.lethal.chips) || []).forEach(
          function (lc) {
            var c3 = tileCenter(lc.x, lc.y);
            unitRects.push({ x: c3.x + (lc.dx || 0) - 62,
              y: c3.y + (lc.dy || 0) - 18, w: 124, h: 36 });
          });
        var offsets = [[0, 0], [0, -38], [0, 38], [-56, -30], [56, -30],
          [-56, 30], [56, 30], [0, -74], [0, 74], [-92, 0], [92, 0]];
        var best = null;
        for (var oi = 0; oi < offsets.length; oi++) {
          var tx2 = clamp(qx + offsets[oi][0],
            BX + chipW2 / 2 + 4, BX + COLS * TILE - chipW2 / 2 - 4);
          var ty2 = clamp(qy + offsets[oi][1],
            BY + 22, BY + ROWS * TILE - 22);
          var rect = { x: tx2 - chipW2 / 2, y: ty2 - 16, w: chipW2, h: 32 };
          var hit = unitRects.concat(placedChips).some(function (r2) {
            return rect.x < r2.x + r2.w && rect.x + rect.w > r2.x &&
              rect.y < r2.y + r2.h && rect.y + rect.h > r2.y;
          });
          if (!hit) { best = { x: tx2, y: ty2, rect: rect }; break; }
          if (!best) best = { x: tx2, y: ty2, rect: rect };
        }
        if (Math.abs(best.x - qx) + Math.abs(best.y - qy) > 44) {
          ctx.strokeStyle = 'rgba(255,120,170,0.55)';
          ctx.lineWidth = 1.8;
          ctx.setLineDash([4, 4]);
          ctx.beginPath(); ctx.moveTo(qx, qy); ctx.lineTo(best.x, best.y);
          ctx.stroke(); ctx.setLineDash([]);
        }
        qx = best.x; qy = best.y;
        placedChips.push(best.rect);
        ctx.save();
        ctx.shadowColor = 'rgba(255,46,136,0.75)';
        ctx.shadowBlur = 10;
        ctx.fillStyle = '#8f0f3d';
        rr(ctx, qx - chipW2 / 2, qy - 16, chipW2, 32, 16); ctx.fill();
        ctx.restore();
        ctx.strokeStyle = '#ffd7ea'; ctx.lineWidth = 2.2;
        rr(ctx, qx - chipW2 / 2, qy - 16, chipW2, 32, 16); ctx.stroke();
        text(ctx, chipLabel, qx, qy + 1, '900 16px ' + SANS, '#ffffff', 'center');
      }
    });
  }

  /* ---------- buttons & chrome ---------- */
  function button(ctx, ui, id, x, y, w, h, label, opts) {
    opts = opts || {};
    var hover = ui.mouse && ui.mouse.x >= x && ui.mouse.x <= x + w &&
      ui.mouse.y >= y && ui.mouse.y <= y + h;
    var disabled = !!opts.disabled;
    var primary = !!opts.primary;
    var outline = !!opts.outline && !disabled;
    ctx.save();
    if (primary && !disabled) {
      ctx.shadowColor = 'rgba(255,176,46,0.55)';
      ctx.shadowBlur = hover ? 22 : 13;
    }
    var g = ctx.createLinearGradient(x, y, x, y + h);
    if (disabled) { g.addColorStop(0, '#2e3a56'); g.addColorStop(1, '#212c46'); }
    else if (primary) { g.addColorStop(0, hover ? '#ffc44d' : '#ffb02e'); g.addColorStop(1, '#e07f12'); }
    else if (outline) { g.addColorStop(0, '#241a08'); g.addColorStop(1, '#171106'); }
    else if (opts.armed) { g.addColorStop(0, '#7a2c14'); g.addColorStop(1, '#571c0c'); }
    else { g.addColorStop(0, hover ? '#546e9c' : '#465f8c'); g.addColorStop(1, '#334a78'); }
    ctx.fillStyle = g;
    rr(ctx, x, y, w, h, opts.radius || 10); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = disabled ? '#2c3852'
      : (primary ? '#ffe1a1' : (outline ? C.amber
        : (opts.armed ? C.amberHot : '#7b92ba')));
    ctx.lineWidth = opts.armed || primary || outline ? 2.6 : 1.8;
    rr(ctx, x, y, w, h, opts.radius || 10); ctx.stroke();
    ctx.restore();
    var color = disabled ? C.faint : (primary ? '#2a1a04' : (outline ? C.amberHot : C.text));
    var labelSize = opts.fontSize || 19;
    ctx.font = '900 ' + labelSize + 'px ' + SANS;
    while (labelSize > 11 && ctx.measureText(label).width > w - (opts.key ? 58 : 18)) {
      labelSize -= 0.5;
      ctx.font = '900 ' + labelSize + 'px ' + SANS;
    }
    var textCx = x + w / 2 + (opts.key ? 15 : 0);
    if (opts.sub) {
      /* wrap sub to at most 2 lines inside the button, clear of the
         key badge lane on the left */
      var subFont = h < 50 ? '600 10px ' + SANS : '600 11px ' + SANS;
      var subMaxW = w - (opts.key ? 40 : 16);
      ctx.font = subFont;
      var words = String(opts.sub).split(/\s+/), subLines = [], cur = '';
      words.forEach(function (word) {
        var trial = cur ? cur + ' ' + word : word;
        if (ctx.measureText(trial).width > subMaxW && cur) {
          subLines.push(cur); cur = word;
        } else cur = trial;
      });
      if (cur) subLines.push(cur);
      if (subLines.length > 2) {
        subLines = subLines.slice(0, 2);
        subLines[1] = subLines[1].replace(/\s+\S*$/, '') + '\u2026';
      }
      if (h < 50 && subLines.length > 1) {
        /* compact skill buttons: one sub line only, ellipsised to fit */
        var one = String(opts.sub);
        ctx.font = '600 10px ' + SANS;
        while (one.length > 4 && ctx.measureText(one).width > subMaxW) {
          one = one.replace(/\s+\S*$/, '');
        }
        if (one !== String(opts.sub)) one += '\u2026';
        subLines = [one];
      }
      var compact = h < 50;
      text(ctx, label, textCx,
        y + (subLines.length > 1 ? (compact ? 11 : 13) : h / 2 - 9),
        '900 ' + labelSize + 'px ' + SANS, color, 'center');
      subLines.forEach(function (line, li) {
        text(ctx, line, textCx,
          y + (subLines.length > 1
            ? (compact ? 24 + li * 11 : 29 + li * 13) : h / 2 + 11),
          subFont,
          primary ? '#5c3a08' : (outline ? 'rgba(255,209,102,0.75)' : C.dim), 'center');
      });
    } else {
      text(ctx, label, textCx, y + h / 2 + 1,
        '900 ' + labelSize + 'px ' + SANS, color, 'center');
    }
    if (opts.key) {
      ctx.fillStyle = primary ? 'rgba(42,26,4,0.75)' : 'rgba(255,255,255,0.14)';
      rr(ctx, x + 8, y + 8, 22, 20, 5); ctx.fill();
      text(ctx, opts.key, x + 19, y + 18.6, '800 12px ' + SANS,
        primary ? '#ffd98a' : C.dim, 'center');
    }
    ui.buttons.push({ id: id, x: x, y: y, w: w, h: h, disabled: disabled });
    return hover;
  }

  function panelBox(ctx, x, y, w, h, title) {
    ctx.fillStyle = 'rgba(38,54,90,0.96)';
    rr(ctx, x, y, w, h, 12); ctx.fill();
    ctx.strokeStyle = '#6d88b8';
    ctx.lineWidth = 1.6;
    rr(ctx, x, y, w, h, 12); ctx.stroke();
    if (title) {
      text(ctx, title, x + 16, y + 19, '900 14px ' + SANS, C.amber, 'left');
      ctx.fillStyle = 'rgba(255,176,46,0.5)';
      ctx.fillRect(x + 16, y + 30, 44, 2.6);
    }
  }

  function drawTopBar(ctx, view) {
    var state = view.state, ui = view.ui;
    ctx.fillStyle = 'rgba(16,24,44,0.96)';
    ctx.fillRect(0, 0, W, 46);
    ctx.fillStyle = 'rgba(255,176,46,0.55)';
    ctx.fillRect(0, 46, W, 2);
    drawBell(ctx, 34, 24, 0.34, view.time);
    text(ctx, 'SIGILFALL', 58, 24, '900 23px ' + SERIF, C.text, 'left');
    if (ui.mapName) {
      text(ctx, ui.mapName, 196, 24, '700 14.5px ' + SANS, C.dim, 'left');
    }
    /* turn-order strip: heroes as big avatar chips, enemies as E#
       number chips matching intent chips / forecast legend */
    var orderIds = (state && state.turnOrder) || [];
    var order = units(state).filter(alive).slice().sort(function (a, b) {
      var ia = orderIds.indexOf(idOf(a)), ib = orderIds.indexOf(idOf(b));
      if (ia >= 0 && ib >= 0) return ia - ib;
      if (ia >= 0) return -1;
      if (ib >= 0) return 1;
      var sa = sideOf(a) === 'hero' ? 0 : 1;
      var sb = sideOf(b) === 'hero' ? 0 : 1;
      if (sa !== sb) return sa - sb;
      return (b.speed || b.move || 0) - (a.speed || a.move || 0) ||
        (String(idOf(a)) < String(idOf(b)) ? -1 : 1);
    });
    var eNums = enemyNumbers(state);
    function chipWOf(u) { return sideOf(u) === 'hero' ? 52 : 40; }
    var totalW = 58; /* + SIGILS actor chip: sigils act in the chain */
    order.forEach(function (u) { totalW += chipWOf(u) + 5; });
    ctx.font = '700 14.5px ' + SANS;
    var mapNameW = ui.mapName ? ctx.measureText(ui.mapName).width : 0;
    var sx = Math.max(640 - totalW / 2 + 60, 196 + mapNameW + 92);
    sx = Math.min(sx, 1128 - totalW);
    text(ctx, 'TURN ORDER', sx - 8, 24, '800 10.5px ' + SANS, C.faint, 'right');
    var chipX = sx;
    order.forEach(function (u, i) {
      var hero = sideOf(u) === 'hero';
      var chipW = chipWOf(u);
      var x = chipX;
      chipX += chipW + 5;
      var dimmed = hero && actedOf(u);
      ctx.globalAlpha = dimmed ? 0.38 : 1;
      ctx.fillStyle = hero ? 'rgba(18,84,104,0.98)' : 'rgba(96,14,36,0.98)';
      rr(ctx, x, 4, chipW, 38, 7); ctx.fill();
      ctx.strokeStyle = ui.selectedId === idOf(u) ? C.amberHot
        : (hero ? (HERO_COLORS[kindOf(u)] || C.cyan) : '#ff5c7a');
      ctx.lineWidth = ui.selectedId === idOf(u) ? 3 : 2.2;
      rr(ctx, x, 4, chipW, 38, 7); ctx.stroke();
      if (hero) {
        ctx.save();
        ctx.beginPath(); rr(ctx, x, 4, chipW, 38, 7); ctx.clip();
        ctx.translate(x + chipW / 2, 46);
        ctx.scale(0.54, 0.54);
        drawFigure(ctx, kindOf(u), view.time, i * 1.3);
        ctx.restore();
        ctx.fillStyle = HERO_COLORS[kindOf(u)] || C.cyan;
        ctx.fillRect(x + 3, 4, chipW - 6, 4);
        ctx.beginPath();
        ctx.moveTo(x + chipW / 2, 0.5);
        ctx.lineTo(x + chipW / 2 + 7, 8.5);
        ctx.lineTo(x + chipW / 2 - 7, 8.5);
        ctx.closePath(); ctx.fill();
      } else {
        text(ctx, 'E' + (eNums[idOf(u)] || '?'), x + chipW / 2, 23.6,
          '900 16px ' + SANS, '#ffffff', 'center');
        ctx.fillStyle = '#ff5c7a';
        ctx.fillRect(x + 3, 38, chipW - 6, 4);
        ctx.beginPath();
        ctx.moveTo(x + chipW / 2, 45.5);
        ctx.lineTo(x + chipW / 2 + 7, 37.5);
        ctx.lineTo(x + chipW / 2 - 7, 37.5);
        ctx.closePath(); ctx.fill();
      }
      ctx.globalAlpha = 1;
    });
    /* environment actor: painted sigils spring during the enemy phase */
    if (order.length) {
      ctx.fillStyle = 'rgba(122,52,8,0.98)';
      rr(ctx, chipX, 4, 53, 38, 7); ctx.fill();
      ctx.strokeStyle = C.amberHot; ctx.lineWidth = 2.2;
      rr(ctx, chipX, 4, 53, 38, 7); ctx.stroke();
      text(ctx, '\u2726', chipX + 26.5, 16, '900 15px ' + SANS, C.amberHot, 'center');
      text(ctx, 'SIGILS', chipX + 26.5, 33, '900 9.5px ' + SANS, '#ffe1a1', 'center');
    }
    button(ctx, ui, 'mute', 1136, 7, 56, 32, ui.muted ? 'MUTED' : 'SOUND',
      { fontSize: 11.5, radius: 8 });
    button(ctx, ui, 'help', 1200, 7, 56, 32, 'HELP', { fontSize: 12.5, radius: 8 });
  }

  function forecastRows(view) {
    var state = view.state, ui = view.ui;
    var rows = [];
    var byId = {};
    (ui.forecast || []).forEach(function (f) {
      var id = f.heroId || f.unitId || f.id;
      if (id) byId[id] = f;
    });
    units(state).filter(function (u) { return sideOf(u) === 'hero'; })
      .forEach(function (u) {
        var f = byId[idOf(u)] || {};
        rows.push({
          unit: u,
          incoming: f.incoming != null ? f.incoming : (f.damage || 0),
          block: f.block != null ? f.block : blockOf(u),
          /* exact net HP damage from logic forecast (hexer strip, burn,
             ember, sequencing included); fall back to gross arithmetic */
          net: f.net != null ? f.net : null,
          healed: f.healed || 0,
          from: f.from || [],
          lethal: !!f.lethal
        });
      });
    return rows;
  }

  function rows0Net(view) {
    return forecastRows(view).map(function (r) {
      return r.net != null ? r.net : Math.max(0, r.incoming - r.block);
    });
  }
  function drawPanel(ctx, view) {
    var state = view.state, ui = view.ui;
    var x = PANEL_X, w = PANEL_W;
    var boss = null;
    units(state).forEach(function (u) {
      if (kindOf(u) === 'bellkeeper' && alive(u)) boss = u;
    });
    var headH = boss ? 108 : 78;
    /* header: round + objective (+ boss HP bar with TOLL ticks) */
    panelBox(ctx, x, BY, w, headH, null);
    var round = state && (state.round != null ? state.round : state.turn);
    text(ctx, 'ROUND ' + (round != null ? round : 1), x + 16, BY + 24,
      '900 26px ' + SANS, C.text, 'left');
    var phase = String((state && state.phase) || 'player').toLowerCase();
    var phaseLabel = phase === 'enemy' ? 'ENEMY PHASE' : 'YOUR MOVE';
    ctx.fillStyle = phase === 'enemy' ? 'rgba(255,59,87,0.2)' : 'rgba(255,176,46,0.18)';
    rr(ctx, x + w - 148, BY + 9, 132, 30, 8); ctx.fill();
    text(ctx, phaseLabel, x + w - 82, BY + 24.6, '900 14px ' + SANS,
      phase === 'enemy' ? '#ff8fa5' : C.amberHot, 'center');
    /* objective: exactly one line, font shrinks to fit */
    var objective = ui.objectiveText || 'Rout the horde.';
    var objSize = 14;
    ctx.font = '700 ' + objSize + 'px ' + SANS;
    while (objSize > 10.5 && ctx.measureText(objective).width > w - 32) {
      objSize -= 0.5;
      ctx.font = '700 ' + objSize + 'px ' + SANS;
    }
    text(ctx, objective, x + 16, BY + 54, '700 ' + objSize + 'px ' + SANS,
      C.dim, 'left');
    if (boss) {
      var bhp = hpOf(boss), bmax = maxHpOf(boss);
      var bbx = x + 16, bbw = w - 32, bby = BY + 74;
      text(ctx, 'THE BELLKEEPER', bbx, BY + 66, '900 12.5px ' + SANS, C.gold, 'left');
      var nextToll = bhp > bmax * 0.66
        ? 'next toll at 66% (' + Math.floor(bmax * 0.66) + ' HP)'
        : (bhp > bmax * 0.33
          ? 'next toll at 33% (' + Math.floor(bmax * 0.33) + ' HP)'
          : 'both tolls rung');
      text(ctx, nextToll, bbx + bbw / 2 + 18, BY + 66,
        '800 11.5px ' + SANS, C.amberHot, 'center');
      text(ctx, bhp + ' / ' + bmax + ' HP', bbx + bbw, BY + 66,
        '900 13px ' + SANS, C.text, 'right');
      ctx.fillStyle = 'rgba(5,7,12,0.88)';
      rr(ctx, bbx - 2, bby - 2, bbw + 4, 20, 5); ctx.fill();
      ctx.strokeStyle = 'rgba(245,196,81,0.8)'; ctx.lineWidth = 1.6;
      rr(ctx, bbx - 2, bby - 2, bbw + 4, 20, 5); ctx.stroke();
      var bfrac = clamp(bhp / bmax, 0, 1);
      if (bfrac > 0) {
        ctx.fillStyle = '#f5c451';
        rr(ctx, bbx, bby, bbw * bfrac, 16, 4); ctx.fill();
      }
      [[0.66, 'TOLL 66%'], [0.33, 'TOLL 33%']].forEach(function (tk) {
        var tx = bbx + bbw * tk[0];
        ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.6;
        ctx.beginPath();
        ctx.moveTo(tx, bby - 5); ctx.lineTo(tx, bby + 21);
        ctx.stroke();
        text(ctx, tk[1], tx, bby + 27, '900 10.5px ' + SANS, C.amberHot, 'center');
      });
    }

    /* forecast */
    var fy = BY + headH + 6;
    var fcH = boss ? 154 : 168;
    panelBox(ctx, x, fy, w, fcH, 'VS \u2014 FORECAST \u00b7 NO DICE');
    /* one-line verdict first: who falls, or what waiting costs */
    var verdict = null;
    if (ui.lethal && /LETHAL/.test(ui.lethal.text || '')) {
      verdict = 'YOUR SHOVE: ' + ui.lethal.text + ' \u00b7 KO';
    } else {
      var waitNet = 0;
      rows0Net(view).forEach(function (n) { if (n > 0) waitNet += n; });
      if (waitNet > 0) verdict = 'WAIT AND TAKE -' + waitNet + ' HP \u00b7 NO DICE';
    }
    if (verdict) {
      ctx.fillStyle = 'rgba(255,59,87,0.20)';
      rr(ctx, x + w - 186, fy + 6, 172, 24, 7); ctx.fill();
      text(ctx, verdict, x + w - 100, fy + 18.6, '900 11.5px ' + SANS,
        '#ffb3c0', 'center');
    }
    var rows = forecastRows(view);
    rows.slice(0, 4).forEach(function (row, i) {
      var u = row.unit;
      var ry = fy + (boss ? 36 : 38) + i * (boss ? 28 : 31);
      var net = row.net != null ? row.net : Math.max(0, row.incoming - row.block);
      /* lethal comes from logic only: net >= hp is wrong when a relic
         (Second Wind) or sequencing saves the hero */
      var lethal = !!row.lethal && hpOf(u) > 0;
      ctx.fillStyle = HERO_COLORS[kindOf(u)] || C.amber;
      ctx.beginPath(); ctx.arc(x + 24, ry, 7, 0, Math.PI * 2); ctx.fill();
      text(ctx, nameOf(u), x + 40, ry, '800 16px ' + SANS,
        alive(u) ? C.text : C.faint, 'left');
      text(ctx, hpOf(u) + '/' + maxHpOf(u) + ' HP', x + 154, ry,
        '700 12.5px ' + SANS, C.dim, 'left');
      text(ctx, 'IN ' + row.incoming + ' \u00b7 BLK ' + row.block, x + 292, ry,
        '800 13px ' + SANS, C.dim, 'right');
      if (lethal) {
        ctx.fillStyle = C.red;
        rr(ctx, x + w - 62, ry - 12, 50, 24, 7); ctx.fill();
        text(ctx, 'DIES', x + w - 37, ry + 0.6, '900 13px ' + SANS, '#fff', 'center');
      } else if (net > 0) {
        text(ctx, '-' + net, x + w - 14, ry, '900 23px ' + SANS, C.red, 'right');
      } else if (net < 0) {
        text(ctx, '+' + (-net) + ' HP', x + w - 14, ry, '900 16px ' + SANS, C.green, 'right');
      } else if (row.incoming > 0) {
        text(ctx, '0', x + w - 14, ry, '900 15px ' + SANS, C.green, 'right');
      } else {
        text(ctx, '\u2014', x + w - 14, ry, '900 16px ' + SANS, C.faint, 'right');
      }
    });

    /* reason rows: who deals it, from the exact simulation */
    var eNumsF = enemyNumbers(state);
    rows.slice(0, 4).forEach(function (row, i) {
      var ry2 = fy + (boss ? 36 : 38) + i * (boss ? 28 : 31) + 13;
      var agg = {}, order2 = [];
      (row.from || []).forEach(function (fr) {
        var key = fr.enemyId != null ? 'E' + (eNumsF[fr.enemyId] || '?') + ' ' +
          (KIND_LABEL[(units(state).filter(function (u) {
            return idOf(u) === fr.enemyId;
          })[0] || {}).kind] || fr.kind || 'hit')
          : (fr.kind === 'burn' ? 'Burn tick' : 'Ember');
        if (agg[key] == null) { agg[key] = 0; order2.push(key); }
        agg[key] += fr.dmg;
      });
      var reason = order2.map(function (k) { return k + ' ' + agg[k]; }).join(' + ');
      if (row.healed > 0) reason += (reason ? '  \u00b7  ' : '') + 'heals +' + row.healed;
      if (!reason) reason = row.incoming > 0 ? 'fully blocked' : '';
      else {
        var hpDmg = (row.from || []).reduce(function (sum, fr) {
          return sum + (fr.net || 0);
        }, 0);
        var absorbed = Math.max(0, row.incoming - hpDmg);
        if (absorbed > 0) reason += '  \u2212 block ' + absorbed;
      }
      text(ctx, reason, x + 40, ry2, '600 11px ' + SANS, '#93a5c4', 'left');
    });
    text(ctx, 'Exact simulation \u00b7 no dice',
      x + w / 2, fy + fcH - 10, '800 11.5px ' + SANS, C.dim, 'center');

    /* selected unit card / roster */
    var sy = fy + fcH + 6;
    var selH = boss ? 252 : 268;
    var sel = null;
    units(state).forEach(function (u) { if (idOf(u) === ui.selectedId) sel = u; });
    panelBox(ctx, x, sy, w, selH, sel ? (ui.selectedIsEnemy ? 'INSPECT — ENEMY' : 'SELECTED') : 'YOUR PARTY');
    if (sel) {
      var kind = kindOf(sel);
      ctx.save();
      ctx.beginPath(); rr(ctx, x + 14, sy + 36, 78, 76, 10); ctx.clip();
      var pg = ctx.createLinearGradient(x, sy + 36, x, sy + 112);
      pg.addColorStop(0, '#33476e'); pg.addColorStop(1, '#1a2745');
      ctx.fillStyle = pg;
      ctx.fillRect(x + 14, sy + 36, 78, 76);
      ctx.translate(x + 53, sy + 110);
      var pScale = figureFit(kind, 72, 0.95);
      ctx.scale(pScale, pScale);
      drawFigure(ctx, kind, view.time, 2.2);
      ctx.restore();
      ctx.strokeStyle = HERO_COLORS[kind] || '#5d739f';
      ctx.lineWidth = 2;
      rr(ctx, x + 14, sy + 36, 78, 76, 10); ctx.stroke();
      text(ctx, nameOf(sel), x + 106, sy + 50, '900 25px ' + SERIF, C.text, 'left');
      var sub = (KIND_LABEL[kind] || kind) +
        (ui.selectedSigil ? '  \u00b7  ' + ui.selectedSigil + ' sigil' : '');
      text(ctx, sub, x + 106, sy + 73, '700 13.5px ' + SANS,
        HERO_COLORS[kind] || C.dim, 'left');
      var stats = ui.selectedStats || '';
      stats.split('\n').slice(0, 2).forEach(function (line, li) {
        text(ctx, line, x + 106, sy + 92 + li * 18,
          '600 13.5px ' + SANS, C.dim, 'left');
      });
      /* passive: up to 2 full lines, never hard-truncated to one */
      var passiveLines = 0;
      if (ui.selectedPassive) {
        /* shrink the font until the whole passive fits in 2 lines */
        var pSize = 12.5, pWords = String(ui.selectedPassive).split(/\s+/);
        function pLineCount(size) {
          ctx.font = 'italic 600 ' + size + 'px ' + SANS;
          var lines = 1, cur = '';
          pWords.forEach(function (word) {
            var trial = cur ? cur + ' ' + word : word;
            if (ctx.measureText(trial).width > w - 32 && cur) {
              lines++; cur = word;
            } else cur = trial;
          });
          return lines;
        }
        while (pSize > 9.5 && pLineCount(pSize) > 2) pSize -= 0.5;
        passiveLines = wrap(ctx, ui.selectedPassive, x + 16, sy + 126,
          w - 32, 15, 'italic 600 ' + pSize + 'px ' + SANS, '#c9d4ea',
          'left', 2);
      }
      /* action buttons: up to 5 (basic + 3 skills + Wait) in 2+2+1;
         the last row is full width so Wait is never squeezed */
      var actions = (ui.actions || []).slice(0, 5);
      var actTop = sy + 126 + Math.max(1, passiveLines) * 15 + 2;
      var bh = boss ? 26 : 32;
      actions.forEach(function (act, i) {
        var lastRow = i >= 4;
        var bw = lastRow ? (w - 28) : (w - 42) / 2;
        var bx = lastRow ? x + 14 : x + 14 + (i % 2) * (bw + 14);
        var by = actTop + Math.floor(i / 2) * (bh + (boss ? 4 : 5));
        var label = act.label + (act.cdLeft > 0 ? '  (' + act.cdLeft + ')' : '');
        button(ctx, ui, 'action:' + act.id, bx, by, bw, bh, label, {
          fontSize: 14, sub: act.sub || null, key: String(i + 1),
          disabled: !!act.disabled, armed: ui.armedAction === act.id, radius: 9
        });
      });
      if (!actions.length) {
        text(ctx, ui.selectedIsEnemy ? 'Click a hero to command.' : 'No actions available.', x + w / 2, sy + 190,
          '700 15px ' + SANS, C.faint, 'center');
      }
    } else {
      var heroes = units(state).filter(function (u) { return sideOf(u) === 'hero'; });
      heroes.forEach(function (u, i) {
        var ry = sy + 54 + i * 42;
        ctx.save();
        ctx.beginPath(); rr(ctx, x + 14, ry - 20, 44, 40, 8); ctx.clip();
        ctx.fillStyle = '#273453';
        ctx.fillRect(x + 14, ry - 20, 44, 40);
        ctx.translate(x + 36, ry + 18);
        var rScale = figureFit(kindOf(u), 38, 0.46);
        ctx.scale(rScale, rScale);
        drawFigure(ctx, kindOf(u), view.time, i);
        ctx.restore();
        text(ctx, nameOf(u), x + 68, ry - 7, '800 16px ' + SANS, C.text, 'left');
        text(ctx, 'HP ' + hpOf(u) + '/' + maxHpOf(u) +
          (blockOf(u) ? '  ·  BLK ' + blockOf(u) : '') +
          (actedOf(u) ? '  ·  DONE' : ''),
          x + 68, ry + 13, '700 12.5px ' + SANS, C.dim, 'left');
      });
      text(ctx, 'Click a hero, or press Tab.', x + 16, sy + 232,
        'italic 600 13.5px ' + SANS, C.faint, 'left');
    }

    /* end turn + menu row. Amber outline while any hero can still act;
       solid + glowing only once the whole party is done. */
    var ey = sy + selH + 6;
    var canAct = units(state).filter(function (u) {
      return sideOf(u) === 'hero' && alive(u) && !actedOf(u);
    }).length;
    button(ctx, ui, 'endturn', x, ey, w, 52, 'END TURN', {
      primary: canAct === 0, outline: canAct > 0, fontSize: 27, key: 'E',
      sub: ui.endTurnSub || (canAct > 0
        ? canAct + (canAct === 1 ? ' hero' : ' heroes') + ' can still act'
        : 'Enemies then act on their intents'),
      disabled: !!ui.inputLocked
    });
    button(ctx, ui, 'menu', x, ey + 58, 128, 32, 'MENU', { fontSize: 14 });
    button(ctx, ui, 'mapview', x + 140, ey + 58, 128, 32, 'MAP', { fontSize: 14 });
    button(ctx, ui, 'waitall', x + 280, ey + 58, 128, 32, 'WAIT ALL', { fontSize: 14 });
  }

  function drawCoach(ctx, view) {
    var ui = view.ui;
    var barY = H - 30;
    ctx.fillStyle = 'rgba(16,24,44,0.97)';
    ctx.fillRect(0, barY, W, 30);
    /* scale strip: six real counts, cream on orange, poster-style */
    var scaleX = view.screen === 'battle' ? 862 : 688;
    var sg = ctx.createLinearGradient(scaleX, barY, W, barY);
    sg.addColorStop(0, '#ff7a1e');
    sg.addColorStop(1, '#ffb02e');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.moveTo(scaleX + 18, barY);
    ctx.lineTo(W, barY);
    ctx.lineTo(W, H);
    ctx.lineTo(scaleX, H);
    ctx.closePath(); ctx.fill();
    text(ctx, view.screen === 'battle'
      ? '4 HEROES \u00b7 12 SKILLS \u00b7 12 MAPS \u00b7 24 RELICS \u00b7 3 ACTS'
      : '4 HEROES \u00b7 12 SKILLS \u00b7 12 MAPS \u00b7 12 ENEMY KINDS \u00b7 24 RELICS \u00b7 3 ACTS',
      (scaleX + W) / 2 + 8, barY + 15.6,
      '900 ' + (view.screen === 'battle' ? 12.5 : 15.5) + 'px ' + SANS,
      '#2a1402', 'center');
    ctx.fillStyle = 'rgba(255,176,46,0.65)';
    ctx.fillRect(0, barY, W, 2);
    drawBell(ctx, 26, barY + 15, 0.24, view.time);
    var plan = ui.coach || '';
    if (view.screen !== 'battle' && ui.coachRight) {
      plan += '   (' + ui.coachRight + ')';
    }
    var planMax = view.screen === 'battle' ? 408 : scaleX - 64;
    var planSize = 14;
    ctx.font = '700 ' + planSize + 'px ' + SANS;
    while (planSize > 10 && ctx.measureText(plan).width > planMax) {
      planSize -= 0.5;
      ctx.font = '700 ' + planSize + 'px ' + SANS;
    }
    text(ctx, plan, 46, barY + 15.6, '700 ' + planSize + 'px ' + SANS,
      '#f7ead0', 'left');
    /* bottom live info: hero HP cards, not only scale numbers */
    if (view.screen === 'battle' && view.state) {
      var heroesB = units(view.state).filter(function (u) {
        return sideOf(u) === 'hero';
      }).slice(0, 4);
      heroesB.forEach(function (u, hi) {
        var hx = 466 + hi * 99;
        ctx.fillStyle = 'rgba(38,54,90,0.95)';
        rr(ctx, hx, barY + 3, 94, 24, 6); ctx.fill();
        ctx.strokeStyle = HERO_COLORS[kindOf(u)] || C.amber;
        ctx.lineWidth = 1.6;
        rr(ctx, hx, barY + 3, 94, 24, 6); ctx.stroke();
        ctx.fillStyle = HERO_COLORS[kindOf(u)] || C.amber;
        ctx.beginPath(); ctx.arc(hx + 11, barY + 15, 5, 0, Math.PI * 2); ctx.fill();
        text(ctx, nameOf(u).slice(0, 4).toUpperCase() + ' ' + hpOf(u) + '/' + maxHpOf(u),
          hx + 21, barY + 15.6, '800 11px ' + SANS, C.text, 'left');
      });
    }
  }

  function drawLethal(ctx, view) {
    var ui = view.ui;
    if (!ui.lethal) return;
    /* full board-width orange headline band (poster formula): the
       winning number left, the verifiable equation and the cost of
       waiting right, so the thumbnail reads in one glance */
    var bx = BX - 8, bw = COLS * TILE + 16, by = BY + 2, bh = 80;
    var pulse = reducedMotion ? 1 : 1 + Math.sin(view.time * 6) * 0.006;
    ctx.save();
    ctx.translate(bx + bw / 2, by + bh / 2);
    ctx.scale(pulse, pulse);
    ctx.translate(-(bx + bw / 2), -(by + bh / 2));
    var g = ctx.createLinearGradient(bx, by, bx + bw, by);
    g.addColorStop(0, '#ff5a1e');
    g.addColorStop(0.55, '#ff7a1e');
    g.addColorStop(1, '#ffb02e');
    ctx.shadowColor = 'rgba(255,106,42,0.55)';
    ctx.shadowBlur = 18;
    ctx.fillStyle = g;
    rr(ctx, bx, by, bw, bh, 10); ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = '#ffe1a1';
    ctx.lineWidth = 2.6;
    rr(ctx, bx, by, bw, bh, 10); ctx.stroke();
    var headSize = 56;
    ctx.font = '900 ' + headSize + 'px ' + SANS;
    while (headSize > 30 && ctx.measureText(ui.lethal.text).width > 430) {
      headSize -= 2;
      ctx.font = '900 ' + headSize + 'px ' + SANS;
    }
    text(ctx, ui.lethal.text, bx + 24, by + bh / 2 + 1,
      '900 ' + headSize + 'px ' + SANS, '#2a0e02', 'left');
    var round = view.state && (view.state.round != null
      ? view.state.round : view.state.turn);
    var waitCost = 0;
    forecastRows(view).forEach(function (r) {
      var net = r.net != null ? r.net : Math.max(0, r.incoming - r.block);
      if (net > 0) waitCost += net;
    });
    var pressure = 'ROUND ' + (round != null ? round : 1) +
      (waitCost > 0 ? ' \u00b7 WAIT AND TAKE -' + waitCost + ' HP \u00b7 NO DICE'
        : ' \u00b7 SPOIL THE INTENT');
    text(ctx, pressure, bx + bw - 22, by + 17,
      '900 16px ' + SANS, '#571c02', 'right');
    if (ui.objectiveText) {
      var objT = String(ui.objectiveText);
      var objS = 13.5;
      ctx.font = '800 ' + objS + 'px ' + SANS;
      while (objS > 10 && ctx.measureText(objT).width > 380) {
        objS -= 0.5; ctx.font = '800 ' + objS + 'px ' + SANS;
      }
      text(ctx, objT, bx + bw - 22, by + 37,
        '800 ' + objS + 'px ' + SANS, '#6b2c04', 'right');
    }
    if (ui.lethal.sub) {
      var subSize = 21;
      ctx.font = '900 ' + subSize + 'px ' + SANS;
      while (subSize > 13 && ctx.measureText(ui.lethal.sub).width > 360) {
        subSize -= 1;
        ctx.font = '900 ' + subSize + 'px ' + SANS;
      }
      text(ctx, ui.lethal.sub, bx + bw - 22, by + 62,
        '900 ' + subSize + 'px ' + SANS, '#2a0e02', 'right');
    }
    ctx.restore();
  }

  /* numbered equation chips + push trajectory for the staged lethal.
     chips: [{x,y,dx,dy,n,label,value,color}] in tile coords + px offset;
     path: [{x,y}] tiles the victim travels / chains through. */
  function drawLethalChips(ctx, view) {
    var ui = view.ui;
    if (!ui.lethal || !ui.lethal.chips) return;
    var path = ui.lethal.path || [];
    if (path.length > 1) {
      ctx.save();
      ctx.strokeStyle = 'rgba(255,210,62,0.95)';
      ctx.lineWidth = 8;
      ctx.setLineDash([16, 7]);
      ctx.lineDashOffset = reducedMotion ? 0 : -view.time * 52;
      ctx.shadowColor = 'rgba(255,176,46,0.8)';
      ctx.shadowBlur = 9;
      ctx.beginPath();
      path.forEach(function (p, i) {
        var c = tileCenter(p.x, p.y);
        if (i === 0) ctx.moveTo(c.x, c.y + 32);
        else ctx.lineTo(c.x, c.y + 32);
      });
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.shadowBlur = 0;
      /* arrowhead at each step of the push */
      for (var i = 1; i < path.length; i++) {
        var a = tileCenter(path[i - 1].x, path[i - 1].y);
        var b = tileCenter(path[i].x, path[i].y);
        var ang = Math.atan2(b.y - a.y, b.x - a.x);
        var hx = b.x - Math.cos(ang) * 8, hy = b.y + 32 - Math.sin(ang) * 8;
        ctx.fillStyle = '#ffd23e';
        ctx.strokeStyle = 'rgba(60,32,2,0.9)';
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.moveTo(hx + Math.cos(ang) * 13, hy + Math.sin(ang) * 13);
        ctx.lineTo(hx + Math.cos(ang + 2.65) * 15, hy + Math.sin(ang + 2.65) * 15);
        ctx.lineTo(hx + Math.cos(ang - 2.65) * 15, hy + Math.sin(ang - 2.65) * 15);
        ctx.closePath(); ctx.fill(); ctx.stroke();
      }
      ctx.restore();
    }
    if (path.length > 1) {
      /* the winning moment, drawn: impact starburst on the victim,
         chain lightning arcing tile to tile, ghost rings where the
         shoved body lands — LETHAL as a visible action, not a claim */
      var c0 = tileCenter(path[0].x, path[0].y);
      ctx.save();
      ctx.translate(c0.x - 46, c0.y - 30);
      ctx.fillStyle = 'rgba(255,210,62,0.95)';
      ctx.strokeStyle = 'rgba(120,52,2,0.9)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      for (var si = 0; si < 12; si++) {
        var sa = si * Math.PI / 6, sr = si % 2 ? 16 : 38;
        var sxp = Math.cos(sa) * sr, syp = Math.sin(sa) * sr * 0.82;
        if (si === 0) ctx.moveTo(sxp, syp); else ctx.lineTo(sxp, syp);
      }
      ctx.closePath(); ctx.fill(); ctx.stroke();
      ctx.restore();
      path.forEach(function (p2, pi2) {
        if (!pi2) return;
        var cc = tileCenter(p2.x, p2.y);
        ctx.strokeStyle = 'rgba(255,255,255,0.55)';
        ctx.lineWidth = 2.4;
        ctx.setLineDash([5, 5]);
        ctx.beginPath();
        ctx.ellipse(cc.x, cc.y + 30, 30, 10, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.setLineDash([]);
      });
      ctx.save();
      ctx.strokeStyle = '#ffe14d';
      ctx.lineWidth = 5;
      ctx.lineCap = 'round';
      ctx.shadowColor = 'rgba(255,225,77,0.9)';
      ctx.shadowBlur = 10;
      for (var li2 = 1; li2 < path.length; li2++) {
        var la = tileCenter(path[li2 - 1].x, path[li2 - 1].y);
        var lb = tileCenter(path[li2].x, path[li2].y);
        ctx.beginPath();
        ctx.moveTo(la.x + 18, la.y - 34);
        for (var seg = 1; seg < 5; seg++) {
          var f2 = seg / 5;
          ctx.lineTo(la.x + 18 + (lb.x - la.x - 24) * f2,
            la.y - 34 + (lb.y - la.y) * f2 +
              (seg % 2 ? -13 : 11) * (1 - Math.abs(f2 - 0.5)));
        }
        ctx.lineTo(lb.x - 6, lb.y - 34);
        ctx.stroke();
      }
      ctx.restore();
    }
    if (path.length > 1 && /LETHAL/.test(ui.lethal.text || '')) {
      var kc = tileCenter(path[path.length - 1].x, path[path.length - 1].y);
      ctx.fillStyle = C.red;
      rr(ctx, kc.x + 16, kc.y - 62, 74, 30, 8); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 2.2;
      rr(ctx, kc.x + 16, kc.y - 62, 74, 30, 8); ctx.stroke();
      text(ctx, 'KO ' + (ui.lethal.text.match(/-\d+/) || [''])[0],
        kc.x + 53, kc.y - 46.4, '900 17px ' + SANS, '#ffffff', 'center');
    }
    ui.lethal.chips.forEach(function (chip) {
      var c = tileCenter(chip.x, chip.y);
      var cxp = c.x + (chip.dx || 0), cyp = c.y + (chip.dy || 0);
      var label = chip.n + '  ' + chip.label + ' ' + chip.value;
      ctx.font = '900 17px ' + SANS;
      var tw = ctx.measureText(label).width + 30;
      ctx.save();
      ctx.shadowColor = 'rgba(0,0,0,0.65)';
      ctx.shadowBlur = 8;
      ctx.fillStyle = 'rgba(12,9,6,0.92)';
      rr(ctx, cxp - tw / 2, cyp - 16, tw, 32, 16); ctx.fill();
      ctx.restore();
      ctx.strokeStyle = chip.color || C.amber;
      ctx.lineWidth = 2.6;
      rr(ctx, cxp - tw / 2, cyp - 16, tw, 32, 16); ctx.stroke();
      ctx.fillStyle = chip.color || C.amber;
      ctx.beginPath();
      ctx.arc(cxp - tw / 2 + 17, cyp, 11, 0, Math.PI * 2);
      ctx.fill();
      text(ctx, String(chip.n), cxp - tw / 2 + 17, cyp + 0.6,
        '900 14px ' + SANS, '#14100c', 'center');
      text(ctx, chip.label + ' ' + chip.value, cxp + 13, cyp + 0.6,
        '900 17px ' + SANS, '#ffffff', 'center');
    });
  }

  function drawLedgerMini(ctx, view) {
    var ui = view.ui;
    if (!ui.ledgerMini) return;
    var rows = ui.ledgerMini;
    /* compact, bottom-right over empty tiles: hides no unit or intent */
    var w = 188, h = 30 + rows.length * 21;
    var x = BX + COLS * TILE - w - 10, y = BY + ROWS * TILE - h - 10;
    ctx.fillStyle = 'rgba(9,12,20,0.9)';
    rr(ctx, x, y, w, h, 10); ctx.fill();
    ctx.strokeStyle = 'rgba(245,196,81,0.65)';
    ctx.lineWidth = 1.8;
    rr(ctx, x, y, w, h, 10); ctx.stroke();
    text(ctx, 'RUN LEDGER', x + 12, y + 16, '900 12px ' + SANS, C.gold, 'left');
    rows.forEach(function (r, i) {
      var ry = y + 38 + i * 21;
      text(ctx, r[0], x + 12, ry, '700 12.5px ' + SANS, C.dim, 'left');
      text(ctx, String(r[1]), x + w - 12, ry, '900 14px ' + SANS, C.text, 'right');
    });
  }

  /* ---------- battle screen ---------- */
  function drawBattle(ctx, view) {
    var state = view.state, ui = view.ui, time = view.time;
    /* board frame */
    ctx.fillStyle = 'rgba(18,28,52,0.94)';
    rr(ctx, BX - 8, BY - 8, COLS * TILE + 16, ROWS * TILE + 16, 14); ctx.fill();
    ctx.strokeStyle = '#54688f';
    ctx.lineWidth = 2.4;
    rr(ctx, BX - 8, BY - 8, COLS * TILE + 16, ROWS * TILE + 16, 14); ctx.stroke();
    ctx.strokeStyle = 'rgba(255,176,46,0.35)';
    ctx.lineWidth = 1.4;
    rr(ctx, BX - 3, BY - 3, COLS * TILE + 6, ROWS * TILE + 6, 10); ctx.stroke();
    var x, y;
    for (y = 0; y < ROWS; y++) {
      for (x = 0; x < COLS; x++) drawTile(ctx, state, x, y, time);
    }
    sigilsOf(state).forEach(function (s) {
      drawSigil(ctx, s, time, ui, state && state.round);
    });
    ((state && state.pendingSpawns) || []).forEach(function (p) {
      var c = tileCenter(p.x, p.y);
      var sp = reducedMotion ? 0.85 : 0.6 + 0.4 * Math.sin(time * 5 + p.x);
      ctx.strokeStyle = 'rgba(255,46,136,' + sp + ')';
      ctx.lineWidth = 3;
      ctx.setLineDash([7, 6]);
      ctx.beginPath(); ctx.arc(c.x, c.y - 8, 27, 0, Math.PI * 2); ctx.stroke();
      ctx.setLineDash([]);
      text(ctx, '!', c.x, c.y - 7, '900 34px ' + SANS, C.magenta, 'center');
      var spawnLabel = 'SPAWN ' + String(p.kind || '').toUpperCase();
      ctx.font = '900 11px ' + SANS;
      var slw = ctx.measureText(spawnLabel).width + 16;
      ctx.fillStyle = 'rgba(80,6,38,0.88)';
      rr(ctx, c.x - slw / 2, c.y + 22, slw, 17, 5); ctx.fill();
      text(ctx, spawnLabel, c.x, c.y + 30.8, '900 11px ' + SANS, '#ffb3d1', 'center');
    });
    drawHighlights(ctx, ui, time, state);
    drawIntents(ctx, state, time, ui, 'arrows');
    /* incoming totals per hero for badges */
    var incoming = {};
    forecastRows(view).forEach(function (r) {
      incoming[idOf(r.unit)] = r.incoming;
    });
    var sorted = units(state).filter(function (u) {
      return alive(u) && !(ui.hidden && ui.hidden[idOf(u)]);
    }).slice().sort(function (a, b) {
      return posOf(a).y - posOf(b).y;
    });
    sorted.forEach(function (u) {
      var p = posOf(u);
      var c = tileCenter(p.x, p.y);
      if (ui.overrides && ui.overrides[idOf(u)]) c = ui.overrides[idOf(u)];
      drawUnit(ctx, u, c.x, c.y, time, ui, incoming[idOf(u)] || 0);
    });
    /* bell label redrawn over units so it is never clipped or hidden */
    for (y = 0; y < ROWS; y++) {
      for (x = 0; x < COLS; x++) {
        if (terrainAt(state, x, y) !== 'B') continue;
        var bcx = BX + x * TILE + TILE / 2, bpy = BY + y * TILE;
        var bh = state && state.bellHp;
        var bdef = state && state.objective && state.objective.type === 'defend';
        ctx.fillStyle = 'rgba(9,12,20,0.78)';
        rr(ctx, bcx - 34, bpy + TILE - 24, 68, 17, 5); ctx.fill();
        text(ctx, bdef && typeof bh === 'number' && bh < 900
          ? 'BELL ' + bh : 'BELL', bcx, bpy + TILE - 15.5,
          '900 12.5px ' + SANS, C.amberHot, 'center');
      }
    }
    sigilsOf(state).forEach(function (sg) {
      if (sigilLabelVisible(sg, ui)) drawSigilLabel(ctx, sg);
    });
    drawIntents(ctx, state, time, ui, 'badges');
    drawLethalChips(ctx, view);
    drawLedgerMini(ctx, view);
    drawLethal(ctx, view);
    drawPanel(ctx, view);
  }

  /* ---------- title ---------- */
  function drawTitle(ctx, view) {
    var ui = view.ui, time = view.time;
    drawBell(ctx, 640, 168, 1.7, time);
    ctx.save();
    ctx.font = '900 118px ' + SERIF;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.shadowColor = 'rgba(255,150,40,0.55)';
    ctx.shadowBlur = 34;
    ctx.lineWidth = 10;
    ctx.strokeStyle = 'rgba(8,6,3,0.9)';
    ctx.strokeText('SIGILFALL', 640, 292);
    var g = ctx.createLinearGradient(0, 240, 0, 350);
    g.addColorStop(0, '#fff6dd');
    g.addColorStop(0.5, '#ffd98a');
    g.addColorStop(1, '#e08a1e');
    ctx.fillStyle = g;
    ctx.fillText('SIGILFALL', 640, 292);
    ctx.restore();
    text(ctx, 'Paint sigils.  Bait the horde.  Ring them dead.',
      640, 366, 'italic 700 24px ' + SERIF, '#d8e2f2', 'center');
    text(ctx, 'A turn-based tactics run in twelve battles — every enemy shows its intent. ' +
      'Push them through your sigils and chain the blast.',
      640, 402, '600 15.5px ' + SANS, C.dim, 'center');
    var by = 438;
    if (ui.hasSave) {
      button(ctx, ui, 'continue', 490, by, 300, 62, 'CONTINUE RUN',
        { primary: true, fontSize: 24, sub: ui.saveSummary || 'Resume where you left off' });
      by += 76;
    }
    button(ctx, ui, 'newrun', 490, by, 300, 62, ui.hasSave ? 'NEW RUN' : 'BEGIN THE RUN',
      { primary: !ui.hasSave, fontSize: 24, sub: 'Four heroes · twelve battles · one bell' });
    by += 76;
    button(ctx, ui, 'howto', 490, by, 300, 52, 'HOW TO PLAY', { fontSize: 19 });
    /* hero lineup */
    var kinds = ['warden', 'pyre', 'mender', 'skirmisher'];
    kinds.forEach(function (k, i) {
      var cx = 640 + (i - 1.5) * 150;
      ctx.fillStyle = 'rgba(0,0,0,0.5)';
      ctx.beginPath(); ctx.ellipse(cx, 692, 42, 11, 0, 0, Math.PI * 2); ctx.fill();
      ctx.save();
      ctx.translate(cx, 690);
      ctx.scale(1.12, 1.12);
      drawFigure(ctx, k, time, i * 1.7);
      ctx.restore();
      text(ctx, KIND_LABEL[k].toUpperCase(), cx, 706, '900 12.5px ' + SANS,
        HERO_COLORS[k], 'center');
    });
    button(ctx, ui, 'mute', 1136, 18, 56, 34, ui.muted ? 'MUTED' : 'SOUND',
      { fontSize: 11.5, radius: 8 });
  }

  /* ---------- campaign map ---------- */
  var MAP_NODES = [
    { x: 128, y: 432 }, { x: 218, y: 288 }, { x: 308, y: 432 },
    { x: 392, y: 288 },
    { x: 512, y: 432 }, { x: 602, y: 288 }, { x: 692, y: 432 },
    { x: 776, y: 288 },
    { x: 896, y: 432 }, { x: 986, y: 288 }, { x: 1076, y: 432 },
    { x: 1158, y: 292 }
  ];
  /* Fallbacks mirror logic.js MAPS exactly (name + objective per
     battle); ui.mapNames/mapObjectives normally override them. */
  var MAP_NAMES = [
    'Ember Yard', 'Chapel Bell', 'The Gate Run', 'The Hookyard',
    'Spitter Roost', 'Ember Surge', 'Twin Bells', 'Unchained Hollow',
    'Lancer Causeway', 'The Bulwark Line', 'The Grave Choir',
    'The Bellkeeper'
  ];
  var MAP_OBJECTIVES = [
    'Rout', 'Defend the bell', 'Reach the gate', 'Rout',
    'Rout', 'Survive', 'Defend the bell', 'Survive',
    'Reach the gate', 'Rout', 'Defend the bell', 'Slay the Bellkeeper'
  ];
  function drawMap(ctx, view) {
    var ui = view.ui, time = view.time;
    text(ctx, 'THE TOLLING ROAD', 640, 66, '900 46px ' + SERIF, C.text, 'center');
    text(ctx, 'Twelve battles. The road only tolls forward.',
      640, 104, 'italic 700 18px ' + SERIF, C.dim, 'center');
    /* act bands */
    var acts = [
      { label: 'ACT I — THE ASHES', x0: 60, x1: 432, foot: 'BATTLES 1-4',
        flavor: 'Ash on the steps. Learn the sigils.' },
      { label: 'ACT II — THE HOLLOW', x0: 444, x1: 816, foot: 'BATTLES 5-8',
        flavor: 'The hollow rings back. Hold your ground.' },
      { label: 'ACT III — THE TOLL', x0: 828, x1: 1220, foot: 'BATTLES 9-12',
        flavor: 'Every bell you saved now tolls for you.' }
    ];
    acts.forEach(function (a, ai) {
      var tint = ['rgba(96,58,38,0.66)', 'rgba(44,64,104,0.66)',
        'rgba(96,72,28,0.66)'][ai];
      ctx.fillStyle = tint;
      rr(ctx, a.x0, 138, a.x1 - a.x0, 452, 16); ctx.fill();
      /* per-act backdrop art, clipped to the band, behind the path */
      ctx.save();
      ctx.beginPath(); rr(ctx, a.x0, 138, a.x1 - a.x0, 452, 16); ctx.clip();
      if (ai === 0) { /* ashes: ember drifts + broken pillars */
        var eg2 = ctx.createRadialGradient((a.x0 + a.x1) / 2, 600, 30,
          (a.x0 + a.x1) / 2, 600, 360);
        eg2.addColorStop(0, 'rgba(255,106,42,0.20)');
        eg2.addColorStop(1, 'rgba(255,106,42,0)');
        ctx.fillStyle = eg2; ctx.fillRect(a.x0, 138, a.x1 - a.x0, 452);
        ctx.fillStyle = 'rgba(90,70,60,0.35)';
        [0.08, 0.3, 0.72, 0.92].forEach(function (f, pi) {
          var pxp = a.x0 + (a.x1 - a.x0) * f, ph = 90 + hash(pi, ai) * 130;
          ctx.fillRect(pxp, 590 - ph, 16, ph);
          ctx.fillRect(pxp - 3, 590 - ph, 22, 9);
        });
        ctx.fillStyle = 'rgba(255,150,60,0.55)';
        for (var ei = 0; ei < 26; ei++) {
          ctx.beginPath();
          ctx.arc(a.x0 + hash(ei, 3) * (a.x1 - a.x0),
            220 + hash(ei, 8) * 350, 1.6, 0, Math.PI * 2);
          ctx.fill();
        }
      } else if (ai === 1) { /* hollow: pale moon + arches */
        var mg2 = ctx.createRadialGradient(a.x1 - 42, 178, 6, a.x1 - 42, 178, 84);
        mg2.addColorStop(0, 'rgba(190,220,255,0.34)');
        mg2.addColorStop(1, 'rgba(190,220,255,0)');
        ctx.fillStyle = mg2; ctx.fillRect(a.x0, 138, a.x1 - a.x0, 452);
        ctx.fillStyle = 'rgba(220,235,255,0.8)';
        ctx.beginPath(); ctx.arc(a.x1 - 42, 178, 19, 0, Math.PI * 2); ctx.fill();
        ctx.fillStyle = 'rgba(24,34,54,0.9)';
        ctx.beginPath(); ctx.arc(a.x1 - 32, 171, 16, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = 'rgba(120,150,200,0.30)';
        ctx.lineWidth = 9;
        [0.18, 0.52, 0.86].forEach(function (f) {
          var axp = a.x0 + (a.x1 - a.x0) * f;
          ctx.beginPath();
          ctx.moveTo(axp - 34, 590); ctx.lineTo(axp - 34, 470);
          ctx.quadraticCurveTo(axp, 424, axp + 34, 470);
          ctx.lineTo(axp + 34, 590);
          ctx.stroke();
        });
      } else { /* toll: gold rays + bell silhouettes */
        ctx.strokeStyle = 'rgba(245,196,81,0.14)';
        ctx.lineWidth = 13;
        for (var ri = 0; ri < 5; ri++) {
          ctx.beginPath();
          ctx.moveTo(a.x0 + 30 + ri * 62, 138);
          ctx.lineTo(a.x0 - 30 + ri * 78, 590);
          ctx.stroke();
        }
        ctx.globalAlpha = 0.5;
        drawBell(ctx, a.x0 + 52, 300, 0.85, time);
        drawBell(ctx, a.x1 - 46, 392, 0.62, time + 1);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(70,88,124,0.5)';
      ctx.lineWidth = 1.4;
      rr(ctx, a.x0, 138, a.x1 - a.x0, 452, 16); ctx.stroke();
      text(ctx, a.label, (a.x0 + a.x1) / 2, 162, '900 15px ' + SANS, C.amber, 'center');
      text(ctx, a.flavor, (a.x0 + a.x1) / 2, 184,
        'italic 600 13px ' + SERIF, C.dim, 'center');
      text(ctx, a.foot, (a.x0 + a.x1) / 2, 203, '700 10.5px ' + SANS, C.faint, 'center');
      /* act footer: the real objective mix waiting in this act, so
         the panel foot carries information instead of empty tint */
      var objs = (ui.mapObjectives || MAP_OBJECTIVES)
        .slice(ai * 4, ai * 4 + 4);
      var mix = {};
      objs.forEach(function (o) {
        var k = /Rout/.test(o) ? 'Rout' : /Defend/.test(o) ? 'Defend'
          : /gate/i.test(o) ? 'Gate' : /Survive/.test(o) ? 'Survive'
          : 'Boss';
        mix[k] = (mix[k] || 0) + 1;
      });
      var mixLine = Object.keys(mix).map(function (k) {
        return k + (mix[k] > 1 ? ' \u00d7' + mix[k] : '');
      }).join('  \u00b7  ');
      ctx.strokeStyle = 'rgba(90,110,150,0.35)';
      ctx.lineWidth = 1.2;
      text(ctx, mixLine.toUpperCase(), (a.x0 + a.x1) / 2, 228,
        '800 12px ' + SANS, 'rgba(216,226,242,0.75)', 'center');
      ctx.strokeStyle = 'rgba(90,110,150,0.35)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo((a.x0 + a.x1) / 2 - 52, 242);
      ctx.lineTo((a.x0 + a.x1) / 2 + 52, 242);
      ctx.stroke();
    });
    /* path */
    ctx.strokeStyle = 'rgba(255,210,62,0.85)';
    ctx.lineWidth = 6;
    ctx.setLineDash([14, 9]);
    ctx.lineCap = 'round';
    ctx.beginPath();
    MAP_NODES.forEach(function (n, i) {
      if (i === 0) ctx.moveTo(n.x, n.y); else ctx.lineTo(n.x, n.y);
    });
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.lineCap = 'butt';
    var cleared = ui.cleared || [];
    var current = ui.mapIdx != null ? ui.mapIdx : cleared.length;
    MAP_NODES.forEach(function (n, i) {
      var isCleared = cleared.indexOf(i) >= 0 || i < current;
      var isCurrent = i === current;
      var locked = i > current;
      var r = i === 11 ? 36 : 30;
      if (isCurrent) {
        var pulse = reducedMotion ? 0.8 : 0.55 + 0.45 * Math.sin(time * 4.4);
        ctx.strokeStyle = 'rgba(255,210,62,' + pulse + ')';
        ctx.lineWidth = 4;
        ctx.beginPath(); ctx.arc(n.x, n.y, r + 12, 0, Math.PI * 2); ctx.stroke();
      }
      var g = ctx.createRadialGradient(n.x - 10, n.y - 12, 4, n.x, n.y, r + 6);
      if (isCurrent) { g.addColorStop(0, '#ffd23e'); g.addColorStop(1, '#c46a10'); }
      else if (isCleared) { g.addColorStop(0, '#2c6e4a'); g.addColorStop(1, '#173d29'); }
      else { g.addColorStop(0, '#46587c'); g.addColorStop(1, '#2a3a5c'); }
      ctx.fillStyle = g;
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = isCurrent ? '#fff3c4' : (isCleared ? '#4ade80' : '#5d739f');
      ctx.lineWidth = 3;
      ctx.beginPath(); ctx.arc(n.x, n.y, r, 0, Math.PI * 2); ctx.stroke();
      if (i === 11) {
        drawBell(ctx, n.x, n.y + 5, 0.52, time);
      } else if (isCleared) {
        ctx.strokeStyle = '#d9ffe2';
        ctx.lineWidth = 6;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(n.x - 13, n.y + 1);
        ctx.lineTo(n.x - 4, n.y + 11);
        ctx.lineTo(n.x + 14, n.y - 12);
        ctx.stroke();
        ctx.lineCap = 'butt';
      } else {
        text(ctx, String(i + 1), n.x, n.y + 2, '900 24px ' + SANS,
          isCurrent ? '#2a1a04' : C.faint, 'center');
      }
      ctx.fillStyle = 'rgba(9,12,20,0.92)';
      ctx.beginPath(); ctx.arc(n.x - r + 2, n.y - r + 2, 12, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = isCurrent ? C.amberHot : '#8fa5c8'; ctx.lineWidth = 1.8;
      ctx.beginPath(); ctx.arc(n.x - r + 2, n.y - r + 2, 12, 0, Math.PI * 2); ctx.stroke();
      text(ctx, String(i + 1), n.x - r + 2, n.y - r + 2.6, '900 12px ' + SANS, '#ffffff', 'center');
      var name = (ui.mapNames && ui.mapNames[i]) || MAP_NAMES[i];
      var obj = (ui.mapObjectives && ui.mapObjectives[i]) || MAP_OBJECTIVES[i];
      /* every label sits on an opaque pill so the dotted path and the
         enemy icons never strike through the text */
      function labelPill(str, cxp, cyp, font, color, maxW) {
        var size = parseFloat(font.match(/([0-9.]+)px/)[1]);
        ctx.font = font;
        while (size > 9 && ctx.measureText(str).width > maxW) {
          size -= 0.5;
          font = font.replace(/[0-9.]+px/, size + 'px');
          ctx.font = font;
        }
        var tw = ctx.measureText(str).width + 18;
        var lx = clamp(cxp, 86 + tw / 2, 1194 - tw / 2);
        ctx.fillStyle = 'rgba(9,12,20,0.88)';
        rr(ctx, lx - tw / 2, cyp - 10, tw, 20, 10); ctx.fill();
        ctx.strokeStyle = 'rgba(90,110,150,0.45)';
        ctx.lineWidth = 1.2;
        rr(ctx, lx - tw / 2, cyp - 10, tw, 20, 10); ctx.stroke();
        text(ctx, str, lx, cyp + 0.6, font, color, 'center');
      }
      var preview = (ui.mapPreviews && ui.mapPreviews[i]) || null;
      var objLabel = i === 11 ? 'Slay him \u00b7 Tolls 66/33%'
        : (preview && preview.detail
          ? obj + ' \u00b7 ' + preview.detail : obj);
      labelPill(name, n.x, n.y + r + 16, '800 13.5px ' + SANS,
        locked ? C.faint : C.text, 128);
      labelPill(objLabel, n.x, n.y + r + 37, '700 11px ' + SANS,
        isCurrent ? C.amberHot : C.dim, 128);
      /* enemy-kind preview icons on every uncleared node: the
         12-kind roster is shown on the road, not just claimed */
      if (!isCleared && preview && preview.kinds && preview.kinds.length &&
          !isCurrent) {
        preview.kinds.slice(0, 3).forEach(function (kind2, ki2) {
          var ix2 = n.x + (ki2 - (Math.min(3, preview.kinds.length) - 1) / 2) * 27;
          var iy2 = n.y + r + 58;
          ctx.fillStyle = 'rgba(74,16,34,0.92)';
          ctx.beginPath(); ctx.arc(ix2, iy2, 11.5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = 'rgba(255,90,110,0.85)';
          ctx.lineWidth = 1.5;
          ctx.beginPath(); ctx.arc(ix2, iy2, 11.5, 0, Math.PI * 2); ctx.stroke();
          ctx.save();
          ctx.beginPath(); ctx.arc(ix2, iy2, 11.5, 0, Math.PI * 2); ctx.clip();
          ctx.translate(ix2, iy2 + 11);
          var iScale2 = figureFit(kind2, 22, 0.26);
          ctx.scale(iScale2, iScale2);
          drawFigure(ctx, kind2, time, ki2 * 1.9 + i);
          ctx.restore();
        });
      }
      /* node preview: who waits there (named) + what winning pays */
      if (isCurrent && preview && preview.kinds && preview.kinds.length) {
        var kinds = preview.kinds.slice(0, 4);
        var iconY = n.y + r + 62;
        var SHORT = {
          bellkeeper: 'Boss', skirmisher: 'Skirm.', chainhook: 'Hook',
          unchained: 'Unch.', gravekeeper: 'Grave', bulwark: 'Bulw.',
          spitter: 'Spit.', skitter: 'Skit.', mortar: 'Mort.',
          hexer: 'Hexer', lancer: 'Lancer', brute: 'Brute', husk: 'Husk'
        };
        kinds.forEach(function (kind, ki) {
          var ix = n.x + (ki - (kinds.length - 1) / 2) * 37;
          ctx.fillStyle = isCleared ? 'rgba(23,61,41,0.95)' : 'rgba(74,16,34,0.95)';
          ctx.beginPath(); ctx.arc(ix, iconY, 13.5, 0, Math.PI * 2); ctx.fill();
          ctx.strokeStyle = isCleared ? '#4ade80' : C.red;
          ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(ix, iconY, 13.5, 0, Math.PI * 2); ctx.stroke();
          ctx.save();
          ctx.beginPath(); ctx.arc(ix, iconY, 13.5, 0, Math.PI * 2); ctx.clip();
          ctx.translate(ix, iconY + 13);
          var iScale = figureFit(kind, 26, 0.3);
          ctx.scale(iScale, iScale);
          drawFigure(ctx, kind, time, ki * 1.7 + i);
          ctx.restore();
          var klabel = SHORT[kind] || KIND_LABEL[kind] || kind;
          ctx.font = '700 9px ' + SANS;
          var kw = ctx.measureText(klabel).width + 8;
          ctx.fillStyle = 'rgba(9,12,20,0.88)';
          rr(ctx, ix - kw / 2, iconY + 15, kw, 13, 6); ctx.fill();
          text(ctx, klabel, ix, iconY + 21.8, '700 9px ' + SANS,
            isCleared ? '#a7f3c9' : '#ffb3c0', 'center');
        });
        if (preview.reward) {
          labelPill(preview.reward, n.x, iconY + 42, '700 11px ' + SANS,
            isCurrent ? '#ffe1a1' : C.dim, 150);
        }
      }
      ui.buttons.push({
        id: 'node:' + i, x: n.x - r - 8, y: n.y - r - 8,
        w: (r + 8) * 2, h: (r + 8) * 2, disabled: locked
      });
    });
    /* party + relics row */
    panelBox(ctx, 80, 594, 480, 84, 'PARTY');
    var heroes = (ui.party || []).slice(0, 4);
    heroes.forEach(function (h, i) {
      var hx = 112 + i * 114;
      ctx.save();
      ctx.beginPath(); rr(ctx, hx - 27, 622, 54, 54, 9); ctx.clip();
      var hg = ctx.createLinearGradient(hx, 622, hx, 676);
      hg.addColorStop(0, '#232d42'); hg.addColorStop(1, '#101625');
      ctx.fillStyle = hg;
      ctx.fillRect(hx - 27, 622, 54, 54);
      ctx.translate(hx, 674);
      var hScale = figureFit(h.kind, 52, 0.64);
      ctx.scale(hScale, hScale);
      drawFigure(ctx, h.kind, time, i * 2);
      ctx.restore();
      ctx.strokeStyle = HERO_COLORS[h.kind] || '#5d739f';
      ctx.lineWidth = 2;
      rr(ctx, hx - 27, 622, 54, 54, 9); ctx.stroke();
      text(ctx, h.name, hx + 33, 636, '800 13px ' + SANS, C.text, 'left');
      text(ctx, 'HP ' + h.hp + '/' + h.maxHp, hx + 33, 654,
        '700 12px ' + SANS, h.hp / h.maxHp > 0.35 ? C.dim : '#ff8fa5', 'left');
      ctx.fillStyle = 'rgba(5,7,12,0.85)';
      rr(ctx, hx + 33, 664, 62, 7, 3); ctx.fill();
      ctx.fillStyle = h.hp / h.maxHp > 0.35 ? '#4ade80' : '#ff3b57';
      if (h.hp > 0) {
        rr(ctx, hx + 33, 664, 62 * clamp(h.hp / h.maxHp, 0, 1), 7, 3);
        ctx.fill();
      }
    });
    var relics = ui.relics || [];
    panelBox(ctx, 768, 594, 432, 84,
      relics.length ? 'RELICS (' + relics.length + ')' : 'RELICS');
    if (!relics.length) {
      text(ctx, 'No relics yet — win a battle to earn one.', 784, 642,
        'italic 600 14px ' + SANS, C.faint, 'left');
    } else if (relics.length <= 6) {
      relics.forEach(function (r, i) {
        var rx = 812 + i * 66;
        ctx.fillStyle = 'rgba(255,176,46,0.14)';
        ctx.beginPath(); ctx.arc(rx, 637, 19, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = RELIC_COLORS[r.id] || C.amber; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(rx, 637, 19, 0, Math.PI * 2); ctx.stroke();
        drawRelicIcon(ctx, r.id, rx, 637, 14.5, time);
        var nm = String(r.name || r.id || r);
        var parts = nm.split(' ');
        if (parts.length > 1) {
          text(ctx, parts[0], rx, 661, '700 10px ' + SANS, C.dim, 'center');
          text(ctx, parts.slice(1).join(' '), rx, 672, '700 10px ' + SANS, C.dim, 'center');
        } else {
          text(ctx, nm, rx, 666, '700 10px ' + SANS, C.dim, 'center');
        }
      });
    } else {
      /* two rows of icons; overflow summarised as +N, never dropped */
      var shown = relics.slice(0, 12);
      shown.forEach(function (r, i) {
        var rx = 800 + (i % 6) * 58;
        var ry = i < 6 ? 630 : 662;
        ctx.fillStyle = 'rgba(255,176,46,0.14)';
        ctx.beginPath(); ctx.arc(rx, ry, 14, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = RELIC_COLORS[r.id] || C.amber; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(rx, ry, 14, 0, Math.PI * 2); ctx.stroke();
        drawRelicIcon(ctx, r.id, rx, ry, 11, time);
      });
      if (relics.length > shown.length) {
        text(ctx, '+' + (relics.length - shown.length), 800 + 6 * 58 - 14, 646,
          '900 16px ' + SANS, C.amberHot, 'center');
      }
    }
    button(ctx, ui, 'enterbattle', 572, 594, 184, 84,
      current >= 12 ? 'RUN DONE' : 'ENTER BATTLE',
      { primary: true, fontSize: 19, disabled: current >= 12,
        sub: current >= 12 ? 'All twelve bells rung'
          : 'Battle ' + (current + 1) + ' of 12' });
  }

  /* ---------- reward ---------- */
  function drawReward(ctx, view) {
    var ui = view.ui, time = view.time;
    /* dimmed battlefield backdrop, not a black void: faint board grid,
       the saved bell glowing behind the title, hero silhouettes low */
    ctx.fillStyle = 'rgba(10,16,30,0.38)';
    ctx.fillRect(0, 0, W, H);
    ctx.strokeStyle = 'rgba(90,115,165,0.19)';
    ctx.lineWidth = 1.4;
    for (var gx = 0; gx <= 9; gx++) {
      ctx.beginPath();
      ctx.moveTo(226 + gx * 92, 150); ctx.lineTo(226 + gx * 92, 650);
      ctx.stroke();
    }
    for (var gy = 0; gy <= 6; gy++) {
      ctx.beginPath();
      ctx.moveTo(226, 150 + gy * 84); ctx.lineTo(1054, 150 + gy * 84);
      ctx.stroke();
    }
    var bellGlow = ctx.createRadialGradient(640, 300, 30, 640, 300, 430);
    bellGlow.addColorStop(0, 'rgba(255,176,46,0.17)');
    bellGlow.addColorStop(1, 'rgba(255,176,46,0)');
    ctx.fillStyle = bellGlow;
    ctx.fillRect(0, 0, W, H);
    ctx.globalAlpha = 0.55;
    drawBell(ctx, 640, 330, 2.1, time);
    ctx.globalAlpha = 1;
    var vg2 = ctx.createRadialGradient(640, 340, 330, 640, 360, 860);
    vg2.addColorStop(0, 'rgba(0,0,0,0)');
    vg2.addColorStop(1, 'rgba(0,0,0,0.62)');
    ctx.fillStyle = vg2;
    ctx.fillRect(0, 0, W, H);
    text(ctx, 'VICTORY — CHOOSE A REWARD', 640, 92, '900 44px ' + SERIF,
      C.text, 'center');
    text(ctx, ui.rewardSub || 'One boon for the road ahead. Choose wisely; the bell is listening.',
      640, 132, 'italic 700 18px ' + SERIF, C.dim, 'center');
    var choices = (ui.rewardChoices || []).slice(0, 3);
    choices.forEach(function (choice, i) {
      var cw = 330, ch = 388;
      var cx = 640 + (i - 1) * 362 - cw / 2;
      var hover = ui.mouse && ui.mouse.x >= cx && ui.mouse.x <= cx + cw &&
        ui.mouse.y >= 160 && ui.mouse.y <= 160 + ch;
      var cy = 160 - (hover && !reducedMotion ? 8 : 0);
      ctx.save();
      if (hover) {
        ctx.shadowColor = 'rgba(255,176,46,0.6)';
        ctx.shadowBlur = 30;
      }
      var g = ctx.createLinearGradient(cx, cy, cx, cy + ch);
      g.addColorStop(0, hover ? '#3d5280' : '#2c3f68');
      g.addColorStop(1, '#1c2c4e');
      ctx.fillStyle = g;
      rr(ctx, cx, cy, cw, ch, 18); ctx.fill();
      ctx.shadowBlur = 0;
      ctx.strokeStyle = hover ? C.amberHot : '#5d739f';
      ctx.lineWidth = hover ? 3.4 : 2;
      rr(ctx, cx, cy, cw, ch, 18); ctx.stroke();
      ctx.restore();
      /* icon medallion */
      var iconKind = choice.icon || choice.kind || 'relic';
      var medallionCol = iconKind === 'heal' ? '#4ade80'
        : (RELIC_COLORS[choice.relicId] || C.amber);
      ctx.fillStyle = 'rgba(255,176,46,0.13)';
      ctx.beginPath(); ctx.arc(cx + cw / 2, cy + 54, 40, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = medallionCol; ctx.lineWidth = 2.6;
      ctx.beginPath(); ctx.arc(cx + cw / 2, cy + 54, 40, 0, Math.PI * 2); ctx.stroke();
      if (iconKind === 'heal') {
        ctx.fillStyle = '#4ade80';
        ctx.fillRect(cx + cw / 2 - 8, cy + 30, 16, 48);
        ctx.fillRect(cx + cw / 2 - 24, cy + 46, 48, 16);
      } else if (iconKind === 'maxhp') {
        drawRelicIcon(ctx, 'emberHeart', cx + cw / 2, cy + 54, 29, time);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(cx + cw / 2 - 3, cy + 43, 6, 22);
        ctx.fillRect(cx + cw / 2 - 11, cy + 51, 22, 6);
      } else if (iconKind === 'upgrade') {
        ctx.fillStyle = C.amberHot;
        ctx.beginPath();
        ctx.moveTo(cx + cw / 2, cy + 26);
        ctx.lineTo(cx + cw / 2 + 25, cy + 66);
        ctx.lineTo(cx + cw / 2 + 10, cy + 66);
        ctx.lineTo(cx + cw / 2 + 10, cy + 86);
        ctx.lineTo(cx + cw / 2 - 10, cy + 86);
        ctx.lineTo(cx + cw / 2 - 10, cy + 66);
        ctx.lineTo(cx + cw / 2 - 25, cy + 66);
        ctx.closePath(); ctx.fill();
      } else {
        drawRelicIcon(ctx, choice.relicId, cx + cw / 2, cy + 54, 29, time);
      }
      var synergy = { frostbrand: 'PAIRS WITH FROST', warDrum: 'PAIRS WITH FIRST HIT',
        emberHeart: 'PAIRS WITH BURN', stormCoil: 'PAIRS WITH SHOCK',
        wardstone: 'PAIRS WITH WARD' }[choice.relicId] ||
        (iconKind === 'heal' ? 'SAVES THE WHOLE PARTY' : 'NEW BUILD PIECE');
      ctx.fillStyle = 'rgba(9,12,20,0.72)';
      rr(ctx, cx + cw / 2 - 92, cy + 96, 184, 20, 10); ctx.fill();
      ctx.strokeStyle = medallionCol; ctx.lineWidth = 1.4;
      rr(ctx, cx + cw / 2 - 92, cy + 96, 184, 20, 10); ctx.stroke();
      text(ctx, synergy, cx + cw / 2, cy + 106.6,
        '900 11.5px ' + SANS, medallionCol, 'center');
      var nameLines = wrap(ctx, choice.name || 'Reward', cx + cw / 2, cy + 130,
        cw - 44, 28, '900 25px ' + SERIF, C.text, 'center', 2);
      var descLines = wrap(ctx, choice.desc || choice.description || '',
        cx + cw / 2, cy + 130 + nameLines * 26 + 2, cw - 52, 20,
        '600 14.5px ' + SANS, C.dim, 'center', 2);
      /* consequence lines fill the card: who benefits, by how much */
      var cons = choice.consequence || [];
      if (cons.length) {
        var consY = cy + 130 + nameLines * 26 + 2 + descLines * 20 + 14;
        ctx.fillStyle = 'rgba(16,21,35,0.65)';
        rr(ctx, cx + 26, consY - 12, cw - 52, cons.length * 22 + 14, 10);
        ctx.fill();
        ctx.strokeStyle = 'rgba(70,88,124,0.55)';
        ctx.lineWidth = 1.4;
        rr(ctx, cx + 26, consY - 12, cw - 52, cons.length * 22 + 14, 10);
        ctx.stroke();
        cons.slice(0, 3).forEach(function (line, li) {
          var ly = consY + 7 + li * 22;
          ctx.fillStyle = medallionCol;
          ctx.beginPath();
          ctx.moveTo(cx + 44, ly - 5); ctx.lineTo(cx + 50, ly);
          ctx.lineTo(cx + 44, ly + 5); ctx.lineTo(cx + 38, ly);
          ctx.closePath(); ctx.fill();
          text(ctx, line, cx + 58, ly, '700 13.5px ' + SANS, '#d8e2f2', 'left');
        });
      }
      if (choice.stat && !cons.length) {
        ctx.fillStyle = 'rgba(255,176,46,0.45)';
        ctx.fillRect(cx + 36, cy + ch - 66, cw - 72, 1.6);
        text(ctx, choice.stat, cx + cw / 2, cy + ch - 48,
          '900 15px ' + SANS, '#ffe1a1', 'center');
      }
      /* hero strip: portraits + a single delta line each */
      var heroRows = choice.heroRows || [];
      if (heroRows.length) {
        var stripY = cy + ch - 104;
        ctx.fillStyle = 'rgba(255,176,46,0.4)';
        ctx.fillRect(cx + 26, stripY - 8, cw - 52, 1.6);
        heroRows.slice(0, 4).forEach(function (hr, hi) {
          var hx = cx + 26 + hi * 72 + 32;
          var benefits = !!hr.note || hr.after !== hr.hp;
          ctx.save();
          ctx.beginPath(); rr(ctx, hx - 21, stripY, 42, 42, 8); ctx.clip();
          var hpg = ctx.createLinearGradient(hx, stripY, hx, stripY + 42);
          hpg.addColorStop(0, benefits ? '#2c3852' : '#1a2236');
          hpg.addColorStop(1, '#0d1220');
          ctx.fillStyle = hpg;
          ctx.fillRect(hx - 21, stripY, 42, 42);
          ctx.translate(hx, stripY + 41);
          var hrScale = figureFit(hr.kind, 40, 0.52);
          ctx.scale(hrScale, hrScale);
          drawFigure(ctx, hr.kind, time, hi * 2.1);
          ctx.restore();
          ctx.strokeStyle = benefits
            ? (HERO_COLORS[hr.kind] || C.amber) : 'rgba(90,110,150,0.5)';
          ctx.lineWidth = benefits ? 2.2 : 1.4;
          rr(ctx, hx - 21, stripY, 42, 42, 8); ctx.stroke();
          var delta = hr.note ||
            (hr.after !== hr.hp
              ? hr.hp + ' \u2192 ' + hr.after + ' HP' : '\u2014');
          text(ctx, delta, hx, stripY + 56, '800 10.5px ' + SANS,
            benefits ? '#a7f3c9' : C.faint, 'center');
        });
      }
      text(ctx, 'Press ' + (i + 1) + ' or click', cx + cw / 2, cy + ch - 14,
        '700 12px ' + SANS, C.faint, 'center');
      ui.buttons.push({
        id: 'reward:' + i, x: cx, y: cy, w: cw, h: ch, disabled: false
      });
    });
    /* next-battle preview bar: pick the boon for the fight ahead */
    if (ui.nextBattle) {
      ctx.fillStyle = 'rgba(24,36,64,0.92)';
      rr(ctx, 113, 556, 1054, 50, 14); ctx.fill();
      ctx.strokeStyle = 'rgba(245,196,81,0.55)';
      ctx.lineWidth = 1.6;
      rr(ctx, 113, 556, 1054, 50, 14); ctx.stroke();
      drawBell(ctx, 152, 584, 0.42, time);
      text(ctx, ui.nextBattle.label, 186, 574, '900 15px ' + SANS,
        C.amberHot, 'left');
      text(ctx, ui.nextBattle.detail, 186, 594, '600 13.5px ' + SANS,
        '#d8e4f6', 'left');
    }
    /* relic-pool wall: the 24-relic scale shown, not just claimed */
    var poolIds = Object.keys(RELIC_COLORS);
    ctx.fillStyle = 'rgba(24,36,64,0.92)';
    rr(ctx, 113, 614, 1054, 58, 14); ctx.fill();
    ctx.strokeStyle = 'rgba(109,136,184,0.7)';
    ctx.lineWidth = 1.4;
    rr(ctx, 113, 614, 1054, 58, 14); ctx.stroke();
    text(ctx, poolIds.length + ' RELICS IN THE POOL', 132, 643,
      '900 15px ' + SANS, C.amberHot, 'left');
    poolIds.forEach(function (rid, ri) {
      var rx2 = 408 + ri * 30.5;
      ctx.fillStyle = 'rgba(255,176,46,0.13)';
      ctx.beginPath(); ctx.arc(rx2, 643, 13, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = RELIC_COLORS[rid] || C.amber;
      ctx.lineWidth = 1.7;
      ctx.beginPath(); ctx.arc(rx2, 643, 13, 0, Math.PI * 2); ctx.stroke();
      drawRelicIcon(ctx, rid, rx2, 643, 10, time);
    });
  }

  /* ---------- help ---------- */
  function drawHelp(ctx, view) {
    var ui = view.ui;
    ctx.fillStyle = 'rgba(5,7,12,0.92)';
    ctx.fillRect(0, 0, W, H);
    var x = 190, y = 64, w = 900, h = 592;
    panelBox(ctx, x, y, w, h, null);
    drawBell(ctx, x + 52, y + 48, 0.55, view.time);
    text(ctx, 'HOW SIGILFALL WORKS', x + 92, y + 48, '900 34px ' + SERIF, C.text, 'left');
    var colL = [
      ['1. Read the intents', 'Magenta arrows show exactly who each enemy will hit, and for how much. The FORECAST panel totals INCOMING vs BLOCK per hero.'],
      ['2. Paint sigils', 'A hero who ends movement paints their sigil: FROST roots, BURN ignites, SHOCK stuns, WARD heals allies. Enemies who enter a sigil spring it.'],
      ['3. Push and chain', 'Shove enemies through sigils. A sprung sigil chains to adjacent sigils, blasting everything nearby. One good push can end a fight.'],
      ['4. Block and cover', 'Block absorbs damage before HP and expires next round. Standing by cover stone cuts ranged damage. High ground adds +1. Ember tiles burn for 2.']
    ];
    var colR = [
      ['Controls', 'Click hero, click tile to move, click enemy to attack. Keys 1-5 pick actions, Tab cycles heroes, arrows + Enter work too.'],
      ['End turn', 'Press END TURN (or E / Space). Enemies then follow their intents — kill, push, root or stun them first to spoil the plan.'],
      ['The run', 'Twelve battles across three acts. Hero HP carries over; downed heroes return next battle at half. Pick 1 of 3 rewards after each win.'],
      ['The Bellkeeper', 'At 66% and 33% HP he tolls: heroes are pushed back, ember spreads, husks rise. Keep your sigils ready.']
    ];
    function column(items, cx) {
      var cy = y + 104;
      items.forEach(function (item) {
        text(ctx, item[0], cx, cy, '900 17px ' + SANS, C.amberHot, 'left');
        var lines = wrap(ctx, item[1], cx, cy + 26, 392, 20,
          '600 14.5px ' + SANS, '#c9d4ea', 'left', 4);
        cy += 40 + lines * 20 + 10;
      });
    }
    column(colL, x + 36);
    column(colR, x + 472);
    button(ctx, ui, 'closehelp', x + w / 2 - 110, y + h - 66, 220, 48,
      'BACK TO BATTLE', { primary: true, fontSize: 18 });
  }

  /* ---------- end screens ---------- */
  function ledgerRows(ui) {
    var l = ui.ledger || {};
    function pick(keys, fallback) {
      for (var i = 0; i < keys.length; i++) {
        if (l[keys[i]] != null) return l[keys[i]];
      }
      return fallback;
    }
    return [
      ['Score', pick(['score'], '—')],
      ['Battles won', pick(['battlesWon', 'mapsCleared', 'wins'], '—')],
      ['Rounds taken', pick(['rounds', 'roundsUsed', 'totalRounds'], '—')],
      ['Damage dealt', pick(['damageDealt', 'dmgDealt'], '—')],
      ['Damage taken', pick(['damageTaken', 'dmgTaken'], '—')],
      ['Sigils sprung', pick(['sigilsSprung', 'sigils'], '—')],
      ['Chains triggered', pick(['chains', 'chainCount'], '—')],
      ['Enemies slain', pick(['kills', 'enemiesSlain'], '—')]
    ];
  }
  function drawEnd(ctx, view, won) {
    var ui = view.ui, time = view.time;
    drawBell(ctx, 640, 138, won ? 1.5 : 1.1, time);
    text(ctx, won ? 'THE BELL RINGS CLEAR' : 'THE BELL FALLS',
      640, 248, '900 58px ' + SERIF, won ? '#ffe9b8' : '#ffb3c0', 'center');
    text(ctx, won
      ? 'The Bellkeeper is silent. The road tolls for you now.'
      : 'Your heroes fall, but the sigils remember. Ring again.',
      640, 292, 'italic 700 19px ' + SERIF, C.dim, 'center');
    var grade = (ui.ledger && ui.ledger.grade) || (won ? 'B' : '—');
    ctx.fillStyle = 'rgba(255,176,46,0.13)';
    ctx.beginPath(); ctx.arc(430, 448, 86, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = C.amber; ctx.lineWidth = 3;
    ctx.beginPath(); ctx.arc(430, 448, 86, 0, Math.PI * 2); ctx.stroke();
    text(ctx, 'GRADE', 430, 396, '900 15px ' + SANS, C.amber, 'center');
    text(ctx, String(grade), 430, 456, '900 96px ' + SERIF, C.amberHot, 'center');
    panelBox(ctx, 566, 340, 400, 240, 'RUN LEDGER');
    ledgerRows(ui).forEach(function (r, i) {
      var ry = 380 + i * 25;
      text(ctx, r[0], 590, ry, '700 15px ' + SANS, C.dim, 'left');
      text(ctx, String(r[1]), 942, ry, '900 16px ' + SANS, C.text, 'right');
    });
    button(ctx, ui, 'newrun', 440, 600, 190, 56, 'NEW RUN',
      { primary: true, fontSize: 20 });
    button(ctx, ui, 'title', 650, 600, 190, 56, 'TITLE', { fontSize: 20 });
  }

  /* ---------- dispatcher ---------- */
  function draw(ctx, view) {
    var ui = view.ui;
    ui.buttons = [];
    var dt = lastTime ? clamp(view.time - lastTime, 0, 0.05) : 0.016;
    lastTime = view.time;
    updateFx(dt);
    ctx.save();
    if (shakeMag > 0) {
      ctx.translate((Math.random() - 0.5) * 2 * shakeMag,
        (Math.random() - 0.5) * 2 * shakeMag);
    }
    drawBackground(ctx, view.time, view.screen === 'title' || view.screen === 'victory');
    if (view.screen === 'battle') {
      drawBattle(ctx, view);
      drawTopBar(ctx, view);
      drawCoach(ctx, view);
    } else if (view.screen === 'title') {
      drawTitle(ctx, view);
    } else if (view.screen === 'map') {
      drawMap(ctx, view);
      drawCoach(ctx, view);
    } else if (view.screen === 'reward') {
      drawReward(ctx, view);
      drawCoach(ctx, view);
    } else if (view.screen === 'victory') {
      drawEnd(ctx, view, true);
      drawCoach(ctx, view);
    } else if (view.screen === 'defeat') {
      drawEnd(ctx, view, false);
      drawCoach(ctx, view);
    }
    drawFx(ctx);
    if (ui.help) drawHelp(ctx, view);
    ctx.restore();
  }

  globalThis.SigilfallRender = {
    draw: draw,
    LAYOUT: {
      W: W, H: H, TILE: TILE, BX: BX, BY: BY, COLS: COLS, ROWS: ROWS,
      PANEL_X: PANEL_X, PANEL_W: PANEL_W
    },
    MAP_NAMES: MAP_NAMES,
    MAP_OBJECTIVES: MAP_OBJECTIVES,
    tileAt: tileAt,
    tileCenter: tileCenter,
    burst: burst,
    floater: floater,
    shakeIt: shakeIt,
    setReducedMotion: function (on) { reducedMotion = !!on; },
    setShowSigilLabels: function (on) { showSigilLabels = !!on; },
    kindLabel: function (k) { return KIND_LABEL[k] || k; },
    heroColor: function (k) { return HERO_COLORS[k] || C.amber; }
  };
})();
