# Repository guide

## Build and test

Use Node.js 24+ and npm. Commands below use PowerShell from the repository root.
Packages have separate manifests and lockfiles; there is no root npm workspace.

Install dependencies in this order on a fresh checkout:

```powershell
npm --prefix packages\protocol install
npm --prefix server install
npm --prefix client install
```

| Component | Build | Full test suite |
| --- | --- | --- |
| Shared world data | Plain JavaScript; no build | `npm --prefix packages\world test` |
| Shared wire protocol | `npm --prefix packages\protocol run build` | `npm --prefix packages\protocol test` |
| Server | `npm --prefix server run build` | `npm --prefix server test` |
| Electron client | `npm --prefix client run build` | `npm --prefix client test` |

Client and server builds also build the protocol. TypeScript uses strict NodeNext
modules and emits to `dist`. Tests are JavaScript using `node:test` and
`node:assert/strict`; they import compiled code, so rebuild before direct test runs.
TypeScript source imports use `.js` extensions; `preload.cts` emits `preload.cjs`.
`@adv/world` is maintained as `index.js` plus matching `index.d.ts`.

Run one server test file or a named test:

```powershell
npm --prefix server run build
Push-Location server
node --env-file-if-exists=.env --test test\caves.test.js
node --env-file-if-exists=.env --test --test-name-pattern="large caves" test\caves.test.js
Pop-Location
```

For a single client test, build the client, then run
`node --test test\cave-lighting.test.js` from `client`. The same direct-run pattern
works for the shared packages, building the protocol first when testing it.

Server tests load `server\.env`. MySQL integration is skipped without
`ADV_DB_PASSWORD`; when enabled it uses a temporary account and removes that
account afterward. Ordinary network tests inject authentication and use temporary
save directories and ephemeral ports.

Optional Electron tests require a client build:

```powershell
npm --prefix client run build
Push-Location server
$env:ADV_ELECTRON_TEST = '1'
try {
  node --env-file-if-exists=.env --test test\drop-electron.test.js test\end-to-end.test.js
} finally {
  Remove-Item Env:ADV_ELECTRON_TEST
  Pop-Location
}
```

The startup/restart end-to-end test additionally requires configured MySQL.

## Architecture

- `@adv/world` owns shared cube/region types and constants. `@adv/protocol`
  implements validated binary codecs, frame buffering, and raw/RLE region encoding
  for Node.js consumers. It is not a browser-renderer dependency.
- `server\src\main.ts` assembles resources, journal recovery, persistent stores,
  quest initialization, database authentication, and `startServer`. `server.ts`
  owns authenticated TCP sessions and gameplay coordination; combat, inventory,
  NPCs, generation, and persistence have dedicated modules.
- MySQL stores accounts; game state lives in files under the manifest's `worlddir`.
  `WorldStore` preserves generated regions in a compressed world save. Other
  stores own objects/inventories, player positions/stats, quest progress, clock,
  combat state, bear identities, and gold.
- Electron `main.ts` owns `WorldConnection` and TCP. `preload.cts` exposes the
  restricted API typed in `bridge.ts`. `renderer.ts` coordinates Three.js, UI,
  terrain, movement, and entity views. Keep Node/network operations out of the
  sandboxed renderer. A new network feature usually touches the protocol, server,
  connection, IPC handlers, preload API, bridge types, and renderer.
- The client streams a radius of two regions with at most eight requests in flight,
  discards distant meshes, and interpolates actor snapshots. Movement/collision is
  client-side; combat and inventory outcomes are server-controlled. Undefined
  terrain means unloaded, not empty.

## Data and persistence conventions

- Regions are 16 cubed `Uint16Array` cells indexed by `x + 16 * (y + 16 * z)`.
  Use floor division for negative coordinates. Type `0` is valid grass;
  `65535` is empty. Player coordinates refer to feet.
- Wire values use big-endian encoding and bounded payloads. Keep encode/decode
  validation symmetric; incompatible layouts require a protocol version change
  and rebuilding both applications.
- Generation is a deterministic function of seed and coordinates. Never regenerate
  saved regions to apply generator changes. Features crossing region/cave-cell
  boundaries must be found by every affected region, independent of load order.
  Quest towns/caves reserve unexplored terrain and persist initialization metadata.
- `CombatJournal.open` must recover interrupted writes before stores are opened.
  Related world/object/stat changes go through its coordinator. A
  `journal.transaction` callback is synchronous: prevalidate, mutate, and enqueue
  store snapshots inside it, then await the returned commit outside. It does not
  roll back live mutations; transaction failures must stop gameplay. New coordinated
  save files must also be added to the journal's file allowlist.
- Quest `id` strings identify prerequisites; every predecessor must be complete
  before a quest is visible. Saved progress uses quest file path and step index,
  not the display name or quest ID. Initialization keys use file path plus init
  index. Preserve these identities when changing definitions.
- Quest-local `qindex` values connect init entries and steps: `find` uses `target`
  for a town or cave, `get-object` uses `object`, and `give-object` uses `building`
  plus `object`. Cave discovery and HUD direction use the entrance. Item
  `questRef` follows ownership transfers; migrations must not duplicate it.

## Resources and running

`resources\adv.json` is the authoritative catalog loaded at server startup and sent
to clients after login. Generated block IDs must agree with `world.ts` and the
generated-name validation in `resources.ts`. For new blocks, check mining tool
mapping, client inventory names, meshing, and special materials as well as textures.
Blocks are solid unless `solid` is explicitly false.

Block PNGs are 192x32 strips: top, bottom, +X, -X, +Z, -Z. Entity PNGs are
128x32 with four panels; object PNGs are 32x32. Texture paths in JSON use
`textures/NAME.png` relative to the manifest. Quest paths are manifest-relative;
`worlddir` is resolved relative to the server's working directory. Restart the
server after catalog changes.

Run `npm start` from `server` and `client` in separate terminals. Server settings
are centralized in `server\src\dbconsts.ts`, using environment variables; local
configuration starts with `server\.env.example`. The TCP service is loopback-only.
There are no built-in accounts; use the server's interactive `adduser` command or
external account provisioning.

Use console `quit` for a saved shutdown, especially under the Windows debugger.
`--clear` removes persistent game state; do not use it to validate changes against
an existing world. See the component READMEs for database setup and console options,
and `combat.md` for the combat design.
