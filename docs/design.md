# Virtual Tabletop: Design Document

Status: agreed, version 1.4, 2026-12-31. All milestones are built. Section 3 has the measurements and lists what is still to be measured.

## 1. Summary

A self-hosted web application for running tabletop RPG sessions on a shared battle map. The DM controls the scene, players move the tokens they have been granted (when the DM allows movement) and draw annotations, and spectators watch. Fog of war is driven by line of sight and lighting, and is shared by the whole party.

One TypeScript server process holds the authoritative state. Clients hold a full copy of the active scene, compute vision locally and render on the GPU. "Performance" here means smooth rendering and low perceived latency; server throughput is not a design driver.

### Terminology

- **Token**: a character or creature piece on the map. The word is never used for credentials.
- **Object**: a non-creature item on the map, such as a trap, chest or clue.
- **Scene**: one map with its own grid, walls, lights, objects, tokens and exploration. A campaign has many scenes.
- **Seat**: a participant's persistent identity in a campaign, with a role of DM, player or spectator.
- **Invite**: a secret link that admits someone to a seat.
- **Viewer**: a token that grants vision to the party.
- **Party vision**: the union of what all viewers can see, after lighting and darkvision.

## 2. Scope

### Requirements

| # | Requirement |
|---|---|
| R1 | Fog of war follows line of sight, and all players share one fog state |
| R2 | Client-server architecture; the server is authoritative for all writes |
| R3 | Players join by invite |
| R4 | The DM grants each player control of specific tokens |
| R5 | Initiative tracker |
| R6 | Separate DM, player and spectator views |
| R7 | Players can draw annotations but cannot otherwise edit the scene |
| R8 | DM actions reach all clients in near real time |
| R9 | Scenes have bright light, low light and darkness, with light sources and darkvision |
| R10 | Light and vision rules can be switched between D&D 5e and Pathfinder 2e, per campaign or per scene |
| R11 | The DM can turn player movement on and off during play |
| R12 | Objects, tokens and doors can be hidden, and the DM can reveal them to players |
| R13 | A campaign holds multiple maps, and the DM can switch between them |

R4 and R7 are read together as follows: while player movement is on, a player may move and rotate tokens granted to them. Players may also draw annotations. They cannot interact with the world (doors, lights, objects) or with initiative in any way.

### Not in v1

- Directional (cone) lights, coloured light and magical darkness
- Hex grids
- Character sheets, dice, rules automation, chat, audio and video
- Splitting the party across maps; all players see the same scene
- Hosted multi-tenant operation or more than one server process
- Protection against players who inspect their own client (see section 8)

### Design scale

| Dimension | Target |
|---|---|
| Concurrent sessions per server | 5 |
| Clients per session | 1 DM, 8 players, 10 spectators |
| Tokens per scene | 200, of which 8 are viewers |
| Light sources per scene | 32 |
| Objects per scene | 200 |
| Scenes per campaign | 100 |
| Wall segments per scene | 1,000 |
| Map image | up to 16,000 px per side |

## 3. Performance budgets

Reference client: a Surface Pro 6 (Intel UHD Graphics 620, 2736 × 1824 screen), the slowest machine that has to be supported. Its GPU has to fill 2.4 times as many pixels as at 1080p, so the frame budgets apply at both sizes. Latency figures assume a 50 ms round trip between each client and the server.

| Metric | Budget |
|---|---|
| Pan, zoom and token drag at design scale | 60 fps; 16 ms frame at p95 |
| Response to a user's own input | next frame |
| Committed DM action visible on other clients | 100 ms at p95 |
| Live drag movement visible on other clients | 200 ms at p95 |
| Visibility polygon for one viewer or light | 2 ms at p95 |
| Door change affecting 8 viewers and 8 lights, on the main thread | 24 ms at p95 |
| Explored areas shown after a change | 250 ms at p95 |
| All viewers and lights, on scene load | 60 ms at p95 |
| GPU time per frame | 16 ms at p95 |
| GPU time to redraw light and vision masks, 1080p | 3 ms at p95 |
| Joining a scene until interactive, 20 Mbps connection | 3 s |
| Switching to a preloaded scene until interactive | 1 s at p95 |
| Initial JavaScript, compressed | 350 KB |

Automated benchmarks check the vision and frame budgets against a fixed scene at design scale (section 11).

### Milestone 1 measurements

Worst p95 across three design-scale scenes (rooms, open field, field at night) at 1080p in Edge, 2026-12-30.

| Metric | Budget | Laptop, first version, run 1 | Laptop, first version, run 2 | Desktop, first version | Desktop, optimised |
|---|---|---|---|---|---|
| Frame interval | 16 ms | **33.3 ms** | 16.8 ms | 10.2 ms | 10.1 ms |
| Visibility polygon | 2 ms | **3.4 ms** | 0.8 ms | 1.6 ms | 1.2 ms |
| Door change on the main thread | 24 ms | **26.7 ms** | 12.5 ms | 18.6 ms | 10.5 ms |
| All polygons on scene load | 60 ms | 35.3 ms | 22.7 ms | 30.2 ms | 36.6 ms |
| Explored areas shown after a change | 250 ms | not measured | not measured | not measured | 12.3 ms |
| Light and vision masks on the GPU | 3 ms | **4.3 ms** | **4.3 ms** | 2.1 ms | 1.7 ms |

"Laptop" is the reference laptop. Both runs used the same code, so the difference comes from the machine's condition, such as power supply or other programs. The slower run counts, because players will not always have ideal conditions. A frame interval of 16.7 ms is the best a 60 Hz display allows.

"Desktop" is the integrated GPU of a Ryzen 7 7700 with the CPU slowed four times by the browser. The display runs at 60 Hz on the laptop and 100 Hz on the desktop, which sets the lowest possible frame interval. The slowdown may not apply to the exploration worker, so that figure is optimistic.

**Optimised version on the reference laptop.** These runs were started over SSH, one after another on mains power. Worst p95 across the design-scale scenes:

| Metric | Budget | First version | Optimised, run 1 | Optimised, run 2 |
|---|---|---|---|---|
| Visibility polygon | 2 ms | 1.0 ms | **3.1 ms** | **5.5 ms** |
| Door change on the main thread | 24 ms | 15.7 ms | 6.0 ms | 12.0 ms |
| All polygons on scene load | 60 ms | 20.1 ms | 29.7 ms | 50.9 ms |
| Explored areas shown after a change | 250 ms | not measured | 48.2 ms | 86.6 ms |
| Light and vision masks on the GPU | 3 ms | **4.5 ms** | **3.2 ms** | 2.9 ms |

- Frame intervals are left out: over SSH every version, including the first, shows about 33 ms, although the first version holds 60 fps when started at the laptop. **The optimised version's frame rate on the laptop is still to be measured there.**
- The polygon p95 comes from scenes with only 10 samples, so it is their slowest sample. Medians were 0.4 to 0.8 ms. A likely cause is that the browser has not yet optimised code that now runs less often on the main thread; this is not confirmed.

**Native resolution.** GPU time per frame on the reference laptop at 2736 × 1824, p95 of the worst design-scale scene, before and after adding reduced resolution while moving and reuse of unchanged layers (section 7):

| Activity | Before | After |
|---|---|---|
| Pan | 19.4 ms | 10.5 ms |
| Zoom | 19.2 ms | 12.2 ms |
| Other players dragging tokens | 18.9 ms | 5.7 ms |
| Moving tokens that grant vision | 17.0 ms | 10.5 ms |
| Opening and closing doors | 5.8 ms | 17.0 ms |

Door frames did not become slower: a door is part of the map picture, so the one frame in which it changes redraws the map at full resolution. Whether such frames fall within the p95 varies between runs.

**Started at the laptop, native resolution.** With commit 7fe4b79 the frame interval was at most 17.1 ms at p95 in every design-scale activity, on a 60 Hz display. Milestone 1's frame budget is met on the reference laptop.

These results used a simulated 10,000 px map image and 16 token images of 128 px. Later runs use a 4096 px map image and 64 token images of 256 px, which is closer to real use, so compare them with care.

### Server measurements

`npm run load` on the development desktop (Ryzen 7 7700), 2026-12-31: 5 sessions of 1 DM, 8 players and 10 spectators on the demo scene. All 40 players dragged and drew at 20 Hz without pause, and each DM moved a token twice a second. Clients and server shared the machine, so there was no network delay.

| Metric | p95 |
|---|---|
| Committed DM action visible on other clients | 23 ms |
| Live drag movement visible on other clients | 18 ms |

The server used 35% of one CPU core and 132 MB of memory. The budgets of 100 ms and 200 ms assume a 50 ms round trip, which leaves room for these figures.

Not yet measured: the finished client on the reference laptop, other browsers, joining and scene switching over a 20 Mbps connection, and latency over a real network.

## 4. Architecture

```mermaid
flowchart LR
    subgraph Browser
        UI[UI panels<br/>Svelte] --> Store[Scene store]
        Store --> Canvas[Map renderer<br/>PixiJS]
        Store --> Net[Connection]
    end
    subgraph Server[Server process]
        WS[WebSocket gateway] --> Room[Session room<br/>one per campaign]
        HTTP[HTTP: app, invites,<br/>uploads, tiles]
        Room --> DB[(SQLite)]
        HTTP --> DB
        HTTP --> Files[(Asset files)]
    end
    Net <-->|commands, events| WS
    Browser -->|load, upload| HTTP
```

| Layer | Choice | Reason |
|---|---|---|
| Language | TypeScript throughout | Vision geometry, state changes and message types are written once |
| Server | Node.js LTS, Fastify, `ws` | Mature, small, sufficient for the scale. Node runs the TypeScript sources directly, without a build step |
| Storage | SQLite via `better-sqlite3`, plus files on disk | Nothing separate to run; backup is a directory copy |
| Image processing | `sharp` | Map tiling and re-encoding |
| Rendering | PixiJS | Batched GPU sprites with custom shaders and render targets for fog |
| UI | Svelte | Small runtime; panels only, never the canvas |
| Validation | Zod | One schema yields both runtime checks and types |

The repository is a workspace with three packages:

- `shared`: message schemas, permission rules, the state reducer, and vision geometry. No DOM or Node dependencies.
- `server`: gateway, rooms, persistence and assets.
- `client`: renderer, tools and UI.

### The shared reducer

All durable state changes go through one pure function in `shared`:

```ts
applyEvent(scene: SceneState, event: SceneEvent): SceneState
```

The server and every client apply the same events in the same order, so they reach the same state. Explored areas follow the same rule, although clients may finish computing them a few frames later (section 6). The server alone decides which events exist.

## 5. Real-time replication

Each client has one WebSocket. JSON is used for all messages; payloads at this scale are small, and it can be debugged in the browser. A binary format is worth adding only if profiling shows a need.

### Message classes

| Class | Examples | Ordered and stored | May be dropped |
|---|---|---|---|
| Command (client to server) | `token.move`, `scene.edit`, `scene.activate` | n/a | No |
| Event (server to clients) | `token.moved`, `door.toggled`, `item.hidden`, `scene.activated` | Yes, with sequence number | No |
| Transient (relayed) | drag previews, annotation points, measurements, pings | No | Yes |

### Command flow

1. The client assigns a command ID, applies the change locally and sends the command.
2. The server validates the schema, checks permission and rules, commits to SQLite, then broadcasts an event with the next sequence number of its stream.
3. The originating client matches the command ID and drops its local prediction in favour of the event.
4. If the command is rejected, only the originator is told, and it rolls the prediction back.

Everything one command changes reaches a client in a single message, so nobody sees half of it. The DM's edits to a scene are one command, `scene.edit`, which carries the scene events themselves; the server checks and then applies them.

A room processes commands one at a time. If two people move the same token, the later command wins.

### Event streams

Each client follows two streams, each with its own sequence numbers:

- the **campaign** stream: seats, grants, initiative, prefabs, settings and the active scene
- one **scene** stream: everything on that map

Players and spectators always follow the active scene. The DM follows whichever scene is open in the editor. Separate numbering means that DM edits to an inactive scene leave no gaps in what players receive.

### Live dragging

While a token is dragged, its position is sent as a transient message at 20 Hz, and receivers interpolate between positions. Dropping the token sends a `token.move` command with the path. Drag previews do not change fog or lighting: both update only when the move is committed, so nobody can scout by dragging a token around and cancelling.

The person dragging sees a straight line from where the token was, with its length. Pressing Shift or the right mouse button sets a corner, and the line becomes a route of straight segments with their total length. The token then moves along exactly that route: if a wall blocks a segment, the move is refused. Without corners, a player's move whose straight line is blocked follows the way the pointer went. Corners are not sent to others during the drag.

### Joining and reconnecting

- On connect, the client sends the server epoch, its current scene and the last sequence number it saw in each stream. The epoch is a random value generated at each server start.
- If the epoch and scene match and each gap is within that stream's last 1,000 events, the server replays the missing events. Otherwise it sends a full snapshot.
- The snapshot and later events share one connection, so nothing can fall between them.
- Every 30 seconds the server sends a checksum of scenes that have changed. A client whose copy differs asks for a snapshot.
- Unacknowledged commands are discarded on reconnect, and the user sees the authoritative state.

### Slow clients

The server checks each socket's send buffer. Above 64 KB it skips transient messages for that client. Above 4 MB it closes the connection, and the client reconnects and resynchronises. One slow client therefore cannot delay the others.

### Multiple maps

Exactly one scene per campaign is active. The DM has a scene list for creating, duplicating, reordering and deleting scenes, and can open and edit any of them without players noticing.

**Switching.** Activating a scene sends players and spectators its snapshot, and their view fades to black and shows the new scene as soon as the visible tiles have loaded. Drags and annotations in progress are cancelled. To avoid a wait, the DM can mark a scene as "up next": clients then fetch its low-resolution tiles in the background. This happens without any notice to players.

**What stays with a scene.** Token positions, exploration, doors, lights and revealed objects are all saved per scene, so returning to a map restores it as it was left.

**Moving the party.** Each scene has an arrival point. When activating a scene, the DM can bring selected tokens along; all granted tokens are preselected. They are placed around the arrival point and keep their identity, grants, attached lights and initiative entries. The move and the switch are one command, so players never see an intermediate state.

Initiative belongs to the campaign and continues across a switch. An entry whose token is on another map stays in the list without a map highlight.

## 6. Vision, lighting and fog of war

A point is visible to the party when some viewer has an unobstructed line to it **and** perceives enough light there. This section defines both halves, then how they are computed.

### Walls

A wall is a line segment of one of these types:

| Type | Blocks sight and light | Blocks player movement |
|---|---|---|
| Wall | Yes | Yes |
| Door, closed | Yes | Yes |
| Door, open | No | No |
| Window | No | Yes |

Walls are never drawn for players, since the map image already shows them. Doors appear as small markers. A secret door has no marker for players until the DM reveals it. Only the DM opens doors.

### Elevation

Every cell of the ground has a height, 0 unless the DM changes it. Tokens can be above the ground, for example when flying, and so can free-standing lights. All heights are in cells, like distances.

- A creature is as tall as its size, and its eyes are at the top. A Medium creature on level ground therefore looks from height 1. A light it carries shines from there too. A token that covers several cells stands on the highest.
- A free-standing light shines from one cell above the ground, plus its own height. An object that carries a light has it at the top, like a creature.
- **Ground at least as high as the eye blocks sight, like a wall.** What lies on it or behind it cannot be seen from there. Lower ground never blocks, so whoever is on a hill sees everything below. Light follows the same rule.
- **Creatures stand out above the ground.** A token whose top is higher than the eye is also visible if the straight line from the eye to its top is clear of the ground, although the ground it stands on is not. So a guard at the edge of a cliff is seen from below, and one further back is not. Enough light must reach it, which is decided in the same way.
- Walls, closed doors and secret doors reach up without limit, so nobody sees over them.
- Radii of sight, darkvision and light are measured on the map, without the difference in height.

The first rule is a simplification: in reality, the edge of a cliff also hides what is right below it, and low ground behind a hill can be partly visible. With it, what one viewer sees remains a polygon around its position, so that masks, exploration and caching work as they do without elevation. The exact line is only used for tokens, which are few.

### Light levels

There are three levels: **bright**, **low light** and **darkness**. Each scene has an ambient level, such as bright for daylight or darkness for a dungeon.

A light source has a bright radius and a larger low-light radius, both in cells, and can be switched on or off. It is either placed on the map or attached to a token, in which case it moves with the token. Walls block its light, so a torch does not light the next room.

The level at a point is the highest of the ambient level and every light reaching it. Lights do not add up: two overlapping low-light areas remain low light. This is the same in both rule sets.

A light attached to a hidden token or object is treated as off until its carrier is revealed, so that it does not give the carrier away. For a glow with no visible source, the DM places a free-standing light.

Only the DM can create, change or switch lights, including those attached to a player's token.

### Viewers and rule sets

The campaign has a default rule set, D&D 5e or Pathfinder 2e. Each scene either inherits it or overrides it. The DM can change either setting during play, and vision updates for everyone.

A viewer has these senses:

- **Sight radius**, in cells: how far it can see at all. Unlimited by default; zero means blind.
- **Darkvision radius**, in cells: none, a distance or unlimited.
- **Low-light vision**, yes or no. Used only by Pathfinder 2e.

The rule set decides what each sense does:

| Actual level | No special sense | 5e darkvision | PF2e low-light vision | PF2e darkvision |
|---|---|---|---|---|
| Bright | Bright | Bright | Bright | Bright |
| Low light | Low light | Bright | Bright | Bright |
| Darkness | Not visible | Low light, greyscale | Not visible | Bright, greyscale |

New viewers given darkvision start at 12 cells (60 ft) under 5e and unlimited under Pathfinder 2e. Senses are stored independently of the rule set, so switching back and forth loses nothing. Switching does not convert distances either; the DM is reminded to check them.

In code, a rule set is a lookup table in `shared`, read by both the CPU code and the shader. Adding another system means adding a table, provided it uses the same three light levels. Rule sets affect only what is visible. Game effects of dim light, such as concealment in Pathfinder, are left to the players and DM.

Where several viewers see the same point, the party gets the best result. One character's darkvision therefore benefits everyone's screen, which follows from the shared fog state (R1).

### What players see

| State | Map, revealed objects and doors | Tokens |
|---|---|---|
| Unexplored | Black | Not shown |
| Explored, not currently visible | Dark with a cool tint | Not shown |
| Visible through darkvision only | Greyscale, dimmed under 5e | Shown unless hidden |
| Visible, low light | Dimmed, in colour | Shown unless hidden |
| Visible, bright | Full brightness | Shown unless hidden |

An area in line of sight but in unrelieved darkness counts as not visible. A distant lit room is visible across a dark hall, as long as nothing blocks the line.

A token is drawn whole if its centre or any of four inset corner points is visible to the party. This avoids creatures being sliced by the fog edge. Viewers are always shown unless hidden.

The picture of a token can be drawn up to five times larger than the token, for art with wings or weapons that reach over the edge. This changes only the looks: cells, clicks, selection rings, vision and the points above follow the size of the token. Such tokens lie below the others, so that their wings cover nobody.

The visual difference between low light, darkvision and explored areas must be obvious at a glance. M1 includes checking this on real maps.

### Computing visibility polygons

Viewers and lights use the same algorithm, because both ask which points are reachable from an origin:

1. Walls are split where they cross, once per wall edit, because the sweep needs segments that meet only at their ends.
2. A bounding-box check picks the walls within the radius. At this scale a plain scan is fast enough without a spatial index.
   Edges between ground that blocks and ground that does not count as walls here. Which these are depends on the height of the eye, so there is one set of segments for each height of ground that is the lowest to block some viewer or light.
3. An angular sweep over their endpoints produces a visibility polygon in O(n log n).

Polygons are cached per origin. A token that both sees and carries a light needs only one polygon, clipped to each radius. A wall or door change recomputes only the origins that can see it: if no part of it lies in or on an origin's old polygon, nothing changes there. A change of height recomputes a polygon only if other ground blocks it now; painting the ground recomputes all. Changing the ambient level or switching a light needs no new polygons unless that light has none cached. Changing the rule set needs none at all, only new masks.

The sweep orders endpoints by an angle substitute built from basic arithmetic rather than trigonometric functions, whose results can differ between JavaScript engines. This keeps server and client results aligned.

### Combining light and vision

The GPU combines the polygons in two passes at half the screen resolution. They run when vision, lighting or the camera changes. Lights that are off-screen or no brighter than the ambient level are skipped, and viewers with identical senses shade each pixel only once. Covering only the screen, instead of the whole map, keeps edges sharp at every zoom level and memory use independent of map size:

1. **Light mask.** Clear to the ambient level, then draw each active light's polygon, keeping the highest value per pixel.
2. **Vision mask.** Draw each viewer's polygon. For each pixel, read the light mask, apply that viewer's senses through the rule-set table and keep the highest result. A second channel records the level without darkvision, which tells the final shader where to remove colour.

Token visibility and explored areas are calculated on the CPU from the same polygons, because the server has no GPU and reading results back from one is slow.

### Explored areas

Explored state is a bitmap per scene with 8 samples per grid cell side, capped at 2048 × 2048 samples (512 KB). While the scene is active, whatever becomes visible to the party is added to it, whether the cause is a move, a door, a light or a change in ambient level or rule set. Areas in darkness that nobody can perceive are not added. Only the viewers and lights that changed are processed.

For a committed move of a viewer or light-carrying token, visibility is sampled once per cell along the path. A carried light moves with each sample, so it also reveals areas to the other viewers as it passes.

Server and client both do this with the same shared code, so no fog data is sent during play. The bitmap travels only in snapshots, as run lengths.

A long move can need dozens of samples, which would not fit in one frame. The client therefore records exploration in a web worker, which follows the same events and returns the updated bitmap. The destination comes first and the path follows in slices. Each sample starts from the height of the ground there. Each queued sample uses the walls, ground and lights as they were when the move was committed, so a door closing in the meantime does not change the result.

The DM can reset exploration or reveal a whole scene. There is no manual fog brush.

## 7. Client rendering

Layers, bottom to top:

1. Map tiles
2. Edges between heights
3. Difficult terrain
4. Grid
5. Objects and door markers
6. Lighting and fog
7. Permanent drawings
8. Tokens
9. Walls, light sources, hidden items and notes (DM only)
10. Annotations, selection and measurement

- **Map tiles.** An 8192 × 8192 image takes 256 MB as an uncompressed texture, so maps are not loaded whole. On upload, the server cuts them into 512 px WebP tiles at several zoom levels. The client loads what the viewport needs and evicts the least recently used tiles.
- **Lighting and fog.** The light and vision masks (section 6) are drawn at half the screen resolution, and only when vision, lighting or the camera changes. One final shader pass combines the vision mask with the explored bitmap and softens the edges. Panning redraws the masks on the GPU but recomputes no polygons. Tokens are drawn above the fog, dimmed or greyed as a whole, so that they are never cut at its edge.
- **Layer reuse.** The map picture and the masks are kept as textures. The map is redrawn only when the camera, tiles, objects, walls or view role change, and the masks only when the camera or vision changes. Token movement and annotations reuse both.
- **Reduced resolution while moving.** On machines that need it, the map and masks are drawn with at most 1.5 million pixels while the camera moves, and sharply again 150 ms after it stops and all tiles have arrived. Tokens and annotations always keep full resolution. The client switches this on after three consecutive moving frames above 10 ms of GPU time, or above 25 ms between frames where the browser offers no GPU timing. It decides afresh when the window size changes.
- **Render on demand.** Frames are drawn only when something changes, which saves battery during long sessions.
- **UI isolation.** The canvas reads the scene store directly. Pointer movement never triggers a Svelte update.

### Views

| | DM | Player | Spectator |
|---|---|---|---|
| Lighting and fog | Translucent overlay, can be turned off | Full | Full, same as players |
| Hidden objects, tokens and secret doors | Shown and marked | Not shown | Not shown |
| Notes on the map | Shown | Not shown | Not shown |
| Health bars, hit points and AC | All tokens | Party members and granted tokens | Party members |
| Scene editing tools | Yes | No | No |
| Move tokens | All | Granted only, while movement is on | No |
| Scene list | Yes | No | No |
| Annotate | Yes | Yes | No |
| Initiative | Edit | View | View |

The DM can also preview the player view. All three views are the same application with different panels and tools.

The DM switches between two phases, Plan and Game. Game hides the tools, panels and fields that only serve to prepare a scene, and makes walls and windows unselectable so that they cannot be changed by accident. What comes up during play stays: tokens, lights, notes, doors, prefabs and scene switches. The phase only affects the interface. It is kept in the browser for each campaign, not on the server, so that a second device of the DM can prepare the next scene meanwhile.

Tools are icons in a bar at the left edge, and the options of the current tool are in a second bar beside it. Each panel is a bar of its own at the right edge, opened and closed separately with the icons there. If they do not all fit, they scroll sideways, so that part of the map always stays free. Bars are only as high as their contents. The selection panel hides while nothing is selected and returns with the next selection, unless the user has closed it. On screens up to 900 pixels wide, bars at the sides would leave too little of the map: they become rows at the top and bottom, and one panel is shown at a time.

## 8. Access control

### Invites

- On first start, the server prints a one-time link that claims the DM seat. A command prints a new one when needed.
- Optionally, the host sets a master password in the environment. It signs in as the DM of every campaign. After ten wrong attempts within a minute, the server refuses all attempts until the minute is over.
- The DM creates a named seat for each player and sends that player its invite link. Spectators share one link.
- The link carries a random 128-bit secret in the URL fragment, which browsers do not send in requests, so it stays out of proxy logs. The client posts it once and receives an `HttpOnly`, `SameSite=Strict` session cookie.
- The server stores only a hash of the secret, so a link can be shown only once.
- A player link works until it is replaced, so players can rejoin from another device. Replacing or revoking it ends that seat's sessions and closes its connections immediately.

### Permissions

The server checks every command. The client uses the same rules only to hide unavailable controls.

| Action | DM | Player | Spectator |
|---|---|---|---|
| Move or rotate a token | Any | If granted and movement is on | No |
| Draw annotations, fading or permanent | Yes | Yes | No |
| Erase permanent drawings | Any | Their own | No |
| Edit scenes, tokens, objects, walls, fog and prefabs | Yes | No | No |
| Hide or reveal anything | Yes | No | No |
| Ping a place or thing | Yes | No | No |
| Switch scenes, rule set or player movement | Yes | No | No |
| Open doors, switch lights, set ambient light | Yes | No | No |
| Change initiative in any way, including ending a turn | Yes | No | No |
| Manage seats, invites and grants | Yes | No | No |

A grant links one seat to one token. A token can have several controllers, and a player can control several tokens. Grants take effect immediately, including on a drag in progress.

Player moves that cross a movement-blocking segment are rejected. DM moves ignore walls.

### Player movement toggle

The DM has a single on/off switch for all player movement, always visible in the DM view and bound to a shortcut. It is a campaign setting, so it survives scene switches and restarts.

Turning it off takes effect immediately. Drags in progress snap back, and moves that reach the server afterwards are rejected. Players see a "Movement locked" indicator, and their tokens can no longer be picked up. Grants are kept, so turning movement back on restores the previous access. DM movement and player annotations are unaffected.

### Trust model

**Players are trusted not to inspect their client.** Clients receive the full active scene, including hidden tokens and objects, secret doors and the unfogged map; hiding them is purely visual. This removes server round trips from fog rendering and keeps the protocol simple.

The trust covers reading only. The server still enforces every write. Invite secrets and session data are never sent to other clients.

Moving to server-side hiding later would mean filtering events and snapshots per role. The room's single broadcast function is where that filter would go.

### Other protections

- The WebSocket handshake checks the `Origin` header.
- Commands are rate-limited per connection and limited in size.
- Only the DM can upload. Images are decoded and re-encoded, and SVG is refused. Imported campaigns hold images that are already converted, which are checked instead (section 10).
- Internet-facing servers should run behind a TLS reverse proxy such as Caddy.

## 9. Feature details

### Hidden objects and revealing

Objects are placed by the DM and have an image or icon, a position, a size and an optional name. They can carry a light. They do not block sight or movement; the DM adds walls where that is needed. Players cannot select, move or open them.

Objects, tokens and doors share one mechanism:

- Each has a hidden flag. New objects start hidden; new tokens and doors do not. A secret door is a door with this flag set.
- The DM reveals or hides items from a context menu or shortcut, one at a time or as a selection. A selection is one command, so everything appears together.
- Hidden items are drawn translucent with a marker in the DM view. In the player view they leave no trace, including in tooltips, selection and measurement.
- Revealing does not bypass fog. A revealed object appears once its area is explored, and a revealed token only while it is visible. The DM sees whether players can currently see the item.
- A newly revealed item in view pulses briefly so that players notice it.

An object may have a private DM note, which the player interface never displays.

### Stats of tokens

A token can have hit points with a maximum and temporary ones, AC, speed, Perception, and modifiers for saving throws. All of them are optional and only the DM changes them.

- They are there to be looked up. The program applies no rules to them: it rolls nothing, and speed limits no moves. The exception is damage, which takes temporary hit points first, and healing, which stops at the maximum. Both apply to all selected tokens.
- Which saving throws are shown follows the rule set. Those of the other one are kept, so switching loses nothing.
- A token with hit points and a maximum has a health bar. Pointing at it also shows its hit points and AC.
- A token can also have attributes, languages, skills with a modifier, actions with a description, weapons with an attack modifier and damage, and items with a quantity. Attributes are written as the rule set does, as scores in D&D and modifiers in Pathfinder, and are not converted. With Pathfinder rules, the remaining fields of its stat blocks are there too: level, traits, senses, other speeds, immunities, weaknesses, resistances, spells, the cost and traits of actions, and the traits of weapons. Like saving throws, they are kept but not shown with other rules. Perception is stored as a DC and shown as a modifier in Pathfinder, as printed there. All these fields are in folded sections of the DM's panel, and the player interface does not show them.
- Players and spectators see hit points and AC for party members, and players also for tokens granted to them. For other creatures nothing is shown. Like other hidden things, it is hidden on screen only (section 8).

In the Game phase, the selection panel shows a token as a stat block to read. Fields and groups without content are left out, and descriptions of actions unfold with a click. Only what changes during play can be edited: hit points, height, light and the quantities of items. Everything else is edited in the Plan phase, or for prefabs in their panel in both.

### Prefabs

A prefab is a token or object without a place, kept with the campaign to make copies of. The DM makes one in the Prefabs panel or from something on the map, and drags it onto any scene.

- It holds every field of the token or object and the light it carries. Made from a token on the map, it starts with full hit points.
- A copy is an ordinary token or object. Later changes to the prefab do not reach it, nor the other way round. Copies of tokens are numbered: "Goblin", "Goblin 2".
- Prefabs are part of the campaign state, so they are sent to all clients, but only the DM's interface shows them. A campaign can have at most 300, because they are stored and sent as a whole with it.

### Importing creatures

With Pathfinder rules, the DM can search creatures by name, trait and level in the Prefabs panel and save one as a prefab.

- The creatures come from the Pathfinder system for Foundry VTT on GitHub, which has a file for each. They belong to Paizo and are not part of this program or its Docker image: the server downloads them when a DM asks for it. All campaigns on the server share them.
- The download is converted once, and every creature checked against the schema for prefabs. References, rolls and shared texts in descriptions become plain text. Pictures of creatures are not taken over.
- The font with the icons for one to three actions, reactions and free actions comes with the same download. The icons stand next to the cost of actions and next to weapons. Without the font, there are only the words.
- They are kept in `creatures.sqlite`, apart from everything else, and left out of backups because they can be downloaded again. If a download fails, the creatures from the one before stay.
- The DM can choose the elite or weak version, which the server makes from the normal one when it is imported. The search then shows and compares the levels of that version. AC, attacks, DCs, saving throws, Perception, skills and the damage of Strikes change by 2, hit points by level. DCs in descriptions are changed too, except those of flat checks. Damage in descriptions and of spells is not: a note in front says how much more or less it is, because plain text does not reliably tell which of its rolls are meant.
- An imported prefab is an ordinary one. It names the book and its licence, and does not change when the creatures are downloaded again.

### Notes on the map

The DM can write short texts anywhere on the map, for example the DC of a lock next to its door. Notes are scene items like lights: they are stored, copied and exported with the scene, and do not snap to the grid. They have no hidden flag, because they are never shown to players. Like other hidden things, they are hidden on screen only (section 8). Their text grows with the map, but does not shrink below a readable size.

### Initiative tracker

The tracker is an ordered list of entries, a current entry and a round number. Only the DM operates it; players and spectators see it read-only. It does not restrict when players can move their tokens.

- An entry has a name, an initiative value, an optional linked token and a hidden flag.
- Entries sort by value, highest first. The DM can reorder ties.
- Advancing past the last entry starts the next round.
- Hidden entries appear only to the DM. When one is active, players see "DM's turn".
- The current entry's token is highlighted on the map if the viewer can see it.
- Deleting a token removes its entry. If that entry was current, the turn passes to the next one.

### Annotations

Annotations are freehand strokes that fade during the 15 seconds after the stroke ends, unless they are drawn to stay.

- They are transient messages: never stored, and not visible to people who join later.
- Points are batched at 20 Hz. Each batch carries its stroke ID, so a dropped batch leaves a straight segment instead of a broken stroke.
- A stroke with no new points for 2 seconds counts as finished.
- Each seat has its own colour. Annotations draw above fog.
- The DM can clear all drawings or mute a player's drawing.

**Permanent drawings.** The draw tool can also make drawings that stay. While being drawn, they are strokes like the others. When the stroke ends, the client leaves out points that make no visible difference and sends the line as a command (`drawing.add`). The server adds the seat and its colour.

- They are scene items: stored, copied and exported with the scene, and visible to everyone, even above fog. Tokens are drawn on top of them.
- A drawing is one item and is erased as a whole. Players can erase their own (`drawing.remove`), also while muted. The DM can erase, select and delete any.
- One drag of the DM's eraser removes either walls or drawings, whichever it touches first, so that erasing a drawing spares the walls below it.
- A stroke that is broken off, for example by a second finger or Esc, fades.

### Measurements

A measurement is a line with its length, shown while the pointer is held down. On a touchscreen the length is shown above the finger, or beside it at the top of the screen, so that the finger does not cover it.

- Everyone on the same scene sees it as it is drawn. It is a transient message at 20 Hz, like a drag.
- It disappears for everyone when it ends, including when the person measuring leaves, changes scene or is muted.
- Pressing Shift or the right mouse button sets a corner in the line, up to 100. The label shows the length of all segments together, and everyone sees the corners.
- Besides the line there are templates for areas of effect: a circle dragged from its centre, a square from corner to corner and a cone from its tip. The label shows the radius, side or length.
- Templates highlight the cells whose middle they cover. A cone is as wide as it is long in D&D 5e and a quarter circle in Pathfinder 2e.
- With snapping, sizes are whole cells. Squares start at cell corners; circles and cones at half cells. Directions stay free.
- Template sizes are straight distances. Only the line counts diagonals as the rule set does.
- Anyone can measure, but measurements by spectators and muted players stay on their own screen.

### Difficult terrain

The DM paints cells as difficult or greater difficult terrain, with a brush or as an area from corner to corner. Painting over a cell replaces its level, and "Normal" clears it.

- Entering a cell costs one cell more in difficult terrain and two more in greater difficult terrain. The extra is the same on diagonals, and leaving costs nothing. This holds for both rule sets, although only Pathfinder 2e has greater difficult terrain.
- A token larger than one cell pays for the worst cell it stands on after each step.
- Dragging a token or measuring a line shows the distance and, if terrain adds to it, the movement needed in brackets. Both matter, because ranges ignore terrain. Templates ignore it too.
- Nothing limits moves, since the program does not know how fast a creature is.
- Everyone sees terrain, below the fog. In the player view, cells that are not explored add nothing to a distance, which would give them away.
- It is part of the scene, not a set of items: runs of cells per row, at most 20,000. One event (`terrain.painted`) changes any number of cells. When the grid is adjusted, each new cell takes the level found at its middle, so it is best to set the grid first.

### Painting elevation

The DM paints heights like terrain, with a brush or as an area. Section 6 explains what they do to sight and light.

- Heights are multiples of half a cell, from -50 to 50. They are kept like terrain, as at most 10,000 runs, and changed by one event (`ground.painted`).
- Everyone sees where the ground rises, below the fog: a bright rim on the higher side and a shadow on the lower one. With the tool, the DM also sees colours for high and low ground, and the height of the cell under the pointer.
- The height of a token above the ground is a field of the token that only the DM changes. Everyone who sees the token sees the height below it. When the token moves, it keeps this height above the ground.
- Elevation neither stops moves nor adds to distances. The DM decides who can climb.

### Pings

The DM can ping a place, token, object or door to draw everyone's attention to it, with the ping tool or the right-click menu.

- Everyone on the same scene sees it for 4 seconds, above fog, in the colour of the DM's seat. It is a transient message (`map.ping`).
- A ping of a token, object or door puts a ring around it, which follows a token that moves. Elsewhere, rings spread from the place.
- If the DM pings something that players cannot see, only the place is marked, as if nothing were there.
- An arrow at the edge of the screen points to a ping outside it. The camera does not move by itself.

### Directed camera

Anyone can let the camera direct itself, for example on a shared screen at the table. It is a setting of the screen, not of the campaign, and is never sent to others.

- It keeps in view every token that players can currently see: party members and visible creatures, but nothing hidden. This holds for the DM too, so the DM's camera matches what matters to the players.
- It rests while all of these tokens are on the screen and clear of the panels. It moves when one leaves, or when they have come close enough together that the picture could be noticeably larger.
- It follows live drags by others, but holds still while the user's own pointer is dragging something or a wall is being drawn.
- Panning, zooming or fitting the map by hand turns it off.

### Grid

Positions are stored as continuous coordinates in cell units. Snapping is a client-side aid that can be set per scene and bypassed with a modifier key. Each scene sets its grid size in pixels, its offset and its distance per cell. The grid lines can be hidden per scene for everyone, for example when the picture has its own; snapping and measuring still work. When the DM adjusts size or offset, everything on the map keeps its place on the picture. If the number of cells changes, explored areas are reset.

## 10. Data model

| Table | Columns | Contents of `data` |
|---|---|---|
| `campaign` | id, data | name, active scene, next scene, rule set, player movement, grants, initiative, prefabs, scene list in order |
| `seat` | id, campaign, data, invite hash | name, role, colour, muted |
| `login` | cookie hash, seat, expiry | |
| `asset` | id (content hash), campaign, data | kind, name, dimensions, zoom levels |
| `scene` | id, campaign, data, explored bitmap | name, map, grid settings, terrain, elevation, ambient light, rule set override, arrival point |
| `item` | scene, kind, id, data | one wall, token, object or light with all its fields |

`data` is JSON in the same form as in memory. The server never queries by these fields, because a room keeps its whole state in memory. After a command it writes only the rows whose items changed.

SQLite runs in WAL mode. Each command commits before its event is broadcast. The explored bitmap is the exception: it is saved at most every 5 seconds and on shutdown, so a crash can lose a few seconds of exploration.

Tiles and images are named by content hash and served with permanent cache headers. The database and assets live in one data directory.

### Exported campaigns

The DM can export a campaign as a zip file and import it on any server.

- `campaign.json` holds a format version, the campaign with its seats, and the list of images. `scenes/<id>.json` holds a scene with its items and explored areas. `assets/` holds tiles and images as they are stored, because uploaded originals are not kept.
- Invites and logins are left out. The person importing becomes the DM of the new campaign.
- An import always creates a new campaign, with new IDs for the campaign, its scenes and its seats. It never changes an existing one. Any DM on the server can import.
- The file is not trusted. Everything in it is checked against a schema, only files that the image list calls for are read, and each must be a WebP image of tile size. An image whose ID already exists on the server is not replaced.
- Exports are streamed, and imports are kept on disk while they are read. The limit is 4 GB.

## 11. Testing

- **Vision:** unit tests for corners, touching walls, tokens on a wall line and doors, plus randomised comparison with a slow ray-casting reference.
- **Elevation:** views from below, above and the air, plus randomised comparison with a slow reference that follows each line over random hills.
- **Lighting:** a test for every combination of rule set, ambient level, light and sense, for lights blocked by walls, and for carried lights revealing areas along a path. CPU results are compared with rendered masks.
- **Reducer:** random event sequences applied in Node and in browsers must give identical state.
- **Permissions:** a test for every action and role combination in section 8, sent directly to the server, with player movement on and off.
- **Hidden items:** hidden objects, tokens and doors must not appear in the player or spectator interface, before or after scene switches and reconnects.
- **Scene switching:** switching during drags, disconnections and DM edits to another scene must leave every client on the right scene and state.
- **Replication:** simulated clients with latency, disconnections and stalled sockets must converge on the server's state.
- **End to end:** Playwright with DM, player and spectator browsers in one session.
- **Performance:** vision and rendering benchmarks on the design-scale scene, run on fixed hardware.

## 12. Milestones

| # | Deliverable | Done when |
|---|---|---|
| M1 | Rendering, vision and lighting prototype with both rule sets, no server | The design-scale scene meets the frame, vision and GPU budgets, and light levels are easy to tell apart |
| M2 | Rooms, event replication, persistence, reconnect, multiple scenes | Several clients converge after forced disconnections and scene switches |
| M3 | Seats, invites, grants, movement toggle and the three views | The permission test matrix passes |
| M4 | Map upload, tiling, scene list, editing of walls, lights, tokens and objects, hiding and revealing | A DM can prepare two scenes from images, switch between them and reveal a hidden object |
| M5 | Initiative and annotations | A full encounter can be run |
| M6 | Packaging, backup instructions, load test | A new host can install and run a session from the README |

M1 comes first because line of sight with lighting on weak hardware is the main technical risk.

## 13. Risks

| Risk | Mitigation |
|---|---|
| Vision is too slow with many walls and lights | Prove it on the reference laptop in M1; move the sweep to the exploration worker if needed |
| Party vision looks confusing when characters have different darkvision | Test with real scenes in M1; consider a per-player vision preview later |
| Drawing walls by hand is tedious | Chained segments and endpoint snapping in M4; consider importing map formats that include walls |
| Client state drifts from the server | Shared reducer, plus a periodic state checksum that triggers a new snapshot on mismatch |
| Hosts struggle with TLS and port forwarding | Document one reverse-proxy setup and one tunnel setup |

## 14. Decisions

| Decision | Alternative rejected | Consequence |
|---|---|---|
| Self-hosted, single process | Hosted service | No accounts, sharding or external services |
| Dynamic line of sight | Manual reveal | Maps need walls before play |
| Remember explored areas | Visible or black only | A bitmap must be stored per scene |
| Three light levels with darkvision | Fully lit scenes | Every light needs a visibility polygon, and scenes need light setup |
| Rule set per campaign with scene override | One fixed rule set | Vision reads a table instead of fixed rules |
| Darkvision is shared through party vision | Separate vision per player | Players without darkvision also see what it reveals |
| No cone lights or magical darkness in v1 | Include them | Some spells and lanterns need workarounds |
| One active scene for all players | Players on different maps | The party cannot be split across maps |
| One movement switch for all players | A switch per player | Restricting one player means removing their grant |
| Revealed objects stay visible in explored areas | Hide them when out of sight | Objects behave like part of the map; tokens do not |
| One initiative tracker per campaign | One per map | Turn order carries over when the map changes |
| Players only move granted tokens and annotate | Players open doors, carry out turns or switch lights | The DM handles every world interaction |
| Higher ground blocks sight as a whole | Exact lines over the ground | Fast and easy to predict; the foot of a cliff is visible from its top |
| Terrain shows what a move costs | Enforce it | The DM polices movement, as with turns |
| Walls stop player moves, not DM moves | No movement blocking | Moves are checked against walls on the server |
| Movement is not tied to turns | Only the current entry may move | The DM polices turn order |
| No fog brush, only reset and reveal all | Manual painting | Fog always follows vision |
| One invite per player, one shared by spectators | A single shared link | Players can be revoked individually |
| Trust players with full state | Filter on the server | Simple and fast, but hidden content can be inspected |
| Annotations fade unless drawn to stay | Only one of the two | Pointing things out leaves nothing to clean up |
| Square grid, optional snapping | Hex or gridless | Simple measurement |
| TypeScript server | Rust or Go | One implementation of vision and rules |
