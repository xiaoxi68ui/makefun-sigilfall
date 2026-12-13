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
    started: false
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
      return 'Next: battle ' + Math.min(9, (state.nextMapIndex || 0) + 1) + ' of 9';
    }
    if (state.phase === 'victory') return 'Run complete — grade ' + (state.grade || '?');
    if (state.phase === 'defeat') return 'Fallen on battle ' + battle + ' of 9';
    return 'Battle ' + battle + ' of 9 · Round ' + (state.round || 1) +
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
    var txt = s.objective.desc || 'Rout the horde.';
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
    var out = [{
      id: 'basic',
      label: basic.name || 'Attack',
      sub: 'Rng ' + (sel.range || basic.range || 1) + ' · Dmg ' + sel.dmg +
        (sel.push ? ' · Push ' + sel.push : '') +
        (basic.heal ? ' · Heal ' + basic.heal : ''),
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
          : (sk.desc || ''),
        disabled: sel.acted || cdLeft > 0 || phase() !== 'player',
        cdLeft: cdLeft
      });
    });
    out.push({
      id: 'wait', label: 'Wait', sub: 'End this hero\u2019s turn',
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
        return hu.name + ' intent: hit ' + tgt + ' for ' + hu.intent.dmg +
          (hu.intent.push ? ' and push ' + hu.intent.push : '') +
          '. Kill, push, root or stun to spoil it.';
      }
      if (hu && hu.side === 'hero') {
        var incoming = 0, net = null;
        try {
          L.forecast(s).heroes.forEach(function (f) {
            if (f.unitId === hu.uid) { incoming = f.incoming; net = f.net; }
          });
        } catch (e) { /* ignore */ }
        if (incoming > 0) {
          return hu.name + ': incoming ' + incoming + ' vs block ' + hu.block +
            ((net != null ? net : incoming - hu.block) >= hu.hp ? ' — LETHAL unless you act!' : '.');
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
  function buildView(time) {
    var s = G.state;
    var sel = unitById(G.selectedId);
    var forecast = [];
    if (s && L) {
      try { forecast = (L.forecast(s) || {}).heroes || []; } catch (e) { forecast = []; }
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
              'Opening Mace: 5 \u2192 7 damage']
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
          warDrum: ['1st hit +2', '1st hit +2', '1st hit +2', '1st hit +2'],
          bellRope: ['block +2', 'block +2', 'block +2', 'block +2'],
          ironBoots: ['no push', 'no push', 'no push', 'no push'],
          highBanner: ['high +2', 'high +2', 'high +2', 'high +2'],
          longArm: ['', 'range +1', 'range +1', ''],
          cinderBoots: ['ember +1', 'ember +1', 'ember +1', 'ember +1'],
          secondWind: ['revive 6', 'revive 6', 'revive 6', 'revive 6'],
          sigilInk: ['paints sigil', 'paints sigil', 'paints sigil',
            'paints sigil']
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
        ' · Move ' + sel.move + '\nRange ' + sel.range + ' · Damage ' + sel.dmg +
        (sel.moved ? ' · moved' : '') + (sel.acted ? ' · acted' : '');
      selPassive = def.passive
        ? def.passive.name + ': ' + def.passive.desc + '  ' + (def.sigilDesc || '')
        : (def.sigilDesc || '');
      selSigil = sel.element || def.element || '';
    } else if (sel) {
      selStats = 'HP ' + sel.hp + '/' + sel.maxHp + ' · Move ' + sel.move +
        '\nRange ' + sel.range + ' · Damage ' + sel.dmg;
      selPassive = enemyDef(sel.kind).desc || '';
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
        moves: G.moves,
        targets: G.targets,
        armedAction: G.armed,
        actions: actionsFor(sel),
        forecast: forecast,
        objectiveText: objectiveText(),
        mapName: s && s.mapName
          ? 'Battle ' + ((s.mapIndex || 0) + 1) + '/9 · ' + s.mapName +
            ' · Act ' + (s.act || 1)
          : '',
        selectedStats: selStats,
        selectedPassive: selPassive,
        selectedSigil: selSigil,
        coach: coachText(),
        coachRight: G.screen === 'battle'
          ? 'Tab hero · 1-4 actions · E end turn · H help · M mute'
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
        ledger: ledger,
        lethal: G.lethal,
        ledgerMini: G.ledgerMini,
        overrides: G.overrides,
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
      case 'push': return 0.3;
      case 'attack': return 0.26;
      case 'damage': return 0.3;
      case 'death': return 0.5;
      case 'sigilTrigger': return 0.42;
      case 'chain': return 0.36;
      case 'toll': return 0.8;
      case 'spawn': return 0.42;
      case 'phase': return 0.3;
      case 'activation': return 0.16;
      case 'objective': case 'victory': case 'defeat': return 0.7;
      case 'invalid': case 'wait': case 'sigilFade': case 'telegraph':
        return 0.05;
      default: return 0.2;
    }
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
      case 'damage':
        G.flash[ev.unitId] = nowSec() + 0.28;
        if (ev.absorbed > 0 && ev.hpDamage === 0) {
          R.floater(c.x, c.y - 58, 'BLOCKED', '#7dd3fc', false);
          if (A) A.play('block');
        } else {
          R.floater(c.x, c.y - 62, '-' + ev.amount,
            side === 'hero' ? '#ff5c7a' : '#ffd23e', ev.amount >= 8);
          R.burst(c.x, c.y - 26, side === 'hero' ? '#ff5c7a' : '#ffb02e', 14, 210);
          if (A) A.play(ev.amount >= 8 ? 'heavyHit' : 'hit');
          if (side === 'hero') R.shakeIt(3.5);
        }
        break;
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
      case 'chain':
        G.chainCount += 1;
        R.burst(c.x, c.y - 16, elColor, 24, 250);
        R.floater(c.x, c.y - 78, 'CHAIN -' + (ev.dmg || 2), '#ffd23e', true);
        if (A) A.play('chain', { count: 2 + G.chainCount });
        break;
      case 'death':
        R.burst(c.x, c.y - 26, side === 'hero' ? '#ff5c7a' : '#c9d4ea', 34, 300);
        R.floater(c.x, c.y - 80, side === 'hero' ? 'DOWN!' : 'SLAIN',
          side === 'hero' ? '#ff5c7a' : '#ffffff', true);
        R.shakeIt(5);
        if (A) A.play('death');
        break;
      case 'push': if (A) A.play('push'); break;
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
      case 'warDrum': R.floater(c.x, c.y - 66, 'WAR DRUM +2', '#ffb02e', false); break;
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
      default: break;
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
      if ((ev.type === 'move' || ev.type === 'push') && ev.from &&
          !seenMove[ev.unitId]) {
        seenMove[ev.unitId] = true;
        G.overrides[ev.unitId] = tilePx(ev.from.x, ev.from.y);
      }
      if (ev.type === 'spawn') G.hidden[ev.unitId] = true;
    });
    G.chainCount = 0;
    G.queue.push({ events: events, cb: cb || null, idx: 0 });
  }
  function updateAnimation(dt) {
    if (!G.anim) {
      var job = G.queue[0];
      if (!job) { G.animSpeed = 1; return; }
      if (job.idx >= job.events.length) {
        G.queue.shift();
        G.overrides = {};
        G.hidden = {};
        if (job.cb) job.cb();
        return;
      }
      var ev = job.events[job.idx++];
      G.anim = { ev: ev, t: 0, dur: eventDuration(ev), job: job };
      playEventFx(ev);
      if (ev.type === 'move' || ev.type === 'push') {
        var pts = [ev.from].concat(ev.path && ev.path.length ? ev.path : [ev.to]);
        G.anim.points = pts.filter(Boolean).map(function (p) {
          return tilePx(p.x, p.y);
        });
      }
    }
    var anim = G.anim;
    anim.t += dt * G.animSpeed;
    var frac = anim.dur > 0 ? Math.min(1, anim.t / anim.dur) : 1;
    if (anim.points && anim.points.length > 1) {
      var segFloat = frac * (anim.points.length - 1);
      var seg = Math.min(anim.points.length - 2, Math.floor(segFloat));
      var segFrac = segFloat - seg;
      var a = anim.points[seg], b = anim.points[seg + 1];
      var ease = segFrac * segFrac * (3 - 2 * segFrac);
      G.overrides[anim.ev.unitId] = {
        x: a.x + (b.x - a.x) * ease,
        y: a.y + (b.y - a.y) * ease - Math.sin(segFrac * Math.PI) * 7
      };
    }
    if (frac >= 1) {
      if (anim.ev.type === 'move' || anim.ev.type === 'push') {
        delete G.overrides[anim.ev.unitId];
      }
      G.anim = null;
    }
  }

  /* ---------- actions ---------- */
  function checkDanger() {
    if (!A) return;
    var danger = heroes().some(function (u) { return u.hp <= u.maxHp * 0.25; });
    A.setDanger(danger && G.screen === 'battle');
  }
  function adoptState(newState, events, cb) {
    G.state = newState;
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
    G.state = res.state;
    refreshPosCache();
    save();
    enqueue(res.events, stepEnemies);
  }
  function stepEnemies() {
    if (!G.state || phase() !== 'enemy') { finishEnemyPhase(); return; }
    var res;
    try { res = L.enemyStep(G.state); } catch (e) { finishEnemyPhase(); return; }
    G.state = res.state;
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
    G.state = L.startBattle(L.createRun(seed), 0);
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
    G.state = state;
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
    G.state = L.startBattle(G.state, idx);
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
    if (num >= 1 && num <= 4) {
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
      state = L.startBattle(L.createRun(20261214), 8);
      /* Spread across the centre row so no figure or ledger box hides
         another unit; every intent below is in real range and the
         forecast simulation lands exactly the chip damage:
         E1 boss 8 = Skirmisher IN 8, E2 hexer 3 (high ground) = Pyre
         IN 3, E3 mortar 4 + E4 skitter 3 = Mender IN 7, E5 husk 4 =
         Warden IN 4. refreshIntentDamage derives the chip numbers. */
      stageUnit(state, 'warden', 3, 4, 20, 8);
      stageUnit(state, 'pyre', 0, 4, 13, 0);
      stageUnit(state, 'mender', 5, 4, 16, 4);
      stageUnit(state, 'skirmisher', 5, 2, 17, 0);
      var boss = null, template = null;
      state.units.forEach(function (u) {
        if (u.kind === 'bellkeeper') boss = u;
        if (u.side === 'enemy' && !template) template = u;
      });
      /* 38/60: past the 66% TOLL tick, so bossPhase 1 is truthful */
      stageUnit(state, boss.uid, 3, 2, 38, 0);
      boss.bossPhase = 1;
      state.units = state.units.filter(function (u) {
        return u.side === 'hero' || u === boss;
      });
      var hexer = stageEnemy(state, template, 'hexer', 1, 2, 12, 'e92');
      var mortar = stageEnemy(state, template, 'mortar', 8, 4, 12, 'e93');
      var skitter = stageEnemy(state, template, 'skitter', 6, 4, 8, 'e94');
      var husk = stageEnemy(state, template, 'husk', 2, 4, 11, 'e95');
      stageIntent(boss, 'skirmisher', { x: 5, y: 2 }, 8, { push: 1 });
      stageIntent(hexer, 'pyre', { x: 0, y: 4 }, 2);
      stageIntent(mortar, null, { x: 5, y: 4 }, 4, { aoe: true });
      stageIntent(skitter, 'mender', { x: 5, y: 4 }, 3);
      stageIntent(husk, 'warden', { x: 3, y: 4 }, 4);
      if (L.refreshIntentDamage) L.refreshIntentDamage(state);
      stageSigils(state, [
        [4, 1, 'BURN', 'pyre'], [2, 3, 'FROST', 'warden'],
        [6, 3, 'SHOCK', 'skirmisher'], [4, 5, 'WARD', 'mender'],
        [7, 3, 'FROST', 'warden']
      ]);
      state.round = 4;
      state.relics = ['emberHeart', 'stormCoil', 'bellRope'];
      state.ledger = { rounds: 31, damageDealt: 386, damageTaken: 174,
        sigilsSprung: 29, chains: 14, kills: 41, heals: 58,
        mapsCleared: 8, heroesDowned: 2 };
      state.score = 11385;
      G.state = state;
      G.screen = 'battle';
      G.ledgerMini = [
        ['Score', '11,385'], ['Damage dealt', 386], ['Sigils sprung', 29],
        ['Chains', 14], ['Enemies slain', 41]
      ];
      refreshPosCache();
      select('warden', true);
      G.coachMsg = 'Bellkeeper 38/60, past the first TOLL — ' +
        'spoil an intent before the 33% toll at 20 HP.';
      G.coachUntil = Infinity;
      return true;
    }
    if (name === 'map') {
      state = L.startBattle(L.createRun(20261214), 3);
      state.phase = 'campaign';
      state.mapIndex = 2;
      state.nextMapIndex = 3;
      state.units = [];
      state.party[0].hp = 21; state.party[1].hp = 14;
      state.party[2].hp = 20; state.party[3].hp = 11;
      state.relics = ['emberHeart', 'ironBoots', 'warDrum'];
      state.ledger.mapsCleared = 3;
      G.state = state;
      G.screen = 'map';
      G.coachMsg = 'Act II begins: Spitter Roost. Hero HP and relics carry over.';
      G.coachUntil = Infinity;
      return true;
    }
    if (name === 'reward') {
      /* after Battle 3 (Gate Run): Ember Heart + Iron Boots owned, so
         relic cards read 2 -> 3, matching the Battle 4 map screen */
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
      G.state = state;
      G.screen = 'reward';
      G.lethal = null;
      G.coachMsg = 'The Gate Run is quiet. Pick 1 of 3 rewards.';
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
    stageUnit(state, 'pyre', 1, 4, 16, 0);
    stageUnit(state, 'mender', 3, 6, 18, 4);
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
    stageSigils(state, [
      [5, 2, 'WARD', 'mender'], [6, 2, 'BURN', 'pyre'],
      [7, 2, 'FROST', 'warden'], [6, 3, 'SHOCK', 'skirmisher'],
      [1, 1, 'SHOCK', 'skirmisher'], [8, 1, 'FROST', 'warden']
    ]);
    state.round = 3;
    if (L.refreshIntentDamage) L.refreshIntentDamage(state);
    state.pendingSpawns = [{ round: 4, kind: 'husk', x: 4, y: 6 }];
    state.party[0].hp = 22; state.party[1].hp = 16;
    state.party[2].hp = 18; state.party[3].hp = 15;
    state.relics = ['emberHeart'];
    state.ledger = { rounds: 5, damageDealt: 71, damageTaken: 24,
      sigilsSprung: 8, chains: 3, kills: 6, heals: 7,
      mapsCleared: 1, heroesDowned: 0 };
    G.state = state;
    G.screen = 'battle';
    refreshPosCache();
    /* Warden has not moved or acted: real move + attack highlights show */
    select('warden', true);
    G.lethal = {
      text: 'LETHAL -18',
      sub: 'MACE 5 + WARD 2 + BURN 7 + CHAIN 2 + CHAIN 2 = 18',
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
    G.coachMsg = 'Shove the Brute east: Mace 5 + Ward 2 + Burn 7 ' +
      '(4 + 1 Pyre + 2 Ember Heart) + chains 2 + 2 = 18. Exactly lethal.';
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
        G.state = saved;
        G.screen = screenForPhase();
        refreshPosCache();
        var first = actionableHeroes()[0];
        if (first) select(first.uid, true);
        if (phase() === 'enemy') stepEnemies();
      } else {
        G.screen = 'title';
        /* backdrop state so title coach/forecast code paths stay warm */
        G.state = L.createRun(20261214);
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
      lastButtons = view.ui.buttons;
      if (!globalThis.__sigilfallReady) globalThis.__sigilfallReady = true;
      requestAnimationFrame(frame);
    }
    requestAnimationFrame(frame);
  }
  boot();
})();
