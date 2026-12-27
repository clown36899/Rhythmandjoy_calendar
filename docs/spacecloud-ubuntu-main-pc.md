# Ubuntu Main PC For SpaceCloud/Naver Automation

This document records the Ubuntu mini PC setup used to move the browser automation role away from the Mac.

## Stable Rollback Baseline

Before productized multi-customer sync/admin-panel work, the known working
Ubuntu mini PC automation state was tagged as:

```text
stable/ubuntu-mini-pc-working-20260714
```

Use that tag if the new productized runner work must be abandoned and the
current single-business Rhythmjoy automation needs to be restored.

## Roles

- Cafe24 remains the server/source-of-truth layer: email ingestion, DB ledger, DB-backed public schedule, and Aligo SMS env.
- The Ubuntu mini PC is the browser automation terminal: it reads the DB queue and applies Naver/SpaceCloud UI changes through Chrome/Playwright.
- The Mac setup remains the rollback path. Do not delete the Mac launch agent unless the user explicitly asks.

## Tested Ubuntu Device

- SSH: `kiosk-j@172.30.1.13`
- OS: Ubuntu 24.04
- CPU: Intel Celeron J4005, 2 cores
- RAM: 8 GB
- Disk: about 116 GB root disk, about 94 GB free after setup
- Kiosk Chrome: still runs separately with profile `/home/kiosk-j/.config/kiosk-chrome-profile`
- Automation Chrome profile: `/home/kiosk-j/.spacecloud-automation`
- Remote control tunnel: Ubuntu opens a reverse SSH tunnel to Cafe24 on Cafe24-local `127.0.0.1:22013`

## Installed Packages

The package source was repaired to include `main universe restricted multiverse` for `noble`, `noble-updates`, `noble-backports`, and `noble-security`.

Installed:

- `git`
- `curl`
- `nodejs`
- `npm`
- `xvfb`

Repo-local dependency:

```bash
cd ~/Rhythmjoy_calendar
npm install playwright
```

## Files Required On Ubuntu

```text
/home/kiosk-j/Rhythmjoy_calendar
/home/kiosk-j/.ssh/swingenjoy_cafe24_ed25519
/home/kiosk-j/.ssh/swingenjoy_cafe24_ed25519.pub
/home/kiosk-j/.rhythmjoy-ingestion.env
/home/kiosk-j/.spacecloud-automation
/home/kiosk-j/rhythmjoy-logs/spacecloud-watch
/home/kiosk-j/bin/rhythmjoy-sync-logs-to-cafe24.sh
```

The Cafe24 SSH key is required because `tools/spacecloud-watch.mjs` reads and mutates the server DB queue through SSH scripts.

The local env file is used for Telegram notification settings. Aligo SMS values remain on Cafe24 and are loaded from the server env during SMS sends.

Telegram state-change deduplication is stored durably at:

```text
/home/kiosk-j/rhythmjoy-logs/spacecloud-watch/notify-state.json
```

The service installer copies the old repo-local state once when this file is missing. State updates use an atomic temporary-file rename, so a restart or deployment cannot leave a half-written JSON file that causes repeated messages.

### Login expiry reminders

From 2026-09-12, the existing watcher sends one combined Telegram reminder per
Korean calendar date, beginning five dates before the recorded cookie expiry and
continuing until the expiry instant. The first eligible watcher cycle sends it;
there is no separate scheduler or Mac dependency. Both Naver and SpaceCloud are
included when eligible. A platform entering the window after that day's message
is included the next day.

Only a `ready` screen check with a currently observed, readable primary cookie
and explicit expiry qualifies. An old diagnostic expiry, unknown expiry, failed
check or logged-out session cannot produce a forecast. Re-login/cookie renewal
automatically moves the reminder window. Cookie expiry is a recorded estimate;
server-side rejection may still happen earlier and uses the existing immediate
login-required alert.

The `system:session-expiry` entry in the existing durable notification file stores
the successful KST-date signature. Repeated/cached checks and service restarts
cannot resend that date. Failed delivery is retried no faster than every five
minutes; preview and disabled Telegram runs do not consume the daily allowance.
Outage/recovery state entries and reservation/SMS queues retain their existing
ownership and behavior. See [the policy decision](decisions/2026-09-12-session-expiry-reminders.md).

### Naver reservation phone access

The watcher records successful phone lookups from normal Naver confirmation SMS
processing. If an exact booking can be read and the phone is unavailable, it
sends a 🚨 Telegram alert requesting SmartPlace identity verification and
repeats it every 30 minutes until a real lookup succeeds. During this period,
each unsent affected reservation gets a separate 🚨 alert when its start is
within the configured urgent window (default 180 minutes, Korea time), even
if the next SMS retry is later. A ✅ recovery notice summarizes sent, skipped
and unresolved confirmations. Lookup recovery alone does not prove delivery.
The normal SMS worker retains its retry schedule and final send checks. If no
phone lookup has succeeded within 24 hours of the last success or the start of
monitoring, it sends a separate notice to check access. This is an observation
window because Naver does not document whether the booking API renews access.
A successful lookup resets both notices. The timestamps and deduplication use
the existing notification file and survive restarts. The watcher does not open
extra bookings to keep access active.

## Validation Commands

Run from the Ubuntu device:

```bash
cd ~/Rhythmjoy_calendar

node tools/spacecloud-watch.mjs notify-test \
  --env-file /home/kiosk-j/.rhythmjoy-ingestion.env \
  --profile-dir /home/kiosk-j/.spacecloud-automation \
  --work-dir /home/kiosk-j/rhythmjoy-logs/spacecloud-watch

node tools/spacecloud-watch.mjs sms-test \
  --to 01048017180 \
  --sms-test-source naver \
  --env-file /home/kiosk-j/.rhythmjoy-ingestion.env \
  --profile-dir /home/kiosk-j/.spacecloud-automation \
  --work-dir /home/kiosk-j/rhythmjoy-logs/spacecloud-watch \
  --json

xvfb-run -a node tools/spacecloud-watch.mjs once \
  --env-file /home/kiosk-j/.rhythmjoy-ingestion.env \
  --profile-dir /home/kiosk-j/.spacecloud-automation \
  --work-dir /home/kiosk-j/rhythmjoy-logs/spacecloud-watch \
  --no-telegram \
  --json
```

## Service

Install the user service without enabling it:

```bash
cd ~/Rhythmjoy_calendar
bash ops/install-ubuntu-spacecloud-watch.sh
```

For SpaceCloud NOW / Naver immediate-booking operation, install the watcher with the faster duplicate-resolution mode:

```bash
cd ~/Rhythmjoy_calendar
SPACE_CLOUD_WATCH_NOW_MODE=1 \
SPACE_CLOUD_WATCH_INTERVAL_SECONDS=30 \
SPACE_CLOUD_WATCH_URGENT_INTERVAL_SECONDS=15 \
SPACE_CLOUD_WATCH_URGENT_COOLDOWN_SECONDS=300 \
SPACE_CLOUD_WATCH_NAVER_BLOCK_LIMIT_PER_CYCLE=2 \
SPACE_CLOUD_WATCH_RESTORE_GRACE_SECONDS=45 \
bash ops/install-ubuntu-spacecloud-watch.sh
```

Enable only after both Naver and SpaceCloud are logged in inside `/home/kiosk-j/.spacecloud-automation`:

```bash
systemctl --user enable --now rhythmjoy-spacecloud-watch.service
```

Check logs:

```bash
journalctl --user -u rhythmjoy-spacecloud-watch.service -n 80 --no-pager
```

Stop Ubuntu automation:

```bash
systemctl --user disable --now rhythmjoy-spacecloud-watch.service
```

## Remote Control Through Cafe24

The mini PC should not expose SSH directly to the public internet. It keeps an outbound reverse tunnel to Cafe24 instead:

```text
Ubuntu localhost:22 -> Cafe24 127.0.0.1:22013
```

Install or repair the tunnel from the Ubuntu device:

```bash
CAFE24_CONTROL_PUB_KEY="$(cat /path/to/cafe24-control-key.pub)" \
  bash ops/setup-ubuntu-remote-control.sh
```

The Cafe24 control key lives on Cafe24 at:

```text
/root/.ssh/rhythmjoy_ubuntu_control_ed25519
```

After the tunnel is up, control the mini PC from Cafe24:

```bash
ssh -i /root/.ssh/rhythmjoy_ubuntu_control_ed25519 \
  -p 22013 \
  kiosk-j@127.0.0.1
```

Check the tunnel and watcher from Cafe24:

```bash
ssh -i /root/.ssh/rhythmjoy_ubuntu_control_ed25519 \
  -p 22013 \
  kiosk-j@127.0.0.1 \
  'systemctl --user is-active rhythmjoy-spacecloud-watch.service; systemctl --user is-active kiosk-chrome.service'
```

Services installed on Ubuntu:

```text
rhythmjoy-reverse-ssh.service
rhythmjoy-log-sync.timer
rhythmjoy-log-sync.service
```

## Network Reliability

The production mini PC currently has no usable Ethernet link, so Wi-Fi is the
only route to Cafe24. Disable NetworkManager Wi-Fi power saving on that active
connection; the setting is persistent across reconnects and reboots:

```bash
bash ops/configure-ubuntu-wifi-reliability.sh --check
sudo bash ops/configure-ubuntu-wifi-reliability.sh --apply
```

Run `--apply` from the Ubuntu desktop or with `sudo`, because an SSH session may
not have PolicyKit authority to change the connection. The script uses
`nmcli device reapply` and does not deliberately disconnect the only network
path. If the driver cannot apply the live change, it saves the persistent
profile setting and asks for one controlled local reconnect.

The browser watcher classifies SSH failures at the SSH process boundary rather
than matching arbitrary exception text. A short route loss keeps the watcher
alive, leaves queued work in the DB ledger, and skips DB-dependent audits until
the connection returns. Only an outage lasting at least 60 seconds sends a
connection warning; recovery then resumes the queue in source order. A fatal
process error exits nonzero so systemd performs the restart described by the
notification.

## Logs And Monitoring

The durable work state is on Cafe24:

- `rhythmjoy_spacecloud_tasks`: platform action queue and results
- `rhythmjoy_sms_deliveries`: Aligo SMS delivery records
- email event tables used by the importer: raw reservation/cancellation source records

The detailed browser execution logs are generated on the Ubuntu mini PC, then synced to Cafe24 every 5 minutes under:

```text
/home/clown313python/rhythmjoy_ops/runtime/ubuntu-mini-pc
```

Useful files there:

```text
synced-at.txt
systemd/spacecloud-watch.active
systemd/kiosk-chrome.active
systemd/reverse-ssh.active
spacecloud-watch/watcher-journal.log
spacecloud-watch/runs.jsonl
processes.txt
```

## Mac Rollback

The Mac launch agent is the rollback path. Re-enable it from the Mac repo:

```bash
cd /Users/inteyeo/Rhythmjoy_calendar
bash ops/install-spacecloud-watch.sh
```

Do not run Mac and Ubuntu watchers at the same time after login. They share the same DB queue and can race on the same task.

## Notes

- The Ubuntu watcher should run through `xvfb-run` so the automation browser does not interrupt the kiosk display.
- The installer default interval is 60 seconds. The current production NOW-mode service uses 10 seconds with every per-cycle platform limit set to 1; keep those exact values when reinstalling so a deploy does not silently change operating cadence.
- Login is still required once on the Ubuntu automation Chrome profile for Naver and SpaceCloud.
- A Playwright `Page crashed`/browser disconnect is not treated as proof of logout. Session checks and both admin/customer platform audits defer their alert and audit write, recreate the private browser context, and immediately retry. Only an actual login page produces the manual-login message; a browser read failure that remains after recovery is labeled as an inspection failure.
