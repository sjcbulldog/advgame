# @adv/world

Shared, renderer-independent data for a sparse world of unit cubes. Positions
are integer grid coordinates; block types are non-negative safe integer indexes.
An empty position returns `undefined`, so type `0` is a valid block. The meaning
and appearance of each type are defined externally by the application.

```js
import { World } from '@adv/world';

const world = new World();
world.set(0, 0, 0, 1);
world.set(-1, 0, 0, 0);
console.log(world.get(0, 0, 0)); // 1
world.delete(-1, 0, 0);

const data = JSON.stringify(world);
const restored = World.fromJSON(JSON.parse(data));
for (const { x, y, z, type } of restored) {
  // Look up type in the application's type table.
}
```

Coordinates must be safe integers. Setting an occupied position replaces its
type. Iteration and serialization return copies; changing them does not mutate
the world. `fromJSON` validates each block and later duplicate positions win.

Streaming uses `Region`/`Position` TypeScript types and the shared constants
`REGION_SIZE` (16), `REGION_VOLUME` (4096), and `EMPTY` (65535). Region coordinates
identify integer chunks. Each region stores a dense `Uint16Array`, indexed as
`x + 16 * (y + 16 * z)` for local coordinates 0 through 15. Streamed block types
range from 0 to 65534; 65535 is reserved for empty cells. The sparse `World` API
above remains available independently and accepts any non-negative safe type index.

Run tests with `npm test`.
