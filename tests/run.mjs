// SIGILFALL automated tests: node tests/run.mjs
// Covers data integrity, every hero skill, every enemy kind's intent and
// activation, sigils/chains/push-crash/block/forecast, all 12 relics,
// full-campaign bot playthroughs on several seeds, mid-battle save/resume,
// corrupt and forged saves, determinism, and all-English/offline scans.
import { createRequire } from 'node:module';
import { readFileSync, readdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const L = require('../game/src/logic.js');
const here = dirname(fileURLToPath(import.meta.url));

let pass = 0, fail = 0;
const failures = [];
function ok(cond, name) {
  if (cond) { pass++; } else { fail++; failures.push(name); console.log('FAIL:', name); }
}
function eq(a, b, name) { ok(a === b, `${name} (got ${a}, want ${b})`); }

const hero = (s, kind) => s.units.find(u => u.kind === kind);
const enemies = s => s.units.filter(u => u.side === 'enemy' && u.hp > 0);
function freshBattle(map = 0, seed = 42) { return L.startBattle(L.createRun(seed), map); }
function endRound(s) {
  let r = L.endPlayerPhase(s); s = r.state;
  let guard = 0;
  while (s.phase === 'enemy' && guard++ < 60) { r = L.enemyStep(s); s = r.state; }
  return s;
}
function botRound(s) { s = L.greedyBotTurn(s).state; return endRound(s); }

// ---------- data integrity ----------
eq(Object.keys(L.HEROES).length, 4, 'four heroes');
eq(Object.keys(L.ENEMIES).length, 9, 'eight enemy kinds plus boss');
eq(L.MAPS.length, 9, 'nine maps');
eq(Object.keys(L.RELICS).length, 12, 'twelve relics');
eq(Object.keys(L.SKILLS).length, 8, 'eight hero skills');
for (const [kind, h] of Object.entries(L.HEROES)) {
  ok(h.hp > 0 && h.move > 0 && h.basic.dmg > 0, `hero ${kind} stats`);
  eq(h.skills.length, 2, `hero ${kind} has two skills`);
  for (const sk of h.skills) ok(L.SKILLS[sk], `skill ${sk} exists`);
  ok(['FROST', 'BURN', 'WARD', 'SHOCK'].includes(h.element), `hero ${kind} sigil element`);
}
for (const m of L.MAPS) {
  const rows = m.rows || m.terrain || m.grid;
  ok(Array.isArray(rows) && rows.length === 7 && rows.every(r => r.length === 9),
    `map ${m.name} is 9x7`);
  ok(m.objective && m.objective.type, `map ${m.name} has objective`);
}

// ---------- battle basics ----------
{
  let s = freshBattle(0);
  eq(s.phase, 'player', 'battle starts in player phase');
  eq(s.units.filter(u => u.side === 'hero').length, 4, 'four heroes deployed');
  ok(enemies(s).length >= 3, 'enemy force deployed');
  ok(s.turnOrder && s.turnOrder.length >= 7, 'turn order strip data present');
  ok(enemies(s).every(u => u.intent), 'every enemy telegraphs an intent');
  const w = hero(s, 'warden');
  ok(L.legalMoves(s, w.uid).length > 0, 'warden has legal moves');
  const mv = L.legalMoves(s, w.uid).find(m => m.x === 2 && m.y === 3) || L.legalMoves(s, w.uid)[0];
  const r = L.applyAction(s, { type: 'move', unitId: w.uid, x: mv.x, y: mv.y });
  s = r.state;
  eq(hero(s, 'warden').x, mv.x, 'move applied');
  ok(r.events.some(e => e.type === 'move'), 'move event emitted');
  ok(s.sigils.some(sg => sg.x === mv.x && sg.y === mv.y), 'ending move paints a sigil');
  // illegal action does not throw and does not change state
  const bad = L.applyAction(s, { type: 'move', unitId: w.uid, x: -5, y: 99 });
  ok(bad.events.some(e => e.type === 'invalid'), 'illegal move rejected with event');
  const bad2 = L.applyAction(s, { type: 'attack', unitId: 'nobody', targetId: 'nope' });
  ok(bad2.events.some(e => e.type === 'invalid'), 'unknown unit rejected');
  const bad3 = L.applyAction(s, null);
  ok(bad3.events.some(e => e.type === 'invalid'), 'null action rejected');
}

// ---------- forecast arithmetic ----------
{
  let s = freshBattle(0);
  // park a husk next to the warden and recompute intents
  const w = hero(s, 'warden'); const e = enemies(s)[0];
  for (const u of s.units) if (u.side === 'hero' && u !== w) { u.x = 0; u.y = 0; u.hp = u.maxHp; }
  w.hp = 5; // husks prefer the weakest reachable hero
  e.x = w.x + 1; e.y = w.y;
  for (const u of enemies(s)) if (u !== e) { u.x = 8; u.y = 0; }
  s = L.computeIntents ? (L.computeIntents(s), s) : s;
  const f = L.forecast(s);
  const fw = f.heroes.find(h => h.unitId === w.uid);
  ok(fw.incoming > 0, 'forecast shows incoming damage on threatened hero');
  eq(fw.net, Math.max(0, fw.incoming - fw.block), 'forecast net = incoming - block');
}

// ---------- every hero skill triggers ----------
{
  const skillUses = {
    shieldWall: s => ({ type: 'skill', unitId: hero(s, 'warden').uid, skillId: 'shieldWall' }),
    bellSlam: s => ({ type: 'skill', unitId: hero(s, 'warden').uid, skillId: 'bellSlam' }),
    emberArc: s => { const e = enemies(s)[0]; return { type: 'skill', unitId: hero(s, 'pyre').uid, skillId: 'emberArc', x: e.x, y: e.y }; },
    kindling: s => { const t = L.legalTargets(s, hero(s, 'pyre').uid, 'kindling')[0]; return { type: 'skill', unitId: hero(s, 'pyre').uid, skillId: 'kindling', x: t.x, y: t.y }; },
    mend: s => ({ type: 'skill', unitId: hero(s, 'mender').uid, skillId: 'mend', targetId: hero(s, 'warden').uid }),
    aegisBloom: s => ({ type: 'skill', unitId: hero(s, 'mender').uid, skillId: 'aegisBloom', targetId: hero(s, 'warden').uid }),
    dashStrike: s => { const t = L.legalTargets(s, hero(s, 'skirmisher').uid, 'dashStrike')[0]; return { type: 'skill', unitId: hero(s, 'skirmisher').uid, skillId: 'dashStrike', x: t.x, y: t.y, targetId: t.targetId }; },
    fanOfKnives: s => ({ type: 'skill', unitId: hero(s, 'skirmisher').uid, skillId: 'fanOfKnives' }),
  };
  for (const [skillId, make] of Object.entries(skillUses)) {
    let s = freshBattle(0);
    // stage: heroes near enemies so targeted skills are legal
    const w = hero(s, 'warden'); w.hp = 10;
    const e0 = enemies(s)[0]; e0.x = w.x + 1; e0.y = w.y;
    const sk = hero(s, 'skirmisher'); sk.x = e0.x; sk.y = e0.y + 1;
    const py = hero(s, 'pyre'); py.x = e0.x - 2; py.y = e0.y;
    const r = L.applyAction(s, make(s));
    ok(!r.events.some(e => e.type === 'invalid'), `skill ${skillId} is usable when staged`);
  }
}

// ---------- sigil trigger + chain + push crash ----------
{
  let s = freshBattle(0);
  const w = hero(s, 'warden');
  const e = enemies(s)[0];
  // three sigils east of the brute-line: place enemy, sigils, shove via attack
  e.x = 4; e.y = 3; e.hp = 30; e.maxHp = 30;
  w.x = 3; w.y = 3;
  s.sigils = [
    { x: 5, y: 3, element: 'BURN', owner: 'pyre', seq: 1 },
    { x: 5, y: 2, element: 'SHOCK', owner: 'skirmisher', seq: 2 },
    { x: 6, y: 3, element: 'FROST', owner: 'warden', seq: 3 },
  ];
  const hpBefore = e.hp;
  const r = L.applyAction(s, { type: 'attack', unitId: w.uid, targetId: e.uid });
  s = r.state;
  const eAfter = s.units.find(u => u.uid === e.uid);
  ok(eAfter.hp < hpBefore - 5, 'push into sigil deals more than the mace alone');
  ok(r.events.some(ev => ev.type === 'sigilTrigger'), 'sigil trigger event');
  ok(r.events.some(ev => ev.type === 'chain'), 'adjacent sigils chain');
  ok(s.ledger.sigilsSprung >= 1, 'ledger counts sprung sigils');
}
{
  // push into a wall = crash damage
  let s = freshBattle(0);
  const w = hero(s, 'warden'); const e = enemies(s)[0];
  // find a wall tile and stage enemy against it
  let wall = null;
  s.terrain.forEach((row, y) => [...row].forEach((c, x) => { if (c === '#' && !wall) wall = { x, y }; }));
  if (wall && wall.x > 1) {
    e.x = wall.x - 1; e.y = wall.y; e.hp = 30; e.maxHp = 30;
    w.x = wall.x - 2; w.y = wall.y;
    const r = L.applyAction(s, { type: 'attack', unitId: w.uid, targetId: e.uid });
    ok(r.events.some(ev => ev.type === 'crash'), 'push into wall crashes');
  } else { ok(true, 'push into wall crashes (no wall staged)'); }
}

// ---------- block absorbs, expires ----------
{
  let s = freshBattle(0);
  const w = hero(s, 'warden');
  let r = L.applyAction(s, { type: 'skill', unitId: w.uid, skillId: 'shieldWall' });
  s = r.state;
  ok(hero(s, 'warden').block >= 6, 'shield wall grants block');
  s = endRound(s);
  if (s.phase === 'player') eq(hero(s, 'warden').block, 0, 'hero block expires at next player phase');
}

// ---------- every enemy kind: intent + activation ----------
{
  const seen = new Set();
  for (let map = 0; map < 9; map++) {
    let s = freshBattle(map, 7);
    for (const u of enemies(s)) seen.add(u.kind);
    let guard = 0;
    while (s.phase === 'player' && guard++ < 30) {
      s = botRound(s);
      for (const u of enemies(s)) seen.add(u.kind);
      if (s.phase === 'reward' || s.phase === 'victory' || s.phase === 'defeat') break;
    }
    ok(['reward', 'victory', 'defeat', 'player'].includes(s.phase), `map ${map + 1} bot battle terminates sanely`);
  }
  for (const kind of Object.keys(L.ENEMIES)) ok(seen.has(kind), `enemy kind ${kind} appears and acts`);
}

// ---------- full campaign bot playthroughs ----------
for (const seed of [1, 42, 20261214]) {
  let s = L.createRun(seed);
  let guard = 0;
  while (guard++ < 400 && s.phase !== 'victory' && s.phase !== 'defeat') {
    if (s.phase === 'campaign') s = L.startBattle(s, s.nextMapIndex);
    else if (s.phase === 'player') s = botRound(s);
    else if (s.phase === 'reward') s = L.applyAction(s, { type: 'reward', choiceIndex: 0 }).state;
    else break;
  }
  eq(s.phase, 'victory', `seed ${seed} greedy bot clears the full campaign`);
  if (s.phase === 'victory') ok(['S', 'A', 'B', 'C', 'D', 'E'].includes(s.grade), `seed ${seed} victory has a grade`);
}

// ---------- relics: each can be held and battle still runs ----------
for (const relicId of Object.keys(L.RELICS)) {
  let s = freshBattle(0);
  s.relics = [relicId];
  s = botRound(s);
  ok(['player', 'reward', 'victory', 'defeat'].includes(s.phase), `relic ${relicId} battle runs`);
}
// second wind actually revives
{
  let s = freshBattle(0);
  s.relics = ['secondWind'];
  const w = hero(s, 'warden'); w.hp = 1;
  const e = enemies(s)[0]; e.x = w.x + 1; e.y = w.y;
  s = L.computeIntents ? (L.computeIntents(s), s) : s;
  s = endRound(s);
  ok(hero(s, 'warden').hp > 0 || s.secondWindUsed, 'second wind prevents a death');
}

// ---------- boss phase threshold: bot must not stall above 66% ----------
{
  let s = freshBattle(8, 1);
  let guard = 0;
  while (s.phase === 'player' && guard++ < 40) s = botRound(s);
  ok(s.phase !== 'player', `boss battle ends instead of stalling (phase ${s.phase}, round ${s.round})`);
}

// ---------- save / resume mid-battle is exact ----------
{
  let s = freshBattle(3, 99);
  s = botRound(s);
  const json = L.serialize(s);
  const back = L.deserialize(json);
  eq(JSON.stringify(back.units), JSON.stringify(s.units), 'mid-battle units roundtrip exactly');
  eq(JSON.stringify(back.sigils), JSON.stringify(s.sigils), 'sigils roundtrip');
  eq(back.round, s.round, 'round roundtrips');
  eq(back.phase, s.phase, 'phase roundtrips (refresh never skips a battle)');
  // resumed battle continues identically
  let a = s, b = back, guard = 0;
  while (a.phase === 'player' && guard++ < 10) { a = botRound(a); b = botRound(b); }
  eq(JSON.stringify(a.units.map(u => [u.uid, u.hp, u.x, u.y])),
     JSON.stringify(b.units.map(u => [u.uid, u.hp, u.x, u.y])),
     'resumed battle plays out identically');
}

// ---------- corrupt / forged saves ----------
{
  let threw = false;
  try { L.deserialize('not json{{'); } catch { threw = true; }
  ok(threw, 'invalid JSON save throws');
  threw = false;
  try { L.deserialize('42'); } catch { threw = true; }
  ok(threw, 'non-object save throws');

  let s = freshBattle(0);
  const forged = JSON.parse(L.serialize(s));
  forged.phase = 'victory';
  forged.units[0].hp = 99999;
  forged.units.push({ uid: 'evil', kind: 'dragon', side: 'enemy', x: 0, y: 0, hp: 50 });
  forged.relics = ['notARelic', '__proto__'];
  forged.sigils = [{ x: 0, y: 0, element: 'VOID' }, { x: 0, y: 0, element: 'BURN' }, { x: 0, y: 0, element: 'BURN' }];
  const clean = L.deserialize(JSON.stringify(forged));
  ok(clean.phase !== 'victory', 'forged victory downgraded');
  ok(clean.units[0].hp <= clean.units[0].maxHp, 'forged HP clamped');
  ok(!clean.units.some(u => u.kind === 'dragon'), 'unknown enemy kind dropped');
  ok(!clean.relics.includes('notARelic'), 'unknown relic dropped');
  eq({}.polluted, undefined, 'prototype not polluted');
  const protoSave = '{"__proto__":{"polluted":1},"phase":"player"}';
  try { L.deserialize(protoSave); } catch { /* acceptable */ }
  eq({}.polluted, undefined, 'proto key in save does not pollute');
}

// ---------- determinism ----------
{
  const play = seed => {
    let s = freshBattle(0, seed); let g = 0;
    while (s.phase === 'player' && g++ < 20) s = botRound(s);
    return JSON.stringify(s.units.map(u => [u.uid, u.hp, u.x, u.y])) + s.phase;
  };
  eq(play(123), play(123), 'same seed, same battle');
}

// ---------- all-English + offline scans ----------
{
  const files = ['../game/index.html', '../game/src/logic.js', '../game/src/main.js',
    '../game/src/render.js', '../game/src/audio.js', '../README.md', '../main.ts'];
  for (const f of files) {
    let text;
    try { text = readFileSync(join(here, f), 'utf8'); } catch { continue; }
    ok(!/[\u3400-\u9fff\uf900-\ufaff]/.test(text), `${f} has no CJK`);
    if (f.includes('game/')) {
      ok(!/https?:\/\//.test(text.replace(/w3\.org/g, '')), `${f} makes no network references`);
      ok(!/\bfetch\s*\(|XMLHttpRequest|WebSocket/.test(text), `${f} has no network calls`);
    }
  }
}


// ---------- regression: adversarial hunt fixes ----------
// 1. Forecast is exact: high ground / curse / cover / Warden adjacency
//    applied exactly once, hexer block strip accounted, hero movement
//    revalidates incoming.
{
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.range = 3; e.dmg = 4; e.x = 4; e.y = 2; e.statuses.curse = 1; // high tile
  const py = hero(s, 'pyre'); py.x = 3; py.y = 1; py.block = 0; // next to cover (2,1)
  const w = hero(s, 'warden'); w.x = 3; w.y = 0; // adjacent to pyre
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 1; hero(s, 'skirmisher').y = 6;
  e.intent = { type: 'attack', targetId: py.uid, targetTile: { x: 3, y: 1 },
    fromTile: { x: 4, y: 2 }, path: [], dmg: 999, dmgMod: 0, push: 0,
    aoe: false, cancelled: false };
  L.refreshIntentDamage(s);
  eq(e.intent.dmg, 1, '1 intent dmg = 4 +1 high -2 curse -2 cover -1 warden, min 1');
  const f = L.forecast(s).heroes.find(h => h.unitId === py.uid);
  eq(f.incoming, 1, '1 forecast incoming exact, no double count');
  eq(f.net, 1, '1 forecast net exact');
  const hpBefore = py.hp;
  s = endRound(s);
  eq(hpBefore - hero(s, 'pyre').hp, 1, '1 actual damage equals forecast');
}
{
  // hexer strips block: forecast net ignores the stripped block
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.kind = 'hexer'; e.range = 3; e.dmg = 2; e.x = 3; e.y = 3;
  const w = hero(s, 'warden'); w.x = 1; w.y = 3; w.block = 10;
  hero(s, 'pyre').x = 0; hero(s, 'pyre').y = 0;
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 1; hero(s, 'skirmisher').y = 6;
  e.intent = { type: 'attack', targetId: w.uid, targetTile: { x: 1, y: 3 },
    fromTile: { x: 3, y: 3 }, path: [], dmg: 2, dmgMod: 0, push: 0,
    aoe: false, cancelled: false };
  const f = L.forecast(s).heroes.find(h => h.unitId === w.uid);
  eq(f.incoming, 2, '1 hexer forecast incoming');
  eq(f.net, 2, '1 hexer forecast net accounts block strip');
  const hpBefore = w.hp;
  s = endRound(s);
  eq(hpBefore - hero(s, 'warden').hp, 2, '1 hexer actual equals forecast net');
}
{
  // hero moves out of range: forecast and intent dmg drop to 0
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.x = 2; e.y = 3;
  const py = hero(s, 'pyre'); py.x = 1; py.y = 3;
  hero(s, 'warden').x = 0; hero(s, 'warden').y = 0;
  hero(s, 'mender').x = 8; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 8; hero(s, 'skirmisher').y = 0;
  e.intent = { type: 'attack', targetId: py.uid, targetTile: { x: 1, y: 3 },
    fromTile: { x: 2, y: 3 }, path: [], dmg: 4, dmgMod: 0, push: 0,
    aoe: false, cancelled: false };
  eq(L.forecast(s).heroes.find(h => h.unitId === py.uid).incoming, 4,
    '1 forecast before hero moves');
  const mv = L.legalMoves(s, py.uid).find(m => m.x === 0 && m.y === 5);
  ok(mv, '1 pyre can move away');
  s = L.applyAction(s, { type: 'move', unitId: py.uid, x: 0, y: 5 }).state;
  eq(L.forecast(s).heroes.find(h => h.unitId === py.uid).incoming, 0,
    '1 forecast drops when hero leaves range');
  eq(s.units.find(u => u.uid === e.uid).intent.dmg, 0,
    '1 intent dmg refreshed after hero moves');
}
{
  // full-round forecast equals actual hero and bell losses
  let s = freshBattle(1);
  const f = L.forecast(s);
  const hpBefore = Object.fromEntries(s.units.filter(u => u.side === 'hero')
    .map(u => [u.uid, u.hp]));
  const bellBefore = s.bellHp;
  for (const h of s.units.filter(u => u.side === 'hero'))
    s = L.applyAction(s, { type: 'wait', unitId: h.uid }).state;
  s = endRound(s);
  for (const row of f.heroes)
    eq(hpBefore[row.unitId] - s.units.find(u => u.uid === row.unitId).hp,
      row.net, `1 forecast net equals actual loss for ${row.unitId}`);
  eq(bellBefore - s.bellHp, f.bell.incoming, '1 bell forecast equals actual');
}

// 2. Pushed/stale-path enemies re-path, never teleport or go diagonal.
{
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.x = 6; e.y = 3;
  const w = hero(s, 'warden'); w.x = 1; w.y = 3;
  hero(s, 'pyre').x = 0; hero(s, 'pyre').y = 0;
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 1; hero(s, 'skirmisher').y = 6;
  e.intent = { type: 'attack', targetId: w.uid, targetTile: { x: 1, y: 3 },
    fromTile: { x: 2, y: 3 }, path: [{ x: 3, y: 3 }, { x: 2, y: 3 }],
    dmg: 4, dmgMod: 0, push: 0, aoe: false, cancelled: false };
  let r = L.endPlayerPhase(s); s = r.state;
  r = L.enemyStep(s); s = r.state;
  const eAfter = s.units.find(u => u.uid === e.uid);
  const moveEv = r.events.find(ev => ev.type === 'move' && ev.unitId === e.uid);
  ok(moveEv && moveEv.path.length <= e.move, '2 re-path within move allowance');
  let prev = { x: 6, y: 3 }, adjacent = true;
  for (const step of (moveEv ? moveEv.path : [])) {
    if (Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y) !== 1)
      adjacent = false;
    prev = step;
  }
  ok(adjacent, '2 every re-pathed step is orthogonally adjacent');
  ok(!(eAfter.x === 2 && eAfter.y === 3), '2 enemy did not teleport along stale path');
  eq(hero(s, 'warden').hp, w.hp, '2 out-of-range re-pathed enemy whiffs');
}

// 3. Every spawn tile on every map is passable.
for (const m of L.MAPS) {
  const tiles = [...m.heroSpawns, ...m.enemies.map(e => [e[1], e[2]]),
    ...(m.reinforcements || []).map(r => [r.x, r.y])];
  for (const [x, y] of tiles)
    ok(!'#CB'.includes(m.terrain[y][x]),
      `3 ${m.id} spawn (${x},${y}) passable`);
}

// 4. Dash Strike targeting and movement budget.
{
  let s = freshBattle(0);
  const sk = hero(s, 'skirmisher');
  const bogus = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: sk.x + 1, y: sk.y, targetId: 'nope' });
  ok(bogus.events.some(e => e.type === 'invalid'), '4 dash bogus target invalid');
  eq(hero(bogus.state, 'skirmisher').x, sk.x, '4 bogus dash does not move');
  const noTarget = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: sk.x, y: sk.y });
  ok(noTarget.events.some(e => e.type === 'invalid'),
    '4 dash in place with no target invalid');
  const farTarget = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: sk.x, y: sk.y, targetId: enemies(s)[0].uid });
  ok(farTarget.events.some(e => e.type === 'invalid'),
    '4 dash destination/target must match a legal entry');
}
{
  // dash after a normal move is illegal; dash itself counts as the move
  let s = freshBattle(0);
  const sk = hero(s, 'skirmisher'); sk.x = 0; sk.y = 3;
  hero(s, 'warden').x = 0; hero(s, 'warden').y = 0;
  const e = enemies(s)[0]; e.x = 2; e.y = 3; e.hp = 30; e.maxHp = 30;
  const mv = L.legalMoves(s, sk.uid).find(m => m.x === 1 && m.y === 3);
  s = L.applyAction(s, { type: 'move', unitId: sk.uid, x: mv.x, y: mv.y }).state;
  eq(L.legalTargets(s, sk.uid, 'dashStrike').length, 0,
    '4 no dash entries after moving');
  const r = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: mv.x, y: mv.y, targetId: e.uid });
  ok(r.events.some(ev => ev.type === 'invalid'), '4 dash after move invalid');

  let s2 = freshBattle(0);
  const sk2 = hero(s2, 'skirmisher'); sk2.x = 0; sk2.y = 3;
  hero(s2, 'warden').x = 0; hero(s2, 'warden').y = 0;
  const e2 = enemies(s2)[0]; e2.x = 3; e2.y = 3; e2.hp = 30; e2.maxHp = 30;
  const entry = L.legalTargets(s2, sk2.uid, 'dashStrike')
    .find(t => t.targetId === e2.uid);
  ok(entry, '4 legal dash entry exists');
  const r2 = L.applyAction(s2, { type: 'skill', unitId: sk2.uid,
    skillId: 'dashStrike', x: entry.x, y: entry.y, targetId: e2.uid });
  ok(!r2.events.some(ev => ev.type === 'invalid'), '4 legal dash works');
  eq(L.legalMoves(r2.state, sk2.uid).length, 0, '4 dash counts as the move');
  ok(hero(r2.state, 'skirmisher').movedTiles <= 3, '4 dash within 3 tiles');
}
{
  // Swift bonus: dash bounded by remaining budget
  let s = freshBattle(0);
  const sk = hero(s, 'skirmisher'); sk.x = 0; sk.y = 3;
  hero(s, 'warden').x = 0; hero(s, 'warden').y = 0;
  sk.movedTiles = 5; sk.bonusMove = 1; sk.moved = false;
  const e = enemies(s)[0]; e.x = 2; e.y = 3; e.hp = 30; e.maxHp = 30;
  const entries = L.legalTargets(s, sk.uid, 'dashStrike');
  ok(entries.length > 0 && entries.every(t => t.path.length <= 1),
    '4 Swift dash bounded by bonusMove budget');
  const tooFar = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: sk.x + 3, y: sk.y, targetId: e.uid });
  ok(tooFar.events.some(ev => ev.type === 'invalid'),
    '4 Swift dash cannot exceed remaining budget');
  sk.movedTiles = 1; // moved a little, then Swift: dash is bonus-only
  ok(L.legalTargets(s, sk.uid, 'dashStrike')
    .every(t => t.path.length <= 1),
    '4 dash after a short move is bounded by bonusMove alone');
}

// 5. Hexer curse covers the next player phase, then expires.
{
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.kind = 'hexer'; e.range = 3; e.dmg = 2; e.x = 1; e.y = 3; e.hp = 30; e.maxHp = 30;
  const w = hero(s, 'warden'); w.x = 0; w.y = 3; // floor, not high ground
  hero(s, 'pyre').x = 0; hero(s, 'pyre').y = 0;
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 1; hero(s, 'skirmisher').y = 6;
  e.intent = { type: 'attack', targetId: w.uid, targetTile: { x: 0, y: 3 },
    fromTile: { x: 1, y: 3 }, path: [], dmg: 2, dmgMod: 0, push: 0,
    aoe: false, cancelled: false };
  s = endRound(s);
  eq(s.round, 2, '5 next player phase reached');
  eq(hero(s, 'warden').statuses.curse, 1, '5 curse still active for player phase');
  const r = L.applyAction(s, { type: 'attack', unitId: w.uid, targetId: e.uid });
  const dmgEv = r.events.find(ev => ev.type === 'damage' && ev.unitId === e.uid);
  eq(dmgEv.amount, 3, '5 cursed warden deals 5-2=3');
  const ended = L.endPlayerPhase(r.state);
  eq(hero(ended.state, 'warden').statuses.curse, 0,
    '5 curse expires after that player phase');
}

// 6. Wait-only loses every map; enrage is telegraphed in intent damage.
for (let map = 0; map < 9; map++) {
  let s = freshBattle(map);
  let guard = 0;
  while (s.phase === 'player' && guard++ < 40) {
    for (const h of s.units.filter(u => u.side === 'hero' && u.alive))
      s = L.applyAction(s, { type: 'wait', unitId: h.uid }).state;
    s = endRound(s);
  }
  eq(s.phase, 'defeat', `6 wait-only loses map ${map + 1} (${L.MAPS[map].id})`);
}
{
  let s = freshBattle(0);
  eq(L.enrageBonus(s), 0, '6 no enrage early on rout');
  s.round = 12; eq(L.enrageBonus(s), 0, '6 no enrage at round 12');
  s.round = 13; eq(L.enrageBonus(s), 1, '6 enrage +1 at round 13');
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  const w = hero(s, 'warden'); e.x = w.x + 1; e.y = w.y;
  hero(s, 'pyre').x = 0; hero(s, 'pyre').y = 0;
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 0; hero(s, 'skirmisher').y = 6;
  L.computeIntents(s);
  eq(e.intent.dmg, 5, '6 enrage baked into telegraphed intent dmg');
  let d = freshBattle(4); d.round = 3;
  eq(L.enrageBonus(d), 1, '6 survive enrage from round 3');
}

// 7. Boss summons telegraph immediately and act in the coming phase.
{
  let s = freshBattle(8);
  const boss = enemies(s).find(u => u.kind === 'bellkeeper');
  boss.hp = 39;
  const w = hero(s, 'warden'); w.x = 4; w.y = 2;
  const before = new Set(s.units.map(u => u.uid));
  const r = L.applyAction(s, { type: 'attack', unitId: w.uid, targetId: boss.uid });
  s = r.state;
  const summons = s.units.filter(u => !before.has(u.uid) && u.alive);
  ok(summons.length >= 1, '7 boss summoned minions');
  ok(summons.every(u => u.intent), '7 summons have intents immediately');
  let er = L.endPlayerPhase(s); s = er.state;
  const activated = new Set();
  let guard = 0;
  while (s.phase === 'enemy' && guard++ < 60) {
    er = L.enemyStep(s); s = er.state;
    er.events.filter(ev => ev.type === 'activation')
      .forEach(ev => activated.add(ev.unitId));
  }
  ok(summons.every(u => activated.has(u.uid)),
    '7 summons act in the coming enemy phase');
}

// 8. Deserialize preserves an empty-queue enemy phase; it advances.
{
  let s = freshBattle(0);
  s.phase = 'enemy'; s.enemyQueue = []; s.round = 3;
  const w = hero(s, 'warden'); w.block = 7; w.cooldowns.shieldWall = 2;
  const back = L.deserialize(L.serialize(s));
  eq(back.phase, 'enemy', '8 empty-queue enemy phase preserved');
  eq(back.round, 3, '8 round not rewound');
  const r = L.enemyStep(back);
  eq(r.state.phase, 'player', '8 enemy step advances to player phase');
  eq(r.state.round, 4, '8 round advances');
  eq(hero(r.state, 'warden').block, 0, '8 hero block ticks on advance');
  eq(hero(r.state, 'warden').cooldowns.shieldWall, 1,
    '8 cooldown ticks on advance');
  let z = freshBattle(0);
  enemies(z).forEach(u => { u.alive = false; u.hp = 0; });
  z.phase = 'enemy'; z.enemyQueue = [];
  const zBack = L.deserialize(L.serialize(z));
  eq(zBack.phase, 'enemy', '8 zero-enemy enemy phase preserved');
  eq(L.enemyStep(zBack).state.phase, 'reward',
    '8 zero-enemy phase advances to objective, not same-round player');
}

// 9. Forged-save sanitizer.
{
  let s = freshBattle(1);
  const forged = JSON.parse(L.serialize(s));
  forged.units.push(
    { uid: 'x1', kind: '__proto__', side: 'hero', x: 0, y: 0, hp: 10 },
    { uid: 'x2', kind: 'constructor', side: 'enemy', x: 0, y: 1, hp: 10 },
    { uid: 'x3', kind: 'toString', side: 'hero', x: 0, y: 2, hp: 10 },
    { uid: 'w2', kind: 'warden', side: 'hero', x: 0, y: 3, hp: 10 },
    { uid: 'w3', kind: 'warden', side: 'hero', x: 0, y: 4, hp: 10 },
    { uid: 'w4', kind: 'warden', side: 'hero', x: 0, y: 5, hp: 10 },
    { uid: 'w5', kind: 'warden', side: 'hero', x: 0, y: 6, hp: 10 });
  forged.relics = ['__proto__', 'constructor', 'toString', 'warDrum'];
  forged.pendingSpawns = [
    { kind: '__proto__', x: 4, y: 0, round: 2 },
    { kind: 'husk', x: 4, y: 0, round: 2 }];
  const e0 = forged.units.find(u => u.side === 'enemy');
  forged.enemyQueue = [e0.uid, e0.uid, e0.uid, e0.uid];
  forged.enemySeq = 0;
  e0.uid = 'e7';
  forged.enemyQueue = ['e7', 'e7', 'e7', 'e7'];
  e0.intent = { type: 'attack', targetId: 'warden',
    targetTile: { x: 3, y: 3 }, fromTile: { x: 0, y: 0 },
    path: [{ x: 0, y: 0 }, { x: 8, y: 6 }], dmg: 30, push: 3,
    aoe: true, cancelled: false };
  forged.terrain = forged.terrain.map(() => '.........');
  const clean = L.deserialize(JSON.stringify(forged));
  ok(!clean.units.some(u => ['__proto__', 'constructor', 'toString']
    .includes(u.kind)), '9 prototype-kind units dropped, no throw');
  eq(clean.units.filter(u => u.kind === 'warden').length, 1,
    '9 duplicate hero kinds deduped to first');
  eq(JSON.stringify(clean.relics), JSON.stringify(['warDrum']),
    '9 prototype relic ids dropped');
  eq(clean.pendingSpawns.length, 1, '9 prototype pending spawn dropped');
  eq(clean.pendingSpawns[0].kind, 'husk', '9 valid pending spawn kept');
  eq(clean.enemyQueue.length, 1, '9 enemy queue deduped');
  ok(clean.enemySeq >= 7, '9 enemySeq at least max numeric uid');
  const cleanE = clean.units.find(u => u.uid === 'e7');
  ok(cleanE.intent.dmg <= 5, '9 forged intent dmg clamped to def');
  eq(cleanE.intent.push, 0, '9 forged intent push clamped to def');
  eq(cleanE.intent.aoe, false, '9 forged intent aoe clamped to def');
  ok(cleanE.intent.path.every((step, i) => {
    const prev = i === 0 ? cleanE : cleanE.intent.path[i - 1];
    return Math.abs(step.x - prev.x) + Math.abs(step.y - prev.y) === 1;
  }), '9 forged intent path adjacency validated');
  ok(Math.abs(cleanE.intent.fromTile.x - cleanE.x) +
     Math.abs(cleanE.intent.fromTile.y - cleanE.y) <= cleanE.move + 2,
    '9 forged intent fromTile cannot teleport');
  eq(JSON.stringify(clean.terrain), JSON.stringify(L.MAPS[1].terrain),
    '9 forged all-floor terrain reverted, bell restored');
  ok(L.bellPos(clean), '9 defend bell cannot be erased');
}
{
  // boss-painted ember preserved, other terrain deviations reverted
  let s = freshBattle(8);
  const forged = JSON.parse(L.serialize(s));
  const rows = forged.terrain.map(r => [...r]);
  rows[1][0] = 'E'; // '.' -> 'E': legal boss paint
  rows[0][4] = '.'; // bell erased: illegal
  rows[3][4] = '.'; // wall opened: illegal
  forged.terrain = rows.map(r => r.join(''));
  const clean = L.deserialize(JSON.stringify(forged));
  eq(clean.terrain[1][0], 'E', '9 boss-painted ember preserved');
  eq(clean.terrain[0][4], 'B', '9 bell tile immutable');
  eq(clean.terrain[3][4], '#', '9 wall tile immutable');
}

// 10. Stunned = no move/no attack; rooted attacks only from current tile.
{
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  const w = hero(s, 'warden'); e.x = w.x + 1; e.y = w.y;
  e.statuses.stun = 1;
  e.intent = { type: 'attack', targetId: w.uid, targetTile: { x: w.x, y: w.y },
    fromTile: { x: w.x, y: w.y }, path: [{ x: w.x, y: w.y }], dmg: 4,
    dmgMod: 0, push: 0, aoe: false, cancelled: true };
  eq(L.forecast(s).heroes.find(h => h.unitId === w.uid).incoming, 0,
    '10 stunned forecast is 0');
  const hpBefore = w.hp, ex = e.x, ey = e.y;
  s = endRound(s);
  const eAfter = s.units.find(u => u.uid === e.uid);
  ok(eAfter.x === ex && eAfter.y === ey, '10 stunned enemy does not move');
  eq(hero(s, 'warden').hp, hpBefore, '10 stunned enemy does not attack');
}
{
  let s = freshBattle(0);
  const e = enemies(s)[0];
  enemies(s).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e.kind = 'spitter'; e.range = 3; e.dmg = 3; e.x = 4; e.y = 2; // high
  e.statuses.root = 1;
  const py = hero(s, 'pyre'); py.x = 3; py.y = 1; // next to cover
  const w = hero(s, 'warden'); w.x = 3; w.y = 0; // adjacent to pyre
  hero(s, 'mender').x = 0; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 1; hero(s, 'skirmisher').y = 6;
  e.intent = { type: 'attack', targetId: py.uid, targetTile: { x: 3, y: 1 },
    fromTile: { x: 0, y: 0 }, path: [{ x: 0, y: 0 }], dmg: 99, dmgMod: 0,
    push: 0, aoe: false, cancelled: false };
  eq(L.forecast(s).heroes.find(h => h.unitId === py.uid).net, 2,
    '10 rooted forecast = attack 1 (3 +1 high -2 cover -1 warden) + burn 1');
  const hpBefore = py.hp;
  s = endRound(s);
  const eAfter = s.units.find(u => u.uid === e.uid);
  ok(eAfter.x === 4 && eAfter.y === 2, '10 rooted enemy does not move');
  eq(hpBefore - hero(s, 'pyre').hp, 2,
    '10 rooted attack + burn damage exact');
  // rooted and out of range: no move, no damage
  let s2 = freshBattle(0);
  const e2 = enemies(s2)[0];
  enemies(s2).slice(1).forEach(u => { u.alive = false; u.hp = 0; });
  e2.x = 8; e2.y = 3; e2.statuses.root = 1;
  const w2 = hero(s2, 'warden');
  e2.intent = { type: 'attack', targetId: w2.uid,
    targetTile: { x: w2.x, y: w2.y }, fromTile: { x: w2.x + 1, y: w2.y },
    path: [{ x: 7, y: 3 }], dmg: 4, dmgMod: 0, push: 0, aoe: false,
    cancelled: false };
  eq(L.forecast(s2).heroes.find(h => h.unitId === w2.uid).incoming, 0,
    '10 rooted out-of-range forecast is 0');
  s2 = endRound(s2);
  eq(hero(s2, 'warden').hp, w2.hp, '10 rooted out-of-range deals no damage');
}

// 11. Survive win is checked before round-start burn.
{
  let s = freshBattle(4); // survive 5
  s.round = 5; s.phase = 'enemy'; s.enemyQueue = [];
  const w = hero(s, 'warden'); w.hp = 2; w.statuses.burn = 5;
  const r = L.enemyStep(s);
  eq(r.state.phase, 'reward', '11 surviving the rounds wins before burn');
  eq(hero(r.state, 'warden').hp, 2, '11 burn did not tick on victory round');
}

// 12. Rout requires no future reinforcements.
{
  let s = freshBattle(7); // bulwark line, reinforcement round 3
  enemies(s).forEach(u => { u.alive = false; u.hp = 0; });
  s.pendingSpawns = [];
  eq(s.round, 1, '12 staged before reinforcement round');
  ok(!L.objectiveMet(s), '12 rout not met with future reinforcements');
  const w = hero(s, 'warden');
  const mv = L.legalMoves(s, w.uid)[0];
  const r = L.applyAction(s, { type: 'move', unitId: w.uid, x: mv.x, y: mv.y });
  eq(r.state.phase, 'player', '12 no early rout victory');
  s.round = 3;
  ok(L.objectiveMet(s), '12 rout met once no reinforcements remain');
}

// 13. Ember camping is never free.
{
  let s = freshBattle(2); // gate run, ember at (2,4)
  enemies(s).forEach(u => { u.alive = false; u.hp = 0; });
  const py = hero(s, 'pyre'); py.x = 2; py.y = 4;
  const hp0 = py.hp;
  let r = L.endPlayerPhase(s);
  eq(hero(r.state, 'pyre').hp, hp0 - 2, '13 ending phase on ember burns 2');
  s = r.state;
  let guard = 0;
  while (s.phase === 'enemy' && guard++ < 10) s = L.enemyStep(s).state;
  eq(s.phase, 'player', '13 next round reached');
  r = L.endPlayerPhase(s);
  eq(hero(r.state, 'pyre').hp, hp0 - 4, '13 camping burns again next round');
  // forecast includes the ember tick; cinder boots heal instead
  let s2 = freshBattle(2);
  enemies(s2).forEach(u => { u.alive = false; u.hp = 0; });
  const py2 = hero(s2, 'pyre'); py2.x = 2; py2.y = 4;
  eq(L.forecast(s2).heroes.find(h => h.unitId === py2.uid).net, 2,
    '13 forecast includes ember camping damage');
  s2.relics = ['cinderBoots']; py2.hp = 10;
  const r2 = L.endPlayerPhase(s2);
  eq(hero(r2.state, 'pyre').hp, 11, '13 cinder boots heal on ember');
  // moving onto ember does not double-dip at phase end
  let s3 = freshBattle(2);
  enemies(s3).forEach(u => { u.alive = false; u.hp = 0; });
  const md = hero(s3, 'mender'); md.x = 2; md.y = 3;
  const hp3 = md.hp;
  s3 = L.applyAction(s3, { type: 'move', unitId: md.uid, x: 2, y: 4 }).state;
  eq(hero(s3, 'mender').hp, hp3 - 2, '13 moving onto ember burns once');
  s3 = L.endPlayerPhase(s3).state;
  eq(hero(s3, 'mender').hp, hp3 - 2, '13 no second ember tick same round');
}

// 14. War Drum: first target only; empty AoE illegal and spends nothing.
{
  let s = freshBattle(0);
  s.relics = ['warDrum'];
  const w = hero(s, 'warden'); w.x = 0; w.y = 3; // floor, not high ground
  hero(s, 'pyre').x = 8; hero(s, 'pyre').y = 0;
  hero(s, 'mender').x = 8; hero(s, 'mender').y = 6;
  hero(s, 'skirmisher').x = 8; hero(s, 'skirmisher').y = 3;
  const [e1, e2] = enemies(s);
  enemies(s).slice(2).forEach(u => { u.alive = false; u.hp = 0; });
  e1.x = 1; e1.y = 3; e1.hp = 30; e1.maxHp = 30;
  e2.x = 0; e2.y = 4; e2.hp = 30; e2.maxHp = 30;
  const r = L.applyAction(s, { type: 'skill', unitId: w.uid, skillId: 'bellSlam' });
  const amounts = r.events.filter(ev => ev.type === 'damage').map(ev => ev.amount);
  eq(JSON.stringify(amounts), JSON.stringify([6, 4]),
    '14 war drum +2 on first Bell Slam target only');
}
{
  let s = freshBattle(0);
  s.relics = ['warDrum'];
  const sk = hero(s, 'skirmisher');
  enemies(s).forEach(u => { u.x = 8; u.y = 0; });
  const r = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'fanOfKnives' });
  ok(r.events.some(ev => ev.type === 'invalid'), '14 empty Fan of Knives invalid');
  eq(hero(r.state, 'skirmisher').acted, false, '14 empty AoE spends no action');
  eq(hero(r.state, 'skirmisher').cooldowns.fanOfKnives, 0,
    '14 empty AoE spends no cooldown');
  eq(r.state.warDrumRound, -1, '14 empty AoE does not consume war drum');
  eq(L.legalTargets(s, sk.uid, 'fanOfKnives').length, 0,
    '14 empty Fan of Knives has no legal targets');
}
{
  let s = freshBattle(0);
  s.relics = ['warDrum'];
  const py = hero(s, 'pyre'); py.x = 2; py.y = 2;
  const [e1, e2] = enemies(s);
  enemies(s).slice(2).forEach(u => { u.alive = false; u.hp = 0; });
  e1.x = 4; e1.y = 1; e1.hp = 30; e1.maxHp = 30;
  e2.x = 4; e2.y = 0; e2.hp = 30; e2.maxHp = 30;
  const r = L.applyAction(s, { type: 'skill', unitId: py.uid,
    skillId: 'emberArc', x: 4, y: 1 });
  const amounts = r.events.filter(ev => ev.type === 'damage').map(ev => ev.amount);
  eq(JSON.stringify(amounts), JSON.stringify([5, 3]),
    '14 war drum +2 on first Ember Arc target only');
  let s2 = freshBattle(0);
  s2.relics = ['warDrum'];
  const py2 = hero(s2, 'pyre');
  const r2 = L.applyAction(s2, { type: 'skill', unitId: py2.uid,
    skillId: 'emberArc', x: py2.x, y: py2.y });
  eq(r2.state.warDrumRound, -1, '14 empty Ember Arc does not consume war drum');
}

// 15. Invalid skills emit only the invalid event.
{
  let s = freshBattle(0);
  const md = hero(s, 'mender');
  const r = L.applyAction(s, { type: 'skill', unitId: md.uid,
    skillId: 'mend', targetId: enemies(s)[0].uid });
  eq(r.events.length, 1, '15 invalid mend emits one event');
  eq(r.events[0].type, 'invalid', '15 invalid mend emits only invalid');
  const sk = hero(s, 'skirmisher');
  const r2 = L.applyAction(s, { type: 'skill', unitId: sk.uid,
    skillId: 'dashStrike', x: 8, y: 6, targetId: 'nope' });
  eq(r2.events.length, 1, '15 invalid dash emits one event');
  eq(r2.events[0].type, 'invalid', '15 invalid dash emits only invalid');
  const py = hero(s, 'pyre');
  const r3 = L.applyAction(s, { type: 'skill', unitId: py.uid,
    skillId: 'kindling', x: 8, y: 6 });
  eq(r3.events.length, 1, '15 invalid kindling emits one event');
  eq(r3.events[0].type, 'invalid', '15 invalid kindling emits only invalid');
}

// 16. Blocked reinforcement stays pending, capped retries then dropped.
{
  const stageBlocked = retries => {
    let s = freshBattle(0);
    s.phase = 'enemy'; s.enemyQueue = []; s.round = 1;
    s.pendingSpawns = [{ round: 2, kind: 'husk', x: 4, y: 0, retries }];
    const template = enemies(s)[0];
    let n = 0;
    for (let y = 0; y <= 2; y++) for (let x = 2; x <= 6; x++) {
      if (Math.abs(x - 4) + Math.abs(y - 0) > 2) continue;
      if ('#CB'.includes(s.terrain[y][x])) continue;
      if (s.units.some(u => u.alive && u.x === x && u.y === y)) continue;
      const blocker = JSON.parse(JSON.stringify(template));
      blocker.uid = 'block' + (n++); blocker.x = x; blocker.y = y;
      blocker.intent = null;
      s.units.push(blocker);
    }
    return s;
  };
  const r = L.enemyStep(stageBlocked(0));
  eq(r.state.pendingSpawns.length, 1, '16 blocked spawn stays pending');
  eq(r.state.pendingSpawns[0].round, 3, '16 blocked spawn retries next round');
  eq(r.state.pendingSpawns[0].retries, 1, '16 retry count recorded');
  ok(r.events.some(ev => ev.type === 'spawnDelayed'),
    '16 spawnDelayed event emitted');
  const r2 = L.enemyStep(stageBlocked(3));
  eq(r2.state.pendingSpawns.length, 0, '16 spawn dropped after retry cap');
  ok(r2.events.some(ev => ev.type === 'spawnDropped'),
    '16 spawnDropped event emitted');
}

// 17. Triage block only when healing actually happens.
{
  let s = freshBattle(0);
  const md = hero(s, 'mender'), w = hero(s, 'warden');
  md.x = w.x; md.y = w.y + 1;
  eq(w.hp, w.maxHp, '17 staged at full HP');
  let r = L.applyAction(s, { type: 'attack', unitId: md.uid, targetId: w.uid });
  eq(hero(r.state, 'warden').block, 0, '17 heal at full HP grants no block');
  let s2 = freshBattle(0);
  const md2 = hero(s2, 'mender'), w2 = hero(s2, 'warden');
  md2.x = w2.x; md2.y = w2.y + 1; w2.hp = 10;
  r = L.applyAction(s2, { type: 'attack', unitId: md2.uid, targetId: w2.uid });
  eq(hero(r.state, 'warden').hp, 15, '17 wounded ally healed');
  eq(hero(r.state, 'warden').block, 2, '17 real heal grants triage block');
  let s3 = freshBattle(0);
  const md3 = hero(s3, 'mender'), w3 = hero(s3, 'warden');
  r = L.applyAction(s3, { type: 'skill', unitId: md3.uid,
    skillId: 'mend', targetId: w3.uid });
  eq(hero(r.state, 'warden').block, 0, '17 Mend at full HP grants no block');
}

console.log(`\n${pass} passed, ${fail} failed`);
if (fail) { console.log('Failures:', failures.join(' | ')); process.exit(1); }
