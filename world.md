# World and game file formats

This document describes every file the game reads or writes: the resource manifest
(`resources/adv.json`), quest files, textures, the server's saved world directory,
the database and the log. Network messages are not files; their binary format lives in
`packages/protocol/src/index.ts` (protocol `VERSION` there).

| File | Location | Written by | Purpose |
| --- | --- | --- | --- |
| `adv.json` | `resources/` | hand-edited | Manifest: blocks, entities, objects, buildings, quest list |
| `quests/*.json` | relative to `adv.json` | hand-edited | Quest definitions: world features to create and steps |
| `textures/*.png` | `resources/textures/` | hand-edited | Block, entity and object images |
| `world.adv.gz` and `*.json` saves | `worldDir` | server | Persistent world state |
| `server/src/dbconsts.ts` | server source | hand-edited | MySQL connection settings |
| `advgame.log` | server working directory | server | Text log |

## Reference conventions

All hand-edited JSON follows these rules:

* **Definitions are referenced by name.** A field named after a kind of definition refers to
  one: `"object": "Simple Sword"`, `"building": "Shop"`, `"npc": "shopkeeper"`, and block
  names in `materials` and `roads` (`"planks"`, `"stone"`). Objects and buildings may also be
  referenced by their numeric `id`, but names are preferred because they are readable and
  survive reordering. Every block, object and building name must be unique.
* **`id` only appears on a definition itself** (a block, object or building in `adv.json`,
  or a quest's own string `id`). It never refers to something else.
* **`name` is always the display label of the thing being declared**: a town's name, a
  building's sign text, a custom object label.
* **`qindex` is a quest-local reference.** Inside one quest file, an `init` entry or contained
  object may declare a `qindex` number; steps (`target`, `object`, `building`) and placement
  constraints (`anchor`) refer to those numbers. In `steps`, those three fields are always
  qindex numbers, never definition names.
* Keys are camelCase (`worldDir`, `maxHealth`, `cooldownMs`).

Deprecated spellings are still accepted so older files keep loading, but a file may not
use both spellings of the same field:

| Preferred | Deprecated | Where |
| --- | --- | --- |
| `worldDir` | `worlddir` | `adv.json` |
| `newPlayers` | `newplayers` | `adv.json` |
| `name` | `Name` | quest file top level |
| `roads` | `road` | quest `town` entries |
| `building` | `id` | quest `building` init entries and town `buildings` entries |
| `object` | `id` | quest `object` init entries |
| step `find` + `target` | `find-town` + `town` | quest steps |

## `resources/adv.json` (manifest)

At most 64 KiB. The server loads it from `resources/adv.json` at startup.

```json
{
    "version": "1.0",
    "worldDir": "../world",
    "newPlayers": { "gold": 0, "spawn": { "x": 0, "z": 0 } },
    "blocks": [ ... ],
    "entities": [ ... ],
    "objects": [ ... ],
    "buildings": [ ... ],
    "quests": [ "quests/q1.json" ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `version` | string | Must be `"1.0"`; the server refuses any other value. |
| `worldDir` | string | Directory for saved world data. Relative paths resolve against the **server's working directory** (the server normally runs in `server/`, so `../world` is the repository's `world/`). Created if missing. |
| `newPlayers` | object | Optional. `gold`: integer 0–4294967295 a player has when first created and again after every respawn (default 10). `spawn`: `{ "x", "z" }` integer block column, each within ±1000000 (default `0, 0`); new players and respawning players are placed on the nearest safe ground within 8 blocks of it, at whatever height the terrain has. No other keys are allowed. Generated buildings keep clear of the spawn and quest constraints with anchor `"spawn"` measure from it. |
| `blocks` | array, 1–64 | Block definitions. |
| `entities` | array, 1–64 | Player, NPC and mob definitions. |
| `objects` | array, 0–64 | Item definitions (optional). |
| `buildings` | array, 0–64 | Building definitions (optional). |
| `quests` | array of strings, 0–64 | Quest file paths relative to the manifest (optional). Must not be absolute or repeated. |

### `blocks[]`

```json
{ "id": 5, "name": "water", "image": "textures/water.png", "solid": false }
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | Block type stored in the world. Unique. |
| `name` | string | Unique; used by building `materials` and town `roads`. |
| `image` | string | `textures/<file>.png`, a 192x32 block atlas (see Textures). |
| `solid` | boolean | Optional, default `true`. Non-solid blocks can be walked through. Roads and building materials may only use solid blocks. |
| `equip` | string | Optional equipment slot when carried: `head`, `hands`, `torso`, `trunk`, `feet` (default `hands`). |
| `tools` | string | Optional comma-separated object **types** allowed to break this block, e.g. `"axe,pickaxe"`. Whitespace is trimmed; duplicate types are ignored. Missing/empty means no rule, except placed objects inherit their object's rule (see below). |

Some ids are fixed because the terrain generator and game logic produce them. Each must exist
with exactly this name:

| Ids | Names | Rules |
| --- | --- | --- |
| 0–11 | `grass`, `dirt`, `stone`, `log`, `leaves`, `water`, `planks`, `window`, `bush_stem`, `bush_leaves`, `berries`, `bricks` | Required. |
| 28, 30, 31, 32 | `sand`, `snow`, `amethyst`, `crystal` | Required. |
| 12–27 | `door_{bottom,top}_{x,z}_{closed,open}[_high]` | Door halves, by axis and open state. |
| 33–36 | `torch_positive_x`, `torch_negative_x`, `torch_positive_z`, `torch_negative_z` | Non-solid; required when an object of type `torch` exists. |
| 37–44 | `bed_{foot,head}_{x,z}_{negative,positive}` | Non-solid; required when an object of type `bed` exists. |
| 45–48 | `chest_positive_x`, `chest_negative_x`, `chest_positive_z`, `chest_negative_z` | Solid; required when an object of type `chest` exists. The suffix is the direction the chest's front faces. |

### `entities[]`

```json
{
    "name": "goblin",
    "type": "small-human",
    "image": "textures/goblin.png",
    "mob": true,
    "combat": {
        "abilities": { "strength": 8, "dexterity": 10, "constitution": 8, "intelligence": 8, "wisdom": 8, "charisma": 6 },
        "maxHealth": 6,
        "attack": { "dice": 1, "sides": 2, "ability": "strength", "reach": 1.5, "cooldownMs": 1800 },
        "speed": 1.4, "detectionRange": 6, "respawnMs": 120000, "xp": 10, "gold": 1
    }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string | Unique; referenced by building `npc`. |
| `type` | string | Body shape the client draws: `human`, `small-human`, `snake`, `scorpion`. |
| `image` | string | `textures/<file>.png`, 128x32 skin. |
| `mob` | boolean | Optional, default `false`. Mobs are hostile and require `combat`. |
| `combat` | object | Optional combat stats (below). |

`combat` fields: `abilities` (six D&D-style scores), `maxHealth` (1–65535), `attack` (a weapon,
below), `speed` (blocks/second, 0–20), `detectionRange` (blocks, 0–64), `respawnMs`
(1000–86400000), `xp` and `gold` awarded on defeat (non-negative integers).

Some entity names have built-in roles:

| Name | Type | Role |
| --- | --- | --- |
| `player` | `human` | Required; every player's avatar. |
| `shopkeeper` | `human` | Shop NPC (by building `npc`). |
| `goblin` | `small-human` | Forest mob. |
| `snake` | `snake` | Grassland mob. |
| `scorpion` | `scorpion` | Desert mob. |

### `objects[]`

```json
{
    "id": 0,
    "name": "Simple Sword",
    "type": "sword",
    "image": "textures/sword.png",
    "weapon": { "dice": 1, "sides": 8, "ability": "strength", "reach": 2.5, "cooldownMs": 1000 }
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | Unique, from 0 to 32767 (the wire format reserves the high bit for blocks). IDs may have gaps and entries may appear in any order. Numeric object references, `addinv object`, and the protocol use this declared ID, never array position. |
| `name` | string | Unique. Saved items record their definition by this name, so renaming an object orphans saved copies. |
| `type` | string | One of `sword`, `axe`, `shovel`, `pickaxe`, `hammer`, `door`, `sign`, `snowcap`, `torch`, `bed`, `chest`. Determines behaviour and is matched by a target's `tools` list. |
| `image` | string | `textures/<file>.png`, 32x32 icon. |
| `equip` | string | Optional equipment slot (as for blocks). |
| `weapon` | object | Optional; makes the object a weapon. |
| `tools` | string | Optional comma-separated types allowed to break this object when placed, e.g. `"hammer,axe"`. Missing/empty gives no strike-breaking rule. |
| `strength` | integer | Optional, default **8**, range 1–4294967295. Number of strikes **this object** needs to break any target accepting its type. Lower is faster. Not combat strength or damage. |

Tool lists are case-sensitive, at most 1024 characters, and contain only recognized
object types, not object names or ids. For example, `"tools": "axe,pickaxe"` on a
block allows every axe and pickaxe, while an axe with `"strength": 3` breaks it
in three strikes. Separate inventory tools do not share strike counts.
Doors (all halves/states), beds, chests, wall torches and snowcaps inherit the
`tools` of their matching object type if the block has no rule; an explicit
non-empty block rule overrides it. Signs use the sign object's rule.
Floating items are picked up rather than broken.

A **weapon** (`objects[].weapon` and `combat.attack`) is `{ dice, sides, ability, reach, cooldownMs }`:
damage `dice`d`sides` (1–16 dice, 2–100 sides), `ability` `strength` or `dexterity`, `reach` in
blocks (0.1–10), `cooldownMs` between attacks (100–60000).

### `buildings[]`

```json
{
    "id": 0,
    "name": "House",
    "type": "house",
    "npc": "shopkeeper",
    "base": { "width": 8, "length": 8, "height": 4 },
    "materials": { "sides": "planks", "floor": "planks", "roof": "planks", "window": "window", "counter": "smoothwood" },
    "contains": [
        { "object": "Bed", "placed": true },
        { "object": "Torch", "placed": false }
    ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `id` | integer | Unique. |
| `name` | string | Unique; quests reference buildings by this name (or `id`). Default sign text. |
| `type` | string | `house`. |
| `npc` | string | Optional entity name living inside. |
| `base` | object | `width` and `length` 3–24, `height` 2–12 (blocks). |
| `materials` | object | Block names: `sides`, `floor`, `roof` required; `window` and `counter` optional. A `counter` builds a shop counter facing the door. |
| `contains` | array, ≤ 64 | Furnishings for every building of this kind (below). |

A building `contains` entry is `{ "object": <name or id>, "placed": <boolean> }`. With
`placed: true` the object becomes blocks: beds are centred on the back wall (randomly single
or double), chests stand against the side walls facing in, torches hang on the inside walls.
Only `bed`, `torch` and `chest` objects can be placed. With `placed` false or omitted, the
object floats on the floor. Procedural buildings are furnished when their region is first
generated; existing regions are not refurnished.

## Textures

All textures are PNG files directly inside `resources/textures/`, at most 64 KiB each, 32
pixels high:

| Kind | Size | Layout |
| --- | --- | --- |
| Block | 192x32 | Six 32x32 tiles, left to right: top, bottom, +x, −x, +z, −z faces. |
| Entity | 128x32 | Skin atlas for the entity's body type. |
| Object | 32x32 | Inventory icon and floating-item image. |

## Quest files (`resources/quests/*.json`)

Each file listed in `adv.json` `quests` is one quest, at most 1 MiB. Up to 1024 `init`
entries in total across all quests.

```json
{
    "name": "Transport Sword Quest",
    "id": "transport-sword",
    "predecessors": ["get-your-first-weapon"],
    "init": [ ... ],
    "steps": [ ... ]
}
```

| Field | Type | Notes |
| --- | --- | --- |
| `name` | string | Display name, ≤ 128 characters. Defaults to the file name. |
| `id` | string | Optional unique id (≤ 128 characters, no surrounding spaces); needed to be a predecessor. |
| `predecessors` | string array | Optional quest ids the player must complete first. Unknown ids and cycles are rejected. |
| `init` | array | World features the quest creates, once, at server startup. |
| `steps` | array, ≤ 256 | Ordered goals. |

The quest's file path and each `init` entry's position identify what has been created and
each player's progress, so **do not reorder `init` entries or steps, or rename quest files,**
in a world that is already in use. Appending is safe.

### `init` entries

Every entry has a `type`. Most have a `name` and an optional `qindex` and `constraint`.

#### `town`

```json
{
    "type": "town",
    "name": "XeroVille",
    "qindex": 0,
    "roads": ["stone", "dirt"],
    "constraint": { "anchor": "spawn", "operator": "lt", "distance": 80 },
    "buildings": [
        { "building": "Brick House", "name": "John's House" },
        { "building": "Shop", "name": "Weapons Shop", "qindex": 4,
          "contains": { "object": "Simple Sword", "name": "Sir Lancelot Sword", "qindex": 1, "cost": 5 } }
    ]
}
```

* `roads`: 1–8 solid block names; the first paves the main road, the rest the paths to doors.
* `buildings`: 1–64 entries of `{ building, name?, qindex?, contains? }`. `building` names a
  building definition; `name` is its sign text (default: the definition's name). Up to 8
  buildings stand in one row; more are laid out in a grid.
* A town's `qindex` is a `find` target and a constraint anchor. A town building's `qindex` is
  a `give-object` target (its NPC receives the object).

#### `building`

A single building in its own clearing with no roads.

```json
{ "type": "building", "building": "Brick House", "name": "Hacienda", "qindex": 5,
  "contains": { "object": "Simple Sword", "qindex": 6 } }
```

Its `qindex` is a `find` target and a constraint anchor; for buildings with an NPC it is also
a `give-object` target. `roads` and `buildings` are not allowed.

#### `cave`

```json
{ "type": "cave", "name": "Beginner's Cave", "qindex": 2, "size": "large",
  "contains": { "object": "Simple Sword", "qindex": 1 } }
```

`size` is `small`, `medium` or `large`. Contained objects float in the chamber (no `cost`).
Its `qindex` is a `find` target (found at the entrance) and a constraint anchor.

#### `object`

A single floating object on open, dry ground.

```json
{ "type": "object", "object": "Simple Sword", "name": "Excalibur Sword", "qindex": 3,
  "constraint": { "anchor": "spawn", "operator": "lt", "distance": 10 } }
```

`object` names the object definition; `name` is an optional custom label; `qindex` makes it a
`get-object` target. `placed` may only be `false`. It is created once and never recreated, even
after it is picked up.

#### Quest `contains`

Town buildings, standalone buildings and caves accept `contains`: one object or an array of
up to 64, each `{ "object": <name or id>, "name"?: label, "qindex"?: number, "cost"?: gold }`.
A building with an NPC sells or gives these as stock (`cost` is the gold price, default 0);
otherwise they float inside. A contained object's `qindex` is a `get-object` target.

Labels (`name` on objects) are 1–128 characters without control characters.

#### `constraint`

```json
{ "anchor": "spawn", "operator": "gt", "distance": 500 }
```

`anchor` is `"spawn"` (the centre of the `newPlayers.spawn` column, default 0.5, 0.5) or the `qindex` of a town, cave or standalone building
in the same file (it may come later in the file). `operator` is `lt` or `gt` (strict);
`distance` is a non-negative horizontal distance in blocks, measured from the town centre, cave
entrance or spawn. Cycles, unknown anchors and anchors that are not towns, caves or buildings
fail startup, as does a constraint no site satisfies.

### `steps`

```json
[
    { "type": "find", "target": 0, "text": "Find the town XeroVille" },
    { "type": "get-object", "object": 1 },
    { "type": "give-object", "building": 4, "object": 1, "text": "Give the sword to the Blacksmith" }
]
```

| Type | Fields (qindex numbers) | Completes when |
| --- | --- | --- |
| `find` | `target`: town, cave or building | The player enters it. |
| `get-object` | `object`: a quest object | The player carries that exact object. |
| `give-object` | `building`: a building with an NPC; `object`: a quest object | The player gives that object to that NPC. |

`text` is optional (≤ 256 characters); a default such as "Find XeroVille" is generated.

## World directory (`worldDir`)

The server writes these files. `--clear` deletes all of them (user accounts in MySQL are kept).
Most are replaced atomically: written to a temporary file and renamed, through the
`combat-transaction.json` journal so related files change together.

| File | Contents |
| --- | --- |
| `world.adv.gz` | Terrain and world features (below). |
| `objects.json` | Every item: on the ground, in inventories, NPC stock or chests. |
| `players.json` | Player positions. |
| `stats.json` | Player abilities, health, gold and xp. |
| `quests.json` | Per-player quest selection and progress. |
| `time.json` | Time of day. |
| `combat.json` | Health and respawn timers of combat entities. |
| `bears.json`, `snakes.json`, `scorpions.json` | Mob spawns (forest goblins use `bears.json`). |
| `gold.json` | Gold lying on the ground. |
| `combat-transaction.json` | Write-ahead journal, applied and removed at startup. |

### `world.adv.gz`

Gzip-compressed UTF-8 JSON (at most 64 MiB compressed, 128 MiB expanded):

| Field | Type | Notes |
| --- | --- | --- |
| `version` | `1` | Save format version; other values are rejected. |
| `generator` | `1` | Terrain generator version; other values are rejected. |
| `seed` | int32 | World seed. |
| `questInits` | string[] | Keys of quest `init` entries already created. A key is the JSON text `["<quest path>", <init index>]`. |
| `towns` | array | `{ key, x, z, level, width, length, height }` for quest towns and standalone buildings. |
| `caves` | array | `{ key, x, z, ground }` cave entrances. |
| `npcs` | array | NPC homes: `entity`, bounds (`minX`, `maxX`, `minZ`, `maxZ`, `y`), spawn (`spawnX`, `spawnZ`), optional `questRef`, `gives`, `stock`, `initialStock` (items `{ object, label?, cost?, questRef? }`), `abilities`, `gold`. |
| `signs` | array | `{ id, x, y, z, face, width, height, text }`. |
| `regions` | string[] | Up to 4096 base64 encoded regions. |

A region is a 16x16x16 cube of blocks. Its bytes are: three big-endian int32 region
coordinates `x, y, z` (in regions, not blocks), one flag byte, then the cells in order
`x + 16 * (y + 16 * z)`:

* flag `0`: 4096 big-endian uint16 block ids;
* flag `1`: run-length pairs of big-endian uint16 `(blockId, count)` covering exactly 4096 cells.

The empty (air) block is a reserved id from `packages/world`.

### JSON saves

| File | Shape |
| --- | --- |
| `objects.json` | `{ nextId, placed: string[], held: { [userId]: objectId }, equipped: { [userId]: { head, hands, torso, trunk, feet } }, objects: Item[] }`. Older saves may also contain `initializedPlayers`, which is ignored. An `Item` has `id` and either `name` (object definition name) or `block` (block id), an optional `label` and `questRef`, and exactly one location: `x, y, z` (floating), `userId` (inventory), `npcHome` + `npcSlot` (NPC stock) or `chest` (`"x,y,z"` of the chest). |
| `players.json` | `{ [userId]: { x, y, z, heading } }` |
| `stats.json` | `{ [userId]: { strength, dexterity, constitution, intelligence, wisdom, charisma, health, maxHealth, gold, xp } }` |
| `quests.json` | `{ version: 1, players: [{ user, current?, steps: [[questKey, stepIndex], ...] }] }` |
| `time.json` | `{ seconds }`: seconds into the current game day (one game day is one real hour). Not journaled. |
| `combat.json` | `{ version: 1, entities: [{ key, health, maxHealth, respawnAt, contributions: [[userKey, damage], ...] }] }` |
| `bears.json` etc. | `{ version: 1, nextId, spawns: [{ id, rx, rz, x, y, z, heading, ... }] }`, at most one spawn per region column `rx, rz`. |
| `gold.json` | `{ version: 1, nextId, drops: [{ id, x, y, z, amount }] }` |
| `combat-transaction.json` | `{ version: 1, entries: [{ file, data }] }`; `data` is the base64 file contents to install. |

A `questRef` (on items and NPC homes) is the JSON text `["<quest path>", <qindex>]`.

## Database

`server/src/dbconsts.ts` exports the MySQL connection settings: `host`, `port`, `user`,
`password` (read from the `ADV_DB_PASSWORD` environment variable), `database` (the schema),
`ssl`, `allowPublicKeyRetrieval` and `connectTimeout`. At startup the server creates the
schema and this table if missing:

| Column | Type |
| --- | --- |
| `id` | `BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY` |
| `login` | `VARCHAR(64)` utf8mb4 binary collation, unique |
| `password_hash` | `VARCHAR(128)` ascii (salted scrypt) |
| `display_name` | `VARCHAR(64)` |
| `created_at` | `TIMESTAMP DEFAULT CURRENT_TIMESTAMP` |
| `email` | `VARCHAR(254) NULL` (added to older tables) |

## Log file

`--logfile NAME` (default `advgame.log`, relative to the server's working directory) receives
appended lines of the form `<timestamp> [LEVEL] message`, mirroring the console.
