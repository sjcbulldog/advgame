# Cube World

An Electron app displaying read-only terrain streamed from advserve. Electron's
main process authenticates and owns the TCP connection; the sandboxed renderer
receives regions over a narrow IPC bridge and cannot make network requests.
Block textures are loaded by the server, transferred after login to the client
main process, and sent through IPC to the renderer. The renderer uses the six
32x32 faces in each server-provided strip with nearest-neighbor filtering. The
player's server-provided 128x32 atlas contains head, arms, body, and leg panels.
Caves darken under terrain, with local light from reachable openings and nearby glowing
minerals. The renderer approximates these with a limited number of point lights, which
can shine through nearby walls.

New players start with one torch; reconnecting or respawning does not replenish it.
The Weapons Shop stocks eight additional free torches. Select one in inventory to carry a
warm light, or left-click an exposed vertical block face to mount it. Right-click
a mounted torch to release it as a collectible item; removing its supporting
block also releases it. Torches burn indefinitely. Mounted torches persist across
server restarts. Carried illumination is local to the holder's view.

Hold a Bed and left-click the top of a floor block to lay a 2x1 bed pointing away
from you. Beds placed exactly side by side or end to end so that together they fill
a rectangle (2x2, 3x2, 4x1, ...) and all face the same way are drawn as one large bed with a
pillow per width cell; other arrangements are drawn as separate beds. Beds can be walked
through. Break one with a hammer to turn it back into a floating Bed item.

Hold a Chest and left-click the side or top of a block to set it down with its latch facing
you. Right-click a chest to open its panel: click an item under **Chest** to take it, or under
**Inventory** to store it; **Close** returns to the game. Breaking a chest with a hammer drops
it as a floating Chest item and spills whatever it held.

Inventory has **Objects**, **Blocks**, and **Equipped** tabs. Left-click an item
to move it into its equipment slot; an occupied slot automatically swaps its
previous item back into inventory. Equipped shows Head, Hands, Torso, Trunk, and
Feet, with one item per slot. Click an equipped item to unequip it. Items without
a configured slot use Hands, which controls the visible held item and its light
or tool use. Equipment is saved per player across reconnects and restarts.

Hold a block from the **Blocks** tab and right-click a block face to place it in the
empty (or water) cell on that face. Placement is refused inside any player, and the
next carried block of the same type moves into your hand so you can keep building.
Right-clicking a door, torch, chest, or NPC still uses it instead.

Right-click an inventory or equipped entry to drop one item. It becomes a
shared, persistent floating item on nearby clear ground, preferably ahead of you,
outside automatic pickup range. Dropping an equipped item also clears its slot.
If there is no suitable nearby space, the item stays in your inventory.
Floating tools have textured depth, while block items remain small cubes; both
rotate slowly as they bob.
Selected items appear in 3D in the player's hand in front of the camera and swing
when used.
The vampire atlas uses the same layout, with a pale face, red eyes and fangs.
Non-hostile vampires appear randomly near active players and wander with animated
limbs and smooth terrain steps. Their positions come from the server through the
main process and IPC, so clients see the same NPCs. Snapshots arrive twice per
second and are interpolated in the renderer. Removing the vampire manifest entry
disables them; restart the server after changing resources.

## Run

Install Node.js 24 or later. From `adv`, install the shared protocol dependencies
first (`npm --prefix packages\protocol install`), then from `client` run:

```sh
npm install
npm start
```

Start the server separately using `..\server\README.md`, then log in with an
account provisioned by the external web application or the server's `adduser`
console command. There are no built-in accounts.
`ADV_PORT` in the client's environment can override the default loopback port 3847.

`npm start` builds the TypeScript client and protocol before launching Electron.
Press `?` to open or close the centered keyboard and mouse controls help.
WASD walks at 12 blocks/second relative to the camera: W/S move forward/backward
and A/D strafe left/right, including after camera rotation. Walking through water
halves horizontal speed. Click the view to capture the mouse; moving it left/right turns the player and eye-level camera
together. Escape releases it. A crosshair is centered in the rendered view.
Left/Right arrows remain turn aliases at 90 degrees/second. Up/Down
arrows and Q/E no longer move vertically. Press Space to jump up to 1.5 blocks;
release and press again after landing to jump again.

Hold Shift while left-clicking to use only the combat action with your held item,
without mining, placing items, or opening the sign editor. Non-weapons do not
become weapons; empty hands still use fists.
Confirmed hits flash the struck opponent, throw off impact sparks, and show
floating damage numbers. A teal crosshair marker says **YOU HIT!**; critical hits
and their damage numbers appear in gold. Weapon swings sweep across the view,
and empty hands show a punch. Misses never show hit effects.

Being struck instead shows a red edge vignette and **YOU TOOK ... DAMAGE** banner,
with the attacker's name and direction relative to your view, plus a distinct low
double-thud sound. Your health bar glows red; the named opponent's health bar stays
separate. Nearby fights show world impacts without claiming that you hit or were
hurt. Quest and kill notifications stack in the corner instead of covering combat.
Effects clear on death, respawn, and disconnect. Reduced-motion mode keeps the
labels and static highlights without sparks, rising numbers, or hand swings.
Combat sounds remain enabled when music is turned off.

Right-click an NPC to see its available items and gold prices; unaffordable items are disabled.
Use its Give tab to hand over an inventory item. Gifts remain with the NPC and can be
taken back for free.
Inventory (I), character stats (H), and NPC shopping share the top-right location and
only one is shown at a time.

Press Q to list quests and click one to make it current. Its next step appears at the
bottom of the view, with an arrow relative to your facing direction and distance to the
target. When its location is unknown, the HUD says so. Completing a step displays a
celebration; completed quests are disabled in the list. Quest progress is
per player and is retained when switching quests or reconnecting.

Goblins use the server-provided `small-human` texture and stand one block tall.
They replace forest bears and are weak opponents with 6 HP and low-damage attacks.
They spawn in clear forest areas and pursue nearby players. Aim down and left-click
a goblin to attack; gold drops are collected
automatically nearby. Mob positions and deaths are shared by clients. Defeating a
mob displays a celebration with the amount of gold dropped, not automatically
credited. Mobs can also drop a random tool or torch, while NPCs drop their stock,
gifts, and carried gold. The hammer has a solid transverse metal head and wooden
handle, both when held and floating in the world.

Snakes inhabit open grassy clearings alongside the forest goblin population.
Their low, textured bodies slither as they move, with a bite lunge and hit reaction.
They are weak opponents with 4 HP; aim close to the ground to attack them.
Snake combat, gold/item drops, and defeat celebrations work like other mobs.

Desert scorpions crawl over sandy ground on eight animated legs, with pincers
and a raised, striking tail. They are weak 4-HP opponents; aim down to attack.
They coexist with snakes and goblins and use the same loot and celebration rules.

Walking plays footsteps based on the surface under the player's feet, including
grass, dirt, stone, wood, sand, snow, leaves, and glass; wading through water
produces low sloshing splashes with small bubbles. A calm background score
starts after login; press M to turn music on or off. All sounds and music are
synthesized at runtime from original code, with no downloaded audio assets, so
there are no third-party audio license restrictions.

The first-person camera sits at eye height (1.6 blocks above the feet) and looks
along the player's facing direction. The local avatar is hidden in first person
to avoid seeing inside its head. The 1.8-block-tall player has a spherical head and
connected tube body and limbs. Walking animates opposing arms and bent knees,
lifts the swinging foot, and settles to an idle pose when stopped, blocked, or
falling. It appears only once loaded terrain supplies a clear, supported spawn near
`(0.5, 0.5)` horizontally, with its feet on the ground. Walking automatically
smoothly steps up/down one block, blocks taller climbs and low ceilings, and falls under
gravity down larger drops. The player's footprint and height collide with blocks;
unknown terrain pauses movement/falling until it loads.
The camera follows the current position; crossing a region
boundary streams a radius of two regions (125 total), with eight in flight at most.
Regions leaving the visible area and their geometry are discarded. Coordinates
refer to the player's feet; player positions are not persisted.

Run `npm test` for movement-streaming, meshing, and example-world compatibility
tests. The shared data package and its own tests are in `..\packages\world`.

## Debug in VS Code

Open `adv` in VS Code and select **Client: Launch Electron**; it builds first.
Use **Client: Attach to Renderer** after the window opens. For server debugging,
use **Server: Launch advserve**, then enter `quit` in its terminal for a saved
shutdown. Alternatively, open just `client`, build manually, and use its existing
**Launch Electron** and **Attach to Renderer** configurations.
