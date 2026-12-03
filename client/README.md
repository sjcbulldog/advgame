# Cube World

An Electron app displaying read-only terrain streamed from advserve. Electron's
main process authenticates and owns the TCP connection; the sandboxed renderer
receives regions over a narrow IPC bridge and cannot make network requests.
Block textures are loaded by the server, transferred after login to the client
main process, and sent through IPC to the renderer. The renderer uses the six
32x32 faces in each server-provided strip with nearest-neighbor filtering. The
player's server-provided 128x32 atlas contains head, arms, body, and leg panels.

Right-click an inventory entry to drop one item from that stack. It becomes a
shared, persistent floating item on nearby clear ground, preferably ahead of you,
outside automatic pickup range. Dropping a held item also clears your hand.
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
WASD walks at 12 blocks/second relative to the camera: W/S move forward/backward
and A/D strafe left/right, including after camera rotation. Click the view to
capture the mouse; moving it left/right turns the player and eye-level camera
together. Escape releases it. A crosshair is centered in the rendered view.
Left/Right arrows remain turn aliases at 90 degrees/second. Up/Down
arrows and Q/E no longer move vertically. Press Space to jump up to 1.5 blocks;
release and press again after landing to jump again.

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
