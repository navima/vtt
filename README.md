# VTT

Self-hosted virtual tabletop with shared fog of war, dynamic light and line of sight. One DM, their players and any number of spectators share a battle map in the browser. Light and vision follow D&D 5e or Pathfinder 2e rules.

The design and its reasons are in [docs/design.md](docs/design.md).

## Install and run

Needs [Node.js](https://nodejs.org) 24 or later.

```sh
npm install
npm run build
npm start
```

The server prints a link. Open it to become the DM. It works once; `npm start -- dm-link` prints a new one, for example for a second device.

Players need a browser with WebGL 2. Tested with Microsoft Edge.

### Settings

Set these as environment variables:

| Variable | Default | Meaning |
|---|---|---|
| `VTT_PORT` | `3000` | Port to listen on |
| `VTT_HOST` | `0.0.0.0` | Network address to listen on |
| `VTT_DATA` | `data` in this directory | Where everything is stored |
| `VTT_PUBLIC_URL` | guessed from the network | Address players use, such as `https://vtt.example.org`. Needed behind a proxy, a tunnel or Docker |
| `VTT_DM_PASSWORD` | none | Whoever enters this on the start page becomes the DM of every campaign. Choose a long one. Changing it does not end existing logins |

### Docker

```sh
docker run -d --name vtt -p 3000:3000 -v vtt-data:/data -e VTT_PUBLIC_URL=http://192.168.1.20:3000 ghcr.io/navima/vtt
docker logs vtt     # shows the DM link
```

Replace the address with the one players use to reach your computer. The image is published from `main`; version tags such as `v1.2.3` also publish `1.2.3`. To build it yourself, run `docker build -t vtt .`.

### Playing over the internet

Do not expose the server without encryption. Either of these provides it:

- **Reverse proxy.** Forward ports 80 and 443 to your computer, point a domain at it and run [Caddy](https://caddyserver.com) with this `Caddyfile`. It obtains the certificate by itself.

  ```
  vtt.example.org {
      reverse_proxy 127.0.0.1:3000
  }
  ```

- **Tunnel.** Needs neither a domain nor open ports. With [cloudflared](https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/) installed, `cloudflared tunnel --url http://127.0.0.1:3000` prints a public address, which changes on every start.

In both cases, start the server with `VTT_PUBLIC_URL` set to the public address and `VTT_HOST=127.0.0.1`.

### Backups

```sh
npm start -- backup path/to/empty/directory
```

Imported prefabs are included, but not the downloaded creatures, which can be downloaded again.

This also works while the server runs. To restore, stop the server and use the copy as the data directory. With Docker, run `docker exec vtt node packages/server/src/main.ts backup /data/backup-1`, then `docker cp vtt:/data/backup-1 .`.

### Moving a campaign

In the DM's "Campaign" panel, **Export** saves the campaign as a zip file: scenes, explored areas, images, seats, token grants, initiative and prefabs. **Import…** adds such a file as a new campaign, on the same or another server, and makes you its DM. Existing campaigns are not changed. Invite links and logins are not in the file, so create new links for the players under "People". The file contains hidden things and DM notes.

### More campaigns

`npm start -- create "Name"` creates another campaign and prints its DM link. `npm start -- help` lists all commands.

## Preparing and running a game

Tools are in the bar on the left: first those for looking and showing, below them those that change the map. Point at an icon to see its name and key. If a tool has options, they appear in a second bar next to it. The icons on the right open and close the panels: Selection, Initiative, Scene, Campaign, People and Prefabs. Any number of them can be open side by side. Selection is only visible while something is selected; close it to keep it away. Players and spectators only have Initiative. On a small screen, the tools are at the bottom, the panel icons at the top, and one panel is open at a time.

1. **People:** enter a player's name and send them the link that appears. Create a link for spectators if you want any.
2. **Scene:** choose "New from image…". Set the cell size and offset until the grid matches the picture, then the ambient light.
3. Draw the **walls** (W) from corner to corner. Doors and windows are types of wall. Corners snap to the grid and to other walls; turn off Snap, or hold Alt, to place them freely.
4. Place **tokens** (T). For each character, turn on "Party member", set its senses and choose who may move it. Hit points, AC, speed, Perception and saving throws are optional, and so are the attributes, languages, skills, actions, weapons and items in the sections below them. With Pathfinder rules, there are fields for everything in a stat block. Only you see these sections. With a maximum of hit points, a token gets a health bar. Players see the bar, hit points and AC of party members and of tokens they may move, not of other creatures. If the art reaches over the edge of the token, like the wings of a dragon, raise "Picture scale" until the circle in the picture fits the ring around the selected token.
5. Place **lights** (L) and **objects** (O). Objects start hidden; press H to reveal them. For creatures and things you need more than once, open the **prefabs** (B): make a token or object there, or select one on the map and save it from that panel, then drag its picture onto the map as often as you like. Prefabs belong to the campaign, so they are there on every scene. With Pathfinder rules, **Import creature…** in that panel searches over 6,000 published creatures by name, trait and level. Choose "Weak" or "Elite" there to get that version of a creature. The server downloads them from GitHub the first time, about 140 MB, together with the icons for actions and reactions.
6. Write **notes** (A) on the map, such as the DC of a lock or trap. Players never see them. Drag a note to move it, click it to change the text.
7. Mark difficult **terrain** (G) with the brush, or as an area from corner to corner. Players see it where they have explored.
8. Set the **elevation** (Z) of hills, balconies and pits, in cells. Creatures cannot see onto ground as high as their eyes or higher, or past it, and light does not reach it either. For creatures that fly, set "Height above the ground" after selecting the token.
9. Press **Activate** to take everyone there. Party tokens can come along to the arrival point.

Once everything is ready, switch from **Plan** to **Game** at the top. This hides what is only needed to prepare: the wall, terrain, elevation and object tools with their keys, the Campaign panel, and settings such as the grid, scene details, token senses and who moves a token. A selected token becomes a compact stat block without empty fields, where only hit points, item quantities, height and light can be changed; click an action to read its description. It also protects walls and windows: they cannot be selected or erased, and doors cannot be deleted. Doors, tokens, hit points, lights, notes, prefabs and activating scenes work as before. Players do not notice the switch, and each campaign remembers it in your browser.

Players do not see what you do on a scene that is not active. "Player view" shows you what they see.

Hidden things are hidden on screen only. A player who inspects the program in their browser can find them.

### Controls

| Input | Action |
|---|---|
| Drag a token | Move it. Alt bypasses snapping |
| Shift or right-click while dragging a token | Set a corner. The token moves in straight lines from corner to corner, and the distance is that of the whole route |
| Drag or measure a line over difficult terrain | Shows the distance, and in brackets the movement it takes |
| Shift or right-click while measuring a line | Set a corner. The distance is that of the whole line |
| Drag the map, or right-drag anywhere | Pan |
| Wheel, F | Zoom, show the whole map |
| C | Directed camera on or off: pans and zooms as needed to keep all tokens that players can see on the screen. Panning or zooming yourself turns it off |
| V, D, R | Move, draw, measure. Others see drawings and measurements. Drawings fade within 15 seconds, or stay on the map if you choose Permanent. Measure also has circle, square and cone templates |
| X | Eraser: click a permanent drawing, or drag across several. Esc during the drag keeps them. Players can erase only their own |
| Q, E | Rotate the selected token |
| Esc | End the current action, then the tool, then the selection |

On a touchscreen:

| Gesture | Action |
|---|---|
| Tap, drag with one finger | Like clicking and dragging with the mouse |
| Two fingers | Pan and zoom with any tool. Also takes back a drag in progress |
| Hold | Menu for the DM, name of a token or object for others |

Buttons for rotating, turning off snapping, ending a wall and selecting several things appear on devices with a touchscreen. When drawing walls, each segment ends where you lift the finger.

For the DM:

| Input | Action |
|---|---|
| Click a door or light | Open or close, switch on or off |
| Click a token, object, note or permanent drawing, Shift-click anything | Select |
| Shift-drag on the map | Select an area |
| Right-click | Menu |
| P | Ping: click a place, token, object or door to draw everyone's attention to it. Also in the right-click menu. Those who have it off the screen see an arrow pointing to it |
| W, T, O, L, A | Wall, token, object, light, note |
| G | Terrain: difficult costs one cell more to enter, greater difficult two. "Normal" removes it |
| Z | Elevation: give the ground a height, with the brush or as an area. Colours show what is high (orange) and low (blue); point at a cell to see its height |
| X | In the Plan phase, the eraser also removes walls, doors and windows. One drag erases either walls or drawings, whichever it touches first |
| B | Prefabs: drag one onto the map to place a copy. Alt bypasses snapping, Esc cancels |
| Enter an amount, then Damage or Heal | Changes the hit points of all selected tokens that have any. Temporary hit points go first |
| H, Delete | Hide or reveal, delete the selection |
| M | Player movement on or off |
| N | Next turn |

## Development

```sh
npm run dev      # server and client with live reload, at http://localhost:5173
npm test         # unit and server tests
npm run check    # type check
npm run smoke    # rendering tests in a browser
npm run e2e      # a session with DM, player and spectator in three browsers
npm run load     # 5 sessions of 19 clients against one server, 20 seconds
npm run bench    # rendering benchmark, about 35 seconds
```

Browser tests and benchmarks use an installed Microsoft Edge. `/sandbox` shows generated test scenes with timings, without using the server's data.

- `packages/shared`: state, rules, line of sight, exploration and messages. Used by both sides.
- `packages/server`: sessions, storage, images and the command line. Node runs the TypeScript directly.
- `packages/client`: map canvas, panels and benchmark.

### Benchmark

Close other programs first, and run one benchmark at a time. Results are also written to `test-results/bench.json`. Start it on the machine itself: over SSH, the frame interval is not meaningful.

```sh
npm run bench -- --size=2736x1824      # use another window size than 1920x1080
npm run bench -- --motion=full         # keep full resolution while the camera moves
npm run bench -- --cpu=4               # slow the CPU down four times
npm run bench -- --adapter=0,112526    # use a specific graphics adapter
```

On Windows, adapter IDs are the `AdapterLuid` values under `HKLM\SOFTWARE\Microsoft\DirectX`. They change after a restart. The first line of the output names the adapter that was used.
