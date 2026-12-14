/* SIGILFALL main: screens, input, animation queue, save/resume, staging.
   Logic API (game/src/logic.js): createRun, startBattle, legalMoves,
   legalTargets, applyAction, endPlayerPhase, enemyStep, forecast,
   serialize, deserialize. State is one plain-JSON object; unit id = uid. */
(function () {
  'use strict';

  var L = globalThis.SigilfallLogic;
  var R = globalThis.SigilfallRender;
  var A = globalThis.SigilfallAudio;
  var SAVE_KEY = 'sigilfall.save.v1';
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');

  var params = new URLSearchParams(globalThis.location.search);
  var shot = params.get('shot');
  var reducedMotion = globalThis.matchMedia &&
    globalThis.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (R && R.setReducedMotion) R.setReducedMotion(!!reducedMotion);

  var G = {
    screen: 'title',        /* title | battle | map | reward | victory | defeat */
    state: null,
    selectedId: null,
    armed: null,            /* 'basic' | skillId | null */
    moves: [],
    targets: [],
    hover: null,
    cursor: { x: 4, y: 3 },
    showCursor: false,
    mouse: { x: -1, y: -1 },
    help: false,
    coachMsg: '',
    coachUntil: 0,
    queue: [],              /* animation jobs {events, cb} */
    anim: null,             /* current event animation */
    animSpeed: 1,
    overrides: {},          /* uid -> {x,y} pixel position */
    flash: {},              /* uid -> expiry time (seconds) */
    hidden: {},             /* uid -> true until spawn event plays */
    posCache: {},           /* uid -> {x,y,kind,side} */
    lethal: null,
    ledgerMini: null,
    hasSave: false,
    saveSummary: '',
    chainCount: 0,
    started: false,
    stateVersion: 0,        /* bumped on every state adoption: preview cache key */
    previewCache: { key: '', value: null },
    fxParticles: [],        /* main-drawn directional particles (overlay) */
    fxArcs: [],             /* chain lightning arcs (overlay) */
    hpGhosts: {},           /* uid -> {fromHp,toHp,maxHp,t,ttl,x,y,boss} */
    dying: {},              /* uid -> {kind,side,x,y,t,ttl,started} for render */
    hitStop: 0,             /* seconds of frozen animation (click speeds it) */
    pendingShake: 0         /* shake magnitude released after hit-stop */
  };

  /* ---------- helpers ---------- */
  function nowSec() { return performance.now() / 1000; }
  function units() { return (G.state && G.state.units) || []; }
  function unitById(id) {
    var us = units();
    for (var i = 0; i < us.length; i++) if (us[i].uid === id) return us[i];
    return null;
  }
  function unitAt(x, y) {
    var us = units();
    for (var i = 0; i < us.length; i++) {
      if (us[i].alive && us[i].x === x && us[i].y === y) return us[i];
    }
    return null;
  }
  function heroes() {
    return units().filter(function (u) { return u.side === 'hero' && u.alive; });
  }
  function phase() { return G.state ? G.state.phase : 'campaign'; }
  function setState(next) {
    G.state = next;
    G.stateVersion += 1;
    G.previewCache = { key: '', value: null };
  }
  function animating() { return !!G.anim || G.queue.length > 0; }
  function heroDef(kind) { return (L && L.HEROES && L.HEROES[kind]) || {}; }
  function enemyDef(kind) { return (L && L.ENEMIES && L.ENEMIES[kind]) || {}; }
  function skillDef(id) { return (L && L.SKILLS && L.SKILLS[id]) || {}; }
  function say(msg, seconds) {
    G.coachMsg = msg;
    G.coachUntil = nowSec() + (seconds || 3.2);
  }
  function refreshPosCache() {
    units().forEach(function (u) {
      G.posCache[u.uid] = { x: u.x, y: u.y, kind: u.kind, side: u.side };
    });
  }
  function screenForPhase() {
    switch (phase()) {
      case 'player': case 'enemy': return 'battle';
      case 'reward': return 'reward';
      case 'victory': return 'victory';
      case 'defeat': return 'defeat';
      default: return 'map';
    }
  }
  function syncScreen() {
    if (G.screen !== 'title') G.screen = screenForPhase();
  }

  /* ---------- save / load ---------- */
  function save() {
    if (shot || !G.state || !L) return;
    try {
      var data = L.serialize(G.state);
      globalThis.localStorage.setItem(SAVE_KEY, JSON.stringify({
        v: 1, savedAt: Date.now(), data: data
      }));
      G.hasSave = true;
      G.saveSummary = saveSummaryFor(G.state);
    } catch (e) { /* storage full/blocked: play on without saving */ }
  }
  function saveSummaryFor(state) {
    if (!state) return '';
    var battle = (state.mapIndex || 0) + 1;
    if (state.phase === 'campaign') {
      return 'Next: battle ' + Math.min(12, (state.nextMapIndex || 0) + 1) + ' of 12';
    }
    if (state.phase === 'victory') return 'Run complete — grade ' + (state.grade || '?');
    if (state.phase === 'defeat') return 'Fallen on battle ' + battle + ' of 12';
    return 'Battle ' + battle + ' of 12 · Round ' + (state.round || 1) +
      (state.mapName ? ' · ' + state.mapName : '');
  }
  function loadSave() {
    try {
      var raw = globalThis.localStorage.getItem(SAVE_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      var state = L.deserialize(parsed.data);
      if (!state || !state.party) return null;
      return state;
    } catch (e) { return null; }
  }

  /* ---------- selection & highlights ---------- */
  function refreshHighlights() {
    G.moves = [];
    G.targets = [];
    var sel = unitById(G.selectedId);
    if (!sel || !sel.alive || sel.side !== 'hero' || phase() !== 'player') return;
    try {
      if (G.armed) {
        G.targets = L.legalTargets(G.state, sel.uid, G.armed) || [];
      } else {
        G.moves = L.legalMoves(G.state, sel.uid) || [];
        if (!sel.acted) G.targets = L.legalTargets(G.state, sel.uid, 'basic') || [];
      }
    } catch (e) { G.moves = []; G.targets = []; }
  }
  function select(uid, silent) {
    G.selectedId = uid;
    G.armed = null;
    var u = unitById(uid);
    if (u) G.cursor = { x: u.x, y: u.y };
    refreshHighlights();
    if (!silent && A) A.play('select');
  }
  function actionableHeroes() {
    return heroes().filter(function (u) { return !(u.moved && u.acted); });
  }
  function selectNextHero(dir) {
    var list = heroes();
    if (!list.length) return;
    var idx = -1;
    list.forEach(function (u, i) { if (u.uid === G.selectedId) idx = i; });
    for (var step = 1; step <= list.length; step++) {
      var cand = list[(idx + dir * step + list.length * 2) % list.length];
      if (!(cand.moved && cand.acted)) { select(cand.uid); return; }
    }
    select(list[(idx + dir + list.length) % list.length].uid);
  }
  function afterActionSelection() {
    var sel = unitById(G.selectedId);
    if (phase() !== 'player') { G.armed = null; refreshHighlights(); return; }
    if (!sel || !sel.alive || sel.side !== 'hero' || (sel.moved && sel.acted)) {
      var next = actionableHeroes()[0];
      if (next) { select(next.uid, true); return; }
      G.selectedId = null;
      G.armed = null;
    }
    refreshHighlights();
  }

  /* ---------- view model for render ---------- */
  function objectiveText() {
    var s = G.state;
    if (!s || !s.objective) return 'Rout the horde.';
    var txt = (s.objective.desc || 'Rout the horde.').split('. ')[0] + '.';
    if (s.objective.type === 'defend') {
      txt += ' Bell HP ' + s.bellHp + '.';
      var left = s.objective.rounds - s.round + 1;
      if (left > 0) txt += ' Hold ' + left + ' more round' + (left === 1 ? '' : 's') + '.';
    } else if (s.objective.type === 'survive') {
      var left2 = s.objective.rounds - s.round + 1;
      if (left2 > 0) txt += ' Survive ' + left2 + ' more round' + (left2 === 1 ? '' : 's') + '.';
    }
    try {
      var f = L.forecast(s);
      if (f && f.bell && f.bell.incoming > 0) {
        txt += ' Bell incoming ' + f.bell.incoming + '!';
      }
    } catch (e) { /* forecast optional */ }
    return txt;
  }
  function actionsFor(sel) {
    if (!sel || sel.side !== 'hero') return [];
    var def = heroDef(sel.kind);
    var basic = def.basic || {};
    /* Stillwater charges an unmoved hero's basic attack; the button
       shows the damage the strike will actually deal. */
    var stillwater = G.state && (G.state.relics || [])
      .indexOf('stillwater') >= 0 && !sel.moved &&
      !(sel.movedTiles > 0);
    var basicRng = (sel.range || basic.range || 1) +
      (G.state && (G.state.relics || []).indexOf('longArm') >= 0 &&
        (sel.range || 1) > 1 ? 1 : 0);
    var rope = G.state && (G.state.relics || []).indexOf('bellRope') >= 0 ? 2 : 0;
    var out = [{
      id: 'basic',
      label: basic.name || 'Attack',
      sub: 'Rng ' + basicRng + ', Dmg ' +
        (sel.dmg + (stillwater ? 2 : 0)) +
        (stillwater ? ' (Stillwater +2)' : '') +
        (sel.push ? ', Push ' + sel.push : '') +
        (basic.heal ? ', Heal ' + basic.heal : ''),
      disabled: sel.acted || phase() !== 'player',
      cdLeft: 0
    }];
    (def.skills || []).forEach(function (id) {
      var sk = skillDef(id);
      var cdLeft = (sel.cooldowns && sel.cooldowns[id]) || 0;
      out.push({
        id: id,
        label: sk.name || id,
        sub: cdLeft > 0 ? 'Ready in ' + cdLeft + ' round' + (cdLeft === 1 ? '' : 's')
          : ({ shieldWall: 'Allies +' + (6 + rope) + ' BLK', bellSlam: 'Adjacent 4, Push 2',
               toll: 'Within 2: 2, Pull 1', emberArc: 'Tile + neighbours: 3',
               kindling: 'Paint 3 BURN sigils', backdraft: 'Detonate a sigil: 3',
               mend: 'Heal an ally 7', aegisBloom: 'Ally +' + (8 + rope) + ' BLK',
               cleanse: 'Heal 4 · clear curse',
               dashStrike: 'Dash 3, strike 5', fanOfKnives: 'Adjacent enemies: 3',
               swapStep: 'Swap places, both paint' }[id] || sk.desc || ''),
        disabled: sel.acted || cdLeft > 0 || phase() !== 'player',
        cdLeft: cdLeft
      });
    });
    out.push({
      id: 'wait', label: 'Wait',
      sub: (G.state && (G.state.relics || []).indexOf('vigilCandle') >= 0)
        ? 'End turn, +3 BLK (Vigil)'
        : 'End this hero\u2019s turn',
      disabled: (sel.moved && sel.acted) || phase() !== 'player', cdLeft: 0
    });
    return out;
  }
  function coachText() {
    if (G.coachMsg && nowSec() < G.coachUntil) return G.coachMsg;
    var s = G.state;
    if (G.screen === 'title') {
      return 'Sigils spring when enemies enter them — and chain to neighbours.';
    }
    if (G.screen === 'map') {
      return 'Hero HP and relics carry over. Downed heroes return at half HP.';
    }
    if (G.screen === 'reward') return 'Pick 1 of 3. The next battle waits on the map.';
    if (G.screen === 'victory') return 'Run complete. Start a new run to chase grade S.';
    if (G.screen === 'defeat') return 'Tip: spoil intents — kill, push, root or stun attackers first.';
    if (!s) return '';
    if (phase() === 'enemy' || animating()) {
      return 'Enemy phase — they follow their telegraphed intents.';
    }
    var sel = unitById(G.selectedId);
    if (G.armed && sel) {
      var name = G.armed === 'basic'
        ? (heroDef(sel.kind).basic || {}).name || 'Attack'
        : skillDef(G.armed).name || G.armed;
      return name + ': click a highlighted target. Esc cancels.';
    }
    if (G.hover) {
      var hu = unitAt(G.hover.x, G.hover.y);
      if (hu && hu.side === 'enemy' && hu.intent && hu.intent.type === 'attack' &&
          !hu.intent.cancelled) {
        var tgt = hu.intent.targetId === 'bell' ? 'the bell'
          : (unitById(hu.intent.targetId) || {}).name || 'a hero';
        var exact = hu.intent.dmg, extra = 0;
        try {
          L.forecast(s).perEnemy.forEach(function (pe) {
            if (pe.enemyId === hu.uid) {
              exact = (pe.targets || []).filter(function (t) {
                return t.unitId === hu.intent.targetId;
              }).reduce(function (sum, t) { return sum + t.dmg; }, 0);
              extra = Math.max(0, pe.total - exact);
            }
          });
        } catch (e) { /* keep static preview */ }
        return hu.name + ' intent: hit ' + tgt + ' for exactly ' + exact +
          (extra > 0 ? ' (+' + extra + ' splash/bell)' : '') +
          (hu.intent.push ? ' and push ' + hu.intent.push : '') +
          '. Kill, push, root or stun to spoil it.';
      }
      if (hu && hu.side === 'hero') {
        var incoming = 0, net = null, lethal = false;
        try {
          L.forecast(s).heroes.forEach(function (f) {
            if (f.unitId === hu.uid) {
              incoming = f.incoming; net = f.net; lethal = !!f.lethal;
            }
          });
        } catch (e) { /* ignore */ }
        if (incoming > 0) {
          var netDmg = net != null ? net : incoming - hu.block;
          var tail = '.';
          if (lethal) tail = ' — LETHAL unless you act!';
          else if (netDmg >= hu.hp) {
            /* net >= hp but the simulation does not down them:
               Second Wind raises them again, so do not cry LETHAL. */
            tail = (s.relics || []).indexOf('secondWind') >= 0 &&
                !s.secondWindUsed
              ? ' — Second Wind will raise them at 6 HP.'
              : ' — the forecast says they survive it.';
          }
          return hu.name + ': incoming ' + incoming + ' vs block ' +
            hu.block + tail;
        }
      }
    }
    if (!actionableHeroes().length && phase() === 'player') {
      return 'All heroes are done — press END TURN (E).';
    }
    if (sel && sel.side === 'hero') {
      if (!sel.moved && !sel.acted) {
        return sel.name + ': click a blue tile to move (paints a ' +
          (sel.element || '') + ' sigil), or click a red target to attack.';
      }
      if (sel.moved && !sel.acted) {
        return sel.name + ' moved and painted a sigil. Now attack, use a skill, or Wait.';
      }
      if (!sel.moved && sel.acted) {
        return sel.name + ' acted. Still may move — end on a good sigil tile.';
      }
    }
    if (sel && sel.side === 'enemy') {
      return sel.name + ': ' + (enemyDef(sel.kind).desc || '') +
        ' HP ' + sel.hp + '/' + sel.maxHp + '.';
    }
    return 'Click a hero. Magenta arrows are enemy intents — spoil them.';
  }

  /* ---------- real hover preview (trial-run through logic) ----------
     Hovering a legal attack/skill target runs L.applyAction on the
     current state (logic is pure: inputs are never mutated) and reads
     the resulting events, so the banner/chips are the numbers that
     would actually land — pushes, sigils, chains, block and all.
     Cached by state version + action, so it runs once per hover. */
  function previewActionFor() {
    if (shot || !L || !G.state || !G.hover || animating()) return null;
    if (G.screen !== 'battle' || phase() !== 'player') return null;
    var sel = unitById(G.selectedId);
    if (!sel || sel.side !== 'hero' || !sel.alive || sel.acted) return null;
    var hoverUnit = unitAt(G.hover.x, G.hover.y);
    if (G.armed) {
      var match = null;
      G.targets.forEach(function (t) {
        if (match) return;
        if (t.x === G.hover.x && t.y === G.hover.y) match = t;
        else if (hoverUnit && t.targetId === hoverUnit.uid &&
            skillDef(G.armed).target === 'dash') match = t;
      });
      if (!match) return null;
      if (G.armed === 'basic') {
        return { action: { type: 'attack', unitId: sel.uid,
            targetId: match.targetId },
          label: (heroDef(sel.kind).basic || {}).name || 'Attack',
          x: G.hover.x, y: G.hover.y };
      }
      return { action: { type: 'skill', unitId: sel.uid, skillId: G.armed,
          x: match.x, y: match.y, targetId: match.targetId || null },
        label: skillDef(G.armed).name || G.armed,
        x: G.hover.x, y: G.hover.y };
    }
    if (hoverUnit && hoverUnit.side === 'enemy') {
      var inRange = G.targets.some(function (t) {
        return t.targetId === hoverUnit.uid;
      });
      if (inRange) {
        return { action: { type: 'attack', unitId: sel.uid,
            targetId: hoverUnit.uid },
          label: (heroDef(sel.kind).basic || {}).name || 'Attack',
          x: G.hover.x, y: G.hover.y };
      }
    }
    return null;
  }
  function computePreview() {
    var want = previewActionFor();
    if (!want) return null;
    var key = G.stateVersion + '|' + JSON.stringify(want.action);
    if (G.previewCache.key === key) return G.previewCache.value;
    var value = null;
    try {
      var res = L.applyAction(G.state, want.action);
      var events = res.events || [];
      if (!events.some(function (e) { return e.type === 'invalid'; })) {
        var sideOf = {};
        units().forEach(function (u) { sideOf[u.uid] = u.side; });
        var killed = events.filter(function (e) {
          return e.type === 'death' && sideOf[e.unitId] === 'enemy';
        }).map(function (e) { return e.unitId; });
        var focus = killed.length ? killed[0] : null;
        var lastElement = null, chips = [], total = 0, hpTotal = 0;
        var healTotal = 0, pushed = false, pulled = false;
        events.forEach(function (ev) {
          if (ev.type === 'sigilTrigger' || ev.type === 'chain') {
            lastElement = ev.element || lastElement;
          }
          if (ev.type === 'push') pushed = true;
          if (ev.type === 'pull') pulled = true;
          if (ev.type === 'heal' && sideOf[ev.unitId] === 'hero') {
            healTotal += ev.amount || 0;
          }
          if (ev.type !== 'damage' || sideOf[ev.unitId] !== 'enemy') return;
          if (focus && ev.unitId !== focus) return;
          var label;
          if (ev.kind === 'chain') label = 'CHAIN';
          else if (ev.kind === 'sigil') label = lastElement || 'SIGIL';
          else if (ev.kind === 'crash') label = 'CRASH';
          else if (ev.kind === 'burn' || ev.kind === 'ember') {
            label = String(ev.kind).toUpperCase();
          } else if (!chips.length) label = want.label.toUpperCase();
          else label = String(ev.kind || 'HIT').toUpperCase();
          chips.push({ x: typeof ev.x === 'number' ? ev.x : want.x,
            y: typeof ev.y === 'number' ? ev.y : want.y,
            label: label, value: ev.amount || 0 });
          total += ev.amount || 0;
          hpTotal += ev.hpDamage != null ? ev.hpDamage : (ev.amount || 0);
        });
        if (total > 0 || healTotal > 0) {
          /* cap at 5 chips; the last one absorbs the remainder so the
             equation still sums to the total */
          if (chips.length > 5) {
            var rest = chips.slice(4).reduce(function (a, c) {
              return a + c.value;
            }, 0);
            chips = chips.slice(0, 4).concat([{
              x: want.x, y: want.y, label: 'MORE', value: rest }]);
          }
          var colors = { FROST: '#59e3ff', BURN: '#ff7a2a',
            SHOCK: '#ffe14d', WARD: '#4ade80', CHAIN: '#ffd23e',
            CRASH: '#ffb02e' };
          chips = chips.map(function (c, i) {
            return { x: c.x, y: c.y, n: i + 1, label: c.label,
              value: c.value, color: colors[c.label] || '#37d5e8',
              dx: (i % 2 ? 44 : -6), dy: (i % 2 ? 74 : -104) };
          });
          var equation = chips.map(function (c) { return c.value; })
            .join(' + ') + ' = ' + total;
          value = {
            lethal: killed.length > 0,
            kills: killed.length,
            total: total, hpTotal: hpTotal, healTotal: healTotal,
            text: killed.length ? 'LETHAL -' + total
              : (total > 0 ? '-' + hpTotal : '+' + healTotal + ' HP'),
            sub: total > 0
              ? equation + (pushed ? ' · pushes' : '') +
                (pulled ? ' · pulls' : '')
              : 'heals ' + healTotal + ' HP',
            chips: chips,
            path: chips.reduce(function (acc, c) {
              var last = acc[acc.length - 1];
              if (!last || last.x !== c.x || last.y !== c.y) {
                acc.push({ x: c.x, y: c.y });
              }
              return acc;
            }, []),
            x: want.x, y: want.y, label: want.label
          };
        }
      }
    } catch (e) { value = null; }
    G.previewCache = { key: key, value: value };
    return value;
  }
  function movePreviewFor() {
    if (shot || !G.hover || animating() || G.armed) return null;
    if (G.screen !== 'battle' || phase() !== 'player') return null;
    var sel = unitById(G.selectedId);
    if (!sel || sel.side !== 'hero' || sel.moved) return null;
    var move = null;
    G.moves.forEach(function (m) {
      if (m.x === G.hover.x && m.y === G.hover.y) move = m;
    });
    if (!move) return null;
    var path = (move.path && move.path.length)
      ? [{ x: sel.x, y: sel.y }].concat(move.path)
      : [{ x: sel.x, y: sel.y }, { x: move.x, y: move.y }];
    var terrain = G.state && G.state.terrain && G.state.terrain[move.y]
      ? String(G.state.terrain[move.y]).charAt(move.x) : '.';
    var anchored = (G.state.sigils || []).some(function (sg) {
      return sg.x === move.x && sg.y === move.y &&
        sg.anchoredRound === G.state.round;
    });
    var paintable = ['.', 'H', 'S', 'G'].indexOf(terrain) >= 0 && !anchored;
    var element = paintable
      ? (sel.element || heroDef(sel.kind).element || '') : '';
    var label = element ? element + ' SIGIL'
      : (terrain === 'E'
        ? ((G.state.relics || []).indexOf('cinderBoots') >= 0
          ? 'EMBER +1 · NO SIGIL' : 'EMBER -2 · NO SIGIL')
        : 'NO SIGIL');
    return { path: path, x: move.x, y: move.y, element: element,
      label: label };
  }
  /* overrides handed to render: animation overrides win; otherwise a
     small per-kind idle bob (heroes breathe slow, skitters jitter,
     the Bellkeeper barely sways). Off in shots and reduced motion.
     Override objects may carry sx/sy/rot/alpha for render to apply. */
  var IDLE = { warden: [1.6, 1.6], pyre: [2.2, 2.4], mender: [1.9, 2.0],
    skirmisher: [3.0, 2.6], husk: [1.2, 1.4], skitter: [4.2, 3.0],
    spitter: [2.0, 1.8], brute: [1.0, 1.2], lancer: [1.8, 1.6],
    hexer: [2.4, 2.2], bulwark: [0.9, 1.0], mortar: [1.4, 1.2],
    chainhook: [2.6, 2.0], unchained: [3.4, 2.8],
    gravekeeper: [1.1, 1.5], bellkeeper: [0.7, 1.0] };
  function effectiveOverrides(time) {
    var out = {};
    Object.keys(G.overrides).forEach(function (k) { out[k] = G.overrides[k]; });
    if (shot || reducedMotion || G.screen !== 'battle') return out;
    units().forEach(function (u) {
      if (!u.alive || out[u.uid] || G.hidden[u.uid]) return;
      var cfg = IDLE[u.kind] || [1.8, 1.8];
      var seed = 0;
      String(u.uid).split('').forEach(function (ch) {
        seed += ch.charCodeAt(0);
      });
      var c = tilePx(u.x, u.y);
      out[u.uid] = { x: c.x,
        y: c.y + Math.sin(time * cfg[0] + seed) * cfg[1],
        idle: true };
    });
    return out;
  }

  function buildView(time) {
    var s = G.state;
    var sel = unitById(G.selectedId);
    var forecast = [], forecastPerEnemy = [];
    if (s && L) {
      try { var fc = L.forecast(s) || {}; forecast = fc.heroes || [];
        forecastPerEnemy = fc.perEnemy || []; }
      catch (e) { forecast = []; forecastPerEnemy = []; }
    }
    var party = [];
    var relics = [];
    var rewardChoices = [];
    var ledger = {};
    if (s) {
      party = (s.party || []).map(function (p) {
        return {
          kind: p.kind, name: heroDef(p.kind).name || p.kind,
          hp: Math.max(0, p.hp), maxHp: p.maxHp
        };
      });
      relics = (s.relics || []).map(function (id) {
        var def = (L.RELICS && L.RELICS[id]) || {};
        return { id: id, name: def.name || id, desc: def.desc || '' };
      });
      var partyNow = 0, partyMax = 0, partyAfterRest = 0;
      (s.party || []).forEach(function (pp) {
        partyNow += Math.max(0, pp.hp); partyMax += pp.maxHp;
        partyAfterRest += Math.min(pp.maxHp,
          Math.max(pp.hp, 0) + Math.ceil(pp.maxHp * 0.4));
      });
      rewardChoices = (s.rewardChoices || []).map(function (c) {
        var stat = '';
        if (c.type === 'heal') {
          stat = 'Party HP ' + partyNow + ' \u2192 ' + partyAfterRest +
            ' of ' + partyMax;
        } else if (c.type === 'maxhp') {
          stat = 'Party max HP ' + partyMax + ' \u2192 ' + (partyMax + 12);
        } else if (c.type === 'upgrade') {
          stat = 'Basic damage +1 for all ' + (s.party || []).length + ' heroes';
        } else if (c.type === 'relic') {
          stat = 'Relics owned ' + (s.relics || []).length + ' \u2192 ' +
            ((s.relics || []).length + 1);
        }
        var consequence = [];
        if (c.type === 'heal') {
          consequence = [
            'Every hero heals 40% max HP',
            'Party HP ' + partyNow + ' \u2192 ' + partyAfterRest + ' of ' + partyMax,
            'Downed heroes return at half HP'
          ];
        } else if (c.type === 'maxhp') {
          consequence = [
            'Every hero: +3 max HP, healed 3',
            'Party max HP ' + partyMax + ' \u2192 ' + (partyMax + 12),
            'Applies for the rest of the run'
          ];
        } else if (c.type === 'upgrade') {
          consequence = [
            'Mace 5 \u2192 6 · Cinder Bolt 4 \u2192 5',
            'Ward Bolt 3 \u2192 4 · Twin Knives 4 \u2192 5',
            'Applies for the rest of the run'
          ];
        } else if (c.type === 'relic') {
          var RELIC_CONS = {
            emberHeart: ['Pyre BURN sigil: 5 \u2192 7 damage',
              'Every BURN chain hits harder'],
            frostbrand: ['Warden FROST root: intent \u22122',
              'Rooted intent 7 lands for 5'],
            stormCoil: ['SHOCK chain: 2 \u2192 3 damage',
              'Skirmisher sigils punish clusters'],
            wardstone: ['WARD sigil heal: 3 \u2192 6 HP',
              'Mender tiles become safe ground'],
            ironBoots: ['Heroes cannot be pushed',
              'Brute and Bellkeeper shoves fail'],
            bellRope: ['Skill block: +2 every time',
              'Shield Wall 6 \u2192 8 block'],
            cinderBoots: ['Ember tiles heal heroes +1',
              'No more 2-damage ember burns'],
            highBanner: ['High ground: +1 \u2192 +2 damage',
              'Every +1 DMG tile hits harder'],
            longArm: ['Ranged basics: +1 range',
              'Cinder Bolt reaches range 4'],
            secondWind: ['Once per map, a fallen hero',
              'rises again with 6 HP'],
            sigilInk: ['Sigil cap 12 \u2192 16',
              'Skills also paint your tile'],
            warDrum: ['First hero attack each round +2',
              'Opening Mace: 5 \u2192 7 damage'],
            shatterplate: ['Push-crash damage: 1 \u2192 3',
              'Shove foes into walls and allies'],
            longFuse: ['Sigil chains reach 8 directions',
              'Diagonals chain too, not just edges'],
            bloodLedger: ['First HP lost each round: +3 block',
              'The first wound pays for itself'],
            graveTithe: ['Every kill: killer gains 2 block',
              'Chain kills stack the tithe'],
            metronome: ['Once/round chain 2+: all cooldowns -1',
              'Every hero skill readies sooner'],
            vigilCandle: ['Wait grants 3 block',
              'Holding still is holding the line'],
            counterweight: ['Hero pushes shove 1 tile farther',
              'Mace push 1 \u2192 2, WARD shove 1 \u2192 2'],
            thornWard: ['Fully absorbed attack: attacker takes 2',
              'Block becomes a weapon'],
            pilgrimStep: ['Heroes move through enemy tiles',
              'Slip past the front line, never stop on a foe'],
            lodestone: ['First sprung sigil each round stays',
              'Held sigil cannot spring again that round'],
            anchorChain: ['Push crashes root the enemy',
              'Crash a foe into a wall: it cannot move next'],
            stillwater: ['Unmoved hero basic attacks +2',
              'Hold your tile, hit harder: Mace 5 \u2192 7']
          };
          consequence = (RELIC_CONS[c.relicId] || ['A permanent boon']).concat([
            'Relics owned ' + (s.relics || []).length + ' \u2192 ' +
              ((s.relics || []).length + 1)
          ]);
        }
        var RELIC_HERO_NOTE = {
          frostbrand: ['root: intent -2', '', '', ''],
          emberHeart: ['', 'BURN 5 \u2192 7', '', ''],
          stormCoil: ['', '', '', 'SHOCK 2 \u2192 3'],
          wardstone: ['', '', 'WARD heal 3 \u2192 6', ''],
          warDrum: ['team 1st +2', '\u2014', '\u2014', '\u2014'],
          bellRope: ['block +2', 'block +2', 'block +2', 'block +2'],
          ironBoots: ['no push', 'no push', 'no push', 'no push'],
          highBanner: ['high +2', 'high +2', 'high +2', 'high +2'],
          longArm: ['', 'range +1', 'range +1', ''],
          cinderBoots: ['ember +1', 'ember +1', 'ember +1', 'ember +1'],
          secondWind: ['revive 6', 'revive 6', 'revive 6', 'revive 6'],
          sigilInk: ['paints sigil', 'paints sigil', 'paints sigil',
            'paints sigil'],
          shatterplate: ['crash 3', 'crash 3', 'crash 3', 'crash 3'],
          longFuse: ['8-way chain', '8-way chain', '8-way chain',
            '8-way chain'],
          bloodLedger: ['1st wound +3 BLK', '1st wound +3 BLK',
            '1st wound +3 BLK', '1st wound +3 BLK'],
          graveTithe: ['kill +2 BLK', 'kill +2 BLK', 'kill +2 BLK',
            'kill +2 BLK'],
          metronome: ['chain 2+ cd -1', 'chain 2+ cd -1',
            'chain 2+ cd -1', 'chain 2+ cd -1'],
          vigilCandle: ['Wait +3 BLK', 'Wait +3 BLK', 'Wait +3 BLK',
            'Wait +3 BLK'],
          counterweight: ['push +1 tile', '\u2014', '\u2014', '\u2014'],
          thornWard: ['absorb \u2192 2 dmg', 'absorb \u2192 2 dmg',
            'absorb \u2192 2 dmg', 'absorb \u2192 2 dmg'],
          pilgrimStep: ['through foes', 'through foes',
            'through foes', 'through foes'],
          lodestone: ['sigil held', 'sigil held', 'sigil held',
            'sigil held'],
          anchorChain: ['crash roots', 'crash roots', 'crash roots',
            'crash roots'],
          stillwater: ['still: +2 dmg', 'still: +2 dmg', 'still: +2 dmg',
            'still: +2 dmg']
        };
        var heroRows = (s.party || []).map(function (pp, hi) {
          var now = Math.max(0, pp.hp);
          var after = now, note = '';
          if (c.type === 'heal') {
            after = Math.min(pp.maxHp, now + Math.ceil(pp.maxHp * 0.4));
            note = '+' + (after - now) + ' HP';
          } else if (c.type === 'maxhp') {
            after = Math.min(pp.maxHp + 3, now + 3);
            note = '+3 max HP';
          } else if (c.type === 'upgrade') {
            note = '+1 DMG';
          } else if (c.type === 'relic') {
            note = (RELIC_HERO_NOTE[c.relicId] || [])[hi] || '';
          }
          return { kind: pp.kind, name: heroDef(pp.kind).name || pp.kind,
            hp: now, maxHp: pp.maxHp, after: after, note: note };
        });
        return {
          heroRows: heroRows,
          id: c.id, name: c.name, desc: c.desc, relicId: c.relicId || null,
          icon: c.type === 'relic' ? 'relic' : c.type, stat: stat,
          consequence: consequence,
          tag: c.type === 'relic' ? 'Relic' : (c.type === 'heal' ? 'Rest' : 'Boon')
        };
      });
      ledger = {};
      var src = s.ledger || {};
      Object.keys(src).forEach(function (k) { ledger[k] = src[k]; });
      ledger.grade = s.grade;
      ledger.score = s.score;
    }
    var mapNames = null, mapObjectives = null, mapPreviews = null;
    if (L && L.MAPS) {
      mapNames = L.MAPS.map(function (m) { return m.name; });
      mapObjectives = L.MAPS.map(function (m) {
        return { rout: 'Rout', defend: 'Defend the bell', survive: 'Survive',
          gate: 'Reach the gate', boss: 'Slay the Bellkeeper' }[m.objective.type] ||
          m.objective.type;
      });
      mapPreviews = L.MAPS.map(function (m, mi) {
        var kinds = [];
        (m.enemies || []).forEach(function (e) {
          if (kinds.indexOf(e[0]) < 0) kinds.push(e[0]);
        });
        (m.reinforcements || []).forEach(function (r) {
          if (kinds.indexOf(r.kind) < 0 && kinds.length < 4) kinds.push(r.kind);
        });
        var detail = m.objective.type === 'defend'
          ? 'Hold ' + m.objective.rounds + ' rounds'
          : m.objective.type === 'survive'
            ? m.objective.rounds + ' rounds'
            : m.objective.type === 'boss' ? 'Tolls 66/33%'
              : '';
        return {
          kinds: kinds,
          detail: detail,
          reward: mi === L.MAPS.length - 1
            ? 'Final ledger' : 'Reward: pick 1 of 3'
        };
      });
    }
    var selStats = '', selPassive = '', selSigil = '';
    if (sel && sel.side === 'hero') {
      var def = heroDef(sel.kind);
      selStats = 'HP ' + sel.hp + '/' + sel.maxHp + ' · Block ' + sel.block +
        ' · Move ' + sel.move + '\nRange ' +
        (sel.range + ((s.relics || []).indexOf('longArm') >= 0 &&
          sel.range > 1 ? 1 : 0)) + ' · Damage ' + sel.dmg +
        (sel.moved ? ' · moved' : '') + (sel.acted ? ' · acted' : '');
      selPassive = def.passive
        ? def.passive.name + ': ' + def.passive.desc + '  ' + (def.sigilDesc || '')
        : (def.sigilDesc || '');
      selSigil = sel.element || def.element || '';
    } else if (sel) {
      selStats = 'HP ' + sel.hp + '/' + sel.maxHp + ' · Move ' + sel.move +
        '\nRange ' + sel.range + ' · Damage ' + sel.dmg;
      var contrib = null;
      forecastPerEnemy.forEach(function (pe) {
        if (pe.enemyId === sel.uid) contrib = pe;
      });
      var intentLine = 'Intent: none telegraphed.';
      if (sel.intent && sel.intent.type === 'attack') {
        var tgtName = sel.intent.targetId === 'bell' ? 'the bell'
          : ((unitById(sel.intent.targetId) || {}).name || 'a hero');
        intentLine = 'Intent: hits ' + tgtName + ' for exactly ' +
          (contrib && contrib.targets
            ? contrib.targets.reduce(function (sum, t) {
                return sum + (t.unitId === sel.intent.targetId ? t.dmg : 0);
              }, 0)
            : (contrib ? contrib.total : sel.intent.dmg)) +
          ' (forecast-simulated)' +
          (sel.intent.pull ? ', then pulls 1' : '') +
          (sel.intent.push ? ', then pushes ' + sel.intent.push : '') + '.';
      } else if (sel.intent) {
        intentLine = 'Intent: ' + sel.intent.type +
          ' — no damage telegraphed.';
      }
      selPassive = (enemyDef(sel.kind).desc || '') + ' ' + intentLine;
    }
    var canAttack = heroes().filter(function (u) { return !u.acted; });
    var movedWaiting = heroes().filter(function (u) {
      return u.moved && !u.acted;
    });
    var endTurnSub;
    if (phase() !== 'player') {
      endTurnSub = 'Enemies then act on their intents';
    } else if (!canAttack.length) {
      endTurnSub = 'All heroes done — enemies then act';
    } else {
      endTurnSub = (movedWaiting.length
        ? movedWaiting.map(function (u) { return u.name; }).join(', ') +
          ' moved · '
        : '') + canAttack.length + ' hero' +
        (canAttack.length === 1 ? '' : 'es') + ' can still attack';
    }
    var preview = computePreview();
    var movePreview = movePreviewFor();
    return {
      screen: G.screen,
      state: s,
      time: time,
      ui: {
        buttons: [],
        mouse: G.mouse,
        selectedId: G.selectedId,
        hover: G.screen === 'battle' ? G.hover : null,
        cursor: G.cursor,
        showCursor: G.showCursor && G.screen === 'battle',
        /* shotClean: staged shots show no move highlights / attack
           crosshair (suppressed here and flagged for render) */
        shotClean: !!shot,
        /* staged battle shots keep the real move-range overlay and
           attack target: screenshots must show moves and ranges */
        moves: G.moves,
        targets: G.targets,
        preview: preview,
        movePreview: movePreview,
        armedAction: G.armed,
        actions: actionsFor(sel),
        forecast: forecast,
        forecastPerEnemy: forecastPerEnemy,
        objectiveText: objectiveText(),
        mapName: s && s.mapName
          ? 'Battle ' + ((s.mapIndex || 0) + 1) + '/12 · ' + s.mapName +
            ' · Act ' + (s.act || 1)
          : '',
        selectedStats: selStats,
        selectedPassive: selPassive,
        selectedSigil: selSigil,
        selectedIsEnemy: !!(sel && sel.side === 'enemy'),
        coach: coachText(),
        coachRight: G.screen === 'battle'
          ? 'Tab hero · 1-5 actions · E end turn · H help · M mute'
          : 'H help · M mute',
        endTurnSub: endTurnSub,
        inputLocked: animating() || phase() !== 'player',
        help: G.help,
        muted: A ? A.isMuted() : false,
        hasSave: G.hasSave,
        saveSummary: G.saveSummary,
        cleared: [],
        mapIdx: s ? (phase() === 'campaign' ? s.nextMapIndex : s.mapIndex) : 0,
        mapNames: mapNames,
        mapObjectives: mapObjectives,
        mapPreviews: mapPreviews,
        party: party,
        relics: relics,
        rewardChoices: rewardChoices,
        rewardSub: s && s.mapName
          ? s.mapName + ' is quiet. One boon for the road ahead.'
          : null,
        /* next-battle preview so the reward pick is an informed
           decision, not a guess */
        nextBattle: (function () {
          if (!s || !L || !L.MAPS) return null;
          /* during the reward phase nextMapIndex still points at
             the battle just won; the next battle is mapIndex + 1 */
          var ni = s.phase === 'reward' ? (s.mapIndex || 0) + 1
            : s.nextMapIndex;
          if (typeof ni !== 'number' || ni < 0 || ni >= L.MAPS.length)
            return null;
          var m = L.MAPS[ni];
          return { label: 'NEXT \u2014 BATTLE ' + (ni + 1) + '/12 \u00b7 ' +
              m.name.toUpperCase(),
            detail: (m.objective && m.objective.desc) || '' };
        })(),
        ledger: ledger,
        /* staged lethal in shots; in play only a trial-run lethal */
        lethal: shot ? G.lethal
          : (preview && preview.lethal ? preview : null),
        ledgerMini: G.ledgerMini,
        dying: G.dying,
        hpGhosts: G.hpGhosts,
        helpText: 'Keys 1-5 pick actions (basic, 3 skills, Wait). ' +
          'Tab cycles heroes, E ends the turn, H help, M mute.',
        overrides: effectiveOverrides(time),
        flash: G.flash,
        hidden: G.hidden
      }
    };
  }

  /* ---------- animation queue ---------- */
  var ELEMENT_COLORS = {
    FROST: '#59e3ff', BURN: '#ff7a2a', SHOCK: '#ffe14d', WARD: '#4ade80'
  };
  function tilePx(x, y) { return R.tileCenter(x, y); }
  function eventTile(ev) {
    if (typeof ev.x === 'number') return { x: ev.x, y: ev.y };
    var u = unitById(ev.unitId);
    if (u) return { x: u.x, y: u.y };
    var c = G.posCache[ev.unitId];
    return c ? { x: c.x, y: c.y } : { x: 4, y: 3 };
  }
  function eventDuration(ev) {
    if (reducedMotion) return 0.03;
    switch (ev.type) {
      case 'move': return 0.16 + 0.11 * ((ev.path || []).length || 1);
      case 'push': case 'pull': return 0.34;
      case 'attack': return 0.34;
      case 'skill': return 0.32;
      case 'damage': return 0.3;
      case 'death': return 0.4;
      case 'sigilTrigger': return 0.42;
      case 'chain': return 0.36;
      case 'toll': return 0.8;
      case 'spawn': return 0.42;
      case 'phase': return 0.3;
      case 'activation': return 0.16;
      case 'rage': case 'enrage': case 'snowball': return 0.45;
      case 'cleanse': case 'backdraft': return 0.38;
      case 'swap': case 'swapStep': return 0.38;
      case 'chainImmune': case 'unchained': case 'immune':
      case 'chainProof':
      case 'chainProof': case 'detonate': return 0.32;
      case 'shatter': case 'shatterplate': return 0.3;
      case 'bloodLedger': case 'graveTithe': case 'metronome':
      case 'thornWard':
      case 'vigil': case 'vigilCandle': case 'longFuse': return 0.28;
      case 'heal': case 'block': return 0.24;
      case 'emberPaint': case 'pushImmune': case 'intentWeakened':
      case 'spawnDelayed': case 'spawnDropped': return 0.18;
      case 'objective': case 'victory': case 'defeat': return 0.7;
      case 'invalid': case 'wait': case 'sigilFade': case 'telegraph':
      case 'sigilOverwrite':
        return 0.05;
      default: return 0.2;
    }
  }

  /* ---------- feel helpers (overlay fx drawn by main after render) -- */
  function startHitStop(seconds, shakeMag) {
    if (reducedMotion) return;
    G.hitStop = Math.max(G.hitStop, seconds);
    if (shakeMag) G.pendingShake = Math.max(G.pendingShake, shakeMag);
  }
  function spawnDirectional(px, py, dirX, dirY, color, n) {
    if (reducedMotion) return;
    var base = Math.atan2(dirY, dirX);
    for (var i = 0; i < n; i++) {
      var a = base + (Math.random() - 0.5) * 1.1;
      var v = 150 + Math.random() * 220;
      G.fxParticles.push({ x: px, y: py - 24, vx: Math.cos(a) * v,
        vy: Math.sin(a) * v - 70, life: 0,
        ttl: 0.32 + Math.random() * 0.3, r: 1.8 + Math.random() * 2.6,
        color: color });
    }
    if (G.fxParticles.length > 260) {
      G.fxParticles.splice(0, G.fxParticles.length - 260);
    }
  }
  function spawnArc(x0, y0, x1, y1, color) {
    if (reducedMotion) return;
    var pts = [];
    var segs = 7;
    for (var i = 0; i <= segs; i++) {
      var f = i / segs;
      var jitter = (i === 0 || i === segs) ? 0
        : (Math.random() - 0.5) * 26;
      pts.push({ x: x0 + (x1 - x0) * f + jitter,
        y: y0 + (y1 - y0) * f - 30 - Math.sin(f * Math.PI) * 26 + jitter });
    }
    G.fxArcs.push({ pts: pts, life: 0, ttl: 0.34, color: color });
  }
  function playEventFx(ev) {
    var t = eventTile(ev);
    var c = tilePx(t.x, t.y);
    var u = unitById(ev.unitId);
    var side = u ? u.side : (G.posCache[ev.unitId] || {}).side;
    var elColor = ELEMENT_COLORS[ev.element] || '#ffb02e';
    switch (ev.type) {
      case 'attack':
        if (A) A.play('hit');
        R.burst(c.x, c.y - 20, '#ffd98a', 8, 150);
        break;
      case 'damage': {
        G.flash[ev.unitId] = nowSec() + 0.28;
        var victim = unitById(ev.unitId);
        if (victim && (ev.hpDamage || 0) > 0) {
          G.hpGhosts[ev.unitId] = {
            fromHp: (ev.hp != null ? ev.hp : victim.hp) + ev.hpDamage,
            toHp: ev.hp != null ? ev.hp : victim.hp,
            maxHp: victim.maxHp, t: 0, ttl: 0.85,
            x: t.x, y: t.y, boss: victim.kind === 'bellkeeper' };
        }
        var srcPos = ev.sourceId && G.posCache[ev.sourceId];
        var dirX = srcPos ? Math.sign(t.x - srcPos.x) : 1;
        var dirY = srcPos ? Math.sign(t.y - srcPos.y) : 0;
        if (!dirX && !dirY) dirX = 1;
        spawnDirectional(c.x, c.y, dirX, dirY,
          side === 'hero' ? '#ff5c7a' : '#ffb02e',
          ev.amount >= 8 ? 22 : 13);
        if (ev.absorbed > 0 && ev.hpDamage === 0) {
          R.floater(c.x, c.y - 58, 'BLOCKED', '#7dd3fc', false);
          if (A) A.play('block');
        } else {
          R.floater(c.x, c.y - 62, '-' + ev.amount,
            side === 'hero' ? '#ff5c7a' : '#ffd23e', ev.amount >= 8);
          R.burst(c.x, c.y - 26, side === 'hero' ? '#ff5c7a' : '#ffb02e', 14, 210);
          if (A) A.play(ev.amount >= 8 ? 'heavyHit' : 'hit');
          if (ev.amount >= 8) startHitStop(0.075, 4.5);
          else if (side === 'hero') R.shakeIt(3.5);
        }
        break;
      }
      case 'heal':
        if (ev.amount > 0) {
          R.floater(c.x, c.y - 58, '+' + ev.amount, '#4ade80', false);
          R.burst(c.x, c.y - 24, '#4ade80', 12, 130);
          if (A) A.play('heal');
        }
        break;
      case 'block':
        R.floater(c.x, c.y - 58, '+' + ev.amount + ' BLK', '#7dd3fc', false);
        if (A) A.play('block');
        break;
      case 'sigilPaint':
        R.burst(c.x, c.y + 8, elColor, 10, 120);
        if (A) A.play('paint');
        break;
      case 'sigilTrigger':
        R.burst(c.x, c.y - 16, elColor, 30, 280);
        R.floater(c.x, c.y - 74, String(ev.element || 'SIGIL'), elColor, true);
        R.shakeIt(4);
        if (A) A.play('sigil');
        break;
      case 'chain': {
        G.chainCount += 1;
        if (typeof ev.fromX === 'number') {
          var fromC = tilePx(ev.fromX, ev.fromY);
          spawnArc(fromC.x, fromC.y, c.x, c.y, elColor);
        }
        startHitStop(0.06, 3.5);
        R.burst(c.x, c.y - 16, elColor, 24, 250);
        R.floater(c.x, c.y - 78,
          'CHAIN x' + (G.chainCount + 1) + ' -' + (ev.dmg || 2),
          '#ffd23e', true);
        if (A) A.play('chain', { count: 2 + G.chainCount });
        break;
      }
      case 'death':
        if (G.dying[ev.unitId]) G.dying[ev.unitId].started = true;
        R.burst(c.x, c.y - 26, side === 'hero' ? '#ff5c7a' : '#c9d4ea', 34, 300);
        spawnDirectional(c.x, c.y, side === 'hero' ? -1 : 1, -0.4,
          side === 'hero' ? '#ff5c7a' : '#c9d4ea', 20);
        R.floater(c.x, c.y - 80, side === 'hero' ? 'DOWN!' : 'SLAIN',
          side === 'hero' ? '#ff5c7a' : '#ffffff', true);
        startHitStop(0.09, 5);
        if (A) A.play('death');
        break;
      case 'push':
        R.burst(c.x, c.y + 16, 'rgba(200,190,170,0.9)', 8, 110);
        if (A) A.play('push');
        break;
      case 'lodestone':
        R.floater(c.x, c.y - 66, 'LODESTONE HELD', '#93c5fd', false);
        R.burst(c.x, c.y + 8, '#93c5fd', 12, 130);
        if (A) A.play('block');
        break;
      case 'crash':
        R.floater(c.x, c.y - 62, 'CRASH', '#ffb02e', false);
        R.shakeIt(4);
        if (A) A.play('heavyHit');
        break;
      case 'root': R.floater(c.x, c.y - 66, 'ROOTED', '#59e3ff', false); break;
      case 'stun': R.floater(c.x, c.y - 66, 'STUNNED', '#ffe14d', false); break;
      case 'burn': R.floater(c.x, c.y - 66, 'BURNING', '#ff7a2a', false); break;
      case 'curse': R.floater(c.x, c.y - 66, 'HEXED', '#ff2e88', false); break;
      case 'burnTick':
        R.floater(c.x, c.y - 62, 'BURN -' + ev.amount, '#ff7a2a', false);
        break;
      case 'blockStripped':
        R.floater(c.x, c.y - 62, 'BLOCK STRIPPED', '#ff2e88', false);
        break;
      case 'bellDamage': {
        var bell = findBellTile();
        var bc = bell ? tilePx(bell.x, bell.y) : c;
        R.floater(bc.x, bc.y - 66, 'BELL -' + ev.amount, '#ffd23e', true);
        R.shakeIt(5);
        if (A) A.play('heavyHit');
        break;
      }
      case 'toll':
        R.shakeIt(15);
        R.floater(444, 240, 'THE BELL TOLLS', '#ffd23e', true);
        if (A) A.play('toll');
        break;
      case 'spawn':
        delete G.hidden[ev.unitId];
        R.burst(c.x, c.y - 20, '#ff2e88', 22, 220);
        R.floater(c.x, c.y - 72,
          String((enemyDef(ev.kind).name || ev.kind || 'FOE')).toUpperCase() + '!',
          '#ff8fb8', false);
        if (A) A.play('spawn');
        break;
      case 'telegraph':
        R.floater(c.x, c.y - 58, 'INCOMING', '#ff8fb8', false);
        break;
      case 'whiff':
        R.floater(c.x, c.y - 66, 'WHIFF', '#9aa7bf', false);
        if (A) A.play('cancel');
        break;
      case 'skill':
        if (ev.name) R.floater(c.x, c.y - 78, ev.name.toUpperCase(), '#ffe1a1', false);
        if (A) A.play('select');
        break;
      case 'secondWind':
        R.floater(c.x, c.y - 78, 'SECOND WIND!', '#4ade80', true);
        if (A) A.play('heal');
        break;
      case 'swift': R.floater(c.x, c.y - 66, 'SWIFT +MOVE', '#c084fc', false); break;
      case 'sigilOverwrite':
        R.floater(c.x, c.y - 66, String(ev.element || 'SIGIL') + ' OVERWRITTEN', '#9aa7bf', false);
        break;
      case 'warDrum': R.floater(c.x, c.y - 66, 'WAR DRUM +2', '#ffb02e', false); break;
      case 'stillwater': R.floater(c.x, c.y - 66, 'STILLWATER +2', '#38bdf8', false); break;
      case 'anchorRoot':
        R.floater(c.x, c.y - 72, 'ANCHORED — ROOTED', '#cbd5e1', true);
        if (A) A.play('push');
        break;
      case 'objective':
        R.floater(444, 300, 'OBJECTIVE COMPLETE', '#ffd23e', true);
        if (A) A.play('reward');
        break;
      case 'victory': if (A) A.play('victory'); break;
      case 'defeat': if (A) A.play('defeat'); break;
      case 'reward': if (A) A.play('reward'); break;
      case 'phase':
        if (ev.phase === 'enemy' && A) A.play('endturn');
        break;
      case 'activation':
        G.flash[ev.unitId] = nowSec() + 0.22;
        break;
      case 'move': if (A) A.play('step'); break;
      case 'pull':
        R.floater(c.x, c.y - 72, 'CHAINED!', '#c9d4ea', true);
        spawnDirectional(c.x, c.y, -1, 0, '#c9d4ea', 12);
        if (A) A.play('push');
        break;
      case 'rage': case 'enrage': case 'snowball':
        R.floater(c.x, c.y - 76,
          'RAGE +2 DMG' + (ev.rageStacks ? ' (' + ev.rageStacks + '/2)' : ''),
          '#ff5c7a', true);
        R.burst(c.x, c.y - 30, '#ff5c7a', 20, 240);
        startHitStop(0.06, 4);
        if (A) A.play('heavyHit');
        break;
      case 'chainImmune': case 'unchained': case 'immune':
        R.floater(c.x, c.y - 70, 'UNCHAINED', '#c084fc', false);
        if (A) A.play('block');
        break;
      case 'cleanse':
        R.floater(c.x, c.y - 70, 'CLEANSED', '#4ade80', false);
        R.burst(c.x, c.y - 26, '#4ade80', 16, 160);
        if (A) A.play('heal');
        break;
      case 'swap': case 'swapStep':
        R.floater(c.x, c.y - 72, 'SWAP STEP', '#c084fc', false);
        R.burst(c.x, c.y - 24, '#c084fc', 14, 180);
        if (A) A.play('paint');
        break;
      case 'detonate':
        R.burst(c.x, c.y - 16, elColor, 30, 280);
        R.floater(c.x, c.y - 74, 'DETONATE', elColor, true);
        startHitStop(0.06, 3.5);
        if (A) A.play('sigil');
        break;
      case 'backdraft':
        R.floater(c.x, c.y - 72, 'BACKDRAFT', '#ff7a2a', true);
        spawnDirectional(c.x, c.y, 1, 0, '#ff7a2a', 18);
        if (A) A.play('sigil');
        break;
      case 'bloodLedger':
        R.floater(c.x, c.y - 70, 'BLOOD LEDGER +3 BLK', '#ff8fb8', false);
        break;
      case 'graveTithe':
        R.floater(c.x, c.y - 70, 'GRAVE TITHE +2 BLK', '#c9d4ea', false);
        break;
      case 'vigil': case 'vigilCandle':
        R.floater(c.x, c.y - 70, 'VIGIL +3 BLK', '#ffe1a1', false);
        break;
      case 'thornWard':
        R.floater(c.x, c.y - 70, 'THORN WARD -2', '#7ee787', false);
        if (A) A.play('sigil');
        break;
      case 'metronome':
        R.floater(c.x, c.y - 70, 'METRONOME CD -1', '#ffe14d', false);
        if (A) A.play('chain', { count: 3 });
        break;
      case 'shatter': case 'shatterplate':
        R.floater(c.x, c.y - 70, 'SHATTERPLATE', '#ffb02e', false);
        spawnDirectional(c.x, c.y, 1, 0.3, '#ffb02e', 14);
        break;
      case 'longFuse':
        R.floater(c.x, c.y - 70, 'LONG FUSE', '#ffe14d', false);
        break;
      case 'pushImmune':
        R.floater(c.x, c.y - 66, 'IRON BOOTS', '#7dd3fc', false);
        break;
      case 'intentWeakened':
        R.floater(c.x, c.y - 66, 'INTENT -2', '#59e3ff', false);
        break;
      case 'emberPaint':
        R.burst(c.x, c.y + 6, '#ff7a2a', 8, 110);
        break;
      case 'spawnDelayed':
        R.floater(c.x, c.y - 60, 'DELAYED', '#ff8fb8', false);
        break;
      case 'spawnDropped':
        R.floater(c.x, c.y - 60, 'NO ROOM', '#9aa7bf', false);
        break;
      case 'rewardChosen': if (A) A.play('reward'); break;
      default:
        /* unknown proc events from newer logic still read on screen */
        if (ev.name && ev.unitId) {
          R.floater(c.x, c.y - 70, String(ev.name).toUpperCase(),
            '#ffe1a1', false);
        }
        break;
    }
  }
  function findBellTile() {
    var rows = (G.state && G.state.terrain) || [];
    for (var y = 0; y < rows.length; y++) {
      var x = String(rows[y]).indexOf('B');
      if (x >= 0) return { x: x, y: y };
    }
    return null;
  }
  function enqueue(events, cb) {
    events = (events || []).filter(function (ev) { return ev && ev.type; });
    if (!events.length) { if (cb) cb(); return; }
    /* Pre-position movers at their first from-tile and hide spawns, so the
       already-final state does not teleport while events play. */
    var seenMove = {};
    events.forEach(function (ev) {
      if ((ev.type === 'move' || ev.type === 'push' || ev.type === 'pull' ||
          ev.type === 'swap' || ev.type === 'swapStep') && ev.from &&
          !seenMove[ev.unitId]) {
        seenMove[ev.unitId] = true;
        G.overrides[ev.unitId] = tilePx(ev.from.x, ev.from.y);
      }
      if (ev.type === 'swap' && ev.targetId && ev.to && !seenMove[ev.targetId]) {
        seenMove[ev.targetId] = true;
        G.overrides[ev.targetId] = tilePx(ev.to.x, ev.to.y);
      }
      if (ev.type === 'spawn') G.hidden[ev.unitId] = true;
      if (ev.type === 'death') {
        /* state is already final (alive=false); register the corpse so
           render can keep drawing it until the death event plays */
        var du = unitById(ev.unitId);
        var dc = G.posCache[ev.unitId] || {};
        G.dying[ev.unitId] = {
          kind: ev.kind || (du && du.kind) || dc.kind,
          side: ev.side || (du && du.side) || dc.side,
          x: typeof ev.x === 'number' ? ev.x : dc.x,
          y: typeof ev.y === 'number' ? ev.y : dc.y,
          t: 0, ttl: 0.4, started: false, alpha: 1, rot: 0 };
      }
    });
    G.chainCount = 0;
    G.queue.push({ events: events, cb: cb || null, idx: 0 });
  }
  function restorePreposition(job, uid) {
    /* if a later event in this job moves uid, put its override back at
       that move's from-tile instead of teleporting to the final tile */
    for (var i = job.idx; i < job.events.length; i++) {
      var e = job.events[i];
      if (e.unitId === uid && e.from &&
          (e.type === 'move' || e.type === 'push' || e.type === 'pull' ||
           e.type === 'swap' || e.type === 'swapStep')) {
        G.overrides[uid] = tilePx(e.from.x, e.from.y);
        return;
      }
    }
    delete G.overrides[uid];
  }
  function updateAnimation(dt) {
    /* hit-stop: freeze the queue briefly, then release the shake.
       Click-to-speed (animSpeed 3) shortens it like everything else. */
    if (G.hitStop > 0) {
      G.hitStop -= dt * G.animSpeed;
      if (G.hitStop <= 0 && G.pendingShake) {
        if (R) R.shakeIt(G.pendingShake);
        G.pendingShake = 0;
      }
      return;
    }
    if (!G.anim) {
      var job = G.queue[0];
      if (!job) { G.animSpeed = 1; return; }
      if (job.idx >= job.events.length) {
        G.queue.shift();
        G.overrides = {};
        G.hidden = {};
        G.dying = {};
        if (job.cb) job.cb();
        return;
      }
      var ev = job.events[job.idx++];
      G.anim = { ev: ev, t: 0, dur: eventDuration(ev), job: job };
      playEventFx(ev);
      if (ev.type === 'move' || ev.type === 'push' || ev.type === 'pull' ||
          ev.type === 'swap' || ev.type === 'swapStep') {
        var pts = [ev.from].concat(ev.path && ev.path.length ? ev.path : [ev.to]);
        G.anim.points = pts.filter(Boolean).map(function (p) {
          return tilePx(p.x, p.y);
        });
        if (ev.type === 'swap' && ev.targetId && ev.from && ev.to) {
          G.anim.targetPoints = [tilePx(ev.to.x, ev.to.y),
            tilePx(ev.from.x, ev.from.y)];
        }
      }
    }
    var anim = G.anim;
    anim.t += dt * G.animSpeed;
    var frac = anim.dur > 0 ? Math.min(1, anim.t / anim.dur) : 1;
    var ev2 = anim.ev;
    if (anim.points && anim.points.length > 1) {
      var segFloat = frac * (anim.points.length - 1);
      var seg = Math.min(anim.points.length - 2, Math.floor(segFloat));
      var segFrac = segFloat - seg;
      var a = anim.points[seg], b = anim.points[seg + 1];
      var ease = segFrac * segFrac * (3 - 2 * segFrac);
      if (anim.targetPoints) {
        var ta = anim.targetPoints[0], tb = anim.targetPoints[1];
        G.overrides[ev2.targetId] = {
          x: ta.x + (tb.x - ta.x) * ease,
          y: ta.y + (tb.y - ta.y) * ease - Math.sin(segFrac * Math.PI) * 7,
          rot: 0, sx: 1, sy: 1.03 };
      }
      G.overrides[ev2.unitId] = {
        x: a.x + (b.x - a.x) * ease,
        y: a.y + (b.y - a.y) * ease - Math.sin(segFrac * Math.PI) * 7,
        /* lean into the travel direction, stretch a touch */
        rot: reducedMotion ? 0 : Math.max(-0.09,
          Math.min(0.09, (b.x - a.x) * 0.0012)),
        sx: 1, sy: reducedMotion ? 1 : 1.03
      };
    } else if (!reducedMotion && ev2.unitId &&
        (ev2.type === 'attack' || ev2.type === 'skill')) {
      /* anticipation pull-back, then lunge toward the target, settle */
      var actor = unitById(ev2.unitId);
      var home = actor ? tilePx(actor.x, actor.y)
        : (G.posCache[ev2.unitId]
          ? tilePx(G.posCache[ev2.unitId].x, G.posCache[ev2.unitId].y)
          : null);
      var tgtUnit = ev2.targetId ? unitById(ev2.targetId) : null;
      var tgt = tgtUnit ? tilePx(tgtUnit.x, tgtUnit.y)
        : (typeof ev2.x === 'number' ? tilePx(ev2.x, ev2.y) : null);
      if (home && tgt && (tgt.x !== home.x || tgt.y !== home.y)) {
        var dx = tgt.x - home.x, dy = tgt.y - home.y;
        var dist = Math.sqrt(dx * dx + dy * dy) || 1;
        var reach = Math.min(34, dist * 0.38);
        var off;
        if (frac < 0.32) {           /* wind up */
          var w = frac / 0.32;
          off = -11 * (w * w);
        } else if (frac < 0.62) {    /* strike */
          var k = (frac - 0.32) / 0.3;
          off = -11 + (reach + 11) * (1 - Math.pow(1 - k, 3));
        } else {                     /* recover */
          var r = (frac - 0.62) / 0.38;
          off = reach * (1 - r * r * (3 - 2 * r));
        }
        G.overrides[ev2.unitId] = {
          x: home.x + dx / dist * off,
          y: home.y + dy / dist * off,
          rot: Math.max(-0.12, Math.min(0.12, dx / dist * off * 0.004)),
          sx: 1 + Math.max(0, off) * 0.002, sy: 1 - Math.max(0, off) * 0.0015,
          face: dx < 0 ? -1 : 1
        };
      } else if (home) {             /* self skill: swell pulse */
        var pulse = Math.sin(frac * Math.PI);
        G.overrides[ev2.unitId] = { x: home.x, y: home.y - pulse * 4,
          sx: 1 + pulse * 0.1, sy: 1 + pulse * 0.12, rot: 0 };
      }
    } else if (!reducedMotion && ev2.unitId &&
        (ev2.type === 'damage' || ev2.type === 'crash' ||
         ev2.type === 'sigilTrigger')) {
      /* victim squash, decaying over the event */
      var victim = unitById(ev2.unitId);
      var vt = eventTile(ev2);
      var vc = tilePx(vt.x, vt.y);
      var sq = Math.sin(Math.min(1, frac * 1.15) * Math.PI);
      if (victim || ev2.type === 'damage') {
        G.overrides[ev2.unitId] = { x: vc.x, y: vc.y + sq * 3,
          sx: 1 + sq * 0.16, sy: 1 - sq * 0.15, rot: sq * 0.05 };
      }
    } else if (ev2.type === 'death' && ev2.unitId) {
      /* 0.4s topple + fade (render applies rot/alpha via ui.dying and
         the override; main also draws a fading ring in the overlay) */
      var dtile = eventTile(ev2);
      var dc2 = tilePx(dtile.x, dtile.y);
      var fall = reducedMotion ? 1 : frac * frac;
      var dirSign = ev2.side === 'hero' ? -1 : 1;
      G.overrides[ev2.unitId] = { x: dc2.x + dirSign * fall * 16,
        y: dc2.y + fall * 10, rot: dirSign * fall * 1.25,
        alpha: 1 - frac, sx: 1, sy: 1 - fall * 0.25 };
      if (G.dying[ev2.unitId]) {
        G.dying[ev2.unitId].t = frac * 0.4;
        G.dying[ev2.unitId].alpha = 1 - frac;
        G.dying[ev2.unitId].rot = dirSign * fall * 1.25;
      }
    }
    if (frac >= 1) {
      if (ev2.unitId && (anim.points || ev2.type === 'attack' ||
          ev2.type === 'skill' || ev2.type === 'damage' ||
          ev2.type === 'crash' || ev2.type === 'sigilTrigger' ||
          ev2.type === 'death')) {
        restorePreposition(anim.job, ev2.unitId);
        if (anim.targetPoints && ev2.targetId) {
          restorePreposition(anim.job, ev2.targetId);
        }
      }
      if (ev2.type === 'death') delete G.dying[ev2.unitId];
      G.anim = null;
    }
  }

  /* overlay fx main draws itself after render: directional particles,
     chain arcs, HP ghosts, dying rings, preview chip, move ghost.
     These do not depend on render support; squash/rot/alpha ride the
     overrides for render to apply to the figures. */
  function drawOverlay(dt, ui) {
    var frozen = G.hitStop > 0 ? 0.12 : 1;
    var step = dt * frozen;
    var i, p;
    for (i = G.fxParticles.length - 1; i >= 0; i--) {
      p = G.fxParticles[i];
      p.life += step;
      if (p.life >= p.ttl) { G.fxParticles.splice(i, 1); continue; }
      p.x += p.vx * step; p.y += p.vy * step;
      p.vy += 460 * step; p.vx *= (1 - 2.4 * step);
      ctx.globalAlpha = 1 - p.life / p.ttl;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x, p.y, p.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    for (i = G.fxArcs.length - 1; i >= 0; i--) {
      var arc = G.fxArcs[i];
      arc.life += step;
      if (arc.life >= arc.ttl) { G.fxArcs.splice(i, 1); continue; }
      var af = 1 - arc.life / arc.ttl;
      ctx.save();
      ctx.globalAlpha = af;
      ctx.strokeStyle = arc.color;
      ctx.lineWidth = 3.4;
      ctx.shadowColor = arc.color;
      ctx.shadowBlur = 12;
      ctx.beginPath();
      arc.pts.forEach(function (pt, pi) {
        if (pi === 0) ctx.moveTo(pt.x, pt.y);
        else ctx.lineTo(pt.x, pt.y);
      });
      ctx.stroke();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.3;
      ctx.stroke();
      ctx.restore();
    }
    /* HP ghost: white segment draining from pre-hit HP to current */
    Object.keys(G.hpGhosts).forEach(function (uid) {
      var g = G.hpGhosts[uid];
      g.t += dt;
      if (g.t >= g.ttl) { delete G.hpGhosts[uid]; return; }
      var c = tilePx(g.x, g.y);
      var barW = g.boss ? 150 : 78;
      var barX = c.x - barW / 2;
      var barY = c.y + 38 + (g.boss ? 17 : 12);
      var barH = g.boss ? 17 : 11;
      var drain = g.fromHp + (g.toHp - g.fromHp) *
        Math.min(1, g.t / (g.ttl * 0.75));
      var x0 = barX + barW * Math.max(0, g.toHp) / g.maxHp;
      var x1 = barX + barW * Math.max(0, drain) / g.maxHp;
      if (x1 > x0) {
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillRect(x0, barY, x1 - x0, barH);
      }
    });
    /* dying ring + cross, fading with the topple */
    Object.keys(G.dying).forEach(function (uid) {
      var d = G.dying[uid];
      if (!d.started || typeof d.x !== 'number') return;
      var c = tilePx(d.x, d.y);
      ctx.save();
      ctx.globalAlpha = Math.max(0, d.alpha != null ? d.alpha : 1) * 0.8;
      ctx.strokeStyle = d.side === 'hero' ? '#ff5c7a' : '#c9d4ea';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(c.x, c.y + 40, 38, 12, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.beginPath();
      ctx.moveTo(c.x - 13, c.y - 52); ctx.lineTo(c.x + 13, c.y - 26);
      ctx.moveTo(c.x + 13, c.y - 52); ctx.lineTo(c.x - 13, c.y - 26);
      ctx.stroke();
      ctx.restore();
    });
    if (!ui) return;
    /* move ghost: path dots + sigil diamond on the landing tile */
    if (ui.movePreview) {
      var mp = ui.movePreview;
      var elColor = ELEMENT_COLORS[mp.element] || '#ffb02e';
      ctx.save();
      mp.path.forEach(function (pt, pi) {
        if (pi === 0) return;
        var c = tilePx(pt.x, pt.y);
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.beginPath();
        ctx.arc(c.x, c.y + 30, pi === mp.path.length - 1 ? 5 : 3.6,
          0, Math.PI * 2);
        ctx.fill();
      });
      var lc = tilePx(mp.x, mp.y);
      ctx.strokeStyle = elColor;
      ctx.lineWidth = 3;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(lc.x, lc.y - 30); ctx.lineTo(lc.x + 30, lc.y);
      ctx.lineTo(lc.x, lc.y + 30); ctx.lineTo(lc.x - 30, lc.y);
      ctx.closePath();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 0.3;
      ctx.fillStyle = elColor;
      ctx.fill();
      ctx.globalAlpha = 1;
      if (mp.element) {
        ctx.font = '900 12px "Segoe UI", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.lineWidth = 4;
        ctx.strokeStyle = 'rgba(5,6,12,0.9)';
        ctx.strokeText(mp.label || (mp.element + ' SIGIL'), lc.x, lc.y + 44);
        ctx.fillStyle = elColor;
        ctx.fillText(mp.label || (mp.element + ' SIGIL'), lc.x, lc.y + 44);
      }
      ctx.restore();
    }
    /* non-lethal preview chip (lethal gets the render banner+chips) */
    if (ui.preview && !ui.preview.lethal) {
      var pv = ui.preview;
      var pc = tilePx(pv.x, pv.y);
      var label = pv.text + (pv.sub ? '  ·  ' + pv.sub : '');
      ctx.save();
      ctx.font = '900 15px "Segoe UI", system-ui, sans-serif';
      var tw = ctx.measureText(label).width + 26;
      var cxp = Math.max(tw / 2 + 6, Math.min(848 - tw / 2, pc.x));
      var cyp = Math.max(76, pc.y - 104);
      ctx.fillStyle = 'rgba(12,9,6,0.92)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(cxp - tw / 2, cyp - 15, tw, 30, 15);
      else ctx.rect(cxp - tw / 2, cyp - 15, tw, 30);
      ctx.fill();
      ctx.strokeStyle = pv.healTotal > 0 && !pv.total ? '#4ade80' : '#ffb02e';
      ctx.lineWidth = 2.2;
      ctx.stroke();
      ctx.fillStyle = '#ffffff';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, cxp, cyp + 0.5);
      ctx.restore();
    }
  }

  /* ---------- actions ---------- */
  function checkDanger() {
    if (!A) return;
    var danger = heroes().some(function (u) { return u.hp <= u.maxHp * 0.25; });
    A.setDanger(danger && G.screen === 'battle');
  }
  function adoptState(newState, events, cb) {
    setState(newState);
    refreshPosCache();
    save();
    enqueue(events, function () {
      syncScreen();
      afterActionSelection();
      checkDanger();
      if (cb) cb();
    });
    syncScreen();
  }
  function doAction(action, cb) {
    if (!L || !G.state || animating()) return false;
    var res;
    try { res = L.applyAction(G.state, action); } catch (e) { return false; }
    var invalid = (res.events || []).filter(function (ev) {
      return ev.type === 'invalid';
    })[0];
    if (invalid) {
      say(invalid.reason || 'That action is not available.');
      if (A) A.play('error');
      return false;
    }
    G.armed = null;
    adoptState(res.state, res.events, cb);
    return true;
  }
  function armAction(id) {
    var sel = unitById(G.selectedId);
    if (!sel || sel.side !== 'hero' || animating() || phase() !== 'player') return;
    if (id === 'wait') {
      doAction({ type: 'wait', unitId: sel.uid });
      return;
    }
    if (id === 'basic') {
      var targets = [];
      try { targets = L.legalTargets(G.state, sel.uid, 'basic') || []; }
      catch (e) { targets = []; }
      if (!targets.length) {
        say(sel.name + ' has no target in range. Move closer first.');
        if (A) A.play('error');
        return;
      }
      G.armed = 'basic';
      refreshHighlights();
      if (A) A.play('ui');
      return;
    }
    var sk = skillDef(id);
    if (sk.target === 'self') {
      doAction({ type: 'skill', unitId: sel.uid, skillId: id,
        x: sel.x, y: sel.y, targetId: sel.uid });
      return;
    }
    var skillTargets = [];
    try { skillTargets = L.legalTargets(G.state, sel.uid, id) || []; }
    catch (e) { skillTargets = []; }
    if (!skillTargets.length) {
      say((sk.name || id) + ' has no valid target right now.');
      if (A) A.play('error');
      return;
    }
    G.armed = id;
    refreshHighlights();
    if (A) A.play('ui');
  }
  function endTurn() {
    if (!L || !G.state || animating() || phase() !== 'player') return;
    G.armed = null;
    var res;
    try { res = L.endPlayerPhase(G.state); } catch (e) { return; }
    var invalid = (res.events || []).some(function (ev) {
      return ev.type === 'invalid';
    });
    if (invalid) return;
    setState(res.state);
    refreshPosCache();
    save();
    enqueue(res.events, stepEnemies);
  }
  function stepEnemies() {
    if (!G.state || phase() !== 'enemy') { finishEnemyPhase(); return; }
    var res;
    try { res = L.enemyStep(G.state); } catch (e) { finishEnemyPhase(); return; }
    setState(res.state);
    refreshPosCache();
    save();
    enqueue(res.events, function () {
      if (phase() === 'enemy' && !res.done) stepEnemies();
      else finishEnemyPhase();
    });
  }
  function finishEnemyPhase() {
    syncScreen();
    if (phase() === 'player') {
      var first = actionableHeroes()[0];
      if (first) select(first.uid, true);
      say('Round ' + G.state.round + ' — read the new intents, then strike.', 3);
      if (A) A.play('newround');
    }
    checkDanger();
    save();
  }
  function waitAll() {
    if (animating() || phase() !== 'player') return;
    var remaining = actionableHeroes();
    if (!remaining.length) { endTurn(); return; }
    var u = remaining[0];
    doAction({ type: 'wait', unitId: u.uid }, function () {
      if (phase() === 'player') waitAll();
    });
  }

  /* ---------- flow ---------- */
  function newRun() {
    if (!L) return;
    var seed = (Date.now() % 2147483647) >>> 0;
    setState(L.startBattle(L.createRun(seed), 0));
    G.screen = 'battle';
    G.lethal = null;
    G.ledgerMini = null;
    refreshPosCache();
    var first = actionableHeroes()[0];
    if (first) select(first.uid, true);
    say('Battle 1: ' + G.state.mapName + '. ' +
      (G.state.objective ? G.state.objective.desc : ''), 4);
    save();
    checkDanger();
    if (A) A.play('newround');
  }
  function continueRun() {
    var state = loadSave();
    if (!state) { newRun(); return; }
    setState(state);
    G.screen = screenForPhase();
    refreshPosCache();
    var first = actionableHeroes()[0];
    if (first) select(first.uid, true);
    if (phase() === 'enemy') stepEnemies();
    checkDanger();
  }
  function enterBattle() {
    if (!L || !G.state) return;
    if (phase() === 'player' || phase() === 'enemy') {
      G.screen = 'battle';
      refreshHighlights();
      return;
    }
    if (phase() !== 'campaign') return;
    var idx = G.state.nextMapIndex || 0;
    setState(L.startBattle(G.state, idx));
    G.screen = 'battle';
    refreshPosCache();
    var first = actionableHeroes()[0];
    if (first) select(first.uid, true);
    say('Battle ' + (idx + 1) + ': ' + G.state.mapName + '. ' +
      (G.state.objective ? G.state.objective.desc : ''), 4);
    save();
    checkDanger();
    if (A) A.play('newround');
  }
  function chooseReward(index) {
    if (!G.state || phase() !== 'reward') return;
    var choice = (G.state.rewardChoices || [])[index];
    if (doAction({ type: 'reward', choiceIndex: index,
        choiceId: choice && choice.id }, function () {
      G.screen = 'map';
      save();
    })) {
      if (A) A.play('reward');
      say('Reward claimed. Choose the next battle on the map.', 3.5);
    }
  }

  /* ---------- input ---------- */
  function gesture() {
    if (!A) return;
    A.init();
    A.startMusic();
  }
  function handleButton(id) {
    gesture();
    if (id === 'mute') {
      var muted = A ? A.toggleMute() : false;
      say(muted ? 'Sound muted.' : 'Sound on.', 1.6);
      return;
    }
    if (id === 'help' || id === 'howto') { G.help = true; if (A) A.play('ui'); return; }
    if (id === 'closehelp') { G.help = false; if (A) A.play('ui'); return; }
    if (G.help) return;
    if (id === 'continue') { continueRun(); return; }
    if (id === 'newrun') { newRun(); return; }
    if (id === 'title') { G.screen = 'title'; if (A) A.play('ui'); return; }
    if (id === 'menu') { G.screen = 'title'; if (A) A.play('ui'); return; }
    if (id === 'mapview') { G.screen = 'map'; if (A) A.play('ui'); return; }
    if (id === 'enterbattle') { enterBattle(); return; }
    if (id.indexOf('node:') === 0) {
      var idx = parseInt(id.slice(5), 10);
      var current = G.state
        ? (phase() === 'campaign' ? G.state.nextMapIndex : G.state.mapIndex)
        : 0;
      if (idx === current) enterBattle();
      else if (idx < current) say('That bell is already quiet.', 2);
      return;
    }
    if (id.indexOf('reward:') === 0) {
      chooseReward(parseInt(id.slice(7), 10));
      return;
    }
    if (id === 'endturn') { endTurn(); return; }
    if (id === 'waitall') { waitAll(); return; }
    if (id.indexOf('action:') === 0) { armAction(id.slice(7)); return; }
  }
  function clickTile(tile) {
    if (!tile || animating() || G.help || G.screen !== 'battle') return;
    if (phase() !== 'player') return;
    var clicked = unitAt(tile.x, tile.y);
    var sel = unitById(G.selectedId);
    /* armed action: match a highlighted target */
    if (G.armed && sel && sel.side === 'hero') {
      var match = null;
      G.targets.forEach(function (t) {
        if (match) return;
        if (t.x === tile.x && t.y === tile.y) match = t;
        else if (clicked && t.targetId === clicked.uid &&
            skillDef(G.armed).target === 'dash') match = t;
      });
      if (match) {
        if (G.armed === 'basic') {
          doAction({ type: 'attack', unitId: sel.uid, targetId: match.targetId });
        } else {
          doAction({ type: 'skill', unitId: sel.uid, skillId: G.armed,
            x: match.x, y: match.y, targetId: match.targetId || null });
        }
        return;
      }
      if (clicked && clicked.uid === sel.uid) {
        G.armed = null;
        refreshHighlights();
        if (A) A.play('cancel');
        return;
      }
      say('Not a valid target — click a red bracket, or Esc to cancel.', 2.2);
      if (A) A.play('error');
      return;
    }
    if (clicked && clicked.side === 'hero') { select(clicked.uid); return; }
    if (sel && sel.side === 'hero' && !sel.moved) {
      var isMove = G.moves.some(function (m) {
        return m.x === tile.x && m.y === tile.y;
      });
      if (isMove) {
        doAction({ type: 'move', unitId: sel.uid, x: tile.x, y: tile.y });
        return;
      }
    }
    if (clicked && clicked.side === 'enemy') {
      /* quick basic attack if in range, else inspect */
      if (sel && sel.side === 'hero' && !sel.acted) {
        var inRange = G.targets.some(function (t) {
          return t.targetId === clicked.uid;
        });
        if (inRange) {
          doAction({ type: 'attack', unitId: sel.uid, targetId: clicked.uid });
          return;
        }
      }
      select(clicked.uid);
      return;
    }
    G.selectedId = null;
    G.armed = null;
    refreshHighlights();
  }
  function canvasPos(ev) {
    var rect = canvas.getBoundingClientRect();
    return {
      x: (ev.clientX - rect.left) * (canvas.width / rect.width),
      y: (ev.clientY - rect.top) * (canvas.height / rect.height)
    };
  }
  var lastButtons = [];
  canvas.addEventListener('pointermove', function (ev) {
    var p = canvasPos(ev);
    G.mouse = p;
    G.hover = R.tileAt(p.x, p.y);
    if (G.hover) G.cursor = { x: G.hover.x, y: G.hover.y };
  });
  canvas.addEventListener('pointerdown', function (ev) {
    ev.preventDefault();
    gesture();
    var p = canvasPos(ev);
    G.mouse = p;
    if (animating()) { G.animSpeed = 3; return; }
    for (var i = lastButtons.length - 1; i >= 0; i--) {
      var b = lastButtons[i];
      if (!b.disabled && p.x >= b.x && p.x <= b.x + b.w &&
          p.y >= b.y && p.y <= b.y + b.h) {
        handleButton(b.id);
        return;
      }
    }
    if (G.help) return;
    clickTile(R.tileAt(p.x, p.y));
  });
  document.addEventListener('keydown', function (ev) {
    var key = ev.key;
    if (key === ' ' || key === 'Tab' || key.indexOf('Arrow') === 0) {
      ev.preventDefault();
    }
    gesture();
    if (key === 'm' || key === 'M') { handleButton('mute'); return; }
    if (key === 'h' || key === 'H') { G.help = !G.help; return; }
    if (key === 'Escape') {
      if (G.help) G.help = false;
      else if (G.armed) { G.armed = null; refreshHighlights(); if (A) A.play('cancel'); }
      else if (G.screen === 'map' && G.state &&
          (phase() === 'player' || phase() === 'enemy')) G.screen = 'battle';
      else { G.selectedId = null; refreshHighlights(); }
      return;
    }
    if (G.help) return;
    if (G.screen === 'title') {
      if (key === 'Enter' || key === ' ') {
        if (G.hasSave) continueRun(); else newRun();
      }
      return;
    }
    if (G.screen === 'map') {
      if (key === 'Enter' || key === ' ') enterBattle();
      return;
    }
    if (G.screen === 'reward') {
      var n = parseInt(key, 10);
      if (n >= 1 && n <= 3) chooseReward(n - 1);
      return;
    }
    if (G.screen === 'victory' || G.screen === 'defeat') {
      if (key === 'Enter') newRun();
      return;
    }
    /* battle */
    if (animating()) { G.animSpeed = 3; return; }
    var dirs = {
      ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1],
      ArrowDown: [0, 1], a: [-1, 0], d: [1, 0], w: [0, -1], s: [0, 1],
      A: [-1, 0], D: [1, 0], W: [0, -1], S: [0, 1]
    };
    if (dirs[key]) {
      G.showCursor = true;
      G.cursor = {
        x: Math.max(0, Math.min(8, G.cursor.x + dirs[key][0])),
        y: Math.max(0, Math.min(6, G.cursor.y + dirs[key][1]))
      };
      G.hover = { x: G.cursor.x, y: G.cursor.y };
      return;
    }
    if (key === 'Enter') { clickTile(G.cursor); return; }
    if (key === 'Tab') { selectNextHero(ev.shiftKey ? -1 : 1); return; }
    if (key === 'e' || key === 'E' || key === ' ') { endTurn(); return; }
    var num = parseInt(key, 10);
    if (num >= 1 && num <= 5) {
      var sel = unitById(G.selectedId);
      var acts = actionsFor(sel);
      if (acts[num - 1] && !acts[num - 1].disabled) armAction(acts[num - 1].id);
      else if (acts[num - 1]) {
        say(acts[num - 1].label + ' is not available right now.', 2);
        if (A) A.play('error');
      }
    }
  });

  /* ---------- screenshot staging (?shot=cover|map|reward|boss) ---------- */
  function stageUnit(state, uid, x, y, hp, block) {
    var u = null;
    state.units.forEach(function (c) { if (c.uid === uid) u = c; });
    if (!u) return null;
    u.x = x; u.y = y;
    if (typeof hp === 'number') u.hp = hp;
    if (typeof block === 'number') u.block = block;
    u.alive = u.hp > 0;
    return u;
  }
  function stageEnemy(state, template, kind, x, y, hp, uid) {
    var def = enemyDef(kind);
    var u = JSON.parse(JSON.stringify(template));
    u.uid = uid; u.kind = kind; u.name = def.name || kind;
    u.x = x; u.y = y; u.maxHp = def.hp || hp; u.hp = hp;
    u.move = def.move; u.speed = def.speed; u.range = def.range;
    u.dmg = def.dmg; u.push = def.push || 0; u.block = 0; u.alive = true;
    u.moved = false; u.acted = false; u.intent = null; u.bossPhase = 0;
    u.statuses = { burn: 0, root: 0, stun: 0, curse: 0 };
    state.units.push(u);
    return u;
  }
  function stageIntent(enemy, targetId, targetTile, dmg, opts) {
    opts = opts || {};
    enemy.intent = {
      type: 'attack', targetId: targetId, targetTile: targetTile,
      fromTile: { x: enemy.x, y: enemy.y }, path: opts.path || [],
      dmg: dmg, push: opts.push || 0, aoe: !!opts.aoe, cancelled: false
    };
  }
  function stageSigils(state, list) {
    state.sigils = list.map(function (s, i) {
      return { x: s[0], y: s[1], element: s[2], ownerId: s[3], seq: i + 1 };
    });
    state.sigilSeq = list.length;
  }
  function buildShot(name) {
    if (!L) return false;
    var state;
    if (name === 'boss') {
      state = L.startBattle(L.createRun(20261214), 11);
      /* Three intents only, spread across the centre row so nothing
         hides another unit; every intent is in real range and the
         forecast simulation lands exactly the chip damage:
         E1 boss 8 = Skirmisher IN 8, E2 hexer (high ground) = Pyre,
         E3 husk 4 = Warden IN 4. refreshIntentDamage derives the
         chip numbers. Two sigils, no ledger floater: the board and
         the forecast panel carry the shot. */
      stageUnit(state, 'warden', 3, 4, 20, 8);
      stageUnit(state, 'pyre', 0, 4, 13, 0);
      stageUnit(state, 'mender', 4, 5, 16, 4);
      stageUnit(state, 'skirmisher', 7, 3, 17, 0);
      var boss = null, template = null;
      state.units.forEach(function (u) {
        if (u.kind === 'bellkeeper') boss = u;
        if (u.side === 'enemy' && !template) template = u;
      });
      /* 38/60: past the 66% TOLL tick, so bossPhase 1 is truthful.
         Boss sits at (5,3) so his head clears the TOLL banner and
         the wall at (4,3) stays out of his line: Skirmisher at
         (7,3) is exactly his range-2 target, push lands her (8,3). */
      stageUnit(state, boss.uid, 5, 3, 38, 0);
      boss.bossPhase = 1;
      state.units = state.units.filter(function (u) {
        return u.side === 'hero' || u === boss;
      });
      var hexer = stageEnemy(state, template, 'hexer', 1, 2, 12, 'e92');
      var husk = stageEnemy(state, template, 'husk', 2, 4, 11, 'e95');
      stageIntent(boss, 'skirmisher', { x: 7, y: 3 }, 8, { push: 1 });
      stageIntent(hexer, 'pyre', { x: 0, y: 4 }, 2);
      stageIntent(husk, 'warden', { x: 3, y: 4 }, 4);
      if (L.refreshIntentDamage) L.refreshIntentDamage(state);
      stageSigils(state, [
        [4, 1, 'BURN', 'pyre'], [6, 4, 'SHOCK', 'skirmisher']
      ]);
      state.round = 4;
      state.relics = ['emberHeart', 'stormCoil', 'bellRope'];
      /* 11 maps cleared on the way to battle 12; score follows the
         ledger formula (maps*1000 + kills*60 + sigils*25 + chains*40
         + dealt*2 - taken*3 - rounds*10 - downed*150 = 15,640) */
      state.ledger = { rounds: 42, damageDealt: 520, damageTaken: 230,
        sigilsSprung: 38, chains: 19, kills: 55, heals: 74,
        mapsCleared: 11, heroesDowned: 2 };
      state.score = 15640;
      setState(state);
      G.screen = 'battle';
      G.ledgerMini = null;
      refreshPosCache();
      select('pyre', true);
      G.lethal = { text: 'TOLL AT 19 HP',
        sub: 'Bellkeeper 38/60 \u00b7 spoil the 8-damage intent' };
      G.coachMsg = 'Bellkeeper 38/60, past the first TOLL — ' +
        'spoil an intent before the 33% toll at 19 HP.';
      G.coachUntil = Infinity;
      return true;
    }
    if (name === 'map') {
      /* Act I is battles 1-4 (Hookyard last), so the map shot sits
         before battle 5 with 4 maps cleared */
      state = L.startBattle(L.createRun(20261214), 4);
      state.phase = 'campaign';
      state.mapIndex = 3;
      state.nextMapIndex = 4;
      if (L.MAPS && L.MAPS[3]) {
        state.mapName = L.MAPS[3].name;  /* last cleared: The Hookyard */
        state.act = L.MAPS[3].act;
      }
      state.units = [];
      state.party[0].hp = 21; state.party[1].hp = 14;
      state.party[2].hp = 20; state.party[3].hp = 11;
      state.relics = ['emberHeart', 'ironBoots', 'warDrum'];
      state.ledger.mapsCleared = 4;
      setState(state);
      G.screen = 'map';
      G.coachMsg = 'Act II begins: ' +
        ((L.MAPS && L.MAPS[4] && L.MAPS[4].name) || 'the next bell') +
        ', battle 5 of 12. Hero HP and relics carry over.';
      G.coachUntil = Infinity;
      return true;
    }
    if (name === 'reward') {
      /* after Battle 3: Ember Heart + Iron Boots owned, so relic
         cards read 2 -> 3; the map shot (before battle 5) owns 3 */
      state = L.startBattle(L.createRun(20261214), 2);
      state.phase = 'reward';
      state.units = [];
      state.party[0].hp = 22; state.party[1].hp = 16;
      state.party[2].hp = 18; state.party[3].hp = 15;
      state.relics = ['emberHeart', 'ironBoots'];
      state.ledger = { rounds: 11, damageDealt: 214, damageTaken: 47,
        sigilsSprung: 19, chains: 9, kills: 13, heals: 12,
        mapsCleared: 3, heroesDowned: 0 };
      state.rewardChoices = [
        { id: 'relic:frostbrand', type: 'relic', relicId: 'frostbrand',
          name: L.RELICS.frostbrand.name, desc: L.RELICS.frostbrand.desc },
        { id: 'heal', type: 'heal', name: 'Rest at the Bell',
          desc: 'Heal the whole party for 40% of max HP.' },
        { id: 'relic:warDrum', type: 'relic', relicId: 'warDrum',
          name: L.RELICS.warDrum.name, desc: L.RELICS.warDrum.desc }
      ];
      setState(state);
      G.screen = 'reward';
      G.lethal = null;
      G.coachMsg = state.mapName + ' is quiet. Pick 1 of 3 rewards.';
      G.coachUntil = Infinity;
      return true;
    }
    /* cover: Battle 2 (Chapel Bell), one relic earned. The staged shove
       is exactly lethal by the real rules, verified against logic.js:
       Mace 5 pushes the 18-HP Brute east onto WARD 2, which shoves him
       onto BURN 7 (4 + 1 Pyre + 2 Ember Heart); the BURN chains to the
       FROST and SHOCK sigils for 2 + 2.  5 + 2 + 7 + 2 + 2 = 18. */
    /* Restaged mid-board (row 2) so the chain fills the frame centre:
       heroes spread left/centre/bottom/right, chain runs 4,2 -> 7,2.
       Intents reconcile exactly: E1 Brute 9 (7 + 1 enrage + 1 high
       ground) = Warden IN 9; E2 Husk 5 (4 + 1 enrage) = Skirmisher
       IN 5, derived by refreshIntentDamage, not hand-written. */
    state = L.startBattle(L.createRun(20261214), 1);
    stageUnit(state, 'warden', 3, 2, 22, 6);
    /* Pyre one tile east of the old staging: fills the empty
       left-centre of the cover board, still clear of every intent */
    stageUnit(state, 'pyre', 2, 4, 16, 0);
    /* Mender on row 5, not the spawn row: her HP label clears the
       footer and she fills the empty bottom-centre of the board */
    stageUnit(state, 'mender', 5, 5, 18, 4);
    stageUnit(state, 'skirmisher', 7, 5, 15, 0);
    var tmpl = null;
    state.units.forEach(function (u) {
      if (u.side === 'enemy' && !tmpl) tmpl = u;
    });
    state.units = state.units.filter(function (u) { return u.side === 'hero'; });
    var brute = stageEnemy(state, tmpl, 'brute', 4, 2, 18, 'e81');
    var husk2 = stageEnemy(state, tmpl, 'husk', 8, 5, 11, 'e82');
    /* only two intents on the cover, E1 and E2, clear of the chips */
    stageIntent(brute, 'warden', { x: 3, y: 2 }, 7, { push: 1 });
    stageIntent(husk2, 'skirmisher', { x: 7, y: 5 }, 4);
    /* only the four sigils the lethal chain actually springs */
    stageSigils(state, [
      [5, 2, 'WARD', 'mender'], [6, 2, 'BURN', 'pyre'],
      [7, 2, 'FROST', 'warden'], [6, 3, 'SHOCK', 'skirmisher']
    ]);
    state.round = 3;
    if (L.refreshIntentDamage) L.refreshIntentDamage(state);
    state.pendingSpawns = [];
    state.party[0].hp = 22; state.party[1].hp = 16;
    state.party[2].hp = 18; state.party[3].hp = 15;
    state.relics = ['emberHeart'];
    state.ledger = { rounds: 5, damageDealt: 71, damageTaken: 24,
      sigilsSprung: 8, chains: 3, kills: 6, heals: 7,
      mapsCleared: 1, heroesDowned: 0 };
    setState(state);
    G.screen = 'battle';
    refreshPosCache();
    /* shotClean suppresses move highlights / attack crosshair */
    select('warden', true);
    G.lethal = {
      text: 'LETHAL -18',
      sub: '5 + 2 + 7 + 2 + 2 = 18',
      path: [{ x: 4, y: 2 }, { x: 5, y: 2 }, { x: 6, y: 2 }, { x: 7, y: 2 }],
      chips: [
        { x: 4, y: 2, dx: 34, dy: -104, n: 1, label: 'MACE', value: 5,
          color: '#37d5e8' },
        { x: 5, y: 2, dx: 0, dy: 74, n: 2, label: 'WARD', value: 2,
          color: '#4ade80' },
        { x: 6, y: 2, dx: 40, dy: -64, n: 3, label: 'BURN', value: 7,
          color: '#ff7a2a' },
        { x: 7, y: 2, dx: 6, dy: 74, n: 4, label: 'CHAIN', value: 2,
          color: '#59e3ff' },
        { x: 6, y: 3, dx: 74, dy: 54, n: 5, label: 'CHAIN', value: 2,
          color: '#ffe14d' }
      ]
    };
    G.coachMsg = 'Shove the Brute east through Ward, Burn and both ' +
      'chains — exactly lethal.';
    G.coachUntil = Infinity;
    return true;
  }

  /* ---------- boot & loop ---------- */
  function fitCanvas() {
    var scale = Math.min(globalThis.innerWidth / 1280,
      globalThis.innerHeight / 720);
    canvas.style.width = Math.floor(1280 * scale) + 'px';
    canvas.style.height = Math.floor(720 * scale) + 'px';
  }
  globalThis.addEventListener('resize', fitCanvas);
  fitCanvas();

  function boot() {
    if (!L || !R) {
      ctx.fillStyle = '#0b0e16';
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = '#e8ecf4';
      ctx.font = '700 24px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('SIGILFALL failed to load its scripts.', 640, 360);
      return;
    }
    if (shot && buildShot(shot)) {
      /* staged screenshot state: no save read/write */
    } else {
      var saved = loadSave();
      if (saved) {
        G.hasSave = true;
        G.saveSummary = saveSummaryFor(saved);
        setState(saved);
        G.screen = screenForPhase();
        refreshPosCache();
        var first = actionableHeroes()[0];
        if (first) select(first.uid, true);
        if (phase() === 'enemy') stepEnemies();
      } else {
        G.screen = 'title';
        /* backdrop state so title coach/forecast code paths stay warm */
        setState(L.createRun(20261214));
      }
    }
    G.started = true;
    var last = performance.now();
    function frame(t) {
      var dt = Math.min(0.05, (t - last) / 1000);
      last = t;
      updateAnimation(dt);
      var view = buildView(t / 1000);
      R.draw(ctx, view);
      drawOverlay(dt, view.ui);
      lastButtons = view.ui.buttons;
      if (!globalThis.__sigilfallReady) globalThis.__sigilfallReady = true;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  boot();
})();
