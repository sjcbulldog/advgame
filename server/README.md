# advserve

TypeScript/Node.js console server for authenticated, read-only cube-world streaming.
Accounts can be created by an independent web application or the local server console.

## Setup and run

Use Node.js 24 or later and a local MySQL instance. From `adv` in PowerShell:

```powershell
npm --prefix packages\protocol install
npm --prefix server install
npm --prefix client install
Copy-Item server\.env.example server\.env
```

Edit the ignored `server\.env` locally and set `ADV_DB_PASSWORD`. Never commit the
password. `server\src\dbconsts.ts` centralizes the database settings and reads
secrets from the environment, with `.env` loaded at server startup. Defaults:

| Setting | Default |
| --- | --- |
| `ADV_DB_HOST` / `ADV_DB_PORT` | `localhost` / `3306` |
| `ADV_DB_SCHEMA` / `ADV_DB_USER` | `advserver` / `advserver` |
| `ADV_DB_PASSWORD` | Required; no source-code default |
| `ADV_PORT` | `3847`, loopback TCP only |

The world's seed is the `--seed <integer>` command-line argument
(`npm start -- --seed 42`); it is random when omitted and only applies to a new
world. An existing world keeps the seed saved with it. All world state (the
generated regions in `world.adv.gz` and player positions in `players.json`) is stored
in the manifest's `worldDir`.

Log messages go to the console and a log file: `--logfile NAME` (default
`advgame.log`) and `--loglevel=LEVEL` (`error`, `warning`, `info`, `debug`; default `info`).
`--clear` deletes the existing world data (world, objects, player positions and clock) at
startup so a fresh world is generated; database accounts are kept.
Buildings appear only as part of quest towns; none are generated randomly.
Unexplored terrain can contain deterministic caves with a narrow surface entrance and
a descending passage. Large caves have extensive connected chambers on multiple levels,
mineral formations and recessed underground pools. Existing saved regions are not regenerated; newly generated
regions use the cave generator. Mineral blocks require a pickaxe.
Contained quest objects are placed at seed-randomized locations in the deep rooms
of large caves, or toward the back of small and medium caves. They float above dry,
walkable ground. Existing caves and their items are not moved.

New players start with an empty inventory, and respawning players have none either:
everything they carried, held or wore drops where they died. Existing players keep
their inventories unchanged on login.
The Weapons Shop initially offers eight free, indefinitely burning torches.
Existing saved shops receive this stock once without replacing their other items
or replenishing torches on every restart. Players can carry a torch for light or
mount it on an exposed vertical face of a solid block. Mounted torches persist
as non-solid, oriented world blocks; removing a torch or its backing block
releases a collectible torch.

A `bed` object (adv.json object 9) is placed by aiming at the top of a floor block: the
foot takes the empty cell above it and the head the next cell in the direction the
player faces, so both cells must be empty with solid floor beneath. Each half is a
non-solid bed block (ids 37-44 encode head/foot, axis and head direction; helpers live
in `@adv/world`). Only a hammer breaks a bed (8 hits on either half), removing both halves and
dropping one floating Bed item; removing the floor under either half drops it the same way.

A `chest` object (adv.json object 10) is placed into the empty cell in front of a solid block
(not the player's own cells) as a solid chest block (ids 45-48, front facing +x, -x, +z, -z)
whose front turns toward the player. Right-clicking a chest within reach opens it
(`ChestContents`); while open, `ChestPut`/`ChestTake` move an item between the player's
inventory and the chest (at most 64 items; every viewer of that chest gets the new contents).
Stored items persist in `objects.json` with a `chest` key. Only a hammer breaks a chest
(8 hits); it drops a floating Chest item and spills its contents where it stood, and the
chest closes for anyone viewing it.
`resources\adv.json` must declare `"version": "1.0"`; the server refuses to start
with any other version. Its `"worldDir"` (formerly `"worlddir"`, still accepted) is the directory (created if missing, and
resolved relative to the server's working directory when not absolute) that holds the
world's persistent data. Its optional `"newPlayers"` (or `"newplayers"`) object sets
the `gold` a player has when created and after each respawn (default 10) and the
`spawn` column `{ "x", "z" }` (default 0, 0) near which new and respawning players are
placed. Every file format is documented in `world.md` at the repository root.

```powershell
Set-Location server
npm start
```

Or open `adv` in VS Code and select **Server: Launch advserve**. The build is
automatic. The server queries MySQL metadata and creates missing schema/tables
before listening. The database account needs `SELECT`, `INSERT` for adding users,
table `CREATE`, and schema
`CREATE` if the schema does not yet exist. Use an existing schema to avoid needing
schema-creation privileges. Existing tables are not migrated or replaced; an
incompatible existing schema must be migrated separately.

Commands: `status` prints the generated-region count and game time; `quit` saves and
exits. Use `adduser <username>` to create an account, for example:

```text
adduser alice
```

Use `addinv block|object <player-login> <id> [quantity]` to add items to an existing
account's inventory, online or offline. For example, `addinv block alice 2` gives
Alice one stone block and `addinv object alice 8` gives her one torch with the
default catalog. Quantity defaults to one and must be a positive integer; for example,
`addinv object alice 8 10` gives ten torches. The entire quantity must fit in the
inventory, otherwise nothing is added.
Block IDs are the `blocks[].id` values in `resources\adv.json`;
object IDs are the unique `objects[].id` values (0-32767), independent of array
order; gaps are allowed. The command rejects
unknown players or IDs and full inventories, saves the change immediately, and
updates all connected sessions for that player.

Use `addgold <player-login> <quantity>` to add gold to an existing account, online or
offline. Quantity must be a positive integer, and the total may not exceed 4294967295.
The change is saved immediately and shown in the player's connected sessions.

Block and object definitions may specify `"equip": "head"`, `"hands"`, `"torso"`,
`"trunk"`, or `"feet"` in `resources\adv.json`. Omission means Hands only.
Each player has one item per slot; equipping replaces the previous item without
changing ownership. Slots are validated by the server, saved in `objects.json`,
and cleared when their item is dropped, consumed, given away, or lost on death.
Existing held selections become Hands equipment. Equipped items still count
toward the existing inventory capacity. These slots do not add armor statistics
or change the avatar model.

The server then prompts for Display Name, Email, Password and Confirmation Password,
hides password input in an interactive terminal, and stores only a salted scrypt hash.
An `email` column is added to an existing `users` table at startup if missing. Duplicate
logins are rejected without changing
the existing account. Console-created logins cannot contain whitespace or control
characters. Passwords are never accepted as command arguments or printed by the
server, and console input history is disabled so passwords cannot be recalled.
Use Ctrl+C to cancel/shut down while entering a password.

A game day lasts one real hour (one game hour is 2.5 minutes). Clients draw the sky,
sun, moon and stars from the server's clock, which is saved in `time.json` in the
world directory. `settime <HH:MM|hour|dawn|noon|dusk|midnight>` sets the time of day,
for example `settime 18:30`; new worlds start at 08:00.

SIGINT/Ctrl+C and SIGTERM use the same shutdown path. On Windows, forced process
termination or the debugger's Stop button may not deliver a graceful signal:
use `quit` in the integrated terminal to guarantee a save. The world is also saved
every minute while the server is running; failed automatic saves are logged and
retried at the next interval. Server startup fails
rather than overwriting a corrupt or unsupported save. The save records the seed,
generation/format versions, and all generated regions; a temporary file is renamed
over the old save only after a complete write. Power loss, OS crashes, forced
termination, and disk-write failure cannot guarantee a final save.

The optional `quests` array in `adv.json` names JSON files relative to the manifest (the shipped quest is `quests/q1.json`).
Their `init` arrays run at startup, with placement anchors initialized before dependent features. A `town` entry has a `name`, a
`buildings` array of `{building, name}` entries whose `building` names a manifest building by name or id, and a
nonempty `roads` array naming solid blocks (`road` is a deprecated spelling). The first road material is
used for the three-block-wide main road; remaining materials are used for narrower
connections to the buildings. A town has at most 64 buildings; more than 8 are laid out in a
square grid, one road per row joined by a cross road down the middle.

A house building whose materials define counter (a block name) gets a counter facing the
door, with room behind it and a gap at one end. If its `npc` names an entity, that NPC is placed
behind the counter and wanders the building's interior but never leaves it. NPC homes are saved
with the world, so only towns created after this feature get NPCs.

A building definition in `adv.json` may also have a `contains` list of up to 64 objects, e.g.
`"contains": [{ "object": "Bed", "placed": true }, { "object": "Torch", "placed": false }]`. `object` is
an object name or id. With `placed: true` the object becomes blocks inside the building: beds are
centred against the back wall (each randomly a single or a double of two beds side by side, fixed per
building; separate beds keep a one-block gap), chests stand on the floor against a side wall, from the
back of the room forward, facing in, and torches hang on the inside walls (only beds, torches and chests
may be placed).
With `placed` false or omitted the object floats on open floor near the middle of the room. These
contents apply to every building of that type generated in the world and to newly created quest town
buildings; regions already generated in an existing world are not refurnished.

A building entry in a town may have `"contains": { "object": "Simple Sword", "name": "Sir Lancelot Sword" }`,
where `object` is an object definition name (or id) and the optional `name` is a custom display
name. Optional `cost` is a nonnegative integer gold price; omitted prices are zero. `contains` may
also be an array of up to 64 objects. NPCs carry these as limited stock: right-clicking an NPC opens its
inventory and the server checks distance, stock, inventory capacity and gold on each purchase.
Without an NPC the objects float inside the building. Existing NPC gifts keep their stock; missing
prices are restored from matching quest definitions when unambiguous. Changes to quest stock do not
repopulate existing towns. World, objects and player stats are saved separately, so a crash between
their writes can leave a purchase inconsistently saved.

Quest files may define `name` (`Name` is a deprecated spelling), a unique string `id` (at most 128 characters), `predecessors`,
and ordered `steps`. Every ID in `predecessors` must name a configured quest; the quest is
hidden and cannot be selected until that player completes all of them. Duplicate IDs, unknown
predecessors, and cycles are rejected at startup. Older quests without an ID remain supported
but cannot be named as predecessors. Quest initialization is not delayed by these prerequisites.
Each step has a `type` and optional display
`text`. `find` uses `target` to reference a town's or cave's `qindex`; `get-object` uses `object` to
reference a contained object's `qindex`; `give-object` uses `building` to reference an NPC
building's `qindex` and `object` to reference the specific object's `qindex`. Indices are unique
within each quest file. Steps advance in order when the player enters the town, carries the
specific object, or gives that object to the specified NPC while the step is active. Caves are
discovered at their entrances, not by walking above their chambers. The direction indicator
points to the entrance. The older `find-town`/`town` form remains accepted.
NPCs accept gifts through their Give tab and offer them back for free. Gifts, including blocks,
remain in `objects.json`; NPC inventory is limited to 64 items.
Quest `init` entries can also define a cave, for example
`{"type":"cave","name":"Beginner's Cave","qindex":2,"size":"small","contains":{"object":"Simple Sword","qindex":1}}`.
The size must be `small`, `medium`, or `large`. `contains` accepts one object or an
array, with the same object name/id, optional label (`name`), and `qindex` as a
building's contents. Items float in the chamber and can be targeted by `get-object`
steps. Quest caves are placed in unexplored terrain; their initialized regions and
objects are saved together. Existing quest items are not duplicated if a definition
is moved to a cave.
For older saves without cave locations, the server recovers an original location when a
uniquely matching quest item remains in its chamber; otherwise it creates a replacement in
unexplored terrain without moving or duplicating existing objects. A replacement may be empty.
Quest `init` entries can also define a single standalone building, for example
`{"type":"building","building":"Brick House","name":"Hacienda","qindex":4,"contains":{"object":"Simple Sword","qindex":5}}`.
`building` names a building definition by name or id (`id` is a deprecated spelling) and `name` labels its sign. It is placed by itself in a
flattened clearing with no roads, using the same site search, saving and `contains` rules as
town buildings (NPC stock/gift, or floating objects without an NPC). Its `qindex` is a `find`
target (entering its clearing completes the step) and a constraint anchor; for NPC buildings,
the same `qindex` is also accepted as a `give-object` step's `building`. `road`, `roads` and
`buildings` are rejected for standalone buildings.
Quest `init` entries can also float a single object on open ground, for example
`{"type":"object","object":"Simple Sword","name":"Excalibur Sword","qindex":3,"constraint":{"anchor":"spawn","operator":"lt","distance":10}}`.
`object` names the object definition by name or id (`id` is a deprecated spelling), the optional `name` is the
object's own label, and the optional `qindex` makes it a `get-object` target. It is laid on
the first open, dry ground (not water or leaves) found near its constraint anchor, created
once and never recreated, even after it is picked up. `placed` may only be `false`.
Selection and progress are saved per user in `quests.json`; switching quests preserves progress.
Quest file paths and step positions identify saved progress, so renaming files or reordering
steps changes its meaning.

Town, cave, building and object `init` entries accept an optional `constraint`:

```json
{ "anchor": "spawn", "operator": "lt", "distance": 80 }
```

`anchor` is `"spawn"` or the numeric `qindex` of a town, cave or standalone building in the same quest
file, including a later entry. Town buildings and object indices cannot be anchors.
`operator` is strictly `"lt"` (less than) or `"gt"` (greater than); equality does
not qualify. `distance` is a finite, nonnegative number of blocks and may include
fractions. Distance is horizontal straight-line distance, measured from town centers
and cave entrances; spawn is the centre of the `newPlayers.spawn` column (default `(0.5, 0.5)`). For example,
`{ "anchor": 0, "operator": "gt", "distance": 500 }` places a feature more than
500 blocks from the town or cave with `qindex: 0`.

Missing or invalid anchors, self-references and cycles fail startup. Placement uses
a bounded, deterministic search of unexplored terrain; startup fails rather than
ignoring a constraint when no suitable site or capacity is found. Unconstrained
features retain their original search order. Saved towns and recovered/saved caves
keep their existing locations, even after constraints change; new dependent features
use those saved locations.

Existing worlds are migrated without regenerating towns when their locations and named quest
items and NPC buildings can be identified unambiguously from saved signs and NPCs. If a location or old item
cannot be identified, the server logs a warning for the town and does not guess; its corresponding
step cannot complete until the missing identity is restored. `--clear` also deletes quest progress.

Every town building gets a 1x1 sign with its name on the front wall above the door. The name
comes from the building's entry in the quest's `town` section, falling back to the building
definition's `name` if the entry has none.

Players can place signs (an object of type `sign`): a sign of width x height blocks (at most 16
blocks in total) with up to 256 characters of text goes on the side of a wall. Its four corners
must each have a solid block behind them and its cells must be empty. A hammer (8 hits) breaks a
sign into a floating sign item, as does mining a block behind a corner. Signs are saved with the
world.

Towns are levelled on unexplored region columns away from existing
procedural buildings; startup fails if no suitable site or capacity is available.
Their coordinates are printed after creation and the world is saved before clients
can connect. Completed initialization is stored in the same world snapshot as the
town, so restarts do not regenerate it or erase player edits. Entries are identified
by their quest path and array index: moving a quest file or reordering its `init`
entries makes them new entries, and can create additional towns.

The client also defaults to port 3847. Override `ADV_PORT` in the environment of
both processes if needed. No server address is accepted from renderer input.
A player without a saved position is welcomed at safe ground within 8 blocks of the
configured spawn column; if none is available, the client finds ground near `(0.5, 0.5)`.
Positions refer to player feet, not user profile fields.

New players start without equipment. Existing inventory is retained on login;
missing items are not replenished.

## User-table contract for the external web application

Startup creates:

```sql
CREATE TABLE users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  login VARCHAR(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL UNIQUE,
  password_hash VARCHAR(128) CHARACTER SET ascii NOT NULL,
  display_name VARCHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
```

Login names are case-sensitive, exact strings with 1-64 UTF-8 bytes. Passwords
must be 1-256 UTF-8 bytes. Do not normalize either during verification. Display
names may contain up to 64 Unicode characters. Send login credentials only over a
trusted connection.

The password format is:

```text
scrypt$16384$8$1$<32 lowercase hexadecimal salt characters>$<64 lowercase hexadecimal key characters>
```

Use a cryptographically random 16-byte salt per account, Node-compatible scrypt
with N=16384, r=8, p=1, and a 32-byte derived key (64 MiB maximum working memory).
`src/passwords.ts` exports `hashPassword` as a reference implementation usable
by Node-based account tooling. The web app inserts the resulting string with a
parameterized query; never store the plaintext password. The `adduser` console
command uses this same format. advserve has no network registration endpoint, built-in
accounts, or default application login.

## Networking, generation, and limits

Only Electron's main process connects to `127.0.0.1`. The sandboxed renderer has a
restricted IPC bridge, CSP `connect-src 'none'`, and main-process request filtering
that permits only local client files. TCP login passwords are not encrypted; the
server intentionally cannot bind publicly. Remote deployments need an
authenticated encrypted tunnel, not public forwarding of the raw port.

MySQL's RSA key retrieval is enabled only for loopback database hosts to support
local `caching_sha2_password` authentication. For remote MySQL, set `ADV_DB_CA` to a
trusted CA PEM file; verified TLS is mandatory. Set it for local MySQL too when
protection against local key substitution is required.

The terrain generator deterministically produces grass (type 0), dirt (type 1),
stone (type 2), and sand (type 28) from the seed and region coordinates. Broad
desert areas have sand surfaces and subsurface layers; sand is mined with a shovel.
Saved regions are preserved unchanged, so deserts appear in newly generated regions
and may meet older terrain at region boundaries. Rendering definitions are
loaded at server startup from `resources\adv.json`, then transferred to the client
after login. Grass, dirt, stone, and sand must have IDs 0, 1, 2, and 28 respectively.

Breakable blocks and objects declare `tools` in `adv.json`, a comma-separated
list of object **types**, for example `"tools": "axe,pickaxe"`. Any carried
object with either type can break that target. Missing or empty `tools` gives no
strike-breaking rule. Placed doors, beds, chests, torches and snowcaps inherit
their object definition's rule unless their block specifies its own `tools`.
Signs use their object definition's rule directly.

A striking object's optional `strength` is the number of hits it needs to break
an allowed target (a positive integer, default **8**); lower numbers break faster.
This is separate from combat ability strength and weapon damage. Hits expire
after five seconds and are counted separately for each player and inventory item.
The supplied catalog preserves the existing shovel, axe, pickaxe and hammer rules.
Whenever a matching tool strikes a block, the
client throws small chips coloured from the block's texture off the struck
face (fewer, stationary chips with reduced motion).
Each image must be a valid 192x32 PNG in the `textures` directory next to the manifest (referenced as `textures/NAME.png`), containing six
32x32 faces in order: top, bottom, +X, -X, +Z, -Z. Restart the server after
changing the manifest or images. The `entities` section requires a `player` of
type `human`; each entity image is a 128x32 PNG with four 32x32 panels. Human
and `small-human` panels are head, arms, body, legs. A `small-human` is one block
tall, with proportionally scaled humanoid limbs; the optional legacy `bear` type uses head,
body, legs, muzzle. Entity names are unique and both names and types use 1-64 ASCII
letters, digits, underscores, or hyphens. Invalid or missing resources fail startup.
The `vampire` human skin uses the same four-panel layout as `player`.
A block may set `"solid": false` to let players walk through it; blocks are solid
otherwise. The optional `objects` section lists `{name, type, image}` entries; `type`
must be one the server knows (`sword`, `axe`, `shovel`, `pickaxe`, `hammer`, `door`, `sign`, `snowcap`, `torch`, `bed`, `chest`), `image` is a 32x32 PNG with
alpha, and names are unique (letters, digits, spaces, underscores, hyphens).
Objects no longer spawn on their own; they come from mined blocks, float one block above
the ground bobbing a quarter block, and move into a player's inventory when the
player enters their block. Objects and inventories persist in `objects.json` in
`worldDir`. Press I in the client to show the inventory.
The default forest population is `goblin`, of type `small-human`, replacing bears.
Goblins spawn in clear, loaded forest terrain and need only one block of headroom.
They have 6 HP, Strength 8, and a 1d2 Strength attack every 1.8 seconds: a normal hit
does 1 damage. They detect players within 6 blocks, move at 1.4 blocks/second,
and award 10 XP and 1 gold when killed. They respawn after two minutes.
Spawn identities and positions retain the legacy `bears.json` filename, even if terrain changes.
Existing saved bear locations become goblin locations without regenerating terrain;
goblin combat state uses separate `goblin:` identities rather than inheriting bear health.
The existing forest actor protocol is reused; when both skins are configured, only
goblins populate forests. Bear-only custom catalogs remain supported.
Living hostile goblins pursue and attack nearby players; death and respawn deadlines
persist in `combat.json`, and gold drops persist in `gold.json`. Pursuit uses loaded
terrain only and can cross one-block ledges when there is sufficient clearance.
When no player is nearby, forest creatures mill about on forest grass within a few
blocks of their spawn, pausing a few seconds between strolls and routing around trees.
Vampire actor requests remain empty.

Snakes coexist with goblins, spawning in open, dry grassland outside forests,
deserts, and generated buildings. Spawns require loaded, unobstructed grass;
discovering snakes never generates terrain. They wander along the ground when
idle and pursue players within 4 blocks, moving at 1 block/second. Their 4 HP,
Strength 6, and 1d2 bite every 2 seconds make them weak opponents, normally
dealing 1 damage. Kills award 5 XP and drop 1 gold plus the usual random mob loot.
They respawn after two minutes. Spawn identities persist independently in
`snakes.json`; health/death state uses `snake:` keys in `combat.json`.

Scorpions spawn on clear, loaded desert sand, not grass or water. They wander
over sand when idle and pursue players within 4 blocks at 1 block/second.
Like snakes, they have 4 HP, Strength 6, and a 1d2 attack every 2 seconds,
normally dealing 1 damage. They award 5 XP and drop 1 gold plus the usual random
mob loot, then respawn after two minutes. Their independent spawn file is
`scorpions.json`, with `scorpion:` health/death keys in `combat.json`.
The `scorpion` entity texture has shell, legs, claws, and tail panels.

Regions contain 16x16x16 cells. The shared `@adv/world` package defines
the region representation; `@adv/protocol` defines framing and wire encoding.

Limits are deliberate: 64 connected sockets, 8 simultaneous login checks,
10-second handshakes, bounded frame/output buffers, and 64 messages/second per
connection with a 256-message burst. The server retains at most 4096 generated
regions (roughly 32 MiB of raw cells); requests beyond that return an error rather
than consuming unbounded memory. This is a bounded initial implementation, not
disk-paged infinite terrain. The client requests eight regions at a time and
keeps only the 125 regions within a radius of two of its current region.
Grounded movement/collision is currently client-side only, not server-authoritative.
No block edits, multiplayer avatars, or client account registration are included.

## Tests

```powershell
npm --prefix packages\world test
npm --prefix packages\protocol test
npm --prefix client test
Set-Location server
npm test
```

Without `ADV_DB_PASSWORD`, database tests skip. `npm test` also loads the local
`.env` if present. Database integration creates a randomly named temporary account,
verifies authentication and repeat startup, then deletes only that account.

To run the headless Electron integration test as well, first build the client,
then run from `server`:

```powershell
npm --prefix ..\client run build
$env:ADV_ELECTRON_TEST = '1'
npm test
Remove-Item Env:ADV_ELECTRON_TEST
```

This tests the real console server, MySQL login, renderer IPC, movement-based
streaming, blocked renderer networking, graceful shutdown, and restart restoration.
It uses temporary world files and a temporary database account and cleans them up.
It requires local Electron dependencies and a configured MySQL connection.

## Player stats

Each player has strength, dexterity, constitution, intelligence, wisdom and charisma (4d6 drop lowest), health and gold (start: `newPlayers.gold`, default 10), saved in `stats.json` in the world directory (cleared by `--clear`). At zero health, inventory drops at the death location and gold is lost. The respawn button returns the player to a safe location near the configured spawn with full health, no equipment, and the configured starting gold. NPC homes get abilities when a town is generated. Console command: `damage <login> <amount>`.

Players can attack other players and configured NPCs with an empty hand or a held weapon. The server
checks the held item, cooldown, reach, and line of sight against loaded terrain;
movement is still client-reported and is not protected against movement cheating.
Players regenerate 1 HP every 5 seconds after 10 seconds without dealing or
receiving damage. Reconnecting starts a fresh recovery delay.

NPC deaths and timed respawns persist with inventory drops and stock restoration.
Neutral NPCs retaliate; NPCs whose entity has `mob: true` also attack nearby
players unprovoked and award their configured XP and gold. Each NPC also carries
1-10 random gold, saved across restarts, dropped on death, and rerolled on respawn.
Existing living NPCs receive a purse on startup; dead NPCs wait until respawn.
NPCs pursue on loaded
terrain around their home, disengaging
when their attacker leaves the area, disconnects, or remains out of sight. They
then attempt to return home. Forest mob kills award
XP proportionally to actual damage, including contributions from disconnected
players; XP is capped at 32 bits and excess is discarded. Gold is collected
automatically nearby. Forest mob respawns wait for clear, loaded ground at their spawn.

Killed players drop their carried and equipped items. Killed NPCs drop their
stock and received gifts, retaining quest item identities. Hostile mobs also have
a 25% chance to drop one random ordinary axe, shovel, pickaxe, hammer, or torch
from the catalog, in addition to their inventory and gold. Loot, gold, combat
state, and rewards are committed together. Online damage contributors receive a
kill celebration showing the gold dropped; it does not automatically credit gold.
NPC mobs drop both their carried purse and configured gold reward.
