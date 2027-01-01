# @xns-cloud/relayer-mcp

[![npm version](https://img.shields.io/npm/v/@xns-cloud/relayer-mcp)](https://www.npmjs.com/package/@xns-cloud/relayer-mcp)
[![license](https://img.shields.io/npm/l/@xns-cloud/relayer-mcp)](./LICENSE)
[![node](https://img.shields.io/node/v/@xns-cloud/relayer-mcp)](https://nodejs.org/)

Cloud storage for AI agents, S3-compatible. XNS Flow: $12 per TB a month, every read free. This is the XNS Relayer MCP, the MCP server for [XNS](https://xns.tech) that runs on your own machine. Provides 23 tools that let an AI agent set up the Relayer, the small gateway that runs on your own machine or on a cloud server, manage it day to day, and work with the buckets and files stored through it, over stdio.

In Claude Code, run these two lines in a terminal:

```bash
claude plugin marketplace add xns-cloud/xns-plugin
claude plugin install xns-relayer@xns
```

then say: set up XNS storage

For any other MCP client, run the server with npx:

```bash
npx @xns-cloud/relayer-mcp@latest
```

**Pricing:** XNS has two plans, and the assistant asks which one you want.

- XNS Flow: $12.00 per TB per month (1 TB = 1024 GB). Unlimited downloads. No request fees. 30-day minimum retention, no early-delete fee. Downloads are unlimited for ordinary use. If one account's traffic ever puts service to other customers at risk, we'll contact you and may limit it.
- XNS Hold: $6.00 per TB per month (1 TB = 1024 GB), with a 100 GB free tier for new accounts. Downloads are free up to 1x the data you store each month. 30-day minimum retention, no early-delete fee.

Choose XNS Flow for data you read often, such as AI agents and RAG. Choose XNS Hold for backups, archives and trying XNS out. See [xns.tech/pricing](https://xns.tech/pricing) for pricing and [xns.tech/ai-agent-storage](https://xns.tech/ai-agent-storage) for XNS Flow.

## Requirements

On Ubuntu 24.04 or Debian 12, one command sets up everything:

```bash
curl -fsSL 'https://releases.xns.tech/relayer/install.sh?src=github' | sh
```

The script installs Docker Engine and the compose plugin, adds you to the `docker` group, starts the Relayer in `/opt/xns-relayer`, and waits for the dashboard at `http://localhost:8888`. If Claude Code is present, it also installs Node.js 24 when Node is missing or older and registers this MCP. Log out and back in afterward so the `docker` group applies. On macOS or Windows it installs nothing and points you to Docker Desktop.

Without the script, the MCP needs:

- **Node.js 24+** — see [Installing Node.js 24](#installing-nodejs-24).
- **Docker, running** — on a Mac or on Windows, [Docker Desktop](https://docs.docker.com/desktop/). On Linux, Docker Engine with the compose plugin, and your user in the `docker` group. It has to be on the same machine that runs the MCP: `install_relayer` refuses when the Docker daemon is on another one (see [Remote Docker hosts](#remote-docker-hosts)).
- **git, for Claude Code only** — it fetches the plugin with it.

The Relayer's files go in `xns-relayer` in your home folder on a Mac or on Windows. On Linux they go in `/opt/xns-relayer` when you can write there, else in `~/xns-relayer`. To use another folder, give `install_relayer` an `install_path`.

### Installing Node.js 24

**Mac or Windows:** install it from <https://nodejs.org/en/download>, then open your AI client again.

**Linux:** Ubuntu's default apt repository only ships Node 18, which is too old. Two ways to get Node 24:

**nvm** (recommended — no root required):

```bash
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
\. "$HOME/.nvm/nvm.sh" && nvm install 24
```

**NodeSource** (system-wide): follow <https://github.com/nodesource/distributions#installation-instructions>.

If you start the MCP on an older Node, it exits immediately with this same guidance instead of a dependency stack trace.

## Environment

The Relayer runs as a Docker container and persists its data in a Docker volume. If the MCP is running inside an ephemeral environment (a sandbox container, a CI runner, or a throwaway VM), any installation performed there will be lost when that environment exits. `check_prerequisites` detects this automatically and reports it as a warning with a concrete next step — it never blocks the flow.

**If your environment is ephemeral**, run the MCP on a persistent Docker host instead (install Node.js 24 there and point your MCP client at it). Alternatively, hand the install step to a human operator on the target machine and continue onboarding from `check_relayer_health` onwards.

## Install

On Ubuntu 24.04 or Debian 12, one command installs the Relayer and registers this MCP when Claude Code is present:

```bash
curl -fsSL 'https://releases.xns.tech/relayer/install.sh?src=github' | sh
```

When Claude Code is present, the script also registers this server with it.

On any other system, put the [requirements](#requirements) in place and set your client up as shown below. There is nothing else to install: npx fetches the package on demand.

Prefer a page with copy buttons? [xns.tech/start](https://xns.tech/start) has the steps for Claude Code, Claude Desktop, other clients and a Linux server. The same steps are below, in [Use with Claude](#use-with-claude).

## Use with Claude

The [start page](https://xns.tech/start) shows these steps for each client.

### Claude Code

Run these two lines in a terminal:

```bash
claude plugin marketplace add xns-cloud/xns-plugin
claude plugin install xns-relayer@xns
```

Or register the server by hand:

```bash
claude mcp add --scope user relayer -- npx @xns-cloud/relayer-mcp@latest
```

### Claude Desktop

On a Mac or on Windows, [download the desktop file](https://github.com/xns-cloud/relayer-mcp/releases/latest/download/relayer-mcp.mcpb), drag it onto the Claude Desktop window and choose Install. It needs Docker on this machine.

Or add this to your `claude_desktop_config.json`, then start Claude Desktop again. It is the same on macOS, Windows and Linux.

```json
{
  "mcpServers": {
    "relayer": {
      "command": "npx",
      "args": ["@xns-cloud/relayer-mcp@latest"]
    }
  }
}
```

### Other clients

Use the settings above. This is where they go:

| Client | Where the settings go |
|---|---|
| Cursor | `.cursor/mcp.json` in the project, or `~/.cursor/mcp.json` for every project |
| Devin Desktop (formerly Windsurf) | `.devin/mcp_config.json` in the project, or the Customize page, then MCPs, then open the config file |
| Cline | Choose MCP Servers, then Configure, then Configure MCP Servers |

## Tools

| # | Tool | Purpose |
|---|------|---------|
| 1 | `check_prerequisites` | Verify Docker (local or remote), the compose plugin, Docker socket access (when it is denied, whether the `docker` group membership is missing or not yet live), ports (8888, 9000, 9443), an existing installation, free disk (10 GB on the Docker root and the install directory), the root mount's propagation for the Docker daemon (a private `/`, the WSL2 default, leaves the containers stuck in "Created"), and network connectivity. Each failure names the command that fixes it; ports held by a running `xns-relayer` pass. |
| 2 | `start_registration` | Get the browser sign-up URL for creating an XNS account — the agent never handles credentials. Optional plan, the one the user picked: "six" starts the new account on XNS Hold with its 100 GB free tier, "twelve" on XNS Flow. |
| 3 | `check_email_verified` | Poll email verification status (15s interval, 30-min timeout). |
| 4 | `install_relayer` | Fetch the canonical release channel bundle — relayer + Prometheus/Grafana monitoring stack (`https://releases.xns.tech/relayer/release/docker-compose.yml?src=mcp` and its `.env`, anonymous pull, no `docker login`; `?src=mcp` is an anonymous source tag used to count downloads by source, with no identifier, and the `.env` and a `compose_url` override carry no tag) — add the ports to that `.env`, and start the containers. If the release files cannot be downloaded or used it stops, says why and what to do, and installs nothing. A failure names its cause (port in use, image pull refused, Docker stopped, out of disk, Docker socket permission) and the fix. **Fresh installs only** — see [Fresh installs vs. existing deployments](#fresh-installs-vs-existing-deployments). The user authors nothing; `compose_url` is an optional override for custom installs. |
| 5 | `check_relayer_health` | Poll UI, S3, HostIO, and the monitoring sidecars (10s interval, 300s timeout). A missing monitoring stack reports as degraded without blocking the flow. Before the owner claims the Relayer and signs in, the S3 gateway is not started yet, so the tool returns `awaiting_claim: true` when the UI answers, the Docker CLI reaches the checked host, and the `xns-relayer` container holds no Muse token yet. When the token cannot be read (no such container, Docker unreachable), S3 down stays unhealthy. Targets the Docker host automatically. |
| 6 | `start_claim` | Initiate a claim session — returns a URL for browser confirmation. Optional plan, the one the user picked: "six" or "twelve", the same value as at sign-up. |
| 7 | `check_claim_status` | Poll claim state (STATE_1 / STATE_2 / STATE_3). |
| 8 | `get_host_tags` | Retrieve available host tags for VPD configuration, plus the currently applied data/parity selection (read-back with an `is_default` flag). |
| 9 | `configure_vpd` | Set data/parity host selection via CEL expressions. `dry_run: true` previews the matched host counts, with the minimum this Relayer is set to and whether the selection meets it, without applying (requires a Relayer build with the HostIO evaluate endpoint; older builds report `preview_supported: false`). A selection known to match too few hosts is not applied. |
| 10 | `verify_storage` | Round-trip S3 test (create bucket, put object, get object) against the S3 gateway. Provisions a temporary scoped IAM credential automatically from your OIDC session — no manual key management needed. The tool attempts to remove test data and the throwaway credential after the test; a `cleanup_warning` is reported if any resource could not be removed. It tests the Relayer in `XNS_RELAYER_URL` by default; a `relayer_ui_url` you pass must point at a loopback or private-network host. |
| 11 | `setup_cli_credentials` | Provision S3 IAM credentials and save them in `~/.xns/credentials` for the XNS CLI. The Relayer user it makes, `xns-cli`, can read, write and delete in every bucket. Takes an optional `ui_port` that replaces the port of the configured Relayer URL (default `http://localhost:8888`), and `s3_port` (default 9000) for the saved S3 endpoint unless `XNS_S3_ENDPOINT` is set; the host is always the configured one. Profiles in the file that hold keys are kept: the new keys go in `default` if it is absent or holds none (a `default` without keys is replaced), otherwise in a new profile that the reply names. |
| 12 | `describe_settings` | List the adjustable settings — worker/concurrency tuning, backup schedule, cost center (CCID) — with current values, defaults, and guidance. The MCP deliberately exposes only this curated set, never the full advanced catalog. |
| 13 | `update_settings` | Apply a map of setting changes (whitelist-enforced). Returns `require_restart`. **Requires relayer-ui >= 3.43.3** — older servers can clobber the database password on config round-trips. |
| 14 | `restart_service` | Restart `hostio`, `gateway`, `s3gateway`, `database`, or all services. Disruptive; pairs with `check_relayer_health` to verify recovery. |
| 15 | `manage_backups` | List / start / restore / delete configuration backups. Restore is destructive and supports selective components (`db`, `conf`, `hostio`, `samba`). A backup locked with your recovery key (`.zip.age`) is restored on the dashboard's Backup tab, so the key stays with you. |
| 16 | `list_buckets` | List the buckets in the account, with creation dates. Read-only. |
| 17 | `list_objects` | List objects in a bucket one page at a time, with `prefix`, `delimiter` (`/` gives folders as `common_prefixes`), `max_keys` and `continuation_token`. Read-only. |
| 18 | `head_object` | Size, content type, last-modified date and ETag of one object, without downloading it. Read-only. |
| 19 | `get_object` | Read an object inline when it is UTF-8 text, JSON or Markdown of at most 1 MiB. Anything larger or binary returns its metadata and a hint to use `presign_url`. Read-only. |
| 20 | `presign_url` | A time-limited download (`GET`) or upload (`PUT`) link for one object, valid 60 seconds to 7 days (default 1 hour). Signed locally. A `PUT` link lets anyone holding it write that object, and a link to a localhost or private-network endpoint works only on that machine or network. |
| 21 | `create_bucket` | Create a bucket. |
| 22 | `put_object` | Upload inline text (up to 1 MiB) or a local file given as an absolute `file_path`. Replaces an object with the same key. Files in `~/.xns`, `~/.ssh`, `~/.aws` and similar key folders are refused. |
| 23 | `delete_object` | Delete one object. Does nothing unless called with `confirm: true`, which the assistant sets only after you agree. |

## Onboarding Flow

1. Agent checks prerequisites (Tool 1).
2. Agent gets the browser sign-up URL; user creates an account in the browser (Tool 2).
3. User clicks email verification link; agent polls (Tool 3).
4. Agent installs and starts Relayer containers (Tool 4) — it writes the
   released compose + `.env` itself; the user is never asked for a compose URL.
5. Agent polls health until the UI is up (Tool 5); the S3 gateway starts once the
   Relayer is claimed and its owner signs in to the Relayer web UI.
6. Agent initiates claim; user opens claim URL in browser (Tools 6 + 7).
7. Agent signs in via OIDC to configure host preferences (Tools 8 + 9).
8. Agent verifies S3 storage is working (Tool 10).
9. Optionally, agent provisions CLI credentials (Tool 11).

The operator's only required actions are: clicking one email link, completing one browser sign-in, and confirming one claim.

## Day-2 Management

After onboarding, tools 12-15 cover routine adjustments: `describe_settings` → `update_settings` → `restart_service` for tuning (workers, concurrency, backup schedule, cost center), and `manage_backups` for the backup lifecycle. All four use the same OIDC session as tools 8-9. Destructive operations (restore, restart, changing the cost center) are agent-confirmed with the operator before execution — the tool descriptions and responses carry the warnings.

## Working with your files

Tools 16-23 read and write the account's buckets and objects. They sign S3 requests with the keys in the active profile of `~/.xns/credentials` (the file `setup_cli_credentials` writes and the `xns` CLI reads) and send them to that profile's `endpoint`, or to `XNS_S3_ENDPOINT` when it is set, which overrides the profile endpoint. Pick another profile with `XNS_PROFILE`. With no keys saved, they say so and point at `setup_cli_credentials`.

## Using a Relayer on a cloud server

By default the tools expect a Relayer on this machine. To use one on a cloud server or another machine, set these in the environment of the MCP server:

| Variable | Meaning | Default |
|---|---|---|
| `XNS_RELAYER_URL` | Relayer UI base URL, used by tools 6-15 | `http://localhost:8888` |
| `XNS_S3_ENDPOINT` | S3 endpoint for tools 16-23, the endpoint `setup_cli_credentials` saves and the one `verify_storage` tests | tools 16-23: the profile's `endpoint`, else `http://localhost:9000`; `verify_storage`: see below, and not used when the caller passes a different `relayer_ui_url` |

Both must be `https://` unless the host is `localhost`, a loopback address, a private-network address (`10/8`, `172.16/12`, `192.168/16`) or a `*.local` name. A plain `http://` address on any other host is refused: the server exits at start-up for a bad variable, and the S3 tools refuse a bad profile endpoint before sending anything. Addresses carrying a user name or password are refused too. The sign-in token goes only to the address in `XNS_RELAYER_URL`, and the server never follows a redirect on a request that carries it.

`install_relayer`, `check_relayer_health` and `check_prerequisites` still work on the Relayer's Docker host and do not use these variables. `verify_storage` uses them when they are set: with `XNS_RELAYER_URL` set and `XNS_S3_ENDPOINT` unset, it tests port 9000 on the `XNS_RELAYER_URL` host. With neither set it uses the Docker host. An address passed in its `relayer_ui_url` must be loopback, private-network or `.local`; when it differs from `XNS_RELAYER_URL`, the tool ignores both variables and tests the Docker host, so pass `endpoint` too when that is not the Relayer's S3 gateway.

## Fresh installs vs. existing deployments

`install_relayer` performs **fresh installs only** — it does not upgrade an existing deployment in place. Docker container names are unique per daemon, so any existing `xns-relayer` container (running **or stopped**, any channel — including an alpha-channel install from `releases.xns.tech`) blocks the install. Both `check_prerequisites` and `install_relayer` detect this and tell you before anything breaks.

To replace an existing deployment:

```bash
docker stop xns-relayer
docker rm xns-relayer   # does NOT delete the data directory
```

then run `install_relayer` again. When that Relayer is in a folder other than the default one, pass its folder as `install_path`: its data and its Docker network are there, and an install in another folder stops on that network. Both tools name the folder, and on Linux and a Mac the command that makes it yours when you can't write there. An install over an earlier one writes a new `docker-compose.yml` and `.env`. Files that were there and differ are saved beside them first, as `docker-compose.yml.bak` and `.env.bak` (`.bak2` and so on when that name is taken), so put your own settings, such as a webhook or mail password, back from there. A Relayer that was open on one address only stays so unless you pass `bind_address`. To keep the existing deployment, skip `install_relayer` and continue onboarding against it (`check_relayer_health` onwards).

## Remote Docker hosts

`install_relayer` writes `docker-compose.yml` and `.env` on the machine running the MCP, then runs `docker compose up` against whichever daemon the Docker CLI points at. When that daemon is on another machine (`DOCKER_HOST=ssh://…` or `tcp://…`, or an SSH Docker context), it refuses before writing or starting anything, and the error names the Docker host.

To install, run the MCP on the Docker host (Node.js 24 there, MCP client pointed at it) and run `install_relayer` again. Or unset `DOCKER_HOST` / switch to the default Docker context to install on the machine running the MCP.

`check_prerequisites` reports the same condition as a failed `install_file_location` check. Health checks still work against a remote daemon: the MCP honors `DOCKER_HOST` and the active Docker context, `check_relayer_health` and `verify_storage` probe the remote host's ports 8888/9000 instead of localhost, and `check_prerequisites` skips the local port probes. `check_relayer_health` accepts a `host` override, and `verify_storage` an `endpoint` override, for setups the auto-detection can't see (port forwards, NAT).

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| MCP exits with "requires Node.js 24 or newer" | The installed Node is too old (Ubuntu apt ships Node 18) | [Installing Node.js 24](#installing-nodejs-24) |
| `install_relayer` reports an existing `xns-relayer` container | A previous deployment (any channel) owns the container name | [Fresh installs vs. existing deployments](#fresh-installs-vs-existing-deployments) |
| Port 8888/9000 already in use | Another service on the Docker host (another S3-compatible service squatting 9000) | Stop it, or install with custom ports: `install_relayer` `ui_port` / `s3_port` (health checks accept the same). After a failed `install_relayer`, remove the leftover container with `docker rm -f xns-relayer` before retrying |
| Port 9443 already in use | Another service on the Docker host holds the S3 HTTPS port the release compose publishes | Stop that service (on Linux, `sudo ss -ltnp 'sport = :9443'` names it); `ui_port` / `s3_port` do not move 9443. Then `docker rm -f xns-relayer` and retry |
| Docker refuses your user | On Linux, you were added to the `docker` group after this session started, or not at all. On Windows, your account is not in the `docker-users` group. On a Mac, Docker Desktop was opened by another user | Linux: `sudo usermod -aG docker $USER` if needed, then log out and back in. Windows: add your account to `docker-users`, then sign out and back in. Mac: quit Docker Desktop and open it again as the user you are signed in as |
| Docker is not running | The Docker daemon is stopped | Linux: `sudo systemctl start docker`. With Docker Desktop: open it and wait until it says it is running, and in WSL turn on its WSL integration |
| Docker does not answer | It is still starting, or Docker Desktop is paused | Wait until it is running, or resume Docker Desktop, then try again |
| Not enough disk space | Under 10 GB free on the Docker root or the install directory. On a Mac or on Windows, under 10 GB free on your home drive, where Docker Desktop keeps its images unless you moved them in its settings | Free space there, then re-run |
| Image pull refused | `releases.xns.tech` unreachable, or a stale registry login | Check the connection; `docker logout releases.xns.tech` |
| Health checks fail but containers run on a remote Docker host | Ports 8888/9000 not reachable from the management node | Open them, or pass `host` / `endpoint` overrides |
| `install_relayer` fails with "The Docker daemon is on <host>, not this machine" | `DOCKER_HOST` or an SSH/TCP Docker context points at another machine, and the install files would be written here instead | Run the MCP on that host and re-run, or unset `DOCKER_HOST` / use the default Docker context ([Remote Docker hosts](#remote-docker-hosts)) |
| `install_relayer` stops with "The folder … can't be written to" | Your user can't write in the install folder, or a regular file sits at or along its path | Run it again with `install_path` set to a folder you can write to that ends in `xns-relayer` |
| `install_relayer` stops with '… nothing was installed' | The release files could not be downloaded, were incomplete, do not support the requested `bind_address`, or could not be held in the temporary folder | The message names it; then run `install_relayer` again |

## Authentication

Tools 8-9, 11 and 12-15 require an OIDC token to access the Relayer API and HostIO proxy. The MCP acquires one automatically using Authorization Code + PKCE (S256) flow against the `scprime` Keycloak realm with the `relayer-native` public client. The user completes a browser sign-in; the MCP captures the code on a local `127.0.0.1` loopback listener and exchanges it for a token.

**Prerequisite:** The `relayer-native` public client must be registered on the Keycloak `scprime` realm (PKCE S256, redirect `http://127.0.0.1:*`).

## Development

```bash
npm install
npm test
```

Requires Node.js 24+.

## Note on `relayer-native` client

This package uses the `relayer-native` Keycloak client ID for OIDC authentication. The same client ID is intended for reuse by a future standalone Relayer CLI (`@xns-cloud/relayer-cli`), with the OIDC module (`src/lib/oidcAuth.js`) extracted to a shared `@xns-cloud/relayer-auth` package.

## Privacy Policy

Canonical policy: **<https://xns.tech/privacy-policy/>**. Product-specific detail for this
server is in [PRIVACY.md](./PRIVACY.md).

The short version:

- **No telemetry.** No analytics, crash reporting, or usage counters. It does not phone home. The one tag it adds: `install_relayer` fetches the default compose file as `docker-compose.yml?src=mcp`, a fixed source tag with no identifier, used to count downloads by source.
- **Tokens live in memory only.** OIDC access tokens are never written to disk; they are discarded when the process exits.
- **The agent never sees your password.** Sign-in happens in your own browser against `auth.xns.tech`.
- **Credentials stay on your network.** `verify_storage` runs the Relayer host you pass through an allowlist (`localhost`, loopback, RFC 1918, `*.local`) before sending a token, and `setup_cli_credentials` takes no URL and sends its token only to the server's own Relayer UI. `check_relayer_health` sends plain HTTP health probes, with no credentials, to the Docker host or the `host` you pass, which is not limited to private addresses, `install_relayer` downloads a `compose_url` override only from https on `releases.xns.tech`, a `file://` URL, or a loopback, private-network or `.local` host, and the S3 test in `verify_storage` goes to the `endpoint` you pass (requests are signed, so the secret key is never sent). Otherwise the public hosts contacted are the three XNS services `auth.xns.tech`, `console.xns.tech` and `releases.xns.tech`, and Docker Hub for the `prom/node-exporter` image that an install pulls.
- **Your files go only where you send them.** `get_object` returns up to 1 MiB of an object's text to your assistant, and `put_object` uploads the text or local file you name to your own S3 endpoint. Those requests go to the endpoint you configured, not to XNS. The tools that set up and manage the Relayer send it settings, claims and credentials, never your stored objects.

## XNS Cloud Storage for Claude (source only)

`src/hosted/` is a different server, the connector XNS runs at `https://mcp.xns.tech/mcp` so that
Claude can try and set up XNS storage from the chat. It is a second entry point, `node
src/hosted/index.js`, that serves ten tools over stateless streamable HTTP at `/mcp`. It is not in
the npm package or the desktop extension. Build it with `Dockerfile.hosted`.

Two tools write. `demo_put_object` saves a file in a sandbox (below). `set_up_xns_account` asks the
account service to create the signed-in user's storage account on the chosen plan when they have
none, and returns the account with the steps from there to a working S3 address. An account that
already exists is returned unchanged. A person new to XNS registers on the sign-in page the client
opens. The other eight tools are read-only.

`demo_put_object`, `demo_list_objects` and `demo_get_object` let a person try the storage with no
account. The first save opens a private sandbox on the demo server in `DEMO_APP_URL`; the answer
carries its `sandbox_id`, and each later call passes the newest one on. A save without it opens
another sandbox. A file is at most 256 KB, and a save never replaces a file. When a save into an open
sandbox gets no answer, `saved` is `null`: the file may be there. The sandbox ends after 30 minutes
without use and after 2 hours at most, and its files are deleted then. The connector keeps no file,
no name and no id between requests. It proves itself to the demo server with the secret in
`DEMO_CHAT_SECRET`, which goes in a header and never into an answer or a log line. Without that
setting the connector still starts, and the three tools say a sandbox can't be opened right now.

Six tools answer without sign-in: those three, `welcome_to_xns`, `estimate_storage_cost` and
`get_relayer_setup_bundle`. Starting a session, listing the tools and reading the page and the
`get_started` prompt need no sign-in either. `set_up_xns_account`, `get_account_status`,
`list_my_relayers` and `diagnose_relayer_endpoint` need an OAuth bearer token, checked against the
identity provider's public keys (issuer, audience, authorized party, expiry, subject). Called
without one, they get HTTP 401 with a `WWW-Authenticate` header that names the sign-in metadata, so
a client can start sign-in at the first call that needs it. On a request that needs no sign-in, a
token that fails the check, or can't be checked, counts as no token, so an expired sign-in never
stops the open tools. A batch of messages always needs a token.

Two things a client does while connecting are answered without a sign-in challenge, because a 401
there makes the client ask for sign-in at connect or hide every tool: the `server/discover` message
some clients send before `initialize`, and a GET or DELETE on the MCP path, which gets a 405 with any
token or none.

The requests that pass without sign-in share one budget in each running server process (a burst of
240, refilled at 60 a second). Past it they get HTTP 429 with `Retry-After`. Signed-in requests are
never counted, and neither are requests refused with 401. Two processes behind one address each
keep their own budget. A limit per caller address belongs at the proxy in front, which is the only
place that sees those addresses. Keep that limit under 60 a second, so one address can't use up the
budget for everyone.

The server instructions tell Claude to lead a new person through getting started: show the welcome
page, offer to save a file in a sandbox, say why an account is needed, set the account up on the
plan they pick, then help them choose where their Relayer runs and hand them the start page for that
place. The person runs the steps. No tool, page or prompt of the hosted connector returns a command
or a script, and the instructions tell Claude never to run what the tools return.

`welcome_to_xns` and `set_up_xns_account` point at one page, `ui://xns/concierge-<hash>.html`
(`src/hosted/ui/concierge.html`; the address carries a fingerprint of the file so hosts fetch a
changed page fresh), which hosts that support MCP Apps show inside the chat: the welcome view with
the plans, and the setup view with the Relayer options and how to connect tools. Every step offers
both ways: do it right in the page (set up the account on a plan, show a Relayer option's setup
steps, both by calling this connector's own tools) or open it elsewhere (the start page on the XNS
website). Every link opens `https://xns.tech/`. A failed call shows its error. The page is one file
that loads nothing from anywhere else. Hosts without MCP Apps get the same facts as text.

`welcome_to_xns` and `set_up_xns_account` add a `messages` list to their answers: notices such as an offer or a deadline.
They come from a JSON file, `src/hosted/data/messages.json` in the image or the file
`MCP_MESSAGES_FILE` names, so they change without a new build:

```json
{ "messages": [ { "title": "…", "text": "…", "link": "https://xns.tech/…", "audience": "new_accounts", "from": "2026-01-01", "through": "2026-01-31" } ] }
```

`title` (up to 80 characters) and `text` (up to 500) are required. `link` must start with `https://xns.tech/`. `audience`
is `everyone` (the default) or `new_accounts`, which shows the message only in the answer that
created the account; the welcome page shows only `everyone` messages. `from` and `through` are real UTC days, both included, with `from` no later
than `through`. At most five messages. A file that breaks these rules stops the server at start-up;
a bad edit while it runs is logged once and the last good list stays in use until the file is
fixed. The file is read on each call and its text compared, so any edit is picked up. In a container, mount the directory that holds the file, not the file alone: an editor that
saves by replacing the file leaves a single-file mount pointing at the old copy.

Settings, all environment variables with public defaults: `PORT` (8080), `MCP_RESOURCE_URL`,
`KEYCLOAK_ISSUER`, `KEYCLOAK_JWKS_URL`, `MCP_CLIENT_ID`, `CONSOLE_API_URL`, `MCP_DOCS_URL`,
`MCP_MESSAGES_FILE` (unset), `DEMO_APP_URL` (http only for an address on the same machine). One more
has no default: `DEMO_CHAT_SECRET`, 32 to 256 printable ASCII characters with no space, the same
value the demo server has. When it is missing or doesn't fit, a line on stderr names the setting at
start.
`GET /health` returns the version. `src/hosted/data/SOURCES.md` lists the vendored price files.

## Desktop extension (MCPB)

The same server ships as an [MCP Bundle](https://github.com/anthropics/mcpb) for one-click install in Claude Desktop. Build it from a clean checkout:

```bash
npm run bundle
```

That reinstalls production-only dependencies, validates the manifest, and writes the `.mcpb`. The MCPB CLI version is pinned in the script — do not invoke it unversioned, or the bundle you ship is not the bundle that was validated. Run `npm ci` afterwards to get the dev dependencies back for testing.

To validate the manifest alone without repacking:

```bash
npm run bundle:validate
```

`manifest.json` at the repo root is the bundle manifest. `mcpbManifest.test.js` pins its `version` and tool list to `package.json`, `server.json`, and the running server, so drift fails the suite rather than shipping.

## License

Apache-2.0 © SCP Corp. See [LICENSE](./LICENSE) and [NOTICE](./NOTICE).

