# UltraStar Relay

UltraStar Relay connects phones and browsers to a running
[UltraStar Community Edition (USCE)](https://github.com/UltraStar-CE/USCE) game.
USCE owns the song library, playback, pitch detection, scoring, and song
transitions. The relay serves the companion and connects it to the game.

## Join a game

1. In USCE, enable the relay in Options > Network. Open the room link shown by
   the game, or enter its room code in the companion.
2. The room link opens the view selected in the game: **Full client**,
   **Catalog**, or **Radio**. If the game switches views, the companion
   follows using the same room identity. Older games may offer more than one view.
3. In Party, choose **Join a team** or **Watch and cheer** when teams open.
   The phone microphone is optional. During a round, **Join next round**
   queues a signup on this phone until the game opens team changes.
4. To use the phone as a microphone in the Full client, request it on your
   team or choose an available slot in Mic. Once assigned, press **Start Mic**
   and grant microphone access. Slots occupied by local mics stay unavailable.

Use a current USCE release or build from [USCE main](https://github.com/UltraStar-CE/USCE).
Controls depend on the capabilities the running game advertises. The game
includes the native relay client and audio receiver. Players need a browser and
the room link.

### Companion views

- **Full client** provides phone microphones, remote controls, song browsing,
  and Party features. Controllers can save singer names, difficulty and photo
  references in their browser for reuse. Photos remain on the relay where they
  were uploaded. Game administration is available through the optional Admin
  tab. In native Party, supported games use a single controller. The first
  connected phone gets control, and another connected phone takes over if it
  leaves. Outside Party, connected phones share controls. Phone and connection
  preferences are in Settings.
- **Catalog** browses and searches the game's song library. Likes, performance
  requests, and text-only song wishes serve different purposes. Wishes never
  add songs to the game library or playback queue.
- **Radio** presents the native game's lyrics, including multiple voices, and
  optional native scores. Press **Enable music** to start device playback.
  Pause, previous/next, fullscreen and wake lock depend on the game and browser.
  Radio does not claim a microphone slot.

Install Relay or Catalog from the browser's **Install app** or **Add to Home
Screen** menu. Installation requires HTTPS, except on localhost for development,
and still requires a network connection. Permissions, saved profiles, and recovery
data are scoped to the browser and site.

### Party requests and recovery

When the game opens team setup, choose **Join as a singer**. In the
phone-led setup you can switch teams or create your own team. Joining
uses a game microphone by default. From the Full client you can request
your phone as a mic after joining. The game assigns microphones before
the round. If you arrive during play, choose **Join next round**. Keep the
companion open and it will open team signup when the game reaches the next
break. The organizer confirms the roster. When the game enters Party, every
connected companion switches to Party automatically, including Catalog and
Radio. Players can join teams from any view. Phone mic assignment remains a
Full client feature. The game restores the regular views when Party ends.

A performance request can be voted on or withdrawn independently of a song like.
Requests start in insertion order, and controllers can reorder them. With native
continuous playback set to Manual player setup, controllers can see **Up Next**
and confirm the game's player setup from the companion when supported. The game
still decides when playback starts. Optional session awards use native results
and are scoped to the current room.

Controllers can **Save queue** to their browser and explicitly **Restore saved
queue** into an empty, idle request list after reconnecting to a room. Restore
keeps finished items finished and requires a decision for interrupted or
uncertain performances. It does not start playback. Unattended server-side
recovery is tracked in [#2](https://github.com/UltraStar-CE/usrelay/issues/2).

## Host the relay

For live updates on usdx.at, follow [the rolling deployment guide](ops/README.md).
Use the guarded rollout command so existing rooms keep their relay version.

Requires Node.js 20 or newer. There are no npm runtime dependencies.

```sh
npm start
```

Open `http://localhost:8080` on the host for local development. The default bind
address is `0.0.0.0:8080`. Override it with `USDX_BIND` and `USDX_PORT`.

For browser microphone use on phones, serve the application over HTTPS and
forward WebSocket upgrades for `/ws/host` and `/ws/client`. If
`ultrastar.at` and `usdx.at` should share rooms, route both names to the same
relay process and serve a valid certificate for each. Active room state is held
in memory, so separate processes have separate rooms. Browser storage and
microphone permissions remain separate for each domain.

Phones detect pitch locally. The game requests timestamped windows over WebRTC
and retries unanswered requests through the relay. The phone displays
**Direct** or **Relay**. Ordinary singing never streams microphone audio.
Digital calibration sends a generated signal. The optional `pitchDebug=1`
comparison sends microphone audio to the game as well, including over the relay
when necessary. See [the protocol](PROTOCOL.md#phone-pitch-and-comparison).
Configure ICE with `USDX_ICE_SERVERS` on the relay and `USCE_RAW_AUDIO_ICE` on
the game when the deployment needs custom STUN or TURN servers.

### Monitoring fallback traffic

Set `USDX_DEBUG_TOKEN` and send `Authorization: Bearer <token>` to
`GET /debug/media` over HTTPS. This endpoint requires the token even over
loopback. It returns active transfers, rejected requests, cumulative byte
counts and approximately five-second rates for base64 media input and HTTP
media output. These counters exclude PCM, controls, WebRTC and protocol overhead.

Fallback media has a 48 Mbit/s budget across the relay process and 12 Mbit/s
per room, measured against base64 size. Within those limits previews use at
most 12/4 Mbit/s and artwork 4/1 Mbit/s (global/room), with short bursts.
Two of four relay transfer slots per room are reserved for game music.
Older hosts without flow control can only be paced on HTTP output. Their
transfers are cancelled if pending output exceeds 2 MiB per stream.

## Development

```sh
npm test
node --check server.js
node --check public/app.js
```

See [PROTOCOL.md](PROTOCOL.md) for transport, capability discovery and native
command details. Provider integrations can use
[`public/request-adapter.js`](public/request-adapter.js) with authenticated room
sessions, exact native catalog keys, and stable provider event IDs. Concrete
transports are tracked in [#13](https://github.com/UltraStar-CE/usrelay/issues/13).

Automated tests exercise the protocol and browser lifecycle with simulated
clients. See [#16](https://github.com/UltraStar-CE/usrelay/issues/16) for
remaining device and deployment checks.

## Connection indicator

Full, Catalog and Radio try a direct connection to the game for song lists,
covers, previews and music. The Media badge indicates the media route.
Microphone audio has its own connection. Room membership, playback commands
and signalling still use the server.

Direct media needs a compatible game and native library, WebRTC and an active
updated service worker over HTTPS or localhost. An older worker can stay
active until all tabs for the site close. The app leaves running games alone.
If the direct path fails, media falls back to the relay.
