# Remote printing

Use case: the printer is attached to a Mac (or another local device) and an authorized user submits a
job from a different computer, phone, website or external service.

**Remote printing is disabled by default.** OpenPrint never exposes an unauthenticated printer
endpoint to the internet. The default daemon binds `127.0.0.1` and requires a Bearer token.

## Recommended topology

```text
Remote application / phone / agent
        │  HTTPS + Bearer/allowlist (private network)
        ▼
Private tunnel (Tailscale, WireGuard, SSH port-forward) or authenticated reverse proxy
        │  127.0.0.1:8732 or tailnet address with daemon remote mode
        ▼
Local OpenPrint daemon (openprint serve)
        │  BLE GATT
        ▼
Thermal printer
```

Preferred options:

1. **Tailscale (or similar private mesh).** Run the daemon on the printer host with
   `--host <tailscale-ip>` only when remote mode is explicitly enabled. Only devices in your tailnet
   can reach it; keep the Bearer token required.
2. **SSH port forwarding.** Keep the daemon on `127.0.0.1`. From the remote machine:
   `ssh -L 8732:127.0.0.1:8732 user@printer-host`. The remote application then talks to its own
   `http://127.0.0.1:8732`.
3. **Authenticated reverse proxy / tunnel** with TLS, access control, request-size limits and rate
   limiting in front of the daemon.

Do **not** port-forward the daemon directly on a public interface or bind it to `0.0.0.0` without an
explicit remote opt-in and additional network controls.

## Enabling remote mode

The daemon's remote mode requires both configuration and an explicit flag (see `docs/api.md` and
`docs/security.md` for exact flags and config keys):

- Remote/network bind is refused unless explicitly requested (CLI flag + config).
- A non-empty, high-entropy Bearer token is mandatory; the daemon generates one if missing and prints
  it once on startup.
- CORS remains restricted; browser origins must be listed/allowlisted. Non-browser clients are not
  subject to CORS, which is why token auth and network isolation matter.
- Request body, upload, page, raster and paper limits still apply.
- Optionally require job approval (`require_approval` in daemon config): remote submissions wait for a
  human decision on the host instead of transmitting immediately.

## Tokens and device registration

- **API token:** generated/loaded from `~/.config/openprint/config.json`, sent as
  `Authorization: Bearer <token>`. Rotate by editing config and restarting the daemon. Store it in
  the client's secret manager; never embed it in public web pages.
- **Device registration:** the printer host's config records the default BLE device/profile. Connect
  once from the host (`openprint connect --device <name>`); remote clients submit jobs to that host
  rather than scanning BLE themselves.
- **Trusted application allowlists:** front the daemon with a proxy that enforces client identity
  (Tailscale ACLs, mTLS, or an allowlist of tokens/origins), or use one daemon per team/device with
  separate tokens distributed through your secret manager. Job metadata records the source label you
  send; do not treat it as authentication.

## Job queue and approval mode

Remote submissions go through the same queue as local jobs. With approval mode enabled:

- remote jobs are created in a waiting state and surfaced through events/job endpoints,
- a local user approves or cancels before transmission,
- local CLI/browser jobs on the host may be configured to bypass approval.

If you do not need interactive approval, keep the printer host on a trusted private network and use
the Bearer token as the authorization boundary.

## Webhook integrations

The automation engine can expose webhook triggers (`POST /v1/webhooks/:id` with the webhook secret or
Bearer token). Use this pattern for CI/CD or monitoring:

```bash
curl -X POST "https://printer-host.example.ts.net/v1/webhooks/deploy-finished" \
  -H "Authorization: Bearer $OPENPRINT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"service":"api","status":"success","commit":"abc1234"}'
```

The rule behind the webhook decides what to print (template, text, generated content), enforces paper
budgets/quiet hours/rate limits, and records an automation history entry. See
[docs/automation.md](docs/automation.md).

## Client examples

Remote clients use the same REST API as local ones, changing only the base URL and token. Multipart
upload example:

```bash
curl -X POST "$OPENPRINT_URL/v1/print/pdf" \
  -H "Authorization: Bearer $OPENPRINT_TOKEN" \
  -F "file=@report.pdf" \
  -F "mode=reflow" \
  -F "pages=1-2"
```

Status and job polling:

```bash
curl -H "Authorization: Bearer $OPENPRINT_TOKEN" "$OPENPRINT_URL/v1/printer/status"
curl -H "Authorization: Bearer $OPENPRINT_TOKEN" "$OPENPRINT_URL/v1/jobs"
```

Stream progress with SSE (`GET /v1/events`) or WebSocket (`GET /v1/ws`). See [docs/api.md](docs/api.md).

## Failure modes and safety

- If the tunnel is down, clients receive connection errors; jobs are not queued on the remote side.
- If the printer disconnects mid-job, the job fails with a transport error; the user must resubmit.
- If the printer host sleeps, the daemon stops; run it as a launchd/systemd service with sleep
  prevention if unattended printing is required.
- Rate limits, paper budgets and quiet hours apply to automated/remote traffic.
- Logs and history stay on the printer host. Do not enable content retention on shared hosts if
  documents are sensitive; captured packet logs include plain raster content by design (documented in
  the security guide).
