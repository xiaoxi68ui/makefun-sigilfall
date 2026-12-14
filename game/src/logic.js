/* SIGILFALL - pure turn-based tactics logic.
   No imports, no network, no DOM. State is plain JSON data throughout,
   so a mid-battle save (intents, cooldowns, sigils, block, RNG state,
   relics, campaign progress, ledger) resumes exactly.
   API attaches to globalThis.SigilfallLogic and module.exports if present.

   Action shapes accepted by applyAction(state, action):
     {type:'move',   unitId, x, y}
     {type:'attack', unitId, targetId}                  basic attack / heal
     {type:'skill',  unitId, skillId, targetId?, x?, y?}
         dashStrike also takes x,y (destination) + optional targetId;
         backdraft takes x,y of a sigil tile; cleanse/swapStep take
         targetId of an ally (swapStep never the Skirmisher herself)
     {type:'wait',   unitId}
     {type:'endTurn'}                                   = endPlayerPhase
     {type:'reward', choiceIndex} or {type:'reward', choiceId}
   applyAction / endPlayerPhase / enemyStep / greedyBotTurn all return
   {state, events} (enemyStep also returns done:boolean). Inputs are never
   mutated; every call works on a deep clone. Illegal actions return the
   unchanged state plus one {type:'invalid', reason} event.
   greedyBotTurn plays every hero's activation but does NOT end the phase;
   the caller then calls endPlayerPhase + enemyStep until done.
*/
(function () {
  'use strict';

  var GRID_W = 9, GRID_H = 7, VERSION = 2;

  // ---------------------------------------------------------------- data
  var HEROES = {
    warden: {
      kind: 'warden', name: 'Warden', title: 'Bell Warden', hp: 26, move: 3,
      speed: 4, element: 'FROST', color: '#f2b33d',
      basic: { name: 'Mace', range: 1, dmg: 5, push: 1 },
      skills: ['shieldWall', 'bellSlam', 'toll'],
      passive: { name: 'Bulwark', desc: 'Adjacent allies take 1 less damage.' },
      sigilDesc: 'FROST sigil: 3 damage and root (move 0 next activation).'
    },
    pyre: {
      kind: 'pyre', name: 'Pyre', title: 'Ember Pyre', hp: 18, move: 3,
      speed: 6, element: 'BURN', color: '#ff6b35',
      basic: { name: 'Cinder Bolt', range: 3, dmg: 4, push: 0 },
      skills: ['emberArc', 'kindling', 'backdraft'],
      passive: { name: 'Cinder', desc: 'Her BURN sigils deal 1 extra damage.' },
      sigilDesc: 'BURN sigil: 4 damage and burn 2 at next round start.'
    },
    mender: {
      kind: 'mender', name: 'Mender', title: 'Ward Mender', hp: 20, move: 4,
      speed: 5, element: 'WARD', color: '#3ddc97',
      basic: { name: 'Ward Bolt', range: 2, dmg: 3, push: 0, heal: 5 },
      skills: ['mend', 'aegisBloom', 'cleanse'],
      passive: { name: 'Triage',
        desc: 'Healing a wounded ally also grants 2 block.' },
      sigilDesc: 'WARD sigil: enemy takes 2 and is pushed; ally heals 3.'
    },
    skirmisher: {
      kind: 'skirmisher', name: 'Skirmisher', title: 'Storm Skirmisher',
      hp: 20, move: 5, speed: 8, element: 'SHOCK', color: '#4cc9f0',
      basic: { name: 'Twin Knives', range: 1, dmg: 4, push: 0, flank: 3 },
      skills: ['dashStrike', 'fanOfKnives', 'swapStep'],
      passive: { name: 'Swift', desc: '+1 move after a kill.' },
      sigilDesc: 'SHOCK sigil: 3 damage and stun (telegraphed attack lost).'
    }
  };
  var HERO_ORDER = ['warden', 'pyre', 'mender', 'skirmisher'];

  var SKILLS = {
    shieldWall: { id: 'shieldWall', hero: 'warden', name: 'Shield Wall', cd: 3,
      range: 0, target: 'self', desc: 'Self and adjacent allies gain 6 block.' },
    bellSlam: { id: 'bellSlam', hero: 'warden', name: 'Bell Slam', cd: 4,
      range: 1, target: 'self', dmg: 4, push: 2,
      desc: 'All adjacent enemies take 4 and are pushed 2.' },
    emberArc: { id: 'emberArc', hero: 'pyre', name: 'Ember Arc', cd: 3,
      range: 3, target: 'tile', dmg: 3,
      desc: 'Target tile and orthogonal neighbors: enemies take 3.' },
    kindling: { id: 'kindling', hero: 'pyre', name: 'Kindling', cd: 4,
      range: 3, target: 'tile',
      desc: 'Paint BURN sigils on up to 3 tiles around the target.' },
    mend: { id: 'mend', hero: 'mender', name: 'Mend', cd: 2,
      range: 3, target: 'ally', heal: 7, desc: 'Heal an ally for 7.' },
    aegisBloom: { id: 'aegisBloom', hero: 'mender', name: 'Aegis Bloom', cd: 3,
      range: 3, target: 'ally', block: 8, desc: 'An ally gains 8 block.' },
    dashStrike: { id: 'dashStrike', hero: 'skirmisher', name: 'Dash Strike',
      cd: 3, range: 3, target: 'dash', dmg: 5,
      desc: 'Move up to 3 (counts as your move), then strike an adjacent enemy for 5.' },
    fanOfKnives: { id: 'fanOfKnives', hero: 'skirmisher', name: 'Fan of Knives',
      cd: 3, range: 1, target: 'self', dmg: 3,
      desc: 'All adjacent enemies take 3.' },
    toll: { id: 'toll', hero: 'warden', name: 'Toll', cd: 4,
      range: 2, target: 'self', dmg: 2, pull: 1,
      desc: 'Enemies within 2 take 2 and are pulled 1 toward the Warden. ' +
        'Enemies already adjacent stay put (no crash).' },
    backdraft: { id: 'backdraft', hero: 'pyre', name: 'Backdraft', cd: 3,
      range: 3, target: 'tile', dmg: 3,
      desc: 'Detonate a sigil within 3: enemies on or next to it take 3, ' +
        'then adjacent sigils chain. The sigil element effect does not apply.' },
    cleanse: { id: 'cleanse', hero: 'mender', name: 'Cleanse', cd: 3,
      range: 3, target: 'ally', heal: 4,
      desc: 'Heal an ally for 4 and clear curse. ' +
        'Only wounded or cursed allies can be targeted.' },
    swapStep: { id: 'swapStep', hero: 'skirmisher', name: 'Swap Step',
      cd: 3, range: 3, target: 'ally',
      desc: 'Swap places with an ally within 3 (line of sight, not yourself). ' +
        'Each hero triggers a WARD sigil on the landing tile, takes ember ' +
        'damage if landing on ember (once per round), then paints their own ' +
        'sigil there (never on ember; other sigils are replaced). ' +
        'Uses neither hero move.' }
  };

  var ENEMIES = {
    husk:     { kind: 'husk', name: 'Husk', hp: 14, move: 3, speed: 3,
      range: 1, dmg: 4, push: 0, desc: 'Shambling melee.' },
    skitter:  { kind: 'skitter', name: 'Skitter', hp: 10, move: 5, speed: 9,
      range: 1, dmg: 3, push: 0, desc: 'Very fast, fragile.' },
    spitter:  { kind: 'spitter', name: 'Spitter', hp: 12, move: 3, speed: 5,
      range: 3, dmg: 3, push: 0, burn: 1, desc: 'Ranged, sets targets burning.' },
    brute:    { kind: 'brute', name: 'Brute', hp: 22, move: 2, speed: 2,
      range: 1, dmg: 7, push: 1, desc: 'Slow, huge hits, pushes.' },
    lancer:   { kind: 'lancer', name: 'Lancer', hp: 14, move: 3, speed: 6,
      range: 2, dmg: 5, push: 1, line: true,
      desc: 'Strikes in a straight line at range 2, pushes.' },
    hexer:    { kind: 'hexer', name: 'Hexer', hp: 12, move: 3, speed: 6,
      range: 3, dmg: 2, push: 0, hex: true,
      desc: 'Strips block and curses (-2 damage dealt next round).' },
    bulwark:  { kind: 'bulwark', name: 'Bulwark', hp: 26, move: 2, speed: 2,
      range: 1, dmg: 4, push: 0, armor: 2, guard: 2,
      desc: 'Armored (-2 damage taken, min 1); adjacent allies -2.' },
    mortar:   { kind: 'mortar', name: 'Mortar', hp: 12, move: 2, speed: 3,
      range: 4, minRange: 2, dmg: 4, push: 0, aoe: true,
      desc: 'Telegraphs a tile; blast hits it and neighbors.' },
    chainhook: { kind: 'chainhook', name: 'Chainhook', hp: 13, move: 3,
      speed: 5, range: 3, dmg: 2, push: 0, pull: 1,
      desc: 'Ranged hook: on a hit, pulls the target 1 toward it. ' +
        'Iron Boots prevents the pull. Heroes only spring WARD ' +
        'sigils, so a pull onto FROST/BURN/SHOCK leaves it armed.' },
    unchained: { kind: 'unchained', name: 'Unchained', hp: 12, move: 4,
      speed: 7, range: 1, dmg: 4, push: 0, chainProof: true,
      desc: 'Chain-proof: sigil chain damage cannot hurt it, but ' +
        'stepping directly on a sigil still triggers that sigil.' },
    gravekeeper: { kind: 'gravekeeper', name: 'Gravekeeper', hp: 16,
      move: 3, speed: 4, range: 1, dmg: 3, push: 0, rage: true,
      desc: 'When an adjacent enemy dies, gains +2 damage per rage ' +
        'stack (max 2 stacks). Hunts the bell on defend maps.' },
    bellkeeper: { kind: 'bellkeeper', name: 'The Bellkeeper', hp: 60, move: 2,
      speed: 4, range: 2, dmg: 8, push: 1, boss: true,
      desc: 'At 66% and 33% HP: summons, tolls the bell, paints ember.' }
  };

  var RELICS = {
    emberHeart: { id: 'emberHeart', name: 'Ember Heart',
      desc: 'BURN sigils deal 2 extra damage.' },
    frostbrand: { id: 'frostbrand', name: 'Frostbrand',
      desc: 'FROST root also cuts the intent damage by 2.' },
    stormCoil: { id: 'stormCoil', name: 'Storm Coil',
      desc: 'SHOCK chains deal 1 extra damage.' },
    wardstone: { id: 'wardstone', name: 'Wardstone',
      desc: 'WARD sigils heal allies for 3 more.' },
    ironBoots: { id: 'ironBoots', name: 'Iron Boots',
      desc: 'Heroes cannot be pushed.' },
    bellRope: { id: 'bellRope', name: 'Bell Rope',
      desc: 'Block from skills is increased by 2.' },
    cinderBoots: { id: 'cinderBoots', name: 'Cinder Boots',
      desc: 'Ember tiles heal heroes for 1 instead of hurting.' },
    highBanner: { id: 'highBanner', name: 'High Banner',
      desc: 'High ground grants +2 damage instead of +1.' },
    longArm: { id: 'longArm', name: 'Long Arm',
      desc: '+1 range on ranged basic attacks.' },
    secondWind: { id: 'secondWind', name: 'Second Wind',
      desc: 'Once per map, a hero at 0 HP revives with 6 HP.' },
    sigilInk: { id: 'sigilInk', name: 'Sigil Ink',
      desc: 'Sigil cap 16; using a skill also paints your tile.' },
    warDrum: { id: 'warDrum', name: 'War Drum',
      desc: 'The first enemy hit by a hero attack each round takes +2.' },
    shatterplate: { id: 'shatterplate', name: 'Shatterplate',
      desc: 'Push crashes deal 3 damage instead of 1.' },
    longFuse: { id: 'longFuse', name: 'Long Fuse',
      desc: 'Sigil chains also spread diagonally (all 8 directions).' },
    bloodLedger: { id: 'bloodLedger', name: 'Blood Ledger',
      desc: 'The first time each round a hero loses HP (damage past ' +
        'block), that hero gains 3 block.' },
    graveTithe: { id: 'graveTithe', name: 'Grave Tithe',
      desc: 'When a hero kills an enemy (including by sigil or chain), ' +
        'that hero gains 2 block.' },
    metronome: { id: 'metronome', name: 'Metronome',
      desc: 'Once per round, a chain of 2 or more sigils reduces ' +
        'every hero skill cooldown by 1.' },
    vigilCandle: { id: 'vigilCandle', name: 'Vigil Candle',
      desc: 'Wait grants 3 block.' },
    counterweight: { id: 'counterweight', name: 'Counterweight',
      desc: 'Hero pushes (basic, Bell Slam, WARD sigil) shove 1 tile ' +
        'farther. Pulls are unchanged.' },
    thornWard: { id: 'thornWard', name: 'Thorn Ward',
      desc: 'When a hero block fully absorbs an enemy attack, the ' +
        'attacker takes 2 damage.' },
    pilgrimStep: { id: 'pilgrimStep', name: "Pilgrim's Step",
      desc: 'Heroes may move through enemy tiles (they still ' +
        'cannot stop on one).' },
    lodestone: { id: 'lodestone', name: 'Lodestone',
      desc: 'Once per round, the first sigil that springs stays ' +
        'painted instead of being consumed; it cannot spring ' +
        'again that round.' },
    anchorChain: { id: 'anchorChain', name: 'Anchor Chain',
      desc: 'Push crashes also root the enemy: it cannot move on ' +
        'its next activation (a crash mid-move stops it at once).' },
    stillwater: { id: 'stillwater', name: 'Stillwater',
      desc: 'A hero who has not moved this turn deals +2 damage ' +
        'with basic attacks.' }
  };

  // Terrain: . floor  # wall  C cover  E ember  H high  B bell  G gate  S spawn
  var MAPS = [
    { id: 'ember-yard', name: 'Ember Yard', act: 1,
      objective: { type: 'rout', rounds: 0,
        desc: 'Rout: defeat every enemy. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '.........',
        '..C...C..',
        '....H....',
        '.H..#..H.',
        '....H....',
        '..C...C..',
        '.........'
      ],
      heroSpawns: [[1, 3], [0, 1], [0, 5], [1, 5]],
      enemies: [['husk', 7, 1], ['husk', 7, 5], ['husk', 6, 3],
        ['skitter', 8, 3]],
      reinforcements: [] },
    { id: 'chapel-bell', name: 'Chapel Bell', act: 1,
      objective: { type: 'defend', rounds: 6,
        desc: 'Defend the bell for 6 rounds. Enemies enrage from round 3 (+1 damage per round).' },
      terrain: [
        '....S....',
        '..C...C..',
        '....H....',
        '.C..B..C.',
        '....H....',
        '..C...C..',
        '....S....'
      ],
      bellHp: 34,
      heroSpawns: [[3, 3], [2, 2], [2, 4], [5, 3]],
      enemies: [['husk', 8, 2], ['husk', 8, 4], ['skitter', 7, 0],
        ['spitter', 8, 6]],
      reinforcements: [{ round: 3, kind: 'skitter', x: 4, y: 0 },
        { round: 4, kind: 'husk', x: 4, y: 6 },
        { round: 5, kind: 'skitter', x: 4, y: 0 }] },
    { id: 'gate-run', name: 'The Gate Run', act: 1,
      objective: { type: 'gate', rounds: 0,
        desc: 'Reach the gate with any hero. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '....#....',
        '..C.#.C..',
        '....#..E.',
        '.H.....HG',
        '..E.#....',
        '..C.#.C..',
        '....#....'
      ],
      heroSpawns: [[1, 3], [0, 2], [0, 4], [1, 5]],
      enemies: [['skitter', 7, 1], ['lancer', 7, 5], ['husk', 7, 3],
        ['spitter', 8, 0]],
      reinforcements: [] },
    { id: 'hookyard', name: 'The Hookyard', act: 1,
      objective: { type: 'rout', rounds: 0,
        desc: 'Rout: defeat every enemy. Chainhooks pull heroes 1 on a hit. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '.........',
        '..C...C..',
        '..E.C.E..',
        '.EECCCEE.',
        '..E.C.E..',
        '..C...C..',
        '.........'
      ],
      heroSpawns: [[0, 3], [0, 1], [0, 5], [1, 5]],
      enemies: [['chainhook', 7, 1], ['chainhook', 7, 5], ['husk', 8, 3],
        ['skitter', 8, 1]],
      reinforcements: [] },
    { id: 'spitter-roost', name: 'Spitter Roost', act: 2,
      objective: { type: 'rout', rounds: 0,
        desc: 'Rout: defeat every enemy. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '.H..#..H.',
        '....C....',
        '..E...E..',
        '.C..H..C.',
        '..E...E..',
        '....C....',
        '.H..#..H.'
      ],
      heroSpawns: [[1, 2], [0, 1], [0, 5], [2, 3]],
      enemies: [['spitter', 7, 1], ['spitter', 7, 5], ['lancer', 6, 3],
        ['hexer', 8, 3], ['skitter', 6, 0]],
      reinforcements: [] },
    { id: 'ember-surge', name: 'Ember Surge', act: 2,
      objective: { type: 'survive', rounds: 5,
        desc: 'Survive 5 rounds. Enemies enrage from round 3 (+1 damage per round).' },
      terrain: [
        'S...C...S',
        '..E...E..',
        '.C..H..C.',
        '....#....',
        '.C..H..C.',
        '..E...E..',
        'S...C...S'
      ],
      heroSpawns: [[3, 3], [2, 2], [2, 4], [5, 3]],
      enemies: [['husk', 7, 1], ['brute', 7, 5], ['skitter', 8, 3]],
      reinforcements: [{ round: 2, kind: 'skitter', x: 0, y: 0 },
        { round: 3, kind: 'husk', x: 8, y: 0 },
        { round: 3, kind: 'brute', x: 0, y: 6 },
        { round: 4, kind: 'skitter', x: 8, y: 6 },
        { round: 4, kind: 'hexer', x: 0, y: 0 }] },
    { id: 'twin-bells', name: 'Twin Bells', act: 2,
      objective: { type: 'defend', rounds: 6,
        desc: 'Defend the bell for 6 rounds. Enemies enrage from round 3 (+1 damage per round).' },
      terrain: [
        '....S....',
        '.H..C..H.',
        '..C...C..',
        '.E..B..E.',
        '..C...C..',
        '.H..C..H.',
        '....S....'
      ],
      bellHp: 38,
      heroSpawns: [[3, 2], [2, 3], [2, 5], [5, 3]],
      enemies: [['brute', 8, 3], ['mortar', 8, 0], ['hexer', 8, 6],
        ['skitter', 7, 1]],
      reinforcements: [{ round: 2, kind: 'skitter', x: 4, y: 0 },
        { round: 3, kind: 'husk', x: 4, y: 0 },
        { round: 4, kind: 'husk', x: 4, y: 6 },
        { round: 5, kind: 'lancer', x: 4, y: 6 }] },
    { id: 'unchained-hollow', name: 'Unchained Hollow', act: 2,
      objective: { type: 'survive', rounds: 5,
        desc: 'Survive 5 rounds. The hollow floor burns - keep moving. Unchained ignore sigil chain damage. Enemies enrage from round 3 (+1 damage per round).' },
      terrain: [
        '....S....',
        '.E..H..E.',
        '..CEEEH..',
        '.HEEEEHH.',
        '..CEEEH..',
        '.E..H..E.',
        '....S....'
      ],
      heroSpawns: [[3, 2], [3, 3], [3, 4], [5, 3]],
      enemies: [['unchained', 6, 2], ['unchained', 6, 4], ['hexer', 7, 3],
        ['spitter', 8, 1]],
      reinforcements: [{ round: 3, kind: 'skitter', x: 4, y: 0 },
        { round: 4, kind: 'chainhook', x: 4, y: 6 }] },
    { id: 'lancer-causeway', name: 'Lancer Causeway', act: 3,
      objective: { type: 'gate', rounds: 0,
        desc: 'Reach the gate with any hero. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '..#...#..',
        '..#.#.#..',
        '..#...#..',
        '.H.E.E.HG',
        '..#...#..',
        '..#.#.#..',
        '..#...#..'
      ],
      heroSpawns: [[1, 3], [0, 2], [0, 4], [1, 1]],
      enemies: [['lancer', 5, 2], ['lancer', 5, 4], ['bulwark', 7, 3],
        ['mortar', 8, 1], ['skitter', 4, 3]],
      reinforcements: [] },
    { id: 'bulwark-line', name: 'The Bulwark Line', act: 3,
      objective: { type: 'rout', rounds: 0,
        desc: 'Rout: defeat every enemy. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        '....S....',
        '.C..H..C.',
        '....E....',
        '.H..#..H.',
        '....E....',
        '.C..H..C.',
        '....S....'
      ],
      heroSpawns: [[1, 3], [0, 1], [0, 5], [2, 3]],
      enemies: [['bulwark', 6, 3], ['hexer', 7, 2], ['mortar', 8, 4],
        ['brute', 7, 4], ['skitter', 6, 1]],
      reinforcements: [{ round: 3, kind: 'skitter', x: 4, y: 0 }] },
    { id: 'grave-choir', name: 'The Grave Choir', act: 3,
      objective: { type: 'defend', rounds: 6,
        desc: 'Defend the bell for 6 rounds. Gravekeepers gain +2 damage when an adjacent enemy dies (max 2 stacks). Enemies enrage from round 3 (+1 damage per round).' },
      terrain: [
        '....S....',
        '.H..C..H.',
        '..C...C..',
        '.E..B..E.',
        '..C...C..',
        '.H..C..H.',
        '....S....'
      ],
      bellHp: 40,
      heroSpawns: [[3, 2], [2, 3], [2, 5], [5, 3]],
      enemies: [['gravekeeper', 8, 2], ['gravekeeper', 8, 4],
        ['bulwark', 6, 3], ['mortar', 8, 0]],
      reinforcements: [{ round: 3, kind: 'husk', x: 4, y: 0 },
        { round: 4, kind: 'lancer', x: 4, y: 6 },
        { round: 5, kind: 'husk', x: 4, y: 0 }] },
    { id: 'bellkeeper', name: 'The Bellkeeper', act: 3,
      objective: { type: 'boss', rounds: 0,
        desc: 'Defeat the Bellkeeper and rout the rest. Enemies enrage after round 12 (+1 damage per round).' },
      terrain: [
        'S...B...S',
        '..C...C..',
        '.H..E..H.',
        '....#....',
        '.H..E..H.',
        '..C...C..',
        '....S....'
      ],
      bellHp: 999,
      heroSpawns: [[3, 5], [2, 6], [6, 6], [5, 5]],
      enemies: [['bellkeeper', 4, 1], ['hexer', 1, 1], ['mortar', 7, 1],
        ['skitter', 3, 3]],
      reinforcements: [] }
  ];

  // ---------------------------------------------------------------- utils
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function hasOwn(obj, key) {
    return !!obj && Object.prototype.hasOwnProperty.call(obj, key);
  }
  function clamp(v, lo, hi) {
    v = Number(v); if (!isFinite(v)) v = lo;
    return Math.max(lo, Math.min(hi, v));
  }
  function inBounds(x, y) { return x >= 0 && x < GRID_W && y >= 0 && y < GRID_H; }
  function manhattan(a, b) { return Math.abs(a.x - b.x) + Math.abs(a.y - b.y); }
  function tileAt(state, x, y) {
    if (!inBounds(x, y) || !state.terrain || !state.terrain[y]) return '#';
    return state.terrain[y].charAt(x);
  }
  function setTile(state, x, y, ch) {
    var row = state.terrain[y];
    state.terrain[y] = row.substring(0, x) + ch + row.substring(x + 1);
  }
  function unitById(state, id) {
    for (var i = 0; i < state.units.length; i++)
      if (state.units[i].uid === id) return state.units[i];
    return null;
  }
  function unitAt(state, x, y) {
    for (var i = 0; i < state.units.length; i++) {
      var u = state.units[i];
      if (u.alive && u.x === x && u.y === y) return u;
    }
    return null;
  }
  function living(state, side) {
    return state.units.filter(function (u) {
      return u.alive && (!side || u.side === side);
    });
  }
  function hasRelic(state, id) { return state.relics.indexOf(id) >= 0; }
  function sigilAt(state, x, y) {
    for (var i = 0; i < state.sigils.length; i++)
      if (state.sigils[i].x === x && state.sigils[i].y === y) return state.sigils[i];
    return null;
  }
  // mulberry32, state carried in state.rngState (uint32)
  function nextRandom(state) {
    var t = (state.rngState = (state.rngState + 0x6D2B79F5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  function passable(state, x, y, ignoreUid) {
    if (!inBounds(x, y)) return false;
    var t = tileAt(state, x, y);
    if (t === '#' || t === 'C' || t === 'B') return false;
    var u = unitAt(state, x, y);
    return !u || u.uid === ignoreUid;
  }
  function losOneWay(state, a, b) {
    // Bresenham; only walls block sight. Endpoints never block.
    var x = a.x, y = a.y;
    var dx = Math.abs(b.x - a.x), dy = Math.abs(b.y - a.y);
    var sx = a.x < b.x ? 1 : -1, sy = a.y < b.y ? 1 : -1;
    var err = dx - dy, guard = 0;
    while ((x !== b.x || y !== b.y) && guard++ < 64) {
      var e2 = 2 * err;
      if (e2 > -dy) { err -= dy; x += sx; }
      if (e2 < dx) { err += dx; y += sy; }
      if (x === b.x && y === b.y) break;
      if (tileAt(state, x, y) === '#') return false;
    }
    return true;
  }
  function losClear(state, a, b) {
    // Bresenham is direction-dependent on diagonals; sight must be
    // symmetric, so a wall on either rounding path blocks both ways.
    return losOneWay(state, a, b) && losOneWay(state, b, a);
  }
  var DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1]];
  // BFS over passable tiles; returns map key "x,y" -> {x,y,cost,path}
  function bfs(state, unit, maxCost) {
    var seen = {}, queue = [{ x: unit.x, y: unit.y, cost: 0, path: [] }];
    seen[unit.x + ',' + unit.y] = queue[0];
    while (queue.length) {
      var cur = queue.shift();
      if (cur.cost >= maxCost) continue;
      for (var i = 0; i < 4; i++) {
        var nx = cur.x + DIRS[i][0], ny = cur.y + DIRS[i][1];
        var key = nx + ',' + ny;
        if (seen[key]) continue;
        if (!passable(state, nx, ny, unit.uid)) {
          // Pilgrim's Step: heroes may pass through enemy tiles
          // (never stop on one - legalMoves/dash filter those out).
          var occ = unitAt(state, nx, ny);
          var terr = tileAt(state, nx, ny);
          var through = unit.side === 'hero' &&
            hasRelic(state, 'pilgrimStep') && occ &&
            occ.side === 'enemy' && occ.alive &&
            terr !== '#' && terr !== 'C' && terr !== 'B';
          if (!through) continue;
        }
        var node = { x: nx, y: ny, cost: cur.cost + 1,
          path: cur.path.concat([{ x: nx, y: ny }]) };
        seen[key] = node; queue.push(node);
      }
    }
    return seen;
  }
  // Enrage: survive/defend escalate from round 3 so waiting loses;
  // every other objective enrages after round 12 to kill stalls.
  // The bonus is baked into intent.dmg and applied exactly once in
  // enemyAttack (base damage), so the forecast stays exact.
  function enrageBonus(state) {
    var type = state.objective && state.objective.type;
    if (type === 'survive' || type === 'defend')
      return Math.max(0, (state.round || 1) - 2);
    return Math.max(0, (state.round || 1) - 12);
  }
  function moveAllowance(state, unit) {
    if (unit.statuses.root > 0) return 0;
    if (unit.side === 'hero')
      return Math.max(0, unit.move + (unit.bonusMove || 0) -
        (unit.movedTiles || 0));
    return unit.move + (unit.bonusMove || 0);
  }
  function basicRange(state, unit) {
    var r = unit.range;
    if (unit.side === 'hero' && r > 1 && hasRelic(state, 'longArm')) r += 1;
    return r;
  }
  function highBonus(state, unit) {
    if (tileAt(state, unit.x, unit.y) !== 'H') return 0;
    return (unit.side === 'hero' && hasRelic(state, 'highBanner')) ? 2 : 1;
  }
  function adjacentCover(state, x, y) {
    for (var i = 0; i < 4; i++)
      if (tileAt(state, x + DIRS[i][0], y + DIRS[i][1]) === 'C') return true;
    return false;
  }

  // ------------------------------------------------------------ run setup
  function freshLedger() {
    return { rounds: 0, damageDealt: 0, damageTaken: 0, sigilsSprung: 0,
      chains: 0, kills: 0, heals: 0, mapsCleared: 0, heroesDowned: 0 };
  }
  function createRun(seed) {
    var s = (seed === undefined ? 20261214 : seed) >>> 0;
    return {
      version: VERSION, seed: s, rngState: s, mapIndex: 0, nextMapIndex: 0,
      phase: 'campaign', round: 0, terrain: [], objective: null,
      mapId: null, mapName: null, act: 1, bellHp: 0, bellMaxHp: 0,
      units: [], sigils: [], sigilSeq: 0, relics: [],
      party: HERO_ORDER.map(function (k) {
        return { kind: k, hp: HEROES[k].hp, maxHp: HEROES[k].hp, dmgBonus: 0 };
      }),
      ledger: freshLedger(), rewardChoices: null, pendingSpawns: [],
      enemyQueue: [], turnOrder: [], secondWindUsed: false,
      warDrumRound: -1, bloodLedgerRound: -1, metronomeRound: -1,
      lodestoneRound: -1,
      progressCap: 0,
      enemySeq: 0,
      grade: null, score: 0
    };
  }
  function makeUnit(state, kind, side, x, y) {
    var def = side === 'hero' ? HEROES[kind] : ENEMIES[kind];
    var party = null;
    if (side === 'hero')
      party = state.party.filter(function (p) { return p.kind === kind; })[0];
    var maxHp = party ? party.maxHp : def.hp;
    var hp = maxHp;
    if (party) hp = party.hp <= 0 ? Math.ceil(maxHp / 2) : Math.min(party.hp, maxHp);
    var uid = kind;
    if (side !== 'hero') {
      do { uid = 'e' + (++state.enemySeq); }
      while (state.units && unitById(state, uid));
    }
    return {
      uid: uid, kind: kind, side: side, name: def.name, x: x, y: y,
      hp: hp, maxHp: maxHp, move: def.move, speed: def.speed,
      range: side === 'hero' ? def.basic.range : def.range,
      dmg: (side === 'hero' ? def.basic.dmg : def.dmg) +
        (party ? (party.dmgBonus || 0) : 0),
      push: side === 'hero' ? def.basic.push : (def.push || 0),
      pull: side === 'hero' ? 0 : (def.pull || 0), rageStacks: 0,
      block: 0, alive: hp > 0, moved: false, acted: false, bonusMove: 0,
      movedTiles: 0, emberRound: -1, enemyActedRound: -1,
      cooldowns: side === 'hero' ? def.skills.reduce(function (o, k) {
        o[k] = 0; return o;
      }, {}) : {}, statuses: { burn: 0, root: 0, stun: 0, curse: 0 },
      intent: null, bossPhase: 0, element: def.element || null
    };
  }
  function syncParty(state) {
    state.units.forEach(function (u) {
      if (u.side !== 'hero') return;
      var p = state.party.filter(function (q) { return q.kind === u.kind; })[0];
      if (p) { p.hp = Math.max(0, u.hp); p.maxHp = u.maxHp; }
    });
  }
  function refreshTurnOrder(state) {
    var bySpeed = function (a, b) {
      return b.speed - a.speed || (a.uid < b.uid ? -1 : 1);
    };
    state.turnOrder = living(state, 'hero').sort(bySpeed)
      .concat(living(state, 'enemy').sort(bySpeed))
      .map(function (u) { return u.uid; });
  }
  function startBattle(runOrState, mapIndex) {
    var state = clone(runOrState && runOrState.party ? runOrState : createRun());
    var idx = clamp(mapIndex === undefined ? state.nextMapIndex : mapIndex,
      0, MAPS.length - 1) | 0;
    var map = MAPS[idx];
    state.mapIndex = idx; state.nextMapIndex = idx;
    state.mapId = map.id; state.mapName = map.name; state.act = map.act;
    state.terrain = map.terrain.slice();
    state.objective = clone(map.objective);
    state.bellMaxHp = map.bellHp || 0; state.bellHp = state.bellMaxHp;
    state.round = 1; state.phase = 'player'; state.sigils = [];
    state.pendingSpawns = []; state.enemyQueue = []; state.rewardChoices = null;
    state.secondWindUsed = false; state.warDrumRound = -1;
    state.bloodLedgerRound = -1; state.metronomeRound = -1;
    state.lodestoneRound = -1;
    state.enemySeq = 0;
    state.units = [];
    HERO_ORDER.forEach(function (k, i) {
      state.units.push(makeUnit(state, k, 'hero',
        map.heroSpawns[i][0], map.heroSpawns[i][1]));
    });
    map.enemies.forEach(function (e) {
      state.units.push(makeUnit(state, e[0], 'enemy', e[1], e[2]));
    });
    telegraphReinforcements(state, []);
    computeIntents(state);
    refreshTurnOrder(state);
    syncParty(state);
    return state;
  }
  function telegraphReinforcements(state, events) {
    var map = MAPS[state.mapIndex];
    (map.reinforcements || []).forEach(function (r) {
      if (r.round === state.round + 1 &&
          !state.pendingSpawns.some(function (p) {
            return p.round === r.round && p.x === r.x && p.y === r.y;
          })) {
        state.pendingSpawns.push({ round: r.round, kind: r.kind, x: r.x,
          y: r.y, retries: 0 });
        events.push({ type: 'telegraph', kind: r.kind, x: r.x, y: r.y,
          round: r.round });
      }
    });
  }

  // ------------------------------------------------------- damage & death
  function gainBlock(state, unit, amount, events, sourceId) {
    if (!unit.alive || amount <= 0) return;
    unit.block = Math.min(30, unit.block + amount);
    events.push({ type: 'block', unitId: unit.uid, amount: amount,
      block: unit.block, sourceId: sourceId || null });
  }
  function healUnit(state, unit, amount, events, sourceId, triage) {
    if (!unit.alive || amount <= 0) return 0;
    var healed = Math.min(amount, unit.maxHp - unit.hp);
    unit.hp += healed;
    if (unit.side === 'hero') state.ledger.heals += healed;
    events.push({ type: 'heal', unitId: unit.uid, amount: healed,
      hp: unit.hp, sourceId: sourceId || null });
    if (triage && healed > 0) gainBlock(state, unit, 2, events, sourceId);
    syncParty(state);
    return healed;
  }
  function damageAmount(state, attacker, target, base, opts) {
    var amt = base;
    if (attacker) {
      amt += highBonus(state, attacker);
      if (attacker.statuses && attacker.statuses.curse > 0) amt -= 2;
    }
    if (opts.ranged && adjacentCover(state, target.x, target.y)) amt -= 2;
    if (target.side === 'hero') {
      var wardenAdj = living(state, 'hero').some(function (h) {
        return h.kind === 'warden' && h.uid !== target.uid &&
          manhattan(h, target) === 1;
      });
      if (wardenAdj) amt -= 1;
    } else {
      var def = hasOwn(ENEMIES, target.kind) ? ENEMIES[target.kind] : {};
      if (def.armor) amt -= def.armor;
      var guarded = living(state, 'enemy').some(function (e) {
        return e.kind === 'bulwark' && e.uid !== target.uid &&
          manhattan(e, target) === 1;
      });
      if (guarded) amt -= 2;
    }
    if (base > 0) amt = Math.max(1, amt);
    return Math.max(0, amt);
  }
  // Enemy base damage for one activation: printed damage + enrage +
  // intent modifier (Frostbrand weakening). High ground, curse, cover
  // and Warden adjacency are applied exactly once by damageAmount when
  // the hit lands; intent.dmg is only the telegraphed preview of that
  // same computation (see exactEnemyDamage), never fed back as base.
  function enemyBaseDamage(state, e, intent) {
    // Gravekeeper rage is part of base damage, so the telegraph,
    // the forecast simulation and the landed hit all read the same
    // number through exactEnemyDamage / exactBellDamage.
    var rage = e.kind === 'gravekeeper' ? 2 * (e.rageStacks || 0) : 0;
    return e.dmg + enrageBonus(state) + rage +
      ((intent && intent.dmgMod) || 0);
  }
  // Exact damage e would deal to target (a hero unit) attacking from
  // fromTile right now: high ground / curse / cover / Warden adjacency
  // each applied once. Mirrors dealDamage via damageAmount.
  function exactEnemyDamage(state, e, fromTile, target, intent) {
    var base = enemyBaseDamage(state, e, intent);
    if (base <= 0) return 0;
    var fake = { side: 'enemy', kind: e.kind, x: fromTile.x, y: fromTile.y,
      statuses: e.statuses };
    return damageAmount(state, fake, target, base,
      { ranged: e.range > 1 });
  }
  function exactBellDamage(state, e, fromTile, intent) {
    var base = enemyBaseDamage(state, e, intent);
    var amt = base + highBonus(state,
      { side: 'enemy', x: fromTile.x, y: fromTile.y });
    if (e.statuses && e.statuses.curse > 0) amt -= 2;
    return Math.max(0, amt);
  }
  // Returns true if the unit died (and stayed dead).
  function dealDamage(state, target, base, events, opts) {
    opts = opts || {};
    if (state.phase !== 'player' && state.phase !== 'enemy') return false;
    if (!target.alive || base <= 0) return false;
    var attacker = opts.sourceId ? unitById(state, opts.sourceId) : null;
    var amt = opts.raw ? base :
      damageAmount(state, attacker, target, base, opts);
    var absorbed = Math.min(target.block, amt);
    target.block -= absorbed;
    var hpDmg = amt - absorbed;
    target.hp -= hpDmg;
    if (target.side === 'enemy') state.ledger.damageDealt += amt;
    else state.ledger.damageTaken += amt;
    events.push({ type: 'damage', unitId: target.uid, amount: amt,
      hpDamage: hpDmg, absorbed: absorbed, hp: Math.max(0, target.hp),
      sourceId: opts.sourceId || null, kind: opts.kind || 'attack',
      x: target.x, y: target.y });
    if (target.kind === 'bellkeeper' && target.alive && target.hp > 0)
      bossPhaseCheck(state, target, events);
    if (target.hp > 0) {
      // Thorn Ward: a fully absorbed enemy attack bites back for 2.
      // Kind 'thorn' cannot retrigger it (target is the enemy), and
      // crash/ember/burn/sigil damage never counts as an attack.
      if (target.side === 'hero' && hpDmg === 0 && absorbed > 0 &&
          attacker && attacker.side === 'enemy' && attacker.alive &&
          hasRelic(state, 'thornWard') &&
          ['crash', 'ember', 'burn', 'sigil', 'chain', 'thorn']
            .indexOf(opts.kind || 'attack') < 0) {
        events.push({ type: 'thornWard', unitId: target.uid,
          targetId: attacker.uid });
        dealDamage(state, attacker, 2, events,
          { sourceId: target.uid, kind: 'thorn', raw: true });
      }
      // Blood Ledger: first HP loss past block each round grants 3
      // block, which then absorbs later hits in the same phase.
      // Fully absorbed hits (hpDmg 0) do not consume it, and a hit
      // that downs the hero (or triggers Second Wind) grants none.
      if (target.side === 'hero' && hpDmg > 0 &&
          hasRelic(state, 'bloodLedger') &&
          state.bloodLedgerRound !== state.round) {
        state.bloodLedgerRound = state.round;
        events.push({ type: 'bloodLedger', unitId: target.uid });
        gainBlock(state, target, 3, events, target.uid);
      }
      checkObjective(state, events);
      syncParty(state); return false;
    }
    target.hp = 0;
    if (target.side === 'hero' && hasRelic(state, 'secondWind') &&
        !state.secondWindUsed) {
      state.secondWindUsed = true; target.hp = 6; target.block = 0;
      events.push({ type: 'secondWind', unitId: target.uid, hp: 6 });
      syncParty(state); return false;
    }
    target.alive = false; target.block = 0; target.intent = null;
    events.push({ type: 'death', unitId: target.uid, kind: target.kind,
      side: target.side, x: target.x, y: target.y,
      sourceId: opts.sourceId || null });
    if (target.side === 'enemy') {
      state.ledger.kills += 1;
      // Gravekeepers rage when an adjacent enemy dies (+2 damage
      // per stack, max 2), whatever killed it.
      living(state, 'enemy').forEach(function (e) {
        if (e.kind === 'gravekeeper' && manhattan(e, target) === 1 &&
            (e.rageStacks || 0) < 2) {
          e.rageStacks = (e.rageStacks || 0) + 1;
          events.push({ type: 'rage', unitId: e.uid,
            rageStacks: e.rageStacks });
        }
      });
      // Grave Tithe: a hero kill (basic, skill, sigil, chain,
      // crash - any damage whose sourceId is that hero) grants
      // the killer 2 block, even mid enemy phase.
      if (attacker && attacker.side === 'hero' && attacker.alive &&
          hasRelic(state, 'graveTithe')) {
        events.push({ type: 'graveTithe', unitId: attacker.uid });
        gainBlock(state, attacker, 2, events, attacker.uid);
      }
      if (attacker && attacker.kind === 'skirmisher' && attacker.alive) {
        attacker.bonusMove += 1;
        if (attacker.moved) attacker.moved = false; // Swift: may move again
        events.push({ type: 'swift', unitId: attacker.uid });
      }
    } else state.ledger.heroesDowned += 1;
    checkObjective(state, events);
    syncParty(state);
    refreshTurnOrder(state);
    return true;
  }
  function dealBellDamage(state, base, events, sourceId) {
    if (state.bellHp <= 0) return;
    state.bellHp = Math.max(0, state.bellHp - base);
    events.push({ type: 'bellDamage', amount: base, bellHp: state.bellHp,
      sourceId: sourceId || null });
    checkObjective(state, events);
  }
  function bossPhaseCheck(state, boss, events) {
    var frac = boss.hp / boss.maxHp;
    var want = frac <= 0.33 ? 2 : (frac <= 0.66 ? 1 : 0);
    while (boss.bossPhase < want) {
      boss.bossPhase += 1;
      events.push({ type: 'toll', unitId: boss.uid, phase: boss.bossPhase,
        x: boss.x, y: boss.y });
      // Summon two minions on free tiles near the boss.
      var kinds = boss.bossPhase === 1 ? ['husk', 'skitter'] :
        ['skitter', 'hexer'];
      var summoned = [];
      kinds.forEach(function (kind) {
        var spot = freeTileNear(state, boss, 3);
        if (!spot) return;
        var u = makeUnit(state, kind, 'enemy', spot.x, spot.y);
        if (state.phase === 'enemy') u.enemyActedRound = state.round;
        state.units.push(u);
        summoned.push(u);
        events.push({ type: 'spawn', unitId: u.uid, kind: kind,
          x: spot.x, y: spot.y, summon: true });
        onEnterTile(state, u, events, null, true);
      });
      // Toll: push every hero 1 away from the boss.
      living(state, 'hero').forEach(function (h) {
        var dx = Math.sign(h.x - boss.x), dy = Math.sign(h.y - boss.y);
        if (Math.abs(h.x - boss.x) >= Math.abs(h.y - boss.y)) dy = 0; else dx = 0;
        if (dx === 0 && dy === 0) dx = 1;
        pushUnit(state, h, dx, dy, 1, events, boss.uid);
      });
      // Paint ember tiles around the boss.
      DIRS.forEach(function (d) {
        var x = boss.x + d[0] * 2, y = boss.y + d[1] * 2;
        if (inBounds(x, y) && tileAt(state, x, y) === '.' &&
            !sigilAt(state, x, y)) {
          setTile(state, x, y, 'E');
          events.push({ type: 'emberPaint', x: x, y: y });
        }
      });
      // Summons telegraph immediately (only their own intent; existing
      // telegraphs are not recomputed) and act in the coming enemy
      // phase, which queues every living enemy.
      summoned.forEach(function (u) {
        if (u.alive) computeIntentFor(state, u);
      });
      refreshTurnOrder(state);
    }
  }
  function freeTileNear(state, center, maxDist) {
    for (var r = 1; r <= maxDist; r++)
      for (var y = center.y - r; y <= center.y + r; y++)
        for (var x = center.x - r; x <= center.x + r; x++)
          if (Math.abs(x - center.x) + Math.abs(y - center.y) === r &&
              passable(state, x, y, null))
            return { x: x, y: y };
    return null;
  }
  function pushUnit(state, unit, dx, dy, dist, events, sourceId, noBonus) {
    if (!unit.alive || dist <= 0 || (dx === 0 && dy === 0)) return;
    if (unit.side === 'hero' && hasRelic(state, 'ironBoots')) {
      events.push({ type: 'pushImmune', unitId: unit.uid });
      return;
    }
    // Counterweight: hero-caused pushes travel 1 farther (pulls pass
    // noBonus, so Toll/chainhook geometry is unchanged).
    if (!noBonus && unit.side === 'enemy' &&
        hasRelic(state, 'counterweight')) {
      var src = sourceId ? unitById(state, sourceId) : null;
      if (src && src.side === 'hero') dist += 1;
    }
    for (var step = 0; step < dist && unit.alive; step++) {
      var nx = unit.x + dx, ny = unit.y + dy;
      if (!passable(state, nx, ny, unit.uid)) {
        events.push({ type: 'crash', unitId: unit.uid, x: unit.x, y: unit.y,
          intoX: nx, intoY: ny });
        dealDamage(state, unit,
          unit.side === 'enemy' && hasRelic(state, 'shatterplate') ? 3 : 1, events,
          { sourceId: sourceId, kind: 'crash', raw: true });
        // Anchor Chain: a crash also roots the enemy. Root is the
        // same status FROST applies, so intent recompute, the enemy
        // activation loop and the forecast simulation all read it
        // identically; a crash during the enemy's own move breaks
        // its remaining path at the loop's root check.
        if (unit.alive && unit.side === 'enemy' &&
            hasRelic(state, 'anchorChain')) {
          unit.statuses.root = Math.max(unit.statuses.root, 1);
          if (unit.intent) {
            unit.intent.path = [];
            unit.intent.fromTile = { x: unit.x, y: unit.y };
          }
          events.push({ type: 'anchorRoot', unitId: unit.uid,
            x: unit.x, y: unit.y });
        }
        break;
      }
      var from = { x: unit.x, y: unit.y };
      unit.x = nx; unit.y = ny;
      events.push({ type: 'push', unitId: unit.uid, from: from,
        to: { x: nx, y: ny }, path: [{ x: nx, y: ny }] });
      onEnterTile(state, unit, events, { dx: dx, dy: dy }, true);
    }
    checkObjective(state, events);
  }
  // Pull unit 1 tile toward source (dominant axis, ties favor x,
  // mirroring push). A unit already adjacent to the source stays
  // put - it is never crashed into the source tile. Iron Boots
  // immunity, crash damage and sigil/ember entry all come from
  // pushUnit: enemies spring any sigil they land on; heroes only
  // spring WARD (their own FROST/BURN/SHOCK stay armed under them).
  function pullUnit(state, unit, source, events, sourceId) {
    if (!unit.alive || !source || manhattan(unit, source) <= 1) return;
    var dx = Math.sign(source.x - unit.x), dy = Math.sign(source.y - unit.y);
    if (Math.abs(source.x - unit.x) >= Math.abs(source.y - unit.y)) dy = 0;
    else dx = 0;
    pushUnit(state, unit, dx, dy, 1, events, sourceId, true);
  }
  // Ember bites at most once per round per unit, however the unit got
  // there (moved, pushed, spawned, or camping through the phase end).
  function emberCheck(state, unit, events) {
    if (!unit.alive || tileAt(state, unit.x, unit.y) !== 'E') return;
    if (unit.emberRound === state.round) return;
    unit.emberRound = state.round;
    if (unit.side === 'hero' && hasRelic(state, 'cinderBoots'))
      healUnit(state, unit, 1, events, null, false);
    else
      dealDamage(state, unit, 2, events, { kind: 'ember', raw: true });
  }
  // Sigil effects when a unit enters its current tile. Ember only bites
  // when pushed/spawned in (emberToo) or when ending an activation on it
  // (callers invoke emberCheck then), not when passing through.
  function onEnterTile(state, unit, events, dir, emberToo) {
    if (!unit.alive) return;
    if (emberToo) { emberCheck(state, unit, events); if (!unit.alive) return; }
    var sigil = sigilAt(state, unit.x, unit.y);
    if (!sigil) return;
    if (unit.side === 'enemy') triggerSigil(state, sigil, unit, events, dir);
    else if (sigil.element === 'WARD' && !sigilAnchored(state, sigil)) {
      if (!maybeAnchorSigil(state, sigil, events))
        removeSigil(state, sigil);
      state.ledger.sigilsSprung += 1;
      events.push({ type: 'sigilTrigger', element: 'WARD', x: sigil.x,
        y: sigil.y, unitId: unit.uid, ownerId: sigil.ownerId });
      healUnit(state, unit, 3 + (hasRelic(state, 'wardstone') ? 3 : 0),
        events, sigil.ownerId, false);
      chainFrom(state, sigil, events);
    }
  }
  // Lodestone: once per round the first directly-sprung sigil is
  // anchored - it stays painted but cannot spring again that round
  // (direct entry and chain spread both skip it until next round).
  function maybeAnchorSigil(state, sigil, events) {
    if (!hasRelic(state, 'lodestone')) return false;
    if (state.lodestoneRound === state.round) return false;
    state.lodestoneRound = state.round;
    sigil.anchoredRound = state.round;
    events.push({ type: 'lodestone', x: sigil.x, y: sigil.y,
      element: sigil.element, ownerId: sigil.ownerId });
    return true;
  }
  function sigilAnchored(state, sigil) {
    return sigil.anchoredRound != null &&
      sigil.anchoredRound === state.round;
  }
  function removeSigil(state, sigil) {
    state.sigils = state.sigils.filter(function (s) { return s !== sigil; });
  }
  function paintSigil(state, x, y, element, ownerId, events) {
    var t = tileAt(state, x, y);
    if (t !== '.' && t !== 'H' && t !== 'S' && t !== 'G') return false;
    var existing = sigilAt(state, x, y);
    if (existing && sigilAnchored(state, existing)) return false;
    if (existing) {
      removeSigil(state, existing);
      if (existing.element !== element)
        events.push({ type: 'sigilOverwrite', x: x, y: y,
          element: existing.element, ownerId: existing.ownerId });
    }
    var cap = hasRelic(state, 'sigilInk') ? 16 : 12;
    while (state.sigils.length >= cap) {
      var fadeIdx = state.sigils.findIndex(function (sg) {
        return !sigilAnchored(state, sg);
      });
      if (fadeIdx < 0) break;
      var old = state.sigils.splice(fadeIdx, 1)[0];
      events.push({ type: 'sigilFade', x: old.x, y: old.y,
        element: old.element });
    }
    var sigil = { x: x, y: y, element: element, ownerId: ownerId,
      seq: ++state.sigilSeq };
    state.sigils.push(sigil);
    events.push({ type: 'sigilPaint', x: x, y: y, element: element,
      ownerId: ownerId });
    return true;
  }
  function triggerSigil(state, sigil, enemy, events, dir) {
    if (sigilAnchored(state, sigil)) return; // spent this round
    if (!maybeAnchorSigil(state, sigil, events))
      removeSigil(state, sigil);
    state.ledger.sigilsSprung += 1;
    events.push({ type: 'sigilTrigger', element: sigil.element, x: sigil.x,
      y: sigil.y, unitId: enemy.uid, ownerId: sigil.ownerId });
    var dmg = { FROST: 3, BURN: 4, WARD: 2, SHOCK: 3 }[sigil.element] || 2;
    if (sigil.element === 'BURN') {
      if (sigil.ownerId === 'pyre') dmg += 1;               // Cinder passive
      if (hasRelic(state, 'emberHeart')) dmg += 2;
    }
    dealDamage(state, enemy, dmg, events,
      { sourceId: sigil.ownerId, kind: 'sigil', raw: false });
    if (enemy.alive) {
      if (sigil.element === 'FROST') {
        enemy.statuses.root = Math.max(enemy.statuses.root, 1);
        events.push({ type: 'root', unitId: enemy.uid });
        if (enemy.intent) {
          // Rooted: it will not move; it can only attack from here.
          enemy.intent.path = [];
          enemy.intent.fromTile = { x: enemy.x, y: enemy.y };
          if (hasRelic(state, 'frostbrand') &&
              enemy.intent.type === 'attack') {
            enemy.intent.dmgMod = -2;
            events.push({ type: 'intentWeakened', unitId: enemy.uid });
          }
          refreshIntentDamage(state);
        }
      } else if (sigil.element === 'BURN') {
        enemy.statuses.burn = Math.max(enemy.statuses.burn, 2);
        events.push({ type: 'burn', unitId: enemy.uid, amount: 2 });
      } else if (sigil.element === 'SHOCK') {
        enemy.statuses.stun = Math.max(enemy.statuses.stun, 1);
        if (enemy.intent) {
          enemy.intent.cancelled = true;
          enemy.intent.path = [];
          enemy.intent.fromTile = { x: enemy.x, y: enemy.y };
          enemy.intent.dmg = 0;
        }
        events.push({ type: 'stun', unitId: enemy.uid });
      } else if (sigil.element === 'WARD') {
        var dx = dir ? dir.dx : 1, dy = dir ? dir.dy : 0;
        if (dx === 0 && dy === 0) dx = 1;
        pushUnit(state, enemy, dx, dy, 1, events, sigil.ownerId);
      }
    }
    chainFrom(state, sigil, events);
    checkObjective(state, events);
  }
  var DIRS8 = [[1, 0], [-1, 0], [0, 1], [0, -1],
    [1, 1], [1, -1], [-1, 1], [-1, -1]];
  // Adjacent sigils chain: each deals 2 to enemies adjacent to it, and the
  // chain can spread further; a visited set prevents loops. Long Fuse
  // widens the spread to all 8 directions. Chain-proof enemies
  // (Unchained) take no chain damage, though stepping directly on a
  // sigil still triggers it via triggerSigil.
  function chainFrom(state, origin, events) {
    var dirs = hasRelic(state, 'longFuse') ? DIRS8 : DIRS;
    var visited = {};
    visited[origin.x + ',' + origin.y] = true;
    var queue = [origin], chained = 0;
    while (queue.length) {
      var cur = queue.shift();
      dirs.forEach(function (d) {
        var x = cur.x + d[0], y = cur.y + d[1], key = x + ',' + y;
        if (visited[key]) return;
        var sigil = sigilAt(state, x, y);
        if (!sigil || sigilAnchored(state, sigil)) return;
        visited[key] = true;
        removeSigil(state, sigil);
        chained += 1;
        state.ledger.sigilsSprung += 1;
        var dmg = 2 + (sigil.element === 'SHOCK' &&
          hasRelic(state, 'stormCoil') ? 1 : 0) +
          (sigil.element === 'BURN' &&
          hasRelic(state, 'emberHeart') ? 2 : 0);
        events.push({ type: 'chain', element: sigil.element, x: x, y: y,
          fromX: cur.x, fromY: cur.y, dmg: dmg, ownerId: sigil.ownerId });
        living(state, 'enemy').forEach(function (e) {
          if (Math.abs(e.x - x) + Math.abs(e.y - y) > 1) return;
          var edef = hasOwn(ENEMIES, e.kind) ? ENEMIES[e.kind] : {};
          if (edef.chainProof) {
            events.push({ type: 'chainProof', unitId: e.uid, x: x, y: y });
            return;
          }
          dealDamage(state, e, dmg, events,
            { sourceId: sigil.ownerId, kind: 'chain' });
        });
        queue.push(sigil);
      });
    }
    if (chained > 0) state.ledger.chains += chained;
    // Metronome: a chain of 2+ sigils in total (source + chained)
    // ticks every hero cooldown down, once per round. An enemy-phase
    // trigger stacks with the round-start tick that follows.
    if (chained >= 1 && hasRelic(state, 'metronome') &&
        state.metronomeRound !== state.round) {
      state.metronomeRound = state.round;
      living(state, 'hero').forEach(function (h) {
        Object.keys(h.cooldowns).forEach(function (k) {
          if (h.cooldowns[k] > 0) h.cooldowns[k] -= 1;
        });
      });
      events.push({ type: 'metronome', chained: chained });
    }
    return chained;
  }

  // --------------------------------------------------- objective & reward
  function hasFutureReinforcements(state) {
    var map = MAPS[state.mapIndex];
    return !!map && (map.reinforcements || []).some(function (r) {
      return r.round > state.round;
    });
  }
  function objectiveMet(state) {
    var o = state.objective;
    if (!o) return false;
    if (o.type === 'rout' || o.type === 'boss')
      return living(state, 'enemy').length === 0 &&
        state.pendingSpawns.length === 0 &&
        !hasFutureReinforcements(state);
    if (o.type === 'gate')
      return living(state, 'hero').some(function (h) {
        return tileAt(state, h.x, h.y) === 'G';
      });
    if (o.type === 'defend')
      return state.bellHp > 0 && state.round > o.rounds;
    if (o.type === 'survive') return state.round > o.rounds;
    return false;
  }
  function computeGrade(state) {
    var L = state.ledger;
    var score = L.mapsCleared * 1000 + L.kills * 60 + L.sigilsSprung * 25 +
      L.chains * 40 + L.damageDealt * 2 - L.damageTaken * 3 -
      L.rounds * 10 - L.heroesDowned * 150;
    if (state.phase === 'victory') score += 2000;
    state.score = score;
    // Grade lines recalibrated for the 12-map campaign from greedy
    // bot playthroughs: heal-only rewards score 23367, relic-picking
    // bot runs score 22872-27766, so S at 24000 sits above the
    // baseline bot but inside the observed range.
    state.grade = score >= 24000 ? 'S' : score >= 20500 ? 'A' :
      score >= 16000 ? 'B' : score >= 11500 ? 'C' :
      score >= 7000 ? 'D' : 'E';
    return state.grade;
  }
  function checkObjective(state, events) {
    if (state.phase !== 'player' && state.phase !== 'enemy') return;
    if (living(state, 'hero').length === 0) {
      state.phase = 'defeat'; computeGrade(state);
      events.push({ type: 'defeat', grade: state.grade, score: state.score });
      return;
    }
    if (state.objective && state.objective.type === 'defend' &&
        state.bellHp <= 0) {
      state.phase = 'defeat'; computeGrade(state);
      events.push({ type: 'defeat', reason: 'bell', grade: state.grade,
        score: state.score });
      return;
    }
    if (!objectiveMet(state)) return;
    state.ledger.mapsCleared += 1;
    syncParty(state);
    events.push({ type: 'objective', objective: state.objective.type,
      mapIndex: state.mapIndex });
    if (state.mapIndex >= MAPS.length - 1) {
      state.phase = 'victory'; computeGrade(state);
      events.push({ type: 'victory', grade: state.grade, score: state.score });
    } else {
      state.phase = 'reward';
      state.rewardChoices = drawRewards(state);
      events.push({ type: 'reward', choices: clone(state.rewardChoices) });
    }
  }
  function drawRewards(state) {
    var pool = Object.keys(RELICS).filter(function (id) {
      return !hasRelic(state, id);
    }).map(function (id) {
      return { id: 'relic:' + id, type: 'relic', relicId: id,
        name: RELICS[id].name, desc: RELICS[id].desc };
    });
    pool.push({ id: 'maxhp', type: 'maxhp', name: 'Iron Rations',
      desc: 'Every hero gains +3 max HP and heals 3.' });
    pool.push({ id: 'upgrade', type: 'upgrade', name: 'Sharpened Sigils',
      desc: 'Every hero basic attack deals +1 damage.' });
    var choices = [{ id: 'heal', type: 'heal', name: 'Rest at the Bell',
      desc: 'Heal the whole party for 40% of max HP.' }];
    while (choices.length < 3 && pool.length) {
      var i = Math.floor(nextRandom(state) * pool.length);
      choices.push(pool.splice(i, 1)[0]);
    }
    return choices;
  }
  function applyReward(state, action, events) {
    if (state.phase !== 'reward' || !state.rewardChoices)
      return invalid(state, events, 'No reward to choose.');
    var idx = action.choiceIndex;
    if (idx === undefined && action.choiceId)
      idx = state.rewardChoices.findIndex(function (c) {
        return c.id === action.choiceId;
      });
    var choice = state.rewardChoices[idx];
    if (!choice) return invalid(state, events, 'Unknown reward choice.');
    if (choice.type === 'relic' && hasOwn(RELICS, choice.relicId) &&
        !hasRelic(state, choice.relicId))
      state.relics.push(choice.relicId);
    else if (choice.type === 'heal')
      state.party.forEach(function (p) {
        p.hp = Math.min(p.maxHp, Math.max(p.hp, 0) +
          Math.ceil(p.maxHp * 0.4));
      });
    else if (choice.type === 'maxhp')
      state.party.forEach(function (p) { p.maxHp += 3; p.hp += 3; });
    else if (choice.type === 'upgrade')
      state.party.forEach(function (p) { p.dmgBonus = (p.dmgBonus || 0) + 1; });
    events.push({ type: 'rewardChosen', choice: clone(choice) });
    state.rewardChoices = null;
    state.nextMapIndex = Math.min(MAPS.length - 1, state.mapIndex + 1);
    state.phase = 'campaign';
    return { state: state, events: events };
  }
  function invalid(state, events, reason) {
    events.push({ type: 'invalid', reason: reason });
    return { state: state, events: events };
  }

  // ------------------------------------------------------------ intents
  function canAttackFrom(state, unit, from, targetPos) {
    var def = hasOwn(ENEMIES, unit.kind) ? ENEMIES[unit.kind] : {};
    var dist = Math.abs(from.x - targetPos.x) + Math.abs(from.y - targetPos.y);
    var range = unit.side === 'hero' ? basicRange(state, unit) : unit.range;
    var minRange = def.minRange || 0;
    if (dist > range || dist < minRange) return false;
    if (def.line && from.x !== targetPos.x && from.y !== targetPos.y)
      return false;
    if (range > 1 && !losClear(state, from, targetPos)) return false;
    return true;
  }
  function bellPos(state) {
    for (var y = 0; y < GRID_H; y++)
      for (var x = 0; x < GRID_W; x++)
        if (tileAt(state, x, y) === 'B') return { x: x, y: y };
    return null;
  }
  // Deterministic telegraphed intent for one enemy. intent.dmg is the
  // exact damage that attack would deal to its target right now
  // (high ground / curse / cover / Warden adjacency / enrage applied
  // once, via exactEnemyDamage); enemyAttack recomputes from base
  // damage at activation, so nothing is ever double-counted.
  function computeIntentFor(state, e) {
    var heroes = living(state, 'hero');
    var bell = bellPos(state);
    var defend = state.objective && state.objective.type === 'defend';
    var def = hasOwn(ENEMIES, e.kind) ? ENEMIES[e.kind] : {};
    var stunned = e.statuses.stun > 0;
    var reach = bfs(state, e, stunned ? 0 : moveAllowance(state, e));
    var tiles = Object.keys(reach).map(function (k) { return reach[k]; });
    var targets = heroes.map(function (h) {
      return { id: h.uid, x: h.x, y: h.y, hp: h.hp, block: h.block, unit: h };
    });
    var bellLover = defend && bell &&
      ['husk', 'brute', 'bulwark', 'skitter', 'gravekeeper']
        .indexOf(e.kind) >= 0;
    if (bellLover)
      targets.push({ id: 'bell', x: bell.x, y: bell.y,
        hp: state.bellHp, block: 0, unit: null });
    var best = null;
    tiles.forEach(function (tile) {
      targets.forEach(function (t) {
        if (!canAttackFrom(state, e, tile, t)) return;
        var dmg = t.id === 'bell' ?
          exactBellDamage(state, e, tile, null) :
          exactEnemyDamage(state, e, tile, t.unit, null);
        var score = dmg * 10 - t.hp;                    // prefer low HP
        var effBlock = def.hex ? 0 : t.block;           // hex strips block
        if (dmg >= t.hp + effBlock) score += 500;       // lethal
        if (t.id === 'bell') score += 120;
        if (e.range > 1) {                               // keep distance
          var nearest = Math.min.apply(null, heroes.map(function (h) {
            return Math.abs(tile.x - h.x) + Math.abs(tile.y - h.y);
          }).concat([9]));
          score += nearest * 2;
          if (nearest <= 1) score -= 25;
        }
        score -= tile.cost;                              // prefer short path
        if (tileAt(state, tile.x, tile.y) === 'E') score -= 30;
        if (sigilAt(state, tile.x, tile.y)) score -= 18; // avoid sigils
        if (!best || score > best.score)
          best = { score: score, tile: tile, target: t, dmg: dmg };
      });
    });
    if (best) {
      e.intent = { type: 'attack', targetId: best.target.id,
        targetTile: { x: best.target.x, y: best.target.y },
        fromTile: { x: best.tile.x, y: best.tile.y },
        path: stunned ? [] : clone(best.tile.path),
        dmg: stunned ? 0 : best.dmg, dmgMod: 0, push: e.push || 0,
        pull: def.pull || 0,
        aoe: !!def.aoe, cancelled: stunned };
    } else {
      // Move toward nearest hero (or bell on defend maps).
      var goals = heroes.map(function (h) { return { x: h.x, y: h.y }; });
      if (bellLover) goals.push(bell);
      var bestTile = tiles[0], bestScore = -Infinity;
      tiles.forEach(function (tile) {
        var d = Math.min.apply(null, goals.map(function (g) {
          return Math.abs(tile.x - g.x) + Math.abs(tile.y - g.y);
        }).concat([99]));
        var score = -d * 10 - tile.cost;
        if (tileAt(state, tile.x, tile.y) === 'E') score -= 30;
        if (sigilAt(state, tile.x, tile.y)) score -= 18;
        if (score > bestScore) { bestScore = score; bestTile = tile; }
      });
      var nearestGoal = goals.slice().sort(function (a, b) {
        return (Math.abs(a.x - bestTile.x) + Math.abs(a.y - bestTile.y)) -
          (Math.abs(b.x - bestTile.x) + Math.abs(b.y - bestTile.y));
      })[0];
      e.intent = { type: bestTile.cost > 0 && !stunned ? 'move' : 'wait',
        targetId: null,
        targetTile: nearestGoal ? clone(nearestGoal) : { x: e.x, y: e.y },
        fromTile: stunned ? { x: e.x, y: e.y } :
          { x: bestTile.x, y: bestTile.y },
        path: stunned ? [] : clone(bestTile.path), dmg: 0, dmgMod: 0,
        push: 0, pull: 0, aoe: false, cancelled: stunned };
    }
    return e.intent;
  }
  function computeIntents(state) {
    living(state, 'enemy').forEach(function (e) {
      computeIntentFor(state, e);
    });
  }
  // Re-derive every telegraphed intent.dmg from the current board
  // without changing targets or paths: if a hero moved into cover,
  // next to the Warden, or out of range/LOS from the intent's
  // fromTile, the displayed damage follows. Rooted enemies attack
  // from their current tile; stunned/cancelled intents deal 0.
  function refreshIntentDamage(state) {
    living(state, 'enemy').forEach(function (e) {
      var it = e.intent;
      if (!it || it.type !== 'attack') return;
      if (it.cancelled || e.statuses.stun > 0) { it.dmg = 0; return; }
      var from = e.statuses.root > 0 ? { x: e.x, y: e.y } :
        (it.fromTile || { x: e.x, y: e.y });
      var def = hasOwn(ENEMIES, e.kind) ? ENEMIES[e.kind] : {};
      if (def.aoe) {
        if (!it.targetTile || !canAttackFrom(state, e, from, it.targetTile)) {
          it.dmg = 0; return;
        }
        var victim = unitAt(state, it.targetTile.x, it.targetTile.y);
        if (victim && victim.side === 'hero')
          it.dmg = exactEnemyDamage(state, e, from, victim, it);
        else if (tileAt(state, it.targetTile.x, it.targetTile.y) === 'B')
          it.dmg = exactBellDamage(state, e, from, it);
        else
          it.dmg = Math.max(0, enemyBaseDamage(state, e, it) +
            highBonus(state, { side: 'enemy', x: from.x, y: from.y }) -
            (e.statuses.curse > 0 ? 2 : 0));
        return;
      }
      if (it.targetId === 'bell') {
        var bell = bellPos(state);
        it.dmg = bell && canAttackFrom(state, e, from, bell) ?
          exactBellDamage(state, e, from, it) : 0;
        return;
      }
      var target = unitById(state, it.targetId);
      it.dmg = target && target.alive && target.side === 'hero' &&
        canAttackFrom(state, e, from, target) ?
        exactEnemyDamage(state, e, from, target, it) : 0;
    });
  }
  // Forecast is exact by construction: it simulates the coming enemy
  // phase on a clone (end-of-phase ember, movement and re-pathing,
  // sigils, pushes and pulls, hexer block strip, cover, Warden
  // adjacency, high ground, curse, enrage, gravekeeper rage, deaths,
  // Blood Ledger / Grave Tithe block, in-phase healing) and totals
  // the damage events. incoming = gross damage aimed at the hero;
  // net = actual HP change across the phase (initial HP - final HP,
  // so WARD / Cinder Boots / Second Wind healing counts and net may
  // be negative); healed = heal-event total; lethal = the hero
  // actually falls in the simulation (Second Wind counts as living).
  // perEnemy gives each living enemy's actual simulated contribution
  // ({enemyId, kind, dmg, net, bellDmg, total, targets}) - intent
  // chips should read perEnemy dmg/bellDmg, not intent.dmg, which is
  // only a static preview that cannot see re-pathing, sigil deaths
  // or rage gained mid-phase. Damage with no enemy source (ember,
  // burn) appears in heroes[].from with enemyId null and is not in
  // any perEnemy row, so perEnemy dmg sums to totalIncoming minus
  // that unattributed damage.
  function forecast(state) {
    var per = {}, perEnemy = {}, enemyOrder = [];
    living(state, 'hero').forEach(function (h) {
      per[h.uid] = { unitId: h.uid, name: h.name, incoming: 0,
        block: h.block, hp: h.hp, hpAfter: h.hp, net: 0, healed: 0,
        lethal: false, from: [] };
    });
    living(state, 'enemy').forEach(function (e) {
      perEnemy[e.uid] = { enemyId: e.uid, kind: e.kind, dmg: 0, net: 0,
        bellDmg: 0, total: 0, targets: [] };
      enemyOrder.push(e.uid);
    });
    var bellIncoming = 0;
    if (state.phase === 'player' || state.phase === 'enemy') {
      var sim = clone(state), events = [];
      if (sim.phase === 'player') {
        // Run the real end-of-phase transition on the clone: ember
        // ticks (or Cinder Boots heals), hero curse expires, the
        // objective is checked (a party wiped by ember, or a bell
        // already down, means enemies never act - no phantom bell
        // damage), enemy block expires and the queue is built.
        var ended = endPlayerPhase(sim);
        sim = ended.state; events = ended.events;
      }
      var guard = 0;
      while (sim.phase === 'enemy' && sim.enemyQueue.length &&
          guard++ < 80) {
        var next = unitById(sim, sim.enemyQueue.shift());
        if (!next || !next.alive || next.side !== 'enemy') continue;
        activateEnemy(sim, next, events);
      }
      // Burn (pre-existing or applied this phase, e.g. by a spitter)
      // ticks at the next round start and is part of the damage the
      // hero will actually take, unless the objective is won first.
      // The round advances before the tick, mirroring
      // startPlayerPhase, so per-round relics key off the new round.
      if (sim.phase === 'enemy' && living(sim, 'hero').length > 0) {
        sim.round += 1;
        if (!objectiveMet(sim))
          living(sim).forEach(function (u) {
            if (u.statuses.burn > 0 && u.alive) {
              var amt = u.statuses.burn; u.statuses.burn = 0;
              events.push({ type: 'burnTick', unitId: u.uid, amount: amt });
              dealDamage(sim, u, amt, events, { kind: 'burn', raw: true });
            }
          });
      }
      events.forEach(function (ev) {
        if (ev.type === 'damage' && per[ev.unitId]) {
          per[ev.unitId].incoming += ev.amount;
          per[ev.unitId].from.push({ enemyId: ev.sourceId || null,
            kind: ev.kind, dmg: ev.amount, net: ev.hpDamage });
          var contrib = ev.sourceId && perEnemy[ev.sourceId];
          if (contrib) {
            contrib.dmg += ev.amount;
            contrib.net += ev.hpDamage;
            contrib.targets.push({ unitId: ev.unitId, kind: ev.kind,
              dmg: ev.amount, net: ev.hpDamage });
          }
        } else if (ev.type === 'heal' && per[ev.unitId]) {
          per[ev.unitId].healed += ev.amount;
        } else if (ev.type === 'bellDamage') {
          bellIncoming += ev.amount;
          var bellContrib = ev.sourceId && perEnemy[ev.sourceId];
          if (bellContrib) {
            bellContrib.bellDmg += ev.amount;
            bellContrib.targets.push({ unitId: 'bell', kind: 'bell',
              dmg: ev.amount, net: ev.amount });
          }
        }
      });
      enemyOrder.forEach(function (uid) {
        perEnemy[uid].total = perEnemy[uid].dmg + perEnemy[uid].bellDmg;
      });
      Object.keys(per).forEach(function (uid) {
        var u = unitById(sim, uid);
        per[uid].hpAfter = u ? Math.max(0, u.hp) : 0;
        // Net is the actual HP change across the whole simulated
        // phase, so healing inside it (WARD sigil, Cinder Boots,
        // Second Wind revive) counts: net can be negative when a
        // hero ends the phase healthier than they started it.
        per[uid].net = per[uid].hp - per[uid].hpAfter;
        per[uid].lethal = !!u && !u.alive;
      });
    }
    return { heroes: Object.keys(per).map(function (k) { return per[k]; }),
      perEnemy: enemyOrder.map(function (k) { return perEnemy[k]; }),
      bell: { incoming: bellIncoming, hp: state.bellHp },
      totalIncoming: Object.keys(per).reduce(function (s, k) {
        return s + per[k].incoming;
      }, 0) };
  }
  // ------------------------------------------------------ legal options
  // True when Kindling centered on (x,y) could paint at least one
  // sigil: an unoccupied floor/high/spawn/gate tile in the cross.
  // Shared by legalTargets and doSkill so they can never disagree.
  function kindlingPaintable(state, x, y) {
    return [{ x: x, y: y }].concat(DIRS.map(function (d) {
      return { x: x + d[0], y: y + d[1] };
    })).some(function (t) {
      if (!inBounds(t.x, t.y) || unitAt(state, t.x, t.y)) return false;
      var ex = sigilAt(state, t.x, t.y);
      if (ex && sigilAnchored(state, ex)) return false;
      var tt = tileAt(state, t.x, t.y);
      return tt === '.' || tt === 'H' || tt === 'S' || tt === 'G';
    });
  }
  function legalMoves(state, unitId) {
    var unit = unitById(state, unitId);
    if (!unit || !unit.alive || unit.moved) return [];
    if (moveAllowance(state, unit) <= 0) return [];
    var reach = bfs(state, unit, moveAllowance(state, unit));
    return Object.keys(reach).map(function (k) { return reach[k]; })
      .filter(function (t) {
        return t.cost > 0 && !unitAt(state, t.x, t.y);
      })
      .map(function (t) {
        return { x: t.x, y: t.y, cost: t.cost, path: clone(t.path) };
      });
  }
  function legalTargets(state, unitId, actionId) {
    var unit = unitById(state, unitId);
    if (!unit || !unit.alive || unit.side !== 'hero' || unit.acted) return [];
    actionId = actionId || 'basic';
    if (actionId === 'basic') {
      var range = basicRange(state, unit);
      var out = [];
      living(state, 'enemy').forEach(function (e) {
        if (canAttackFrom(state, unit, unit, e))
          out.push({ targetId: e.uid, x: e.x, y: e.y, kind: e.kind });
      });
      if (unit.kind === 'mender')
        living(state, 'hero').forEach(function (h) {
          if (h.uid !== unit.uid &&
              Math.abs(h.x - unit.x) + Math.abs(h.y - unit.y) <= range &&
              losClear(state, unit, h))
            out.push({ targetId: h.uid, x: h.x, y: h.y, kind: h.kind,
              heal: true });
        });
      return out;
    }
    var skill = hasOwn(SKILLS, actionId) ? SKILLS[actionId] : null;
    if (!skill || !hasOwn(HEROES, unit.kind) ||
        HEROES[unit.kind].skills.indexOf(actionId) < 0) return [];
    if ((unit.cooldowns[actionId] || 0) > 0) return [];
    if (skill.target === 'self') {
      // Bell Slam / Fan of Knives with nobody adjacent, and Toll
      // with nobody within 2, are not legal uses at all (no action,
      // cooldown or War Drum spent).
      if ((skill.id === 'bellSlam' || skill.id === 'fanOfKnives') &&
          !living(state, 'enemy').some(function (e) {
            return manhattan(e, unit) === 1;
          })) return [];
      if (skill.id === 'toll' &&
          !living(state, 'enemy').some(function (e) {
            return manhattan(e, unit) <= 2;
          })) return [];
      return [{ targetId: unit.uid, x: unit.x, y: unit.y }];
    }
    if (skill.target === 'ally')
      return living(state, 'hero').filter(function (h) {
        if (Math.abs(h.x - unit.x) + Math.abs(h.y - unit.y) > skill.range ||
            !losClear(state, unit, h)) return false;
        // Swap Step never targets the Skirmisher herself.
        if (skill.id === 'swapStep' && h.uid === unit.uid) return false;
        // Cleanse only on a wounded or burning/cursed ally.
        if (skill.id === 'cleanse' && h.hp >= h.maxHp &&
            h.statuses.burn <= 0 && h.statuses.curse <= 0) return false;
        return true;
      }).map(function (h) {
        return { targetId: h.uid, x: h.x, y: h.y, kind: h.kind };
      });
    if (skill.target === 'tile') {
      var tiles = [];
      for (var y = 0; y < GRID_H; y++)
        for (var x = 0; x < GRID_W; x++) {
          if (Math.abs(x - unit.x) + Math.abs(y - unit.y) > skill.range ||
              tileAt(state, x, y) === '#' ||
              !losClear(state, unit, { x: x, y: y })) continue;
          // Backdraft only lights tiles that actually hold a sigil.
          if (skill.id === 'backdraft' &&
              (!sigilAt(state, x, y) ||
               sigilAnchored(state, sigilAt(state, x, y)))) continue;
          // Kindling only lights tiles whose cross can take at
          // least one sigil - exactly the doSkill paintable check,
          // so every highlighted tile is a legal use.
          if (skill.id === 'kindling' && !kindlingPaintable(state, x, y))
            continue;
          tiles.push({ x: x, y: y });
        }
      return tiles;
    }
    if (skill.target === 'dash') {
      // Dash counts as the hero's move: unavailable after moving,
      // unless Swift reset the move after a kill, and even then the
      // dash is bounded by the remaining movement budget
      // (move + bonusMove - tiles already moved this activation).
      if (unit.moved) return [];
      // After already moving, only the Swift bonus itself may be
      // spent on a dash (not the unused remainder of normal move).
      var dashRange = (unit.movedTiles || 0) === 0 ? 3 :
        Math.min(3, Math.max(0, (unit.bonusMove || 0) -
          Math.max(0, (unit.movedTiles || 0) - unit.move)));
      dashRange = Math.min(dashRange, moveAllowance(state, unit));
      if (dashRange <= 0 && (unit.movedTiles || 0) > 0) return [];
      // Each entry: destination tile + adjacent enemy that can be struck.
      var reach = bfs(state, unit, Math.max(0, dashRange)), dashOut = [];
      Object.keys(reach).forEach(function (k) {
        var t = reach[k];
        if (unitAt(state, t.x, t.y)) return; // never stop on a unit
        living(state, 'enemy').forEach(function (e) {
          if (Math.abs(e.x - t.x) + Math.abs(e.y - t.y) === 1)
            dashOut.push({ targetId: e.uid, x: t.x, y: t.y, kind: e.kind,
              path: clone(t.path) });
        });
      });
      return dashOut;
    }
    return [];
  }

  // --------------------------------------------------------- hero actions
  function warDrumBonus(state, events) {
    if (hasRelic(state, 'warDrum') && state.warDrumRound !== state.round) {
      state.warDrumRound = state.round;
      events.push({ type: 'warDrum' });
      return 2;
    }
    return 0;
  }
  function moveHeroAlong(state, unit, path, events) {
    var from = { x: unit.x, y: unit.y };
    var walked = [];
    for (var i = 0; i < path.length && unit.alive; i++) {
      var prev = { x: unit.x, y: unit.y };
      unit.x = path[i].x; unit.y = path[i].y;
      unit.movedTiles = (unit.movedTiles || 0) + 1;
      walked.push({ x: unit.x, y: unit.y });
      onEnterTile(state, unit, events,
        { dx: unit.x - prev.x, dy: unit.y - prev.y });
    }
    events.push({ type: 'move', unitId: unit.uid, from: from,
      to: { x: unit.x, y: unit.y }, path: walked });
    if (unit.alive) {
      emberCheck(state, unit, events);
      // Ending movement paints the hero sigil on floor/high tiles.
      paintSigil(state, unit.x, unit.y, unit.element, unit.uid, events);
      checkObjective(state, events);
    }
  }
  function heroStrike(state, unit, target, base, push, events, kind) {
    var bonus = warDrumBonus(state, events);
    // Stillwater: holding position charges the basic attack. Any
    // movement this turn (walk, dash, Swift re-move) forfeits it;
    // skills never gain it. Hover preview trial-runs this same
    // code, so the shown damage stays exact.
    if (kind === 'basic' && hasRelic(state, 'stillwater') &&
        !unit.moved && (unit.movedTiles || 0) === 0) {
      bonus += 2;
      events.push({ type: 'stillwater', unitId: unit.uid });
    }
    var flank = 0;
    if (unit.kind === 'skirmisher' && kind === 'basic' &&
        living(state, 'hero').some(function (h) {
          return h.uid !== unit.uid && manhattan(h, target) === 1;
        })) flank = HEROES.skirmisher.basic.flank;
    events.push({ type: 'attack', unitId: unit.uid, targetId: target.uid,
      kind: kind, x: target.x, y: target.y, flank: flank > 0 });
    var ranged = manhattan(unit, target) > 1;
    var died = dealDamage(state, target, base + bonus + flank, events,
      { sourceId: unit.uid, kind: kind, ranged: ranged });
    if (!died && target.alive && push > 0) {
      var dx = Math.sign(target.x - unit.x), dy = Math.sign(target.y - unit.y);
      if (Math.abs(target.x - unit.x) >= Math.abs(target.y - unit.y)) dy = 0;
      else dx = 0;
      pushUnit(state, target, dx, dy, push, events, unit.uid);
    }
    checkObjective(state, events);
  }
  function applyAction(input, action) {
    var state = clone(input), events = [];
    if (!action || !action.type) return invalid(state, events, 'No action.');
    if (action.type === 'reward') return applyReward(state, action, events);
    if (action.type === 'endTurn') return endPlayerPhase(state);
    if (state.phase !== 'player')
      return invalid(state, events, 'Not the player phase.');
    var unit = unitById(state, action.unitId);
    if (!unit || !unit.alive || unit.side !== 'hero')
      return invalid(state, events, 'Unknown or downed hero.');

    if (action.type === 'wait') {
      // Vigil Candle: Wait grants 3 block, but only when it actually
      // ends the activation - a hero who already moved and acted
      // cannot farm block by waiting repeatedly.
      var endsActivation = !(unit.moved && unit.acted);
      unit.moved = true; unit.acted = true;
      events.push({ type: 'wait', unitId: unit.uid });
      if (endsActivation && hasRelic(state, 'vigilCandle'))
        gainBlock(state, unit, 3, events, unit.uid);
      refreshIntentDamage(state);
      return { state: state, events: events };
    }
    if (action.type === 'move') {
      if (unit.moved) return invalid(state, events, 'Already moved.');
      var dest = legalMoves(state, unit.uid).filter(function (m) {
        return m.x === action.x && m.y === action.y;
      })[0];
      if (!dest) return invalid(state, events, 'Illegal move.');
      unit.moved = true;
      moveHeroAlong(state, unit, dest.path, events);
      refreshIntentDamage(state);
      return { state: state, events: events };
    }
    if (unit.acted) return invalid(state, events, 'Already acted.');

    if (action.type === 'attack') {
      var target = unitById(state, action.targetId);
      var legal = legalTargets(state, unit.uid, 'basic').some(function (t) {
        return t.targetId === action.targetId;
      });
      if (!target || !legal) return invalid(state, events, 'Illegal target.');
      unit.acted = true;
      if (target.side === 'hero')
        healUnit(state, target, HEROES.mender.basic.heal, events, unit.uid, true);
      else
        heroStrike(state, unit, target, unit.dmg, unit.push, events, 'basic');
      refreshIntentDamage(state);
      return { state: state, events: events };
    }
    if (action.type === 'skill') {
      var skill = hasOwn(SKILLS, action.skillId) ?
        SKILLS[action.skillId] : null;
      if (!skill || !hasOwn(HEROES, unit.kind) ||
          HEROES[unit.kind].skills.indexOf(action.skillId) < 0)
        return invalid(state, events, 'Unknown skill for this hero.');
      if ((unit.cooldowns[action.skillId] || 0) > 0)
        return invalid(state, events, 'Skill on cooldown.');
      var eventsBefore = events.length;
      var ok = doSkill(state, unit, skill, action, events);
      if (!ok) {
        // No phantom skill/drum/block events for an illegal use.
        events.length = eventsBefore;
        return invalid(state, events, 'Illegal skill target.');
      }
      unit.acted = true;
      unit.cooldowns[action.skillId] = skill.cd;
      if (hasRelic(state, 'sigilInk') && unit.alive)
        paintSigil(state, unit.x, unit.y, unit.element, unit.uid, events);
      checkObjective(state, events);
      refreshIntentDamage(state);
      return { state: state, events: events };
    }
    return invalid(state, events, 'Unknown action type.');
  }
  // Validates fully before mutating or emitting, so an illegal skill
  // leaves state untouched and emits only the caller's invalid event.
  function doSkill(state, unit, skill, action, events) {
    var rope = hasRelic(state, 'bellRope') ? 2 : 0;
    var emitSkill = function () {
      events.push({ type: 'skill', unitId: unit.uid, skillId: skill.id,
        name: skill.name, x: action.x, y: action.y,
        targetId: action.targetId || null });
    };
    if (skill.id === 'shieldWall') {
      emitSkill();
      living(state, 'hero').forEach(function (h) {
        if (manhattan(h, unit) <= 1)
          gainBlock(state, h, 6 + rope, events, unit.uid);
      });
      return true;
    }
    if (skill.id === 'bellSlam' || skill.id === 'fanOfKnives') {
      var targets = living(state, 'enemy').filter(function (e) {
        return manhattan(e, unit) === 1;
      });
      if (!targets.length) return false; // empty AoE is illegal
      emitSkill();
      // War Drum: +2 on the first enemy hit only.
      var drum = warDrumBonus(state, events);
      targets.forEach(function (e, i) {
        var died = dealDamage(state, e, skill.dmg + (i === 0 ? drum : 0),
          events, { sourceId: unit.uid, kind: skill.id });
        if (!died && e.alive && skill.push) {
          var dx = Math.sign(e.x - unit.x), dy = Math.sign(e.y - unit.y);
          pushUnit(state, e, dx, dy, skill.push, events, unit.uid);
        }
      });
      return true;
    }
    if (skill.id === 'toll') {
      var tollTargets = living(state, 'enemy').filter(function (e) {
        return manhattan(e, unit) <= 2;
      });
      if (!tollTargets.length) return false; // empty Toll is illegal
      emitSkill();
      var tollDrum = warDrumBonus(state, events);
      tollTargets.forEach(function (e, i) {
        var died = dealDamage(state, e, skill.dmg + (i === 0 ? tollDrum : 0),
          events, { sourceId: unit.uid, kind: skill.id });
        // Pull survivors 1 toward the Warden; adjacent enemies
        // stay put (pullUnit), a blocked pull crashes.
        if (!died && e.alive) pullUnit(state, e, unit, events, unit.uid);
      });
      return true;
    }
    if (skill.id === 'backdraft') {
      if (!inBounds(action.x, action.y) ||
          manhattan(unit, action) > skill.range ||
          !losClear(state, unit, action)) return false;
      var sigil = sigilAt(state, action.x, action.y);
      if (!sigil) return false; // only a sigil tile can be detonated
      // A lodestone-anchored sigil cannot spring again this round,
      // and Backdraft is a springing: it stays held.
      if (sigilAnchored(state, sigil)) return false;
      emitSkill();
      removeSigil(state, sigil);
      state.ledger.sigilsSprung += 1;
      events.push({ type: 'detonate', element: sigil.element,
        x: sigil.x, y: sigil.y, ownerId: sigil.ownerId,
        unitId: unit.uid });
      // Flat 3 to enemies on or next to the tile (chain-proof does
      // not apply - this is the detonation, not chain damage), then
      // adjacent sigils chain from the detonated tile. The sigil's
      // own element effect does not apply.
      var blast = living(state, 'enemy').filter(function (e) {
        return Math.abs(e.x - sigil.x) + Math.abs(e.y - sigil.y) <= 1;
      });
      var blastDrum = blast.length ? warDrumBonus(state, events) : 0;
      blast.forEach(function (e, i) {
        dealDamage(state, e, skill.dmg + (i === 0 ? blastDrum : 0),
          events, { sourceId: unit.uid, kind: skill.id, ranged: true });
      });
      chainFrom(state, sigil, events);
      return true;
    }
    if (skill.id === 'emberArc' || skill.id === 'kindling') {
      if (!inBounds(action.x, action.y) ||
          manhattan(unit, action) > skill.range ||
          tileAt(state, action.x, action.y) === '#' ||
          !losClear(state, unit, action)) return false;
      var tiles = [{ x: action.x, y: action.y }].concat(DIRS.map(function (d) {
        return { x: action.x + d[0], y: action.y + d[1] };
      })).filter(function (t) { return inBounds(t.x, t.y); });
      if (skill.id === 'emberArc') {
        emitSkill();
        var drumUsed = false;
        tiles.forEach(function (t) {
          var e = unitAt(state, t.x, t.y);
          if (e && e.side === 'enemy') {
            var drum = drumUsed ? 0 : warDrumBonus(state, events);
            drumUsed = true;
            dealDamage(state, e, skill.dmg + drum, events,
              { sourceId: unit.uid, kind: skill.id, ranged: true });
          }
        });
      } else {
        // Pre-check at least one tile can take a sigil (same
        // predicate legalTargets uses to light tiles).
        if (!kindlingPaintable(state, action.x, action.y)) return false;
        emitSkill();
        var painted = 0;
        tiles.forEach(function (t) {
          if (painted >= 3 || unitAt(state, t.x, t.y)) return;
          if (paintSigil(state, t.x, t.y, 'BURN', unit.uid, events))
            painted += 1;
        });
        if (painted === 0) return false;
      }
      return true;
    }
    if (skill.id === 'mend' || skill.id === 'aegisBloom' ||
        skill.id === 'cleanse' || skill.id === 'swapStep') {
      var ally = unitById(state, action.targetId);
      if (!ally || !ally.alive || ally.side !== 'hero' ||
          manhattan(unit, ally) > skill.range || !losClear(state, unit, ally))
        return false;
      if (skill.id === 'swapStep' && ally.uid === unit.uid) return false;
      if (skill.id === 'cleanse' && ally.hp >= ally.maxHp &&
          ally.statuses.burn <= 0 && ally.statuses.curse <= 0) return false;
      emitSkill();
      if (skill.id === 'mend')
        healUnit(state, ally, skill.heal, events, unit.uid, true);
      else if (skill.id === 'aegisBloom')
        gainBlock(state, ally, skill.block + rope, events, unit.uid);
      else if (skill.id === 'cleanse') {
        var cleared = [];
        if (ally.statuses.burn > 0) cleared.push('burn');
        if (ally.statuses.curse > 0) cleared.push('curse');
        ally.statuses.burn = 0; ally.statuses.curse = 0;
        events.push({ type: 'cleanse', unitId: ally.uid,
          cleared: cleared, sourceId: unit.uid });
        healUnit(state, ally, skill.heal, events, unit.uid, true);
      } else {
        // Swap Step: exchange tiles, then each hero resolves the
        // landing tile - ember damage (once per round, Cinder
        // Boots heals instead), a WARD sigil trigger - and paints
        // their own sigil there (paintSigil refuses ember and
        // replaces any other sigil). Neither hero's move is used.
        var ux = unit.x, uy = unit.y;
        unit.x = ally.x; unit.y = ally.y;
        ally.x = ux; ally.y = uy;
        events.push({ type: 'swap', unitId: unit.uid,
          targetId: ally.uid,
          from: { x: ux, y: uy }, to: { x: unit.x, y: unit.y } });
        [unit, ally].forEach(function (h) {
          if (!h.alive) return;
          emberCheck(state, h, events);
          if (h.alive) onEnterTile(state, h, events, null, false);
        });
        [unit, ally].forEach(function (h) {
          if (h.alive)
            paintSigil(state, h.x, h.y, h.element, h.uid, events);
        });
      }
      return true;
    }
    if (skill.id === 'dashStrike') {
      // Destination and target must match a legal dash entry exactly:
      // a real adjacent enemy is required, and the dash counts as
      // the hero's move (see legalTargets for the movement budget).
      var entry = legalTargets(state, unit.uid, 'dashStrike').filter(
        function (t) {
          return t.x === action.x && t.y === action.y &&
            t.targetId === action.targetId;
        })[0];
      if (!entry) return false;
      emitSkill();
      unit.moved = true;
      moveHeroAlong(state, unit, entry.path, events);
      var target = unitById(state, entry.targetId);
      if (unit.alive && target && target.alive && target.side === 'enemy' &&
          manhattan(unit, target) === 1)
        heroStrike(state, unit, target, skill.dmg, 0, events, skill.id);
      return true;
    }
    return false;
  }

  // ---------------------------------------------------------- enemy phase
  function endPlayerPhase(input) {
    var state = clone(input), events = [];
    if (state.phase !== 'player')
      return invalid(state, events, 'Not the player phase.');
    // Heroes ending the player phase on ember burn (or heal with
    // Cinder Boots), once per round: camping there is never free.
    living(state, 'hero').forEach(function (h) {
      emberCheck(state, h, events);
    });
    // Curse applied by a hexer in the previous enemy phase has now
    // covered a full player phase; it expires as the phase ends.
    living(state, 'hero').forEach(function (h) {
      if (h.statuses.curse > 0) h.statuses.curse -= 1;
    });
    checkObjective(state, events);
    if (state.phase !== 'player')
      return { state: state, events: events };
    state.phase = 'enemy';
    // Enemy block expires as their phase starts.
    living(state, 'enemy').forEach(function (e) { e.block = 0; });
    state.enemyQueue = living(state, 'enemy').sort(function (a, b) {
      return b.speed - a.speed || (a.uid < b.uid ? -1 : 1);
    }).map(function (e) { return e.uid; });
    events.push({ type: 'phase', phase: 'enemy', round: state.round,
      queue: state.enemyQueue.slice() });
    return { state: state, events: events };
  }
  function enemyStep(input) {
    var state = clone(input), events = [];
    if (state.phase !== 'enemy')
      return { state: state, events: events, done: true };
    var uid = null;
    while (state.enemyQueue.length) {
      var candidate = unitById(state, state.enemyQueue.shift());
      if (candidate && candidate.alive && candidate.side === 'enemy') {
        uid = candidate.uid; break;
      }
    }
    if (!uid) {
      // Empty queue (including a restored zero-enemy enemy phase):
      // advance to the next player phase, ticking burn, cooldowns
      // and block. A refresh never rewinds to the same round.
      startPlayerPhase(state, events);
      return { state: state, events: events, done: true };
    }
    activateEnemy(state, unitById(state, uid), events);
    var done = state.phase !== 'enemy' ||
      !state.enemyQueue.some(function (id) {
        var u = unitById(state, id); return u && u.alive;
      });
    if (done && state.phase === 'enemy') {
      state.enemyQueue = [];
      startPlayerPhase(state, events);
    }
    return { state: state, events: events, done: done };
  }
  // One enemy activation, mutating state. Shared by enemyStep and by
  // forecast's simulation, which is what makes the forecast exact.
  function activateEnemy(state, e, events) {
    e.enemyActedRound = state.round;
    var intent = e.intent || { type: 'wait', path: [], dmg: 0 };
    events.push({ type: 'activation', unitId: e.uid, kind: e.kind,
      intent: clone(intent) });
    var stunned = e.statuses.stun > 0 || !!intent.cancelled;
    var rooted = e.statuses.root > 0;
    // Stunned: no move, no attack. Rooted: no move, attack only if
    // the target is in range/LOS from the current tile (revalidated
    // in enemyAttack at correctly recomputed damage).
    var path = (stunned || rooted) ? [] : clone(intent.path || []);
    var walked = [], from = { x: e.x, y: e.y };
    var allowance = stunned ? 0 : moveAllowance(state, e);
    var steps = 0, repaths = 0;
    while (path.length && e.alive && steps < allowance) {
      var next = path[0];
      var adjacent = next &&
        Math.abs(next.x - e.x) + Math.abs(next.y - e.y) === 1;
      if (!adjacent || !passable(state, next.x, next.y, e.uid)) {
        // Stale absolute path (pushed, blocked, forged): re-path
        // from the current tile toward the planned fromTile with
        // the remaining move allowance. Never teleport, never
        // move diagonally, never exceed the allowance.
        if (++repaths > 4) break;
        var dest = intent.fromTile || intent.targetTile || next;
        if (!dest) break;
        var reach = bfs(state, e, allowance - steps);
        var node = reach[dest.x + ',' + dest.y];
        if (!node) {
          var bestNode = null, bestScore = -Infinity;
          Object.keys(reach).forEach(function (k) {
            var t = reach[k];
            var score = -(Math.abs(t.x - dest.x) +
              Math.abs(t.y - dest.y)) * 10 - t.cost;
            if (tileAt(state, t.x, t.y) === 'E') score -= 30;
            if (sigilAt(state, t.x, t.y)) score -= 18;
            if (score > bestScore) { bestScore = score; bestNode = t; }
          });
          node = bestNode;
        }
        if (!node || node.cost === 0) break;
        path = node.path; continue;
      }
      path.shift(); steps += 1;
      var prev = { x: e.x, y: e.y };
      e.x = next.x; e.y = next.y;
      walked.push({ x: e.x, y: e.y });
      onEnterTile(state, e, events, { dx: e.x - prev.x, dy: e.y - prev.y });
      if (e.statuses.root > 0 || e.statuses.stun > 0) break;
    }
    if (walked.length)
      events.push({ type: 'move', unitId: e.uid, from: from,
        to: { x: e.x, y: e.y }, path: walked });
    if (e.alive) emberCheck(state, e, events); // ending activation
    if (e.alive && intent.type === 'attack' && !stunned &&
        e.statuses.stun <= 0) {
      enemyAttack(state, e, intent, events);
    } else if (e.alive && intent.type === 'attack') {
      events.push({ type: 'whiff', unitId: e.uid, reason: 'stunned' });
    }
    /* only statuses held at activation start tick down: a root/stun
       gained mid-move (FROST step, Anchor crash, SHOCK) locks the
       NEXT activation, as its text promises */
    if (rooted && e.statuses.root > 0) e.statuses.root -= 1;
    if (stunned && e.statuses.stun > 0) e.statuses.stun -= 1;
    checkObjective(state, events);
  }
  function enemyAttack(state, e, intent, events) {
    var def = hasOwn(ENEMIES, e.kind) ? ENEMIES[e.kind] : {};
    // Base damage only: damageAmount applies high ground, curse,
    // cover and Warden adjacency exactly once from the tile the
    // enemy actually attacks from. intent.dmg is never fed back.
    var base = enemyBaseDamage(state, e, intent);
    if (def.aoe) {
      var tile = intent.targetTile;
      if (!tile || !canAttackFrom(state, e, e, tile)) {
        events.push({ type: 'whiff', unitId: e.uid, reason: 'outOfRange' });
        return;
      }
      events.push({ type: 'attack', unitId: e.uid, kind: e.kind,
        x: tile.x, y: tile.y, aoe: true });
      [{ x: tile.x, y: tile.y }].concat(DIRS.map(function (d) {
        return { x: tile.x + d[0], y: tile.y + d[1] };
      })).forEach(function (t) {
        if (!e.alive) return; // Thorn Ward can kill the mortar mid-blast
        if (!inBounds(t.x, t.y)) return;
        var u = unitAt(state, t.x, t.y);
        if (u && u.side === 'hero')
          dealDamage(state, u, base, events,
            { sourceId: e.uid, kind: 'mortar', ranged: true });
        if (tileAt(state, t.x, t.y) === 'B' && state.objective &&
            state.objective.type === 'defend')
          dealBellDamage(state, exactBellDamage(state, e, e, intent),
            events, e.uid);
      });
      return;
    }
    if (intent.targetId === 'bell') {
      var bell = bellPos(state);
      if (!bell || !canAttackFrom(state, e, e, bell)) {
        events.push({ type: 'whiff', unitId: e.uid, reason: 'outOfRange' });
        return;
      }
      events.push({ type: 'attack', unitId: e.uid, targetId: 'bell',
        kind: e.kind, x: bell.x, y: bell.y });
      dealBellDamage(state, exactBellDamage(state, e, e, intent),
        events, e.uid);
      return;
    }
    var target = unitById(state, intent.targetId);
    if (!target || !target.alive || target.side !== 'hero' ||
        !canAttackFrom(state, e, e, target)) {
      events.push({ type: 'whiff', unitId: e.uid,
        targetId: intent.targetId, reason: 'outOfRange' });
      return;
    }
    events.push({ type: 'attack', unitId: e.uid, targetId: target.uid,
      kind: e.kind, x: target.x, y: target.y });
    if (def.hex && target.block > 0) {
      events.push({ type: 'blockStripped', unitId: target.uid,
        amount: target.block });
      target.block = 0;
    }
    var died = dealDamage(state, target, base, events,
      { sourceId: e.uid, kind: e.kind, ranged: e.range > 1 });
    if (!died && target.alive && e.alive) {
      if (def.burn) {
        target.statuses.burn = Math.max(target.statuses.burn, def.burn);
        events.push({ type: 'burn', unitId: target.uid, amount: def.burn });
      }
      if (def.hex) {
        target.statuses.curse = Math.max(target.statuses.curse, 1);
        events.push({ type: 'curse', unitId: target.uid });
      }
      if (intent.push > 0) {
        var dx = Math.sign(target.x - e.x), dy = Math.sign(target.y - e.y);
        if (Math.abs(target.x - e.x) >= Math.abs(target.y - e.y)) dy = 0;
        else dx = 0;
        pushUnit(state, target, dx, dy, intent.push, events, e.uid);
      }
      // Chainhook: pull the target 1 toward the attacker (Iron
      // Boots immune, adjacent targets stay put; landing on a
      // sigil or ember resolves inside pushUnit).
      if (intent.pull > 0 && target.alive)
        pullUnit(state, target, e, events, e.uid);
    }
  }
  function startPlayerPhase(state, events) {
    state.round += 1;
    state.ledger.rounds += 1;
    state.phase = 'player';
    // Surviving the required rounds wins before burn ticks: a hero
    // who lived through the final enemy phase is not killed by
    // round-start burn on the victory round.
    if (living(state, 'hero').length > 0 && objectiveMet(state)) {
      living(state, 'hero').forEach(function (h) {
        h.block = 0; h.moved = false; h.acted = false; h.bonusMove = 0;
        h.movedTiles = 0;
        Object.keys(h.cooldowns).forEach(function (k) {
          if (h.cooldowns[k] > 0) h.cooldowns[k] -= 1;
        });
      });
      events.push({ type: 'phase', phase: 'player', round: state.round });
      checkObjective(state, events);
      return;
    }
    var blockEventMark = events.length;
    // Burn ticks at round start. Hero curse does NOT tick here: it
    // was applied in the enemy phase just ended and must cover the
    // player phase now starting (it expires in endPlayerPhase).
    // Enemy curse (no current source) ticks here as before.
    living(state).forEach(function (u) {
      if (u.statuses.burn > 0 && u.alive) {
        var amt = u.statuses.burn; u.statuses.burn = 0;
        events.push({ type: 'burnTick', unitId: u.uid, amount: amt });
        dealDamage(state, u, amt, events, { kind: 'burn', raw: true });
      }
      if (u.side === 'enemy' && u.statuses.curse > 0)
        u.statuses.curse -= 1;
    });
    if (state.phase !== 'player') return; // burn ended the battle
    checkObjective(state, events);
    if (state.phase !== 'player') return;
    // Telegraphed reinforcements arrive. A spawn that cannot land
    // (exact tile and every tile within 2 blocked) stays pending
    // for the next round, telegraph intact, up to 3 retries; then
    // it is dropped with an event instead of vanishing silently.
    var arriving = state.pendingSpawns.filter(function (p) {
      return p.round <= state.round;
    });
    state.pendingSpawns = state.pendingSpawns.filter(function (p) {
      return p.round > state.round;
    });
    arriving.forEach(function (p) {
      if (!hasOwn(ENEMIES, p.kind)) return;
      var spot = passable(state, p.x, p.y, null) ? p :
        freeTileNear(state, p, 2);
      if (!spot) {
        var retries = (p.retries || 0) + 1;
        if (retries > 3) {
          events.push({ type: 'spawnDropped', kind: p.kind, x: p.x,
            y: p.y, retries: retries });
        } else {
          state.pendingSpawns.push({ round: state.round + 1,
            kind: p.kind, x: p.x, y: p.y, retries: retries });
          events.push({ type: 'spawnDelayed', kind: p.kind, x: p.x,
            y: p.y, round: state.round + 1, retries: retries });
        }
        return;
      }
      var u = makeUnit(state, p.kind, 'enemy', spot.x, spot.y);
      state.units.push(u);
      events.push({ type: 'spawn', unitId: u.uid, kind: p.kind,
        x: spot.x, y: spot.y });
      onEnterTile(state, u, events, null, true);
    });
    telegraphReinforcements(state, events);
    // Hero block expires, cooldowns tick, activations reset. Block
    // gained during this round-start settlement (Blood Ledger burn,
    // Grave Tithe spawn chain) is new-round block and survives.
    var gainedBlock = {};
    events.slice(blockEventMark).forEach(function (ev) {
      if (ev.type === 'block')
        gainedBlock[ev.unitId] = (gainedBlock[ev.unitId] || 0) + ev.amount;
    });
    living(state, 'hero').forEach(function (h) {
      h.block = Math.min(h.block, gainedBlock[h.uid] || 0);
      h.moved = false; h.acted = false; h.bonusMove = 0;
      h.movedTiles = 0;
      Object.keys(h.cooldowns).forEach(function (k) {
        if (h.cooldowns[k] > 0) h.cooldowns[k] -= 1;
      });
    });
    computeIntents(state);
    refreshTurnOrder(state);
    events.push({ type: 'phase', phase: 'player', round: state.round });
    living(state, 'enemy').forEach(function (e) {
      events.push({ type: 'intent', unitId: e.uid, intent: clone(e.intent) });
    });
    checkObjective(state, events);
  }

  // ------------------------------------------------------------ greedy bot
  function botScore(before, after, heroId) {
    if (after.phase === 'reward' || after.phase === 'victory') return 10000;
    if (after.phase === 'defeat') return -10000;
    var score = 0;
    // Only enemies present before the action count: boss phase summons
    // must not make crossing a phase threshold look like a loss, or the
    // bot stalls forever just above 66%/33% boss HP.
    var beforeFoes = {};
    living(before, 'enemy').forEach(function (e) { beforeFoes[e.uid] = 1; });
    var enemyHp = function (s) {
      return living(s, 'enemy').filter(function (e) {
        return beforeFoes[e.uid];
      }).reduce(function (sum, e) {
        return sum + e.hp + e.block;
      }, 0);
    };
    var heroHp = function (s) {
      return living(s, 'hero').reduce(function (sum, h) {
        return sum + h.hp + h.block * 0.7;
      }, 0);
    };
    score += (enemyHp(before) - enemyHp(after)) * 12;
    score += (Object.keys(beforeFoes).length -
      living(after, 'enemy').filter(function (e) {
        return beforeFoes[e.uid];
      }).length) * 120;
    score += (heroHp(after) - heroHp(before)) * 6;
    score += (after.sigils.length - before.sigils.length) * 4;
    score += (after.bellHp - before.bellHp) * 8;
    var hero = unitById(after, heroId);
    if (hero && hero.alive) {
      var foes = living(after, 'enemy');
      if (foes.length) {
        var d = Math.min.apply(null, foes.map(function (e) {
          return manhattan(hero, e);
        }));
        score -= d * 1.5;
        // Standing where telegraphed attacks land is bad.
        var fc = forecast(after).heroes.filter(function (f) {
          return f.unitId === heroId;
        })[0];
        if (fc) score -= fc.net * 2;
      }
      if (tileAt(after, hero.x, hero.y) === 'E') score -= 15;
      if (tileAt(after, hero.x, hero.y) === 'H') score += 3;
      if (after.objective && after.objective.type === 'gate')
        score -= (8 - hero.x) * 2;
    }
    return score;
  }
  function greedyBotTurn(input) {
    var state = clone(input), events = [];
    if (state.phase !== 'player') return { state: state, events: events };
    HERO_ORDER.forEach(function (kind) {
      var hero = unitById(state, kind);
      if (!hero || !hero.alive || state.phase !== 'player') return;
      if (hero.moved && hero.acted) return;
      var best = null;
      var consider = function (actions) {
        var sim = state, simEvents = [], valid = true;
        actions.forEach(function (a) {
          var r = applyAction(sim, a);
          if (r.events.some(function (e) { return e.type === 'invalid'; }))
            valid = false;
          sim = r.state; simEvents = simEvents.concat(r.events);
        });
        if (!valid) return;
        var score = botScore(state, sim, kind) +
          (actions.length ? 0 : -1);
        if (!best || score > best.score)
          best = { score: score, state: sim, events: simEvents };
      };
      var dests = [{ x: hero.x, y: hero.y, stay: true }]
        .concat(hero.moved ? [] : legalMoves(state, kind));
      // Prune destinations to keep the bot fast: all if few, else sample
      // the closest-to-enemy and high-ground tiles plus staying put.
      if (dests.length > 18) {
        var foes = living(state, 'enemy');
        dests = dests.slice(0, 1).concat(dests.slice(1).sort(function (a, b) {
          var da = Math.min.apply(null, foes.map(function (e) {
            return Math.abs(a.x - e.x) + Math.abs(a.y - e.y);
          }).concat([99]));
          var db = Math.min.apply(null, foes.map(function (e) {
            return Math.abs(b.x - e.x) + Math.abs(b.y - e.y);
          }).concat([99]));
          return da - db;
        }).slice(0, 17));
      }
      dests.forEach(function (dest) {
        var moveAction = dest.stay ? [] :
          [{ type: 'move', unitId: kind, x: dest.x, y: dest.y }];
        consider(moveAction.concat([{ type: 'wait', unitId: kind }]));
        if (hero.acted) return;
        var movedState = state;
        moveAction.forEach(function (a) {
          movedState = applyAction(movedState, a).state;
        });
        if (movedState.phase !== 'player') {
          consider(moveAction); return;
        }
        legalTargets(movedState, kind, 'basic').forEach(function (t) {
          consider(moveAction.concat(
            [{ type: 'attack', unitId: kind, targetId: t.targetId }]));
        });
        HEROES[kind].skills.forEach(function (skillId) {
          var skill = SKILLS[skillId];
          if (skill.target === 'dash') {
            if (!dest.stay) return; // dash includes its own movement
            legalTargets(state, kind, skillId).forEach(function (t) {
              consider([{ type: 'skill', unitId: kind, skillId: skillId,
                x: t.x, y: t.y, targetId: t.targetId }]);
            });
          } else if (skill.target === 'tile') {
            legalTargets(movedState, kind, skillId).forEach(function (t) {
              // Only tiles near enemies are worth simulating.
              // Backdraft also reaches enemies next to chained
              // sigils, one tile further out.
              var reach = skillId === 'backdraft' ? 2 : 1;
              var near = living(movedState, 'enemy').some(function (e) {
                return Math.abs(e.x - t.x) + Math.abs(e.y - t.y) <= reach;
              });
              if (near || skillId === 'kindling')
                consider(moveAction.concat([{ type: 'skill', unitId: kind,
                  skillId: skillId, x: t.x, y: t.y }]));
            });
          } else {
            legalTargets(movedState, kind, skillId).forEach(function (t) {
              consider(moveAction.concat([{ type: 'skill', unitId: kind,
                skillId: skillId, targetId: t.targetId }]));
            });
          }
        });
      });
      if (best) { state = best.state; events = events.concat(best.events); }
      var after = unitById(state, kind);
      if (after && after.alive && state.phase === 'player' &&
          !(after.moved && after.acted)) {
        var r = applyAction(state, { type: 'wait', unitId: kind });
        state = r.state; events = events.concat(r.events);
      }
    });
    return { state: state, events: events };
  }

  // ------------------------------------------------------- save / sanitize
  function serialize(state) { return JSON.stringify(state); }
  function stripDangerous(value, depth) {
    if (depth > 12) return null;
    if (Array.isArray(value))
      return value.map(function (v) { return stripDangerous(v, depth + 1); });
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (k === '__proto__' || k === 'constructor' || k === 'prototype')
          return;
        out[k] = stripDangerous(value[k], depth + 1);
      });
      return out;
    }
    if (typeof value === 'number' && !isFinite(value)) return 0;
    if (typeof value === 'string') return value.slice(0, 200);
    return value;
  }
  function sanitizeIntent(raw, state, unit) {
    if (!raw || typeof raw !== 'object') return null;
    var def = hasOwn(ENEMIES, unit.kind) ? ENEMIES[unit.kind] : {};
    var type = ['attack', 'move', 'wait'].indexOf(raw.type) >= 0 ?
      raw.type : 'wait';
    var targetId = null;
    if (raw.targetId === 'bell' && bellPos(state)) targetId = 'bell';
    else {
      var target = unitById(state, raw.targetId);
      if (target && target.side === 'hero') targetId = raw.targetId;
    }
    if (type === 'attack' && !targetId && !def.aoe) type = 'wait';
    var tile = function (t, fallback) {
      if (!t || !inBounds(t.x | 0, t.y | 0)) return clone(fallback);
      return { x: t.x | 0, y: t.y | 0 };
    };
    var allowance = def.move + (unit.bonusMove || 0);
    // Path must be an internally legal walk: consecutive steps
    // orthogonally adjacent, on passable terrain, within the move
    // allowance. The first step need NOT be adjacent to the unit's
    // current tile: an enemy pushed after telegraphing keeps its
    // stale-but-walkable path, and activateEnemy re-paths from the
    // current tile toward fromTile with the same allowance - so a
    // refresh cannot change the battle. Truncate only where the
    // chain itself breaks. A forged path is equally harmless:
    // movement is always re-pathed and allowance-bounded, and the
    // attack is revalidated from the tile actually reached.
    var path = [], prev = null;
    if (Array.isArray(raw.path)) {
      for (var i = 0; i < raw.path.length && path.length < allowance; i++) {
        var step = raw.path[i];
        if (!step || !inBounds(step.x | 0, step.y | 0)) break;
        var sx = step.x | 0, sy = step.y | 0;
        if (prev && Math.abs(sx - prev.x) + Math.abs(sy - prev.y) !== 1)
          break;
        var tt = tileAt(state, sx, sy);
        if (tt === '#' || tt === 'C' || tt === 'B') break;
        path.push({ x: sx, y: sy });
        prev = { x: sx, y: sy };
      }
    }
    // fromTile is only the re-path destination (and the tile the
    // telegraphed damage preview is computed from); it must be
    // passable terrain, but a pushed enemy may legitimately be
    // further than one move allowance from it - it then walks as
    // close as its allowance allows, exactly as without a refresh.
    var fromTile = tile(raw.fromTile, unit);
    var fromTerrain = tileAt(state, fromTile.x, fromTile.y);
    if (fromTerrain === '#' || fromTerrain === 'C' || fromTerrain === 'B')
      fromTile = { x: unit.x, y: unit.y };
    var targetTile = tile(raw.targetTile, unit);
    if (def.aoe && type === 'attack' &&
        !canAttackFrom(state, unit, fromTile, targetTile)) {
      type = 'wait'; targetTile = clone(fromTile);
    }
    var intent = { type: type, targetId: targetId,
      targetTile: targetTile, fromTile: fromTile, path: path,
      dmg: 0,
      // Weakening is the only modifier, and only with Frostbrand.
      dmgMod: hasRelic(state, 'frostbrand') ?
        clamp(raw.dmgMod, -2, 0) | 0 : 0,
      push: clamp(raw.push, 0, def.push || 0) | 0,
      pull: clamp(raw.pull, 0, def.pull || 0) | 0,
      aoe: !!def.aoe, cancelled: !!raw.cancelled };
    // dmg is recomputed exactly from the enemy definition (printed
    // damage + enrage + modifiers, once), never trusted from the
    // save: a forged dmg 30 / push 3 / aoe intent cannot teleport
    // or over-hit. refreshIntentDamage fills intent.dmg in.
    if (type === 'attack') {
      var keep = unit.intent;
      unit.intent = intent;
      refreshIntentDamage(state);
      unit.intent = keep;
    }
    return intent;
  }
  function deserialize(json) {
    var raw = typeof json === 'string' ? JSON.parse(json) : json;
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw new TypeError('Save data is not an object.');
    raw = stripDangerous(raw, 0);
    var state = createRun(clamp(raw.seed, 0, 4294967295) >>> 0);
    state.rngState = clamp(raw.rngState, 0, 4294967295) >>> 0;
    // Version 1 saves predate the three inserted maps (Hookyard at
    // 3, Unchained Hollow at 7, Grave Choir at 10, boss now 11):
    // remap old indices so a resumed run lands on the same map it
    // saved on, never silently shifted. Version 2 indices are
    // already in the new layout and only clamped.
    var OLD_MAP_INDEX = [0, 1, 2, 4, 5, 6, 8, 9, 11];
    var mapIndexOf = function (v) {
      if ((raw.version | 0) < 2)
        return OLD_MAP_INDEX[clamp(v, 0, OLD_MAP_INDEX.length - 1) | 0];
      return clamp(v, 0, MAPS.length - 1) | 0;
    };
    state.mapIndex = mapIndexOf(raw.mapIndex);
    state.nextMapIndex = mapIndexOf(raw.nextMapIndex);
    // Progression cannot be forged ahead: the next battle is at most
    // the one after the current map (reward/campaign), never a skip
    // to the boss. Phase is sanitised below; clamp here regardless.
    if (state.nextMapIndex > state.mapIndex + 1)
      state.nextMapIndex = Math.min(MAPS.length - 1, state.mapIndex + 1);
    if (state.nextMapIndex < state.mapIndex)
      state.nextMapIndex = state.mapIndex;
    // Earned-power caps follow progression: at most one relic (and
    // one +3 max HP / +1 damage reward) per battle already cleared,
    // which nextMapIndex counts. A map-0 save cannot carry 24 relics.
    state.progressCap = state.nextMapIndex;
    var map = MAPS[state.mapIndex];
    state.mapId = map.id; state.mapName = map.name; state.act = map.act;
    state.objective = clone(map.objective); // never trust a forged objective
    state.round = clamp(raw.round, 0, 99) | 0;
    // Terrain must match the map table cell for cell, except that
    // boss-painted ember ('.' -> 'E') is preserved. Bell, gate,
    // wall, cover, high ground and spawn tiles are immutable: a
    // forged all-floor board cannot erase the bell or open walls.
    var terrainOk = Array.isArray(raw.terrain) &&
      raw.terrain.length === GRID_H && raw.terrain.every(function (row) {
        return typeof row === 'string' && row.length === GRID_W &&
          /^[.#CEHBGS]+$/.test(row);
      });
    state.terrain = map.terrain.map(function (row, y) {
      if (!terrainOk) return row;
      var out = '';
      for (var x = 0; x < GRID_W; x++) {
        var want = row.charAt(x), got = raw.terrain[y].charAt(x);
        out += (got === want || (want === '.' && got === 'E')) ? got : want;
      }
      return out;
    });
    state.bellMaxHp = map.bellHp || 0;
    state.bellHp = clamp(raw.bellHp, 0, Math.max(state.bellMaxHp, 0)) | 0;
    state.relics = Array.isArray(raw.relics) ? raw.relics.filter(
      function (id, i, arr) {
        return hasOwn(RELICS, id) && arr.indexOf(id) === i;
      }).slice(0, Math.min(Object.keys(RELICS).length,
        state.progressCap)) : [];
    if (Array.isArray(raw.party))
      state.party = HERO_ORDER.map(function (kind) {
        var p = raw.party.filter(function (q) {
          return q && q.kind === kind;
        })[0] || {};
        var maxHp = clamp(p.maxHp, HEROES[kind].hp,
          HEROES[kind].hp + 3 * state.progressCap) | 0;
        return { kind: kind, maxHp: maxHp,
          hp: clamp(p.hp, 0, maxHp) | 0,
          dmgBonus: clamp(p.dmgBonus, 0, state.progressCap) | 0 };
      });
    if (raw.ledger && typeof raw.ledger === 'object')
      Object.keys(state.ledger).forEach(function (k) {
        state.ledger[k] = clamp(raw.ledger[k], 0, 1000000) | 0;
      });
    state.ledger.mapsCleared = Math.min(state.ledger.mapsCleared,
      MAPS.length);
    state.sigilSeq = clamp(raw.sigilSeq, 0, 100000) | 0;
    state.enemySeq = clamp(raw.enemySeq, 0, 100000) | 0;
    state.secondWindUsed = !!raw.secondWindUsed;
    state.warDrumRound = clamp(raw.warDrumRound, -1, 99) | 0;
    state.bloodLedgerRound = clamp(raw.bloodLedgerRound, -1, 99) | 0;
    state.metronomeRound = clamp(raw.metronomeRound, -1, 99) | 0;
    state.lodestoneRound = clamp(raw.lodestoneRound, -1, 99) | 0;
    // Sigils: known elements, in bounds, deduped, capped.
    var seenSigil = {};
    state.sigils = (Array.isArray(raw.sigils) ? raw.sigils : [])
      .filter(function (s) {
        if (!s || ['FROST', 'BURN', 'WARD', 'SHOCK'].indexOf(s.element) < 0)
          return false;
        if (!inBounds(s.x | 0, s.y | 0)) return false;
        var st2 = tileAt(state, s.x | 0, s.y | 0);
        if (st2 !== '.' && st2 !== 'H' && st2 !== 'S' && st2 !== 'G')
          return false; // no sigils forged onto walls/cover/bell/ember
        var key = (s.x | 0) + ',' + (s.y | 0);
        if (seenSigil[key]) return false;
        seenSigil[key] = true; return true;
      }).slice(0, hasRelic(state, 'sigilInk') ? 16 : 12)
      .map(function (s) {
        var out = { x: s.x | 0, y: s.y | 0, element: s.element,
          ownerId: hasOwn(HEROES, s.ownerId) ? s.ownerId : 'warden',
          seq: clamp(s.seq, 0, 100000) | 0 };
        if (s.anchoredRound != null && hasRelic(state, 'lodestone'))
          out.anchoredRound = clamp(s.anchoredRound, -1, 99) | 0;
        return out;
      });
    // Units: known kinds only, side must match kind, numbers clamped,
    // uids unique and safe, no two living units sharing a tile.
    var seenUid = {}, seenTile = {}, seenHeroKind = {};
    state.units = (Array.isArray(raw.units) ? raw.units : [])
      .filter(function (u) {
        if (!u || typeof u !== 'object') return false;
        var isHero = hasOwn(HEROES, u.kind);
        var isEnemy = hasOwn(ENEMIES, u.kind);
        if (!isHero && !isEnemy) return false;
        if (u.side !== (isHero ? 'hero' : 'enemy')) return false;
        if (isHero && seenHeroKind[u.kind]) return false; // one per kind
        if (!inBounds(u.x | 0, u.y | 0)) return false;
        var uid = String(u.uid || '').slice(0, 32);
        if (!/^[A-Za-z0-9_-]+$/.test(uid) || seenUid[uid]) return false;
        if (u.hp > 0 && seenTile[(u.x | 0) + ',' + (u.y | 0)]) return false;
        seenUid[uid] = true;
        if (isHero) seenHeroKind[u.kind] = true;
        if (u.hp > 0) seenTile[(u.x | 0) + ',' + (u.y | 0)] = true;
        return true;
      }).slice(0, 40).map(function (u) {
        var side = u.side, def = side === 'hero' ? HEROES[u.kind] :
          ENEMIES[u.kind];
        var party = side === 'hero' ? state.party.filter(function (p) {
          return p.kind === u.kind;
        })[0] : null;
        var maxHp = party ? party.maxHp :
          clamp(u.maxHp, 1, def.hp + 60) | 0;
        var hp = clamp(u.hp, 0, maxHp) | 0;
        var cooldowns = {};
        if (side === 'hero')
          def.skills.forEach(function (k) {
            cooldowns[k] = clamp(u.cooldowns && u.cooldowns[k], 0, 9) | 0;
          });
        var st = (u.statuses && typeof u.statuses === 'object') ?
          u.statuses : {};
        return { uid: String(u.uid).slice(0, 32), kind: u.kind, side: side,
          name: def.name, x: u.x | 0, y: u.y | 0, hp: hp, maxHp: maxHp,
          move: def.move, speed: def.speed,
          range: side === 'hero' ? def.basic.range : def.range,
          dmg: (side === 'hero' ? def.basic.dmg : def.dmg) +
            (party ? party.dmgBonus : 0),
          push: side === 'hero' ? def.basic.push : (def.push || 0),
          pull: side === 'hero' ? 0 : (def.pull || 0),
          // Rage is gravekeeper-only and capped at 2 stacks.
          rageStacks: u.kind === 'gravekeeper' ?
            clamp(u.rageStacks, 0, 2) | 0 : 0,
          // Enemy block never survives a save: it expires when the
          // enemy phase starts, and no legit source grants it, so a
          // forged block cannot make forecast and reality disagree.
          block: side === 'hero' ? clamp(u.block, 0, 30) | 0 : 0,
          alive: hp > 0,
          moved: !!u.moved, acted: !!u.acted,
          bonusMove: side === 'hero' ? clamp(u.bonusMove, 0, 12) | 0 : 0,
          movedTiles: u.movedTiles === undefined ?
            (u.moved ? def.move : 0) : clamp(u.movedTiles, 0, 12) | 0,
          emberRound: clamp(u.emberRound, -1, 99) | 0,
          enemyActedRound: clamp(u.enemyActedRound, -1, 99) | 0,
          cooldowns: cooldowns,
          statuses: { burn: clamp(st.burn, 0, 2) | 0,
            root: clamp(st.root, 0, 1) | 0, stun: clamp(st.stun, 0, 1) | 0,
            curse: clamp(st.curse, 0, 1) | 0 },
          intent: null, bossPhase: clamp(u.bossPhase, 0, 2) | 0,
          element: def.element || null, _rawIntent: u.intent };
      });
    // No living unit may stand on impassable terrain (forged
    // positions, or terrain reverted above): relocate to the
    // nearest free passable tile, or drop the enemy.
    state.units.forEach(function (u) {
      if (!u.alive) return;
      var t = tileAt(state, u.x, u.y);
      if (t !== '#' && t !== 'C' && t !== 'B') return;
      var spot = null, bestDist = Infinity;
      for (var y = 0; y < GRID_H; y++)
        for (var x = 0; x < GRID_W; x++) {
          if (!passable(state, x, y, u.uid)) continue;
          var d = Math.abs(x - u.x) + Math.abs(y - u.y);
          if (d < bestDist) { bestDist = d; spot = { x: x, y: y }; }
        }
      if (spot) { u.x = spot.x; u.y = spot.y; }
      else if (u.side === 'enemy') { u.alive = false; u.hp = 0; }
    });
    // enemySeq must stay ahead of every existing numeric uid, or a
    // later summon would collide with a living enemy.
    state.units.forEach(function (u) {
      var m = /^e(\d+)$/.exec(u.uid);
      if (m) state.enemySeq = Math.max(state.enemySeq, parseInt(m[1], 10));
    });
    state.units.forEach(function (u) {
      if (u.side === 'enemy' && u.alive)
        u.intent = sanitizeIntent(u._rawIntent, state, u);
      delete u._rawIntent;
    });
    var seenSpawn = {};
    state.pendingSpawns = (Array.isArray(raw.pendingSpawns) ?
      raw.pendingSpawns : []).filter(function (p) {
        if (!p || !hasOwn(ENEMIES, p.kind) ||
            !inBounds(p.x | 0, p.y | 0)) return false;
        var t = tileAt(state, p.x | 0, p.y | 0);
        if (t === '#' || t === 'C' || t === 'B') return false;
        var key = p.kind + ',' + (p.x | 0) + ',' + (p.y | 0) + ',' +
          (clamp(p.round, 1, 99) | 0);
        if (seenSpawn[key]) return false;
        seenSpawn[key] = true;
        return true;
      }).slice(0, 12).map(function (p) {
        return { round: clamp(p.round, 1, 99) | 0, kind: p.kind,
          x: p.x | 0, y: p.y | 0,
          retries: clamp(p.retries, 0, 3) | 0 };
      });
    var seenQueue = {};
    state.enemyQueue = (Array.isArray(raw.enemyQueue) ? raw.enemyQueue : [])
      .filter(function (id) {
        var u = unitById(state, id);
        if (!u || u.side !== 'enemy' || !u.alive || seenQueue[id])
          return false;
        seenQueue[id] = true;
        return true;
      }).slice(0, 40);
    // A forged/truncated queue cannot skip enemy activations: any
    // living enemy that has not acted this round rejoins the queue.
    // Legit mid-phase saves mark acted enemies, so refresh never
    // replays them.
    if (raw.phase === 'enemy')
      living(state, 'enemy').forEach(function (u) {
        if (!seenQueue[u.uid] && u.enemyActedRound !== state.round) {
          seenQueue[u.uid] = true;
          state.enemyQueue.push(u.uid);
        }
      });
    state.rewardChoices = null;
    if (Array.isArray(raw.rewardChoices)) {
      var seenChoice = {};
      var valid = raw.rewardChoices.filter(function (c) {
        if (!c || seenChoice[c.id]) return false;
        seenChoice[c.id] = true;
        return c && (c.id === 'heal' || c.id === 'maxhp' ||
          c.id === 'upgrade' ||
          (typeof c.id === 'string' && c.id.indexOf('relic:') === 0 &&
            hasOwn(RELICS, c.id.slice(6)) &&
            !hasRelic(state, c.id.slice(6))));
      }).slice(0, 3).map(function (c) {
        if (c.id.indexOf('relic:') === 0) {
          var rid = c.id.slice(6);
          return { id: c.id, type: 'relic', relicId: rid,
            name: RELICS[rid].name, desc: RELICS[rid].desc };
        }
        return { id: c.id, type: c.id, name: String(c.name || c.id),
          desc: String(c.desc || '') };
      });
      if (valid.length) state.rewardChoices = valid;
    }
    // Phase: whitelist, and reject forged wins / losses.
    var phase = ['campaign', 'player', 'enemy', 'reward', 'victory',
      'defeat'].indexOf(raw.phase) >= 0 ? raw.phase : 'campaign';
    var heroesAlive = living(state, 'hero').length;
    if (phase === 'victory' &&
        !(state.mapIndex >= MAPS.length - 1 && objectiveMet(state) &&
          state.ledger.mapsCleared >= MAPS.length &&
          state.units.some(function (u) {
            return u.kind === 'bellkeeper' && !u.alive;
          })))
      phase = heroesAlive ? 'player' : 'defeat';
    if (phase === 'reward' && !(objectiveMet(state) && state.rewardChoices))
      phase = heroesAlive ? 'player' : 'defeat';
    if (phase === 'defeat' && heroesAlive > 0 &&
        !(state.objective.type === 'defend' && state.bellHp <= 0 &&
          state.bellMaxHp > 0))
      phase = 'player';
    if ((phase === 'player' || phase === 'enemy') && heroesAlive === 0)
      phase = state.units.length ? 'defeat' : 'campaign';
    // An enemy phase with an empty queue is preserved as-is:
    // enemyStep advances it into the next player phase (ticking
    // burn/cooldowns/block). Rewinding it to the player phase of
    // the same round would let a refresh replay the round.
    state.phase = phase;
    if (phase !== 'reward') state.rewardChoices =
      phase === 'campaign' ? null : state.rewardChoices;
    if (state.round === 0 && (phase === 'player' || phase === 'enemy'))
      state.round = 1;
    refreshTurnOrder(state);
    computeGrade(state);
    if (phase !== 'victory' && phase !== 'defeat') {
      state.grade = null; // grade only final at run end; score stays live
    }
    return state;
  }

  // --------------------------------------------------------------- export
  var api = {
    VERSION: VERSION, GRID_W: GRID_W, GRID_H: GRID_H,
    HEROES: HEROES, ENEMIES: ENEMIES, MAPS: MAPS, RELICS: RELICS,
    SKILLS: SKILLS, HERO_ORDER: HERO_ORDER,
    createRun: createRun, startBattle: startBattle,
    legalMoves: legalMoves, legalTargets: legalTargets,
    applyAction: applyAction, endPlayerPhase: endPlayerPhase,
    enemyStep: enemyStep, forecast: forecast,
    serialize: serialize, deserialize: deserialize,
    greedyBotTurn: greedyBotTurn,
    tileAt: tileAt, unitAt: unitAt, unitById: unitById,
    inBounds: inBounds, manhattan: manhattan, bellPos: bellPos,
    computeIntents: computeIntents, objectiveMet: objectiveMet,
    enrageBonus: enrageBonus, refreshIntentDamage: refreshIntentDamage,
    computeGrade: computeGrade, nextRandom: nextRandom
  };
  if (typeof globalThis !== 'undefined') globalThis.SigilfallLogic = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();
