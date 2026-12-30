# VTT

Performance-oriented virtual tabletop. The design is in [docs/design.md](docs/design.md).

The current state is milestone 1: a browser-only prototype of the map canvas, for performance testing. It has no server, saving, invites or initiative tracker yet. Maps are generated test scenes.

## Run

Needs Node.js 24. Browser tests and benchmarks use an installed Microsoft Edge.

```sh
npm install
npm run dev      # development server
npm test         # unit tests
npm run check    # type check
npm run smoke    # drives the built app in a browser
npm run bench    # benchmark in a browser, about 35 seconds
```

## Controls

| Input | Action |
|---|---|
| Drag a token | Move it. Alt bypasses snapping |
| Drag the map, or right-drag anywhere | Pan |
| Wheel | Zoom |
| Click a door or light (DM) | Open/close, on/off |
| Click an object or token, Shift-click a door (DM) | Select |
| H (DM) | Hide or reveal the selection |
| M (DM) | Player movement on/off |
| V, D, W | Move, draw and wall tools |
| F | Fit the map |

In the player view you control tokens A and B.

## Benchmark

Close other programs first, and run one benchmark at a time. Results are also written to `test-results/bench.json`. Start it on the machine itself: over SSH, the frame interval is not meaningful.

```sh
npm run bench -- --size=2736x1824      # use another window size than 1920x1080
npm run bench -- --motion=full         # keep full resolution while the camera moves
npm run bench -- --cpu=4               # slow the CPU down four times
npm run bench -- --adapter=0,112526    # use a specific graphics adapter
```

On Windows, adapter IDs are the `AdapterLuid` values under `HKLM\SOFTWARE\Microsoft\DirectX`. They change after a restart. The first line of the output names the adapter that was used.

## Layout

- `packages/shared`: scene state, rules, line of sight, exploration and test scenes. Will also run on the server.
- `packages/client`: canvas, input, control panel and benchmark.
