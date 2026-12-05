# @adv/protocol

Shared Node.js TypeScript codec for advserve and Electron's main process.
Not loaded by the browser renderer. Build with `npm run build`; test with `npm test`.
Install dependencies here before building the server or client.

All multibyte values use **big-endian** byte order. TCP can fragment/coalesce
arbitrarily; `Decoder` buffers partial frames and validates complete frames.

## Frame

| Field | Bytes | Meaning |
| --- | --- | --- |
| Length | 4 | Unsigned byte count after this field, from 6 to 524288 |
| Version | 1 | 20 |
| Opcode | 1 | Message type below |
| Request ID | 4 | Unsigned, nonzero; response echoes the request |
| Body | Variable | Opcode-specific payload |

## Messages

| Opcode | Direction | Body |
| --- | --- | --- |
| 1 Login | Client to server | u16 login-byte length, u16 password-byte length, UTF-8 login, UTF-8 password |
| 2 Welcome | Server to client | UTF-8 display name, up to 256 bytes |
| 3 GetRegion | Client to server | Three signed i32 region coordinates: x, y, z |
| 4 Region | Server to client | x/y/z as above, u8 encoding, encoded cell data |
| 5 Error | Server to client | UTF-8 generic error description |
| 6 GetTextures | Client to server | Empty; sent after Welcome |
| 7 Textures | Server to client | u16 count followed by entries: u16 block ID, u8 flags (non-solid bit 0, optional equipment-slot code in bits 1-3), u32 PNG byte length, u16 tools byte length, PNG bytes, UTF-8 tools |
| 8 GetEntities | Client to server | Empty; sent after receiving block textures |
| 9 Entities | Server to client | u16 count, then entries: u8 name length, u8 type length, u32 PNG length, name, type, PNG bytes |
| 14 ObjectDefs | Server to client | Entities layout, then one metadata record per object (u16 explicit object ID, u8 equipment-slot code, u32 strength, u16 tools byte length, UTF-8 tools), then u32 total metadata byte length. IDs are unique, 0-32767, independent of record order. Strength 0 means omitted (default 8); empty tools means omitted. |
| 23 Drop | Client to server | u32 inventory item ID (same encoding as Hold); server validates ownership and chooses a nearby drop position |
| 10 GetActors | Client to server | Three signed i32 region coordinates for the current viewing center |
| 11 Actors | Server to client | u16 count, then 33-byte vampire entries: u32 ID, f64 x/y/z feet position, f32 heading radians, u8 walking (0/1) |
| 20 Time | Server to client | f64 seconds into the game day, in [0, 3600). One game day lasts one real hour; sent after Welcome, every 10 s and on `settime`. Clients run the clock locally between updates |
| 34 NpcInventory | Server to client | u32 NPC ID, u8 count; per item: u16 stock ID, u16 object/block definition, u32 cost, u16 name bytes, UTF-8 name |
| 36 Quests | Server to client | u8 count; per quest: u8 id, u8 flags (active 1, completed 2, target present 4), u16 name bytes, u16 step bytes, u16 completed step count, u16 newly completed count, UTF-8 name and step, optional f64 target x and z, then newly completed steps (each u16 byte length and UTF-8 text) |
| 37 SelectQuest | Client to server | u8 quest ID |
| 38 GiveNpcItem | Client to server | u32 NPC ID, u32 carried object ID |
| 32 EndTalk | Either direction | u32 NPC ID; the server also sends this when a conversation is forcibly closed |
| 39 Bears | Server to client | Forest mob snapshot (goblins by default) in the same format as Actors, sent after each GetActors response; legacy opcode name retained |
| 40 Respawn | Client to server | Empty; requests respawn while dead |
| 41 Respawned | Server to client | PlayerState (f64 x/y/z, f32 heading, u8 walking); sent to every session of the account |
| 42 RespawnReady | Client to server | Empty; acknowledges the new position before actions resume |
| 43 RespawnFailed | Server to client | UTF-8 error, at most 256 bytes |
| 44 Attack | Client to server | u8 target kind (1 player, 2 NPC, 3 forest mob, 4 snake, 5 scorpion), u32 actor ID |
| 45 CombatResult | Server to client | u8 target kind, u32 actor ID, u8 flags (hit 1, critical 2), u16 damage, u16 remaining HP, u16 max HP |
| 46 GoldDrops | Server to client | u16 count; per drop u32 ID, i32 x/y/z and u32 gold amount |
| 47 Progression | Server to client | u32 XP and u16 level |
| 48 CombatEvent | Server to client | Attacker target (u8 kind, u32 ID), 12-byte CombatResult, u8 recipient role (0 observer, 1 attacker, 2 victim); sent to nearby clients after committed hits and on misses |
| 49 CombatHealth | Server to client | u16 count (at most 256); per actor u8 kind, u32 ID, u16 HP, u16 max HP; nearby health snapshot after GetActors |
| 50 Equip | Client to server | u8 slot index (0 head, 1 hands, 2 torso, 3 trunk, 4 feet), u32 owned item ID; 0 unequips the slot |
| 51 Equipment | Server to client | Five u32 item IDs in head/hands/torso/trunk/feet order; 0 means empty. Sent at login and on changes to every session of the account |
| 52 MobDefeated | Server to client | u8 target kind (2 NPC, 3 forest mob, 4 snake, 5 scorpion), u32 actor ID, u32 gold dropped, u8 name length, ASCII entity name (1-64 letters, digits, spaces, underscores, or hyphens) |
| 53 Snakes | Server to client | Grassland snake snapshot in the same format as Actors, sent after each GetActors response |
| 54 Scorpions | Server to client | Desert scorpion snapshot in the same format as Actors, sent after each GetActors response |

Actor IDs are scoped by target kind; snakes, scorpions, and forest mobs may share a numeric ID.

MobDefeated is sent after the kill and loot are committed, to every online session
of each damage contributor. It triggers a celebration reporting gold physically
dropped, not gold credited to the player. Gold still requires nearby pickup.
Neutral NPC and player deaths do not send this notification.

Catalog equipment-slot codes are 0 for omitted (defaults to hands), or 1-5 for
head/hands/torso/trunk/feet. Unknown slot codes and duplicate nonzero equipment
IDs are invalid. Inventory snapshots include all owned items; clients exclude
equipped IDs from the Objects and Blocks tabs. Legacy Hold messages only select
Hands-compatible items and remain synchronized with the Hands slot.

The first request must be Login. Wait for Welcome before requesting regions.
Login names contain 1-64 UTF-8 bytes and passwords 1-256 bytes; malformed UTF-8 is
rejected. Failed logins receive Error followed by connection close. Unsupported
versions, malformed messages, and request flooding close the connection.
Region-unavailable errors carry the failed request ID. The client requests and
validates block and entity textures before requesting regions; protocol version 17
is required by both client and server. Block catalogs contain 1-64 unique IDs.
Entity catalogs contain 1-64 uniquely named entities; names and types contain
1-64 ASCII letters, digits, underscores, or hyphens. Each PNG is at most 65536
bytes and each complete frame must fit the frame size limit.

Actor snapshots contain at most 128 vampires within two regions of the viewing
center. Clients poll twice per second and interpolate between snapshots. Actor
requests require login; client and server must both be rebuilt for version 17.

Region coordinates are integers in [-65535, 65535], with world origin
`(x * 16, y * 16, z * 16)`. Negative block positions map to regions with floor
division, not truncation. Cell order is `x + 16 * (y + 16 * z)`. Type indexes
0-65534 are externally defined; 65535 denotes empty, not a renderable type.

Encoding 0 is exactly 4096 u16 type values. Encoding 1 is a sequence of
`(u16 type, u16 run length)` pairs; nonzero run lengths must sum to exactly 4096.
The encoder chooses RLE only when smaller than raw storage. A fully empty or
uniform region requires 17 body bytes; raw regions require 8205 body bytes.
No arbitrary JSON objects, remote code, or renderer-provided URLs are accepted.
