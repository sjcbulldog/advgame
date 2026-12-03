# Combat system plan

This is a proposal for review, not an implementation. Numeric values below are
initial tuning proposals and can be changed before or during implementation.

## Agreed behavior

- Combat is real-time, using D&D-style attacks, player and opponent attributes,
  and the attributes of the weapon used. Swords, tools, natural attacks, and
  unarmed attacks can cause damage.
- Any entity, including another player or a neutral NPC, can be attacked.
  There are no additional consequences for attacking neutral NPCs in this version.
  Neutral NPCs retaliate against their attackers.
- Entity definitions with `mob: true` are hostile: nearby mobs pursue and
  attack players. Bears and vampires are mobs; shopkeepers and players are not.
  Keep vampires from spawning for now; existing forest bear spawning remains.
- Left-click uses the item in hand: attack an entity, mine, place, or otherwise
  use the item as appropriate. With empty hands, left-click attacks unarmed.
  Right-click performs other interactions, including talking to NPCs and using
  doors. Update existing interactions that do not follow this rule.
- A player at zero health can use a respawn button to return to the world player
  spawn with full health and no inventory, held item, or gold. Inventory items,
  including quest items, drop at the death location; gold is lost. No starter
  equipment is granted to new players or replenished on login.
- Mobs and NPCs respawn after a delay. NPC stock is restored, and stock dropped
  on death remains in the world. Do not restore a uniquely indexed quest item
  while a copy already exists anywhere.
- Mobs drop gold and grant XP. Share XP among players who damaged the mob in
  proportion to their damage. Player and neutral-NPC kills grant no XP or gold.
- Players regenerate health outside combat. Show damage, hit/miss feedback,
  target health, attack and hit animations, and combat sounds.

## Proposed rules and configuration

1. Extend `resources\adv.json` entity entries with a Boolean `mob` (default
   `false`) and validated combat attributes: ability scores, maximum health,
   natural attack, movement speed, detection and attack ranges, respawn delay,
   XP, and gold reward. Configure the bear and vampire as mobs and the player
   and shopkeeper as non-mobs. Existing NPC instance abilities remain the
   source of each NPC's individual ability scores; use entity defaults when
   an older saved NPC has none.
2. Extend weapon-capable object definitions with damage dice, attack ability,
   reach, and cooldown. Validate the configuration on server startup; supply
   explicit defaults for existing sword, axe, shovel, pickaxe, and hammer
   definitions. Other held items are not weapons; empty hands use fists. Mobs
   use their configured natural attack, and unarmed NPCs and players use fists.
   The server chooses all stats from authoritative definitions and inventory.
3. Initial rule proposal: roll d20 + the attacker's Strength modifier against
   10 + the defender's Dexterity modifier. A natural 1 misses and a natural 20
   hits critically, rolling weapon damage dice twice. On a hit, damage is the
   weapon dice plus the attacker's Strength modifier, minimum 1. Dexterity
   modifies defense; Constitution determines maximum health. Other existing
   abilities remain available for future mechanics. Clamp validated values to
   protocol limits.
4. Proposed tuning: fists 1d2, sword 1d8, axe 1d6, pickaxe 1d4, shovel 1d3,
   hammer 1d4; melee reach 2.5 blocks and cooldown 1 second unless configured
   otherwise. Bear example: Strength 16, Dexterity 10, Constitution 14, 16 HP,
   1d6 natural attack, 2-block reach, and 1.5-second cooldown. Choose and
   document complete default scores for all combatants, including vampires.
5. Award mob XP proportional to actual damage dealt during that life; cap
   credited damage at remaining health and use deterministic rounding so the
   total equals the configured reward. Do not award XP for damage against
   players or neutral NPCs. Persist XP and level; propose cumulative XP for
   level L as `50 * L * (L - 1)`, starting at level 1. Each level adds 2 max HP;
   every two levels after level 1 adds 1 to attack rolls. No XP is lost on
   death. Define behavior for disconnected contributors and numeric caps.
6. Proposed regeneration: restore 1 HP every 5 seconds after 10 seconds
   without dealing or receiving damage, up to maximum health. Dead players
   cannot regenerate. Proposed mob respawn delay: 2 minutes; proposed NPC delay:
   5 minutes. Store these values in configuration where appropriate.

## Implementation outline

### Server state and persistence

- Add a server-side combat system with injectable time and randomness for
  deterministic tests. Track health, cooldowns, combat timers, contribution
  damage, life/death state, target and AI state, and respawn deadlines.
  Identify actors by kind plus stable ID: player, NPC, and generated mob IDs
  must not collide. Ensure one attack or death is processed only once.
- Persist player XP, level, HP and death state; migrate existing stats without
  rerolling abilities or changing existing inventory and gold. Accounts already
  at zero HP can respawn. Preserve progress across reconnects and restarts.
- Persist mob deaths and respawn deadlines so a restart cannot instantly
  resurrect them or duplicate rewards. Preserve stable per-spawn identity for
  deterministic bears, including when regions unload, terrain changes, or
  multiple clients request overlapping areas. Do not generate unbounded terrain.
- Persist NPC health, death, respawn deadline, and original stock with stable
  identity independent of runtime list order. Migrate existing NPC homes and
  stock without creating extra towns or rerolling established abilities.
  On death, drop both original shop stock and items given to the NPC, preserving
  object identity, labels and quest references. Close active conversations
  and reject purchases, gifts, and attacks targeting a dead NPC.
- At NPC respawn, restore original ordinary stock even if its dropped copy
  still exists. For quest-indexed stock, check all player inventories, world
  drops and NPC inventories/stock before restoring; never create a second
  copy. Preserve quest targeting when an item moves. A quest requiring a dead
  NPC may be completed once that NPC respawns.
- Apply death, drops, gold, XP, and respawn state durably and consistently:
  use a transaction or recoverable journal spanning the existing separate
  world, objects, stats, and quest files. Avoid item loss, duplication or
  repeated rewards after a crash. Remove login-time starter-item top-ups.
- Resolve a safe, ground-supported world spawn on the server at the current
  player spawn location near `(0.5, 0.5)`; handle modified or obstructed ground
  without trapping the player. On respawn, clear stale movement and combat
  state, persist the new position and health, stream the new surroundings,
  and synchronize every connected client.

### Pursuit and interaction

- Add a bounded server tick for nearby living mobs. Proposed detection radius
  is 12 blocks; select the nearest eligible living player, pursue around
  obstacles, attack within range and line of sight, and disengage after losing
  the target or exceeding a configured leash. Keep movement collision-aware
  and bounded in CPU, path length and loaded terrain access. A neutral NPC
  retaliates against its attacker, then returns to normal behavior after
  disengaging. Dead or disconnected targets cannot be attacked.
- Implement server-authoritative hit rolls, damage, cooldowns, range and
  line-of-sight checks. Verify the attacker is alive, the weapon is held and
  owned, and the target exists and is alive. The existing server accepts
  client-reported movement, so range checks alone are not complete movement
  anti-cheat; explicitly test and document that limitation rather than claim
  full movement authority.
- Resolve left-click targets in distance order against terrain, signs, players,
  NPCs and mobs, so an intervening solid block prevents attacking through it.
  Left-click uses the held item on the selected target; preserve existing
  mining, placement and sign behavior when applicable. Right-click handles
  NPC conversation and door use instead of attacking. Keep inventory dialog,
  pointer lock and other existing controls working.
- Keep mob/NPC positions and health consistent between clients. Synchronize
  snapshots and event notifications for attacks, damage, deaths and respawns;
  handle target disappearance, reconnection, simultaneous hits, and duplicate
  clients for the same account.

### Protocol and client

- Extend the compact protocol and version it for combat actions, combat
  results, actor health/life state, XP/level, gold drops and player respawn.
  Validate sizes, enum values, IDs, numeric ranges and malformed messages;
  do not trust client-provided damage, rolls, cooldowns or rewards. Update
  the main process, preload bridge, renderer, and protocol documentation.
- Render a target health bar, damage and hit/miss messages, attack and hit
  animations, and appropriate combat sounds. Use original synthesized sounds
  or assets that are free for commercial use and document attribution when
  required. Show level and XP in the character UI. Replace the permanent
  game-over screen with a death screen and respawn button.
- Render dropped gold in a collectible form, synchronize pickup and update
  the existing gold balance; dropped player inventory uses existing world
  object pickup rules. Keep quest navigation and dialogs correct after death,
  dropped items, NPC respawn, and player respawn.

## Verification

- Unit-test dice, critical hits, misses, modifiers, damage minimum, cooldowns,
  regeneration, XP rounding and levels, validated configuration, and migration.
- Test mobs pursuing and losing targets, obstacle and range handling, neutral
  NPC retaliation, concurrent players, PvP, death, drops, gold pickup,
  respawn timing and no duplicate rewards.
- Test NPC stock restoration and unique quest-item handling across drops,
  inventories, respawns and restarts, including quest steps targeting dead
  and respawned NPCs. Test save/recovery at each death transition.
- Test protocol round trips and malformed/replayed requests, held-item ownership,
  line-of-sight and cooldown rejection, no starter equipment on login, and
  preservation of existing saves.
- Test left/right-click routing, feedback, sound, animations, death UI and
  respawn through a real server/client Electron integration. Run focused
  server, client and protocol tests, builds, and relevant existing checks.
