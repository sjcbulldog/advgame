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
in the manifest's `worlddir`.

`resources\adv.json` must declare `"version": "1.0"`; the server refuses to start
with any other version. Its `"worlddir"` is the directory (created if missing, and
resolved relative to the server's working directory when not absolute) that holds the
world's persistent data.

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

Commands: `status` prints the generated-region count; `quit` saves and exits.
Use `adduser <login> [display name]` to create an account, for example:

```text
adduser alice Alice Smith
```

The server prompts for a password and confirmation, hides password input in an
interactive terminal, and stores only a salted scrypt hash. The display name
defaults to the login when omitted. Duplicate logins are rejected without changing
the existing account. Console-created logins cannot contain whitespace or control
characters. Passwords are never accepted as command arguments or printed by the
server, and console input history is disabled so passwords cannot be recalled.
Use Ctrl+C to cancel/shut down while entering a password.

SIGINT/Ctrl+C and SIGTERM use the same shutdown path. On Windows, forced process
termination or the debugger's Stop button may not deliver a graceful signal:
use `quit` in the integrated terminal to guarantee a save. Server startup fails
rather than overwriting a corrupt or unsupported save. The save records the seed,
generation/format versions, and all generated regions; a temporary file is renamed
over the old save only after a complete write. Power loss, OS crashes, forced
termination, and disk-write failure cannot guarantee a final save.

The client also defaults to port 3847. Override `ADV_PORT` in the environment of
both processes if needed. No server address is accepted from renderer input.
The client finds a ground-supported spawn near `(0.5, 0.5)` horizontally on each
login. Positions refer to player feet, not user profile fields or saved positions.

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
and stone (type 2) from the seed and region coordinates. Rendering definitions are
loaded at server startup from `resources\adv.json`, then transferred to the client
after login. Grass, dirt, and stone must have IDs 0, 1, and 2 respectively.
Each image must be a valid 192x32 PNG in the manifest directory, containing six
32x32 faces in order: top, bottom, +X, -X, +Z, -Z. Restart the server after
changing the manifest or images. The `entities` section requires a `player` of
type `human`; each entity image is a 128x32 PNG with four 32x32 panels: head,
arms, body, legs. Entity names are unique and both names and types use 1-64 ASCII
letters, digits, underscores, or hyphens. Invalid or missing resources fail startup.
The `vampire` human skin uses the same four-panel layout as `player`.
A block may set `"solid": false` to let players walk through it; blocks are solid
otherwise. The optional `objects` section lists `{name, type, image}` entries; `type`
must be one the server knows (`sword`, `axe`, `shovel`, `pickaxe`), `image` is a 32x32 PNG with
alpha, and names are unique (letters, digits, spaces, underscores, hyphens).
Objects spawn sparsely on grass in newly generated regions, float one block above
the ground bobbing a quarter block, and move into a player's inventory when the
player enters their block. Objects and inventories persist in `objects.json` in
`worlddir`. Press I in the client to show the inventory.
Non-hostile vampires spawn sparsely (approximately one per four horizontal regions)
near active clients. The server shares their positions across clients and simulates
random wandering at 1.5 blocks/second with pauses and animated one-block steps.
They stay within their home region and avoid steeper changes. Population is capped
at 128; inactive areas are removed after five seconds without client updates.
NPCs are recreated from the world seed when areas reactivate; their current
positions are not saved. Terrain persistence is unchanged.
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
