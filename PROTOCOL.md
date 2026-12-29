# Companion contract 1.0.0

`GET /api/contract` returns the versioned relay command allowlist, envelope
schemas and identity/authority rules. It contains no room or authentication data.
The same allowlist is used by the command router. This is an experimental
contract, not a declaration that every connected game supports every command.
Additive fields remain compatible; clients ignore fields they do not understand.
Incompatible changes require a new major contract version. WebSocket framing
continues to use `protocol: 1`; it is distinct from the contract version.

## Connection and feature discovery

1. The native game connects to `/ws/host` and sends `host.hello` with its
   transport `capabilities` and optional `webApp` (`default` or `catalog`).
2. A phone connects to `/ws/client`, sends `client.join` with the displayed
   room code/name, and receives `client.joined`. Keep reconnect tokens private;
   they are not usernames or public room identifiers.
3. Use the game's `api.state.apiCapabilities` to decide which semantic commands
   are available. Transport features such as `rawPcmV1`, `audioCalibrationV1`,
   `captureTimestampsV1` and `p2pDataChannel` are separate from semantic game commands.
4. Render actual game state/events. A connection or positive command ACK is not
   proof that a song is already playing or a direct microphone route is working.

The game sets `companionViews:{enabled,default}` in `host.hello` or `host.views`.
Current games can publish just the selected view. A companion may send
`useDefaultView:true` when joining from a room-code form. With
`followHostView:true`, an unavailable or revoked view gets `join.use_default`
with `displayCode` and `view`. Open the base room URL and use the same
reconnect credentials within the grace period. A move out of Full releases
the phone microphone slot. Explicit links to allowed views continue to work
with older games that offer several views.

When the game advertises `managedCompanionRolesV1` in `host.hello.capabilities`,
the relay confirms support in `room.created` and `room.resumed`. When the game
reports `partyActive:true`, the relay assigns one phone as controller and joins
other phones as singers. Outside native Party, all phones keep shared controls.
The first connected phone becomes controller. The relay can promote a connected
singer when the controller leaves, and retains the controller's identity during
a game-directed view handoff. The controller can transfer control to another
connected phone. Both roles can use their own microphones in Full, participate
in Party, send song requests and wishes, and query `song.list`. Shared transport,
playlist editing, capacity changes, and roster administration require the
controller. A game without the capability keeps the shared-controller behavior.
Managed games can include `partyActive` in `game.state`. The Full companion
uses the game phase and assigned microphone slot to show participation tabs
during Party. `client.leave` explicitly leaves a managed room.

The relay assigns `role`, `slot`, and `playerId` to each connection. The room code
grants entry, so share it with intended guests. An HTTP adapter must authenticate
as a room participant or controller as required by its command. The public
contract endpoint grants no command authority.

When the host advertises `captureTimestampsV1`, `client.joined` also advertises
it. The relay preserves the optional `captureEndHostUs` (positive safe integer in
the host clock) and `captureEpoch` (positive unsigned 32-bit integer) as a pair on
singing PCM. Hosts advertising only `rawPcmV1` still receive the legacy frame. The relay
continues to derive the sender identity and slot from the joined connection.
A browser can supply a random `microphoneCalibrationId` on join. The relay
includes it only in the host's player snapshot for calibration lookup. It does
not replace the room's player identity or tokens.

Hosts that support all 24 phone microphone slots advertise `wideMicSlotsV1`
and request the capacity in `host.hello.maxPlayers`. The relay confirms the
limit in `room.created.maxPhoneMicSlots` and `room.resumed.maxPhoneMicSlots`.
A missing field means 12 slots. The relay also sends the limit to companions
in `client.joined` and `host.resumed`. Within that limit, `maxPlayers`
describes the room's current microphone capacity.
An authenticated host's Party microphone assignment can raise that capacity
to the highest assigned lane, within the negotiated limit.

## Commands, acknowledgements and reconnection

Send `{type:"control.command", protocol:1, commandId:42, command:"song.list",
args:{offset:0, limit:100}}`. Correlate the `ack` by `commandId` and requesting
player. `accepted:false` includes a reason; successful queries put their result
in `data`. The envelope schema is intentionally open to additive fields.
Command-specific arguments are defined by the native API implementation; this
reference does not introduce a second validator or silently coerce arguments.

`public/api-requests.js` supplies bounded pending requests, cancellation and
disconnect rejection. A timeout means the outcome is unknown. Do not replay
`start`, `skip`, or other mutations automatically. Request fresh state instead.
On host recovery the relay reconciles `api.state`, `continuous.state` and
`song.results` before resuming Party orchestration. The game owns advancement.

On phone disconnect or heartbeat expiry, the native host receives
`player.disconnected` with `roomId` and `playerId`. The player can still resume
with their token during the grace period. An authenticated resume refreshes the
host through `remote.players.snapshot`. If the grace period expires,
`player.left` removes the player.

## Catalog and performance identity

`song.list` accepts `offset`, `limit` (1..100) and, after the first page,
`snapshotId`. An accepted reply contains `{snapshotId,total,offset,songs}`.
Use one snapshot for the entire traversal; restart a changed traversal rather
than appending mismatched pages. `public/song-query.js` implements these checks.

Numeric `songId` values are snapshot-local. Persist `catalogKey`, not a number
or artist/title pair. Duplicate titles can refer to different files/voices.
After a rescan, map an identity only if it has exactly one current match. A
missing or ambiguous song is unavailable, not an invitation to choose another.
`playerId` is room-scoped; a mic slot may be reassigned. Capture participants at
song start. `songSeq` identifies a performance and `sessionSeq` a continuous
session. Duplicate/replayed results must not award points twice.

## Media, microphones and UI lifecycle

Use the existing authenticated preview/media routes; support ranges and stream
errors. Do not expose native filesystem paths, download songs, or cache private
media in a service worker. Stopping/aborting a song stops device playback and
invalidates pending recovery seeks. Position/lyrics/results come from the game,
not from an estimated duration countdown.

Hosts advertising `mediaCreditV1` honor `creditEnabled: true` in
`song.preview.request`. The host sends metadata immediately, then waits for
`song.preview.credit` with the same `requestId` and a positive `bytes` count
before sending payload. Credit counts raw bytes, with a maximum outstanding
window of 262144. Grant at least 32768 or the remaining file length, whichever
is smaller, to allow a chunk. Cancel and end messages need no credit.
Omitting `creditEnabled` keeps the original unpaced behavior.

Capture is resampled to mono 48 kHz on the phone. For the generated calibration
signal and optional PCM detector comparison, the following transport rules apply.
Only receiver-confirmed recent direct delivery stops duplicate server copies;
sequence numbers suppress duplicates and loss resumes fallback. Neither an
open signaling socket nor a local WebRTC connection alone proves delivery.
The game owns scoring and timing.

### Phone pitch and comparison

Normal microphones require `pitchRecoveryV1` and `captureTimestampsV1` in
addition to the native transport and pitch messaging capabilities. An assigned
phone starts the worker with `audio.pitch.debug`, `enabled: true`, `recovery: true`
and `compare: false`. It keeps just over five seconds of samples locally.
No microphone PCM is sent at startup, on connection loss or on worker failure.
Digital calibration uses generated UAC1 packets only.

The game schedules `audio.pitch.window` for the calibrated capture timestamp of
each beat. The worker runs CAMDF on exactly 2048 or 4096 samples and sends a
timestamped `audio.pitch.prepared`. The positive recovery token binds a reply to
one host request. The game checks the slot, singer, session, capture epoch,
sample count and requested end time. Missing replies are retried against the
same capture history. Each player's trace advances independently, with up to
two seconds to fill a missing beat before scoring moves on. Negative beats
-128 through -1 are timing probes. Beats -192 through -129 are meter windows
which also carry RMS and ungated choir pitch. Neither awards song points.

For live diagnostics, open the full client with `?view=full&pitchDebug=1`.
When the host advertises `pitchDebugV1`, an assigned microphone may send
`audio.pitch.debug` with boolean `enabled`. The relay supplies player and slot.
The game sends `audio.pitch.result` only for that microphone. The relay never
broadcasts or replays results. Reassignment and reconnect require new opt-in.

Timed results can include a private `alignment` snapshot. The game reports
`base`, current `shift`, correction `limit` and extra scoring `wait` in ms,
plus the number of usable `phrases` and `confidence` (0-100, the share of fit
weight within 60 ms of the best candidate). The `reviewed` counter tracks
opening beats checked again at the first confident offset. These extra
results carry `recheck: true` so they can be compared without resetting
the estimate history. This describes agreement with
the chart, not hardware timing accuracy. The adjustment lasts for this take
only. The browser has no microphone timing control. Playback drift remains
independent. Only the game scores the captured audio. With diagnostics on,
the game can defer line completion while the last replies are in flight.
It retries on subsequent frames without pausing playback or extending
the normal scoring deadline. The exclusive end beat belongs to the next
line or rest. A missing reply never removes points.

For timed input, the host may send an advance `audio.pitch.window` with
beat, count, targetEndUs, threshold and measureBoost for the assigned slot.
The worker uses the same host-clock microphone packet stamps as UAP1. It
echoes the requestId in `audio.pitch.prepared`.
Each request permits one reply. Rechecks and packet-boundary revisions for
the same beat can coexist and arrive in either order.
The host uses the reliable, ordered `usce-pitch-v1` channel on the microphone
peer connection when available. The receiver assigns negative
request IDs and binds replies to the original owner, slot and window.
The browser acknowledges each direct result with `audio.pitch.ack` and its
sequence number. The receiver tracks up to 64 outstanding messages per slot.
On channel closure or timeout (100 ms after send or the requested window end,
whichever is later), the host resends unanswered requests and unacknowledged
results through the relay. The relay uses positive request IDs and supplies
the owner, slot and requested length. Result sequences suppress duplicates
across both routes. Only host-requested windows with a recovery token can
score. Ordinary comparison reports are diagnostic.

Each result includes slot, playerId, per-slot seq, beat, count, timed, gate,
threshold, measureBoost, toneAbs, valid, recoverableTone, aboveHalf and peak.
The cursor consists of captureEpoch and exclusive endSample (modulo 2^32).
Timed reads carry targetEndUs and snapped (the receiver accepted a packet
boundary before the next packet arrived). If a preview is missing or the
window changed, the host may request the final coordinates, including snapped,
without disclosing the reference decision. The host holds the diagnostic
reference until a match or up to one second from the request. This comparison
timeout is independent of the two-second scoring deadline.
Each player advances as soon as their own input is available.
The bounded queue also flushes on overflow, FIFO fallback and song end.
preparedMatch indicates an identical independent reply. An accompanying
replyWaitMs (0 to 1000 inclusive) means it arrived after the first check,
even if both checks fell in the same millisecond. FIFO reads carry missingPackets, a
nine-bit mask of inserted silent packets, newest first. The phone selects
timed windows using the final target and integer interpolation before checking
the reference cursor. FIFO reads use the cursor directly. No phone playback
position is needed.

For each window, hash and tail start at zero and accumulate the unsigned
16-bit sample patterns in order, multiplying the previous accumulator by 31
and 65599 respectively before adding each sample, modulo 2^32. The worker
retains about 5.46 seconds of in-memory audio, reconstructs the packet gate
and compares the selected samples and decisions. It reports unmatched windows and sequence gaps
separately. No second microphone stream or debug recording is created.

## Scope of follow-up integrations

### Phone team formation

The optional draft uses `partyFormationV1`, advertised to the game in
`room.created` and `room.resumed`. The game opens it with
`party.formation.open`, a fresh `lobbyId`, a `requestId`, and independent
`maxTeams`, `maxPlayersPerTeam` (up to 24 each) and `maxParticipants` (up
to 576) caps. `maxParticipants` limits roster entries, independent of
simultaneous microphone availability. The optional `minTeams:1` allows
a single active team and participant. The default is two. Without an open draft, classic
desktop seat claims use `party.seats` snapshots of up to 576 seats and
continue to use the desktop's stable `seatId` for each claim. Joining
from the companion requests a game microphone. Once a claim is confirmed,
the same claim can update phone microphone intent. A seat can include a
`phoneMic` boolean to publish the current intent.

The relay sends `party.formation.state` to the game and phones. It
contains `lobbyId`, `revision`, `status`, `hostPlayerId`, the caps,
`teams:[{id,name}]`, and
`participants:[{playerId,name,connected,spectator,teamId,phoneMic}]`.
Clients include the current `lobbyId`, `revision`, and an opaque
`requestId` with each action. `party.formation.join` chooses player or
spectator and optionally asks to use that phone's mic.
`party.formation.team` changes only the sender's own assignment or mic
choice. The first player to join becomes organizer. With
`formTeamsTogether:true` in the open request, an initial lobby starts
with up to two named teams and joining assigns an available team.
A singer can use `party.formation.name` with `join:true` and no
`teamId` to create and join a new team in one action. Existing team
renames and `party.formation.ready` require the organizer. The game can move organizer duties to a
connected lobby member with `party.formation.transfer`, including an
explicitly chosen spectator, without enrolling them as a singer.

The host can publish up to 48 round options. For hide_lyrics, hide_notes,
mute_music and mute_vocals, an optional companion key ending in `_coverage`
sets the percentage of eligible lines when that effect is drawn. The original
field sets the chance per song. Both use the same organizer-only option command.
A nonpositive chance disables coverage editing, preserving the previous value.
Hosts without these extra keys retain the single control.

An optional native `roundSchema:{label,options:[{key,label,default,values:[{value,label}],maximum?}]}`
advertises defaults for the Custom round. A formation snapshot includes this
schema and `roundDefaults`, a map of option keys to integer values. The
organizer can edit one value with `party.formation.option` and its `key` and
`value`. If an edit crosses a paired range, the relay adjusts the other
endpoint to the nearest allowed compatible value or rejects the edit if none
exists. Organizer transfer preserves the room's choices.
The first organizer of a new self-service lobby can receive
`offerPreferences:true` and restore values that are still supported
using an initial `party.formation.option` action with a `values` map.

Ready freezes edits and sends the game a draft `party.formation.ready`
with `lobbyId`, `requestId`, `revision`, `hostPlayerId`, and
`teams:[{id,name,players:[{playerId,name,phoneMic}]}]`. Empty teams and
spectators are omitted. The draft includes `roundDefaults` when a schema was
provided. The game verifies and imports this draft before
answering with `party.formation.result` and the same `lobbyId` and
`requestId`, `accepted` and an optional `reason`. The relay sends a
private `party.formation.ack` for actions. Ready succeeds only after a
matching accepted result, otherwise the draft returns to editing.
The game closes the draft with `party.formation.close` when done.
A valid open from the authenticated host with a fresh ID replaces any previous
draft still held by the relay. The old draft's pending confirmation is rejected
and its ID cannot be reused.

Between completed rounds a game that sees `partyRosterEditV1` can open
a separate formation with `betweenRounds:{organizer,teams:[{id,name,
localCount,players:[{playerId,phoneMic}]}]}`. The relay seeds the lobby
from those teams and checks phone members against the active room. Team
IDs and names of existing teams stay fixed. When the game sets
`betweenRounds.allowNewTeams` to true, new teams get fresh IDs.
Ready omits empty teams. Phone members can change their teams, choose
spectator, or join the next round; the organizer can remove a
disconnected member with `party.formation.remove` and `targetPlayerId`.
The Ready draft flags `betweenRounds:true`, includes local-only singers
in team counts, retires empty teams, and checks the minimum active team
count. Existing round results and retired teams' final standings are
preserved by the game. The game closes the edit lobby before the next
round begins. The game can set `betweenRounds.micOnly:true` for a
pre-round edit of the committed roster. Only each singer's own microphone
intent can change in this edit, with an organizer confirming the result.

The game can advertise next-round signup with
`party.formation.availability {status,playerIds}`. Status is `waiting`,
`available`, or `closed`. The game lists the currently committed phone
participants. The relay sends each phone the status, a revision and
whether it is eligible to sign up. Eligible guests can send
`party.formation.request` with that revision and a request ID when signup
is available. The relay forwards the request with the authenticated
`playerId`. Only the game opens the between-round editor. It returns
`party.formation.request.result {playerId,requestId,accepted,reason?}`
and the relay acknowledges the requesting phone. After the editor
opens, the requesting guest sends the normal `party.formation.join`
action. The existing roster is unchanged until the game accepts the
confirmed draft.

### Private Party quizzes

Host room creation and resume advertise support with `partyQuizV1: true`.
The relay returns `party.quiz.ack` with `quizId`, `phase`, and
`accepted` after applying the current phase. The host keeps clue
metadata hidden until it receives an accepted open acknowledgement.

The host opens a quiz by sending `party.quiz.state` with a unique, opaque
`quizId`, `phase: "open"`, `fields` (artist, title, or both), eligible
stable `eligiblePlayerIds`, and `remainingMs` (1-60000). The host sends open
before publishing any clue media or metadata. Later open packets can shorten
the deadline. A resume or replay cannot extend it. Phones receive only their
own eligibility and locked fields, with no answers until the host reveals.

In typing mode an eligible phone may submit `party.quiz.guess` with `quizId`, `requestId`,
and `fields` containing one or both unlocked answer strings. The relay
supplies the authenticated `playerId` and monotonic `elapsedMs` within the
60-second window. It ignores handset identity and time fields. The host
judges the answer and replies privately with `party.quiz.result`,
`quizId`, `requestId`, `targetPlayerId`, and `lockedFields` (possibly
empty). Locks survive a resume under the same stable identity. Reusing a
request ID cannot award points twice.

With `partyQuizBuzzerV1` the host can open with `turn: 0`. The first
eligible `party.quiz.buzz` with the current `quizId`, `turn` and a
`requestId` is forwarded with the authenticated player ID. The host
pauses the clue and sends another open with the next turn number,
`answerPlayerId` and up to 20000 ms to answer. Only this player can
submit one guess carrying that turn. The game scores at the paused
clue time. Submission or timeout resumes the clue on the next turn
without an owner and with the remaining clue time. Only the previous
answerer must wait seven seconds to buzz again. Views contain `turn`,
`paused`, personal `answering` and `cooldownMs`, never the owner's ID.
A repeated open in the same turn cannot extend its deadline.

The host can send `phase: "closed"`` to stop new guesses while accepting
results for submissions already forwarded. It sends `phase: "reveal"` with
an `answer` containing artist and title for public display, or
`phase: "clear"` to remove a revealed or void quiz. It clears before opening
the next quiz. While a quiz is open or closed, the relay drops song metadata
and denies media requests in that room. Existing catalog data downloaded
before opening is outside this boundary. The host still owns playback,
scoring, and on-screen redaction.

Queue-provider adapters translate into these semantic commands and must retain
catalog/performance identity. They belong in usrelay, not a new HTTP server in
USCE. Browser-only singing needs a shared parser/scoring engine or an explicitly
defined headless native host; it cannot infer authoritative scores in this relay.
No music acquisition, external catalog or USDB/download API is provided.

### Audience rounds and reactions

Rooms advertise `partyAudienceV1` to the game. The game opens one window at a
time using `party.audience.state` with `phase: "open"`, an opaque `id`, a
`kind` (`vote`, `tap`, `reaction`, or `challenge`), team or singer labels in
`targets`, the performing phone IDs in `performing`, and `durationMs`.
The relay starts its own deadline and freezes spectator eligibility for votes,
taps, and challenges. Participants in any connected companion view can send
ordinary reactions, including performers and late arrivals.

Phones render their private `party.audience.state` window if eligible.
They submit `party.audience.action` with the exact window ID, zero-based
`target`, increasing `sequence`, and (for a reaction) `reaction` equal to
`heart`, `thumb`, or `clap`. Reconnecting keeps the same ballot and limits.
Vote and challenge attempts receive a private `party.audience.ack`.

The game receives cumulative `party.audience.result` counts for these rounds.
For ordinary reactions, `burst` totals reaction deltas across all targets and
`bursts` reports those deltas per target as `{target, reaction, count}` entries.
Ordinary reactions accept short bursts of up to five taps per participant and
refill one tap per 125 ms. The relay batches reaction and cheer visuals over
32 ms when possible.
The relay closes on its deadline or on a matching native close and
sends `closed: true`. Votes also close as soon as every eligible spectator has
completed a ballot, or immediately if no one is eligible. Only spectators
connected when voting opens are eligible. If they disconnect during the
vote, their place is reserved until the deadline. Phones show a countdown for
votes, taps and challenges and clear without revealing other ballots.
Hosts may opt into ranked awards with `medals:true` on a vote. Each accepted
tap assigns the next medal to a distinct target (3, 2, 1 points). With two
teams only gold is awarded, even if the host requests medals. A private
state with ordered `awards` indices precedes each acknowledgement. Rejoins
keep the same ballot. The result includes `medalMax` (three times the number
of participating voters). Without this flag the original single vote remains.
Hosts own standings and score weights. The game decides whether
a challenge trigger reached the targeted lyric phrase in time. Host loss
closes scored vote, tap and challenge windows. Reaction and cheer controls
stay visible but suspended. An authenticated host resumes the same unexpired
window after replaying the matching singing or paused song sequence. The
original deadline and per-player limits still apply. The relay does not replay
taps from the disconnected interval.

Relays advertising `partyCheerV1` on room creation and resumption also support
the `cheer` kind. A cheer window may last up to 24 hours, and the game closes
it when singing ends. Participants in every connected companion view can
cheer, including performers. Eligibility updates when players join, leave,
or switch companion views. Each accepted cheer uses a reaction and a target,
with a 160 ms minimum interval per player. The most recent accepted cheer
supports its target for four seconds, replacing any previous target.

Cheer results report the number of active supporters per target in `counts`,
the current number of eligible participants in `eligibleCount`, and reaction
deltas in `bursts` as `{target, reaction, count}` entries. Results update when
the window opens, cheers arrive, eligibility changes, or support expires.

## Device music source

During playback, the game can include `audioSource` (`audio` or `instrumental`)
in `song.started` and `score.snapshot`. A change within one performance
switches the file at the current song position. It does not restart the
performance or change microphone timing. For songs with both tracks, `vocalsPercent`
sets the original track gain from 0 to 100 percent, with the remainder
going to the instrumental. With `canPreloadMix` on `song.started`, a phone can preload both files
for this song ID and sequence when the game reports a valid percentage,
including 0 and 100. Older relays allow both only during a partial mix. If the second decoder is unavailable or the field is missing,
play the dominant track indicated by `audioSource`.

For this mode, the phone supplies `songSeq` and `audioSource` to
`/api/game-audio` alongside the usual room and song IDs. The relay forwards
them in `song.preview.request` only for the current performance and source.
The game resolves the file locally. Older games and song selection previews
continue to use the catalog source without these extra fields.

## Direct library and media transfers

A game advertising `peerMediaV1` accepts an ordered WebRTC data channel
named `usce-media-v1`. The relay binds `p2p.*` signalling with
`purpose: "media"` to the joined player and attempt. The host starts sealed
and waits for the relay's `media.sealed` state. Sealing a quiz tears down
direct access. Reconnecting clients negotiate again.

Use credited `song.preview.*` messages for `song-list` (one JSON query page),
`song-cover`, `song-preview` and `game-audio`. The game resolves song IDs
locally. The browser retries a failed list query through the normal API and
resumes partial audio through HTTP only when the range matches the missing bytes.
