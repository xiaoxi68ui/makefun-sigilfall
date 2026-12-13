# SIGILFALL — paint the floor, spring the trap

**4 heroes · 12 maps · 3 acts · 11 enemy kinds + the Bellkeeper · 20 relics · 12 skills — enemies telegraph every hit; paint sigils, shove them in, spring the chain**

[![bounty](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![rank](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/rank.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)
[![reward](https://make.fun/badge/best-turn-based-tactics-game-20261213-1600/xiaoxi68ui/makefun-sigilfall/reward.svg)](https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600)

Entry for the make.fun bounty **"Make the best turn-based tactics game"**:
<https://make.fun/bounty/best-turn-based-tactics-game-20261213-1600>

## The idea

Every enemy shows its hand before you move: a dashed magenta arrow, the
target, the damage. Your forecast panel does the arithmetic —
**INCOMING 9 vs BLOCK 6 = -3** — so a turn is not a dice roll, it is a
ledger you can balance. The panel is a simulation of the coming enemy
phase (re-pathing, sigils, pushes, block-stripping hexers, burn), and a
hero is only marked lethal when that simulation actually downs them —
Second Wind counts as living. Hovering an attack target trial-runs the
real rules and shows the damage equation before you commit; hovering a
move tile previews the path and the sigil you would paint. Then you
cheat the ledger: heroes **paint glowing sigils** on the tiles they end
their move on, and anything shoved onto a sigil springs it.

- **Sigils are physical traps with a painter.** FROST roots, BURN ignites,
  SHOCK stuns the telegraphed attack away, WARD shoves enemies back and
  heals allies who step in. Sigils **chain**: spring one and its orthogonal
  neighbours fire too, so a corridor of painted tiles is a loaded weapon —
  the cover shot is a Warden shoving a Brute east through three of them
  for **LETHAL -18**. Pushes also **crash**: into a wall or another unit
  for bonus damage, into ember tiles to burn.
- **Intent is a promise you can break.** Kill the attacker, shove it out of
  range, root it, stun it, or simply step off the marked tile — the
  telegraphed hit whiffs. Eleven enemy kinds each break the ledger a
  different way: husks shamble, skitters sprint, spitters burn at range,
  brutes shove, lancers strike in a line, hexers strip block and curse
  damage, bulwarks guard their neighbours, mortars mark a blast tile,
  **chainhooks hook heroes 1 tile closer** (Iron Boots prevents it),
  the **unchained take no sigil-chain damage** (stepping on a sigil
  still springs it), and **gravekeepers gain +2 damage, up to 2 stacks,
  whenever an adjacent enemy dies**.
  The **Bellkeeper** tolls at 66% and 33% HP: summons, a shockwave that
  pushes every hero, and fresh ember under your feet.
- **Four heroes, four jobs, twelve skills.** The Warden (push, Shield
  Wall, Bell Slam, **Toll**: enemies within 2 take 2 and are pulled 1
  toward her), the Pyre (ranged cinders, Ember Arc, Kindling paints
  three sigils at once, **Backdraft**: detonate a sigil within 3 for 3
  to enemies on or beside it, then adjacent sigils chain), the Mender
  (heals that also grant block, Aegis Bloom, **Cleanse**: heal 4 and
  clear burn and curse), the Skirmisher (flank damage, Dash Strike,
  Fan of Knives, **Swap Step**: swap places with an ally within 3,
  landing effects and fresh sigils included). Each hero has a basic
  attack, three cooldown skills, Wait, a passive, and its own sigil
  element — five actions on keys 1–5.
- **A road of twelve bells.** Three acts of four battles: Ember Yard,
  Chapel Bell, The Gate Run and **The Hookyard**; Spitter Roost, Ember
  Surge, Twin Bells and the **Unchained Hollow**; Lancer Causeway, The
  Bulwark Line, **The Grave Choir** and the Bellkeeper. Rout, defend,
  gate, survive and boss objectives rotate through the acts.
  Reinforcements telegraph their spawn tiles a round ahead, and stalling
  is punished: survive/defend bells enrage from round 3, every other
  battle after round 12 — waiting is a way to die, not a strategy.
  Between battles pick 1 of 3 rewards: **20 relics** that bend the rules
  — Ember Heart (BURN +2), Frostbrand (rooted intent -2), Storm Coil
  (SHOCK chain +1), Wardstone (WARD heal +3), Iron Boots (never pushed),
  Bell Rope (skill block +2), Cinder Boots (ember heals 1), High Banner
  (high ground +2), Long Arm (+1 ranged range), Second Wind (revive at
  6 HP once per map), Sigil Ink (cap 16, skills paint), War Drum (first
  hit each round +2), **Shatterplate** (push-crashes deal 3), **Long
  Fuse** (chains reach all 8 directions, diagonals included), **Blood
  Ledger** (first HP lost each round grants that hero 3 block), **Grave
  Tithe** (kills, sigil and chain kills included, grant the killer 2
  block), **Metronome** (once per round, a chain of 2+ sigils cuts every
  hero skill cooldown by 1), **Vigil Candle** (Wait grants 3 block),
  **Counterweight** (hero pushes shove 1 tile farther; pulls
  unchanged) and **Thorn Ward** (a fully absorbed enemy attack
  deals 2 back to the attacker) — or
  rest (heal 40%), grow (+3 max HP for every hero), or sharpen (+1 basic damage for every hero). Hero HP carries over; the downed return at half
  strength next battle; if all four fall, the run ends. The final
  ledger grades you S–E on rounds, damage, sigils sprung and chains.
- Mid-battle save/resume (refreshing mid-fight restores intents,
  cooldowns and sigils), corrupt-save sanitising, a coach strip that
  reads the board with you, hit-stop and lunge animation on big hits
  (click to speed it up; reduced-motion is honoured), and a fully procedural
  WebAudio score — inharmonic bell partials, a low pad, pentatonic plucks
  and a heartbeat when a hero is near death. No audio files, no image
  files, no libraries, no network requests: every unit, sigil and ruin is
  drawn by the game's own code.

## Controls

Mouse + keyboard. Click a hero, click a highlighted tile to move (and
paint), click an enemy to attack; **Tab** cycles heroes, **1–5** pick
actions (basic, three skills, Wait), **E** or **Space** ends the turn, arrows/WASD + **Enter** play
by keyboard, **H** help, **M** mute, **Esc** cancels.

## How it is built

| File | What |
| --- | --- |
| `game/index.html` | Page shell |
| `game/src/logic.js` | Rules core: 4 heroes, 12 skills, 11 enemy kinds + boss, 12 maps, terrain, sigils/chains, telegraphed intent AI, forecast simulation, 20 relics, campaign, ledger, save sanitising, greedy bot (shared by browser + tests) |
| `game/src/render.js` | Procedural canvas art: 16 vector figures, textured stone board, intent arrows, forecast panel, campaign map, reward cards |
| `game/src/main.js` | Screens, input, hover preview (trial-run through the rules), event animation queue with hit-stop/lunges/arcs, save/resume, screenshot staging (`?shot=cover\|map\|reward\|boss`) |
| `game/src/audio.js` | Procedural WebAudio bells, pad, plucks and SFX |
| `tests/run.mjs` | Automated tests: every skill and enemy kind triggered, sigil chains and push-crashes, forecast and hover-preview checks, all 20 relics and 12 skills, full-campaign bot playthroughs, boss-threshold regression, mid-battle save roundtrip, corrupt/forged saves, determinism, all-English and offline scans |
| `main.ts` | make.fun entry program: copies `game/` + `screenshots/` to the output dir, writes `dossier.json` |
| `vendor/makefun-game.ts` | Official kit library, unchanged |

## Run it

```sh
python3 -m http.server --directory game 8080   # then open http://localhost:8080
node tests/run.mjs                             # 659 automated tests
mkdir -p out && MAKEFUN_OUTPUT_DIR=out node main.ts   # build the dossier
```

MIT licensed — see `LICENSE`. All art, code, names and sounds are original
to this entry.
