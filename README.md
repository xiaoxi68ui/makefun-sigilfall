# SIGILFALL — paint the floor, spring the trap

**4 heroes · 9 maps · 3 acts · 8 enemy kinds + the Bellkeeper · 12 relics — enemies telegraph every hit; paint sigils, shove them in, spring the chain**

[![bounty](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![rank](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/rank.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![reward](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/reward.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)

Entry for the make.fun bounty **"Make the best turn-based tactics game"**:
<https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600>

## The idea

Every enemy shows its hand before you move: a dashed magenta arrow, the
exact target, the exact damage. Your forecast panel does the arithmetic —
**INCOMING 9 vs BLOCK 6 = -3** — so a turn is not a dice roll, it is a
ledger you can balance. The forecast is exact: it simulates the coming
enemy phase (re-pathing, sigils, pushes, block-stripping hexers, burn)
so the number on the panel is the number that lands. Then you cheat the ledger: heroes **paint glowing
sigils** on the tiles they end their move on, and anything shoved onto a
sigil springs it.

- **Sigils are physical traps with a painter.** FROST roots, BURN ignites,
  SHOCK stuns the telegraphed attack away, WARD shoves enemies back and
  heals allies who step in. Sigils **chain**: spring one and its orthogonal
  neighbours fire too, so a corridor of painted tiles is a loaded weapon —
  the cover shot is a Warden shoving a Brute east through three of them
  for **LETHAL -18**. Pushes also **crash**: into a wall or another unit
  for bonus damage, into ember tiles to burn.
- **Intent is a promise you can break.** Kill the attacker, shove it out of
  range, root it, stun it, or simply step off the marked tile — the
  telegraphed hit whiffs. Mortars mark a blast tile, lancers mark a line,
  hexers strip your block and curse your damage, bulwarks guard their
  neighbours, and the **Bellkeeper** tolls at 66% and 33% HP: summons,
  a shockwave that pushes every hero, and fresh ember under your feet.
- **Four heroes, four jobs.** The Warden (push, Shield Wall, Bell Slam),
  the Pyre (ranged cinders, Ember Arc, Kindling paints three sigils at
  once), the Mender (heals that also grant block, Aegis Bloom), the
  Skirmisher (flank damage, Dash Strike, Fan of Knives). Each has a basic
  attack, two cooldown skills, a passive, and its own sigil element.
- **A road of nine bells.** Three acts — rout, defend the bell for 6
  rounds, reach the gate, survive, twin bells, the Bulwark Line, and the
  Bellkeeper. Reinforcements telegraph their spawn tiles a round ahead, and stalling
is punished: survive/defend bells enrage from round 3, every other
battle after round 12 — waiting is a way to die, not a strategy.
  Between battles pick 1 of 3 rewards: **12 relics** that bend the rules
  (Iron Boots: heroes cannot be pushed; Second Wind: a fallen hero rises;
  Sigil Ink: skills paint too...), rest, or grow. Hero HP carries over;
  the downed return at half strength next battle; if all four fall, the
  run ends. The final ledger grades you S–E on rounds, damage, sigils
  sprung and chains.
- Exact mid-battle save/resume (refreshing never skips a fight — intents,
  cooldowns and sigils restore as they were), corrupt-save sanitising, a
  coach strip that reads the board with you, and a fully procedural
  WebAudio score — inharmonic bell partials, a low pad, pentatonic plucks
  and a heartbeat when a hero is near death. No audio files, no image
  files, no libraries, no network requests: every unit, sigil and ruin is
  drawn by the game's own code.

## Controls

Mouse + keyboard. Click a hero, click a highlighted tile to move (and
paint), click an enemy to attack; **Tab** cycles heroes, **1–4** pick
actions, **E** or **Space** ends the turn, arrows/WASD + **Enter** play
by keyboard, **H** help, **M** mute, **Esc** cancels.

## How it is built

| File | What |
| --- | --- |
| `game/index.html` | Page shell |
| `game/src/logic.js` | Rules core: 4 heroes, 8 enemy kinds + boss, 9 maps, terrain, sigils/chains, telegraphed intent AI, forecast arithmetic, 12 relics, campaign, ledger, save sanitising, greedy bot (shared by browser + tests) |
| `game/src/render.js` | Procedural canvas art: 13 vector figures, textured stone board, intent arrows, forecast panel, campaign map, reward cards |
| `game/src/main.js` | Screens, input, event animation queue, save/resume, screenshot staging (`?shot=cover\|map\|reward\|boss`) |
| `game/src/audio.js` | Procedural WebAudio bells, pad, plucks and SFX |
| `tests/run.mjs` | Automated tests: every skill and enemy kind triggered, sigil chains and push-crashes, forecast-equals-actual damage, all 12 relics, full-campaign bot playthroughs, boss-threshold regression, mid-battle save roundtrip, corrupt/forged saves, determinism, all-English and offline scans |
| `main.ts` | make.fun entry program: copies `game/` + `screenshots/` to the output dir, writes `dossier.json` |
| `vendor/makefun-game.ts` | Official kit library, unchanged |

## Run it

```sh
python3 -m http.server --directory game 8080   # then open http://localhost:8080
node tests/run.mjs                             # automated tests
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts   # build the dossier
```

MIT licensed — see `LICENSE`. All art, code, names and sounds are original
to this entry.
