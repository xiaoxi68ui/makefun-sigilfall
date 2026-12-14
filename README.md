# SIGILFALL — every enemy hit is shown before it lands; shove them through your sigils or take it. 4 heroes, 12 skills, 12 maps, 12 enemy kinds, 24 relics, 3 acts

**4 heroes · 12 skills · 12 maps · 12 enemy kinds · 24 relics · 3 acts**

No dice, no hit chance: every enemy hit is **100% shown** before it lands.
Paint sigils, shove them in, spring the chain — the DAMAGE FORECAST does
the arithmetic, with reasons, before you commit:
**E1 Brute 9 − block 6 = Warden takes -3**.

[![bounty](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![rank](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/rank.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![reward](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/reward.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)

Entry for the make.fun bounty **"Make the best turn-based tactics game"**:
<https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600>

## How to play

1. **Read the intents.** Magenta arrows show who each enemy will hit and for
   how much; the FORECAST panel totals INCOMING vs BLOCK per hero. It is a
   simulation of the coming enemy phase (re-pathing, sigils, pushes,
   block-stripping hexers, burn), so the numbers are exact — a hero is only
   marked lethal when the simulation actually downs them.
2. **Move and paint.** A hero paints a glowing sigil on the tile they end
   their move on. FROST roots, BURN ignites, SHOCK stuns the telegraphed
   attack away, WARD shoves enemies back and heals allies.
3. **Shove and chain.** Anything pushed onto a sigil springs it, and
   neighbouring sigils chain. Pushes also crash into walls and units for
   bonus damage. The cover shot is a Warden shoving a Brute through three
   sigils for **LETHAL -18** (5 + 2 + 7 + 2 + 2).
4. **Break the ledger.** Kill, push, root, stun, or step off the marked
   tile — the telegraphed hit whiffs. Hovering a target trial-runs the real
   rules and shows the damage equation before you commit.

Controls: click a hero, click a highlighted tile to move, click an enemy to
attack. **Tab** cycles heroes, **1–5** pick actions, **E**/Space ends the
turn, arrows/WASD + **Enter** play by keyboard, **H** help, **M** mute.

## Content

- **4 heroes, 12 cooldown skills** (each hero: basic attack + 3 cooldown skills + Wait): the
  Warden (push, Shield Wall, Bell Slam, Toll pull), the Pyre (ranged
  cinders, Ember Arc, Kindling paints three sigils, Backdraft detonates
  one), the Mender (heals with block, Aegis Bloom, Cleanse), the
  Skirmisher (flank damage, Dash Strike, Fan of Knives, Swap Step).
- **11 enemy kinds + the Bellkeeper**, each breaking the ledger
  differently: husks shamble, skitters sprint, spitters burn at range,
  brutes shove, lancers strike in a line, hexers strip block and curse,
  bulwarks guard neighbours, mortars mark a blast tile, chainhooks hook
  heroes closer, the unchained take no chain damage, gravekeepers gain
  damage when adjacent allies die. The Bellkeeper tolls at 66% and 33%
  HP: summons, a shockwave, fresh ember.
- **12 maps, 3 acts** — Ember Yard to the Bellkeeper — rotating rout,
  defend, gate, survive and boss objectives. Reinforcements telegraph
  their spawn tiles a round ahead; stalling enrages the enemy, so waiting
  is a way to die, not a strategy.
- **24 relics** between battles (pick 1 of 3, or rest/grow/sharpen):
  Ember Heart, Frostbrand, Storm Coil, Wardstone, Iron Boots, Bell Rope,
  Cinder Boots, High Banner, Long Arm, Second Wind, Sigil Ink, War Drum,
  Shatterplate, Long Fuse (8-way chains), Blood Ledger, Grave Tithe,
  Metronome, Vigil Candle, Counterweight (pushes +1 tile), Thorn Ward
  (absorbed attacks bite back), Pilgrim's Step (heroes move through
  enemy tiles), Lodestone (the first sigil sprung each round stays
  painted), **Anchor Chain** (push crashes also root the enemy) and
  **Stillwater** (a hero who holds their tile hits +2 with basic
  attacks). Hero HP carries over; the run ends when all four fall; the
  final ledger grades you S–E.

Mid-battle save/resume, corrupt-save sanitising, a coach strip, hit-stop
and lunge animation (reduced-motion honoured), and a fully procedural
WebAudio score. No audio files, no image files, no libraries, no network
requests: every unit, sigil and ruin is drawn by the game's own code.

## How it is built

| File | What |
| --- | --- |
| `game/index.html` | Page shell |
| `game/src/logic.js` | Rules core: heroes, skills, enemies, maps, sigils/chains, telegraphed intent AI, exact forecast simulation, 24 relics, campaign, save sanitising, greedy bot |
| `game/src/render.js` | Procedural canvas art: 16 vector figures, stone board, intent arrows, forecast panel, campaign map, reward cards |
| `game/src/main.js` | Screens, input, hover preview, event animation, save/resume, screenshot staging (`?shot=cover\|map\|reward\|boss`) |
| `game/src/audio.js` | Procedural WebAudio bells, pad, plucks and SFX |
| `tests/run.mjs` | Automated tests (see below) |
| `main.ts` | make.fun entry: copies `game/` + `screenshots/`, writes `dossier.json` |
| `vendor/makefun-game.ts` | Official kit library, unchanged |

## Run it

```sh
python3 -m http.server --directory game 8080   # then open http://localhost:8080
node tests/run.mjs                             # automated tests
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts   # build the dossier
```

Tests cover every skill, enemy kind and relic triggered, sigil chains and
push-crashes, forecast/hover exactness, full-campaign bot playthroughs,
wait-only losing every map, mid-battle save roundtrip, corrupt/forged
saves, determinism, and all-English/offline scans.

MIT licensed — see `LICENSE`. All art, code, names and sounds are original
to this entry.
