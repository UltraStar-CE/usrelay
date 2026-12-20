# Room-preserving deployment on usdx.at

Use a root-owned /opt/usrelay outside the website. Keep the existing service
user, environment, port and writable avatar directory. The listener needs
Node 22 and a loopback reverse proxy. Keep the normal server.js entry point
for single-version development.

## Install once

1. Stage the reviewed archive in /opt/usrelay/releases/REVISION using its full
   40-character Git commit ID. Include package.json, server.js, the root
   modules and public/. Never modify an existing version. Run the tests on
   the same revision and verify the archive before activation.
2. Install rolling.mjs under /opt/usrelay, relay-rollout with mode 0755 there,
   and write the revision with a newline to /opt/usrelay/current. Keep these
   files and release directories writable only by root. Check the new service
   separately on a spare loopback port with USDX_PORT before switching.
3. Install usdx-rolling.conf under /etc/systemd/system/usdx.service.d/ and run
   systemctl daemon-reload. The legacy process is still serving rooms.
   Run /opt/usrelay/relay-rollout bootstrap. Exit 75 means defer and retry.
   If a cold start fails, restore the previous drop-in, reload systemd and
   recover the prior service. Never force a restart with companions connected.
   Bootstrap checks the legacy live player lists twice, three seconds apart.
   Legacy cannot report disconnected phones in their reconnect window.
   A host without companions may reconnect with a new room code.

## Update or roll back

Stage a new archive as in step 1. Run /opt/usrelay/relay-rollout activate REVISION.
Use the previous revision to roll back. Never replace the live directory or
restart the unit for an ordinary deployment. The listener imports a fresh
module graph and switches new games to it. An import failure leaves the
previous version active. Sessions stick to their original handlers until
room removal, including the host reconnect window. The listener shares the
join rate limiter and checks display code uniqueness across versions.

The health endpoint reports the active revision, total and occupied room counts and number
of draining versions. Keep old directories until the listener recycles.
New page loads get current assets, so preserve wire compatibility with draining
rooms. Existing browser tabs are not asked to reload. New and old versions
share a Node process, so this protects against planned deployments, not a
process crash, machine restart or incompatible protocol changes.

Changes to the listener itself require an idle recycle. Install the tested
listener and run /opt/usrelay/relay-rollout recycle. It refuses to proceed if
health is unavailable or any version has companions connected or awaiting
reconnection. Host-only rooms are ignored for recycling. The process checks again
before exiting. Systemd starts it with the current release. This also frees
the ES module cache. Do not send signals directly or use systemctl restart.
