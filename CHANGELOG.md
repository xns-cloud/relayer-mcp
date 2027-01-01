# Changelog

## [0.25.0] — 2026-12-31

### Added

- Hosted connector: save, list and read files in the chat with no account. `demo_put_object`, `demo_list_objects` and
  `demo_get_object` use a sandbox of your own on the XNS demo server: up to 256 KB a file and 8 MB in all. A save never
  replaces a file. The sandbox and its files are deleted after 30 minutes without use, and after 2 hours at most.
- Hosted connector: each sandbox answer says what happened. A first save says its sandbox is new and to pass its
  `sandbox_id` on. A sandbox that ended and an id that is not one of ours each have their own notice. When a save into an
  open sandbox gets no answer, `saved` is `null` and the notice says to list the files.
- Hosted connector: the welcome page starts with "Try it: save a file", and a notice says what happens to a sandbox file.
- `PRIVACY.md` has a part for the hosted connector.
- The README links the start page, [xns.tech/start](https://xns.tech/start), and the desktop file for Claude Desktop.
- `scripts/local-sandbox.js` runs the hosted connector and its demo server on one machine, and `scripts/sandbox-check.js`
  saves, lists and reads files through a running connector as one or more clients.
- `install_relayer` works on a Mac and on Windows with Docker Desktop. It installs into `xns-relayer` in your home
  folder and leaves out the disk mounts Docker Desktop refuses, which kept the monitoring from starting. The answer
  says so in `docker_desktop_mounts`.
- `install_path` takes a leading `~` as your home folder.
- Each version's GitHub release carries the desktop extension file, as the GitLab release does.

### Changed

- Hosted connector: every link it gives opens xns.tech. The plans and both setup guides link the start page, other
  vendors' prices name the vendor and the day they were read, and a notice may only link to xns.tech.
- Hosted connector: an expired or bad sign-in no longer stops a request that needs none, and no longer opens the sign-in
  page while a client connects. It counts as a request without sign-in; the account tools still ask for one.
- Hosted connector: requests without sign-in share a budget of 240 at once and 60 a second (60 and 20 before), and a
  request can be 1 MB (256 KB before).
- Hosted connector: two new settings, `DEMO_APP_URL` and `DEMO_CHAT_SECRET`. Without the second it starts as before, and
  the three sandbox tools say a sandbox can't be opened right now.
- Hosted connector: the log says `sandbox_cannot_open` with the reason when that begins, then at most once a minute, and
  `sandbox_open` when it works again. A start without `DEMO_CHAT_SECRET` is such a reason. So are three calls with no
  answer, in a row or among those that need a new sandbox.
- Hosted connector: the cloud setup guide says which ports to open, which DNS record to add and what the S3 address is
  when the setup file has a domain in it, and the account answer says where to find the XNS console.
- On Linux, `install_relayer` with no folder named uses `/opt/xns-relayer` when you can write there, and `xns-relayer`
  in your home folder when you can't. It stopped at a folder it couldn't make.
- `install_relayer` stops before it downloads anything when Docker is missing, closed, still starting, refuses you, or
  is set to Windows containers, and says what to do.
- `check_prerequisites` and every failure of `install_relayer` give the steps for your system: Docker Desktop on a Mac
  and on Windows, the Linux commands on Linux.
- The Claude Code plugin comes from its own list: `claude plugin marketplace add xns-cloud/xns-plugin`, then
  `claude plugin install xns-relayer@xns`.
- One tag puts the same version on npm, the GitLab and GitHub releases and the MCP Registry. A step that finds its
  version already out leaves it as it is.

### Fixed

- On a Mac and on Windows, Docker is found when it was installed while the AI client was open.
- On Windows, the sign-in page opens with its whole address. It was cut at the first `&`.
- On Windows, a sign-in that isn't finished after two minutes gives its link, for when no browser opened.
- A Docker error with no advice of its own is shown in Docker's words. It was reported as Docker not running.
- `check_prerequisites` calls a port in use only when it is, and gives the system's error code when it can't check one.
- `check_prerequisites` passes the monitoring containers of a Relayer installed in a folder not named `xns-relayer`.
  It took them for another project's. When the Relayer itself is removed, it gives the folder to install into.
- `install_relayer` names the port when Docker Desktop can't open it, on Windows too, and the container whose name the
  Relayer needs. A disk that fills up during the download is no longer reported as a network failure.
- The steps to replace a Relayer that is in a folder other than the default one name that folder, and the command that
  makes it yours when you can't write there. Without it, the next install stopped on that Relayer's Docker network, with
  no reason given; that failure now has its own sentence.
- `install_relayer` says so when `bind_address` isn't an address of this machine.
- An install into the folder of an earlier Relayer saves that Relayer's `.env` and `docker-compose.yml` as `.bak` files
  before it writes new ones. It wrote over them, and the owner's alert and mail settings were gone. It also keeps the
  `BIND_ADDRESS` that was there, so a Relayer open on one address doesn't open on all of them.

## [0.24.1] — 2026-12-31

### Changed

- `configure_vpd` with `dry_run` gives the number of different hosts a selection matches, the minimum the Relayer is set
  to, and whether the selection meets it.
- `get_host_tags` still asks for plain-language options first. When the operator asks for the formula or the tag names,
  the agent shows them.

### Fixed

- `configure_vpd` reads the minimum number of hosts from the Relayer's own settings. It named a fixed 10 data and 20
  parity hosts, which is lower than Relayers need. When the settings don't confirm the number, it says so and gives none.
- `configure_vpd` checks a selection before applying it. One that matches too few different hosts to hold a file is not
  applied, and the current selection stays. It was reported as configured, and uploads then failed. The all-hosts default
  is always sent.

## [0.24.0] — 2026-12-29

### Added

- `manage_backups` knows a locked backup, a file whose name ends in `.age`. Restore on one answers that it is restored on
  the dashboard's Backup tab, where the owner enters the recovery key. The key is never asked for here. List, start and
  delete work as before.

### Changed

- A refused backup, restore or delete gives the Relayer's own reason, for example that another backup is running or that
  the person signed in doesn't own the Relayer. It said only that the action failed. A server error still says only that.
- The list names a restore that did not finish, with the parts left to restore and their backup, or says that backup is
  gone. A restore whose backup was made under another cost center names it.
- `manage_backups` no longer says backups must be enabled before one can be listed or started.

### Fixed

- A start or restore whose answer is late or lost says that it may still be running or may have failed, and what to check
  first. It was reported as failed, which invited a second one.
- A redirect or a web page at the Relayer's address is no longer reported as a finished backup, restore, delete or list.

## [0.23.4] — 2026-12-29

### Changed

- The hosted connector returns no commands or scripts. `get_relayer_setup_bundle`, now titled "Get Relayer setup
  guide", links to the published guide for a new cloud server or a machine you already have, with what to do before and
  after it. `set_up_xns_account` links to the guide for the xns command-line tool.
- The hosted connector's instructions tell Claude to hand over the guide and never to run what the tools return.
- Hosted connector: the steps say which systems the one-line install supports, and to stop a Relayer on your own
  computer before opening a server's dashboard over SSH. The guide's address is also shown as text.

### Removed

- Hosted connector: the "Have Claude set it up" button and the `MCP_OFFER_RELAYER_SETUP` setting.

## [0.23.3] — 2026-12-29

### Changed

- The hosted connector recommends a server that stays on for agents, with a domain so agents elsewhere can reach it.
  The setup page and `set_up_xns_account` list a new cloud server first, then a server you already have,
  then the computer you are working on.
- Claude's offer to set up the Relayer follows the place you chose: text to paste for a new cloud server, commands on
  a machine it can run them on.
- The sign-in step says to use your https address when you have a domain, and the cloud server steps say where to read
  the install log if the dashboard does not open.

## [0.23.2] — 2026-12-28

### Changed

- The package, the MCP registry entry, the Claude bundle, the README, the server instructions and the
  hosted connector's welcome page now open with what XNS is for: cloud storage for AI and agentic
  systems. Plans, prices and tools are the same.
- Tool descriptions name the plans, XNS Flow first.
- Each server has one name. The one that runs on your machine is XNS Relayer MCP: the Claude bundle
  was called XNS Cloud Storage, and the server and its registry entry now carry the title. The one XNS
  hosts for Claude is XNS Cloud Storage: it was called XNS, and it now reports its own server name,
  `tech.xns/cloud-storage`. The npm package, the registry name `tech.xns/relayer` and every install
  command stay the same.

### Fixed

- Claude Code shows an assistant the first 2,048 characters of the server instructions. The note to
  warn a free-tier user before they add a card now fits inside them.
- The README's privacy summary says what the file tools do with your files, as `PRIVACY.md` already did.

## [0.23.1] — 2026-12-23

### Fixed

- The hosted connector's setup page shows a short form of the id, such as `3f9a1c72…cus2`, for a
  storage account that has no name. It showed the whole id.

## [0.23.0] — 2026-12-22

All of this is in the hosted connector.

### Added

- The welcome page and its text answer open with the price and what 1 TB costs for a month at
  Cloudflare R2, Tigris and Amazon S3. XNS Hold shows its free start: 100 GB
  for 90 days, no card needed.
- `get_relayer_setup_bundle` with target `local` returns one set of commands per system: the
  one-command installer for Ubuntu 24.04 and Debian 12, and a block to paste for Mac, Windows and
  other Linux. Mac and Windows use the quickstart compose file, which mounts nothing from the host.
  They are in `ways`, which replaces `steps`.
- The setup page has a button that opens the XNS console, and the claim step says which plan asks
  for a card.
- Commands on the page have a Copy button, and the page shows how to install the `xns`
  command-line tool on each system.
- `estimate_storage_cost` uses a vendor's announced price from its start date (Cloudflare R2,
  January 1, 2027) and says when a vendor's download limit does not cover the load.

### Changed

- The plan buttons are shorter, long commands wrap, and the terms of service are linked under the
  plans.

### Fixed

- The setup steps no longer say the S3 address answers as soon as the containers start. It answers
  once the Relayer is claimed.
- The cloud steps reach the dashboard over SSH, say what works without a domain and when to add the
  DNS record, and no longer promise https on a bare server address.
- Pasted setup commands stop at the first one that fails, and pasting the Linux block again keeps
  the `.env` file.
- `estimate_storage_cost` no longer says both plans have no request fees; that is XNS Flow.
- The page reports the height of its content, so no empty space is left under it.

## [0.22.3] — 2026-12-18

### Changed

- `set_up_xns_account` no longer says plan changes are made in the XNS console, which has no plan
  switch. Its `manage` line now reads: billing and payment details are in the console, and a plan
  change is a support ticket opened there.

### Fixed

- `verify_storage` now checks the Relayer this server is set up for. It used to ignore
  `XNS_RELAYER_URL` and `XNS_S3_ENDPOINT`, so with a Relayer on another machine it sent the
  sign-in to `http://localhost:8888` and tested storage on this machine. With no arguments it
  now uses `XNS_RELAYER_URL` (else `http://localhost:8888`) and `XNS_S3_ENDPOINT` (else port
  9000 on the `XNS_RELAYER_URL` host when that is set, else the Docker host as before). An
  address the caller passes in `relayer_ui_url` must still be loopback, private or `.local`.

## [0.22.2] — 2026-12-17

### Changed

- The plans are called by their names: XNS Flow ($12.00 per TB per month, unlimited downloads)
  and XNS Hold ($6.00 per TB per month, 100 GB free tier). The README, the bundle description,
  the server instructions, the `start_registration` and `start_claim` notes and the hosted
  tools say the names, list XNS Flow first, and state XNS Hold's download allowance (free up to
  1x the data stored each month). The `plan` values stay `"six"` and `"twelve"`.
- `src/hosted/data/pricing.json` refreshed from the site's copy, which carries the new names.

## [0.22.1] — 2026-12-17

### Fixed

- `diagnose_relayer_endpoint` reports an address that does not resolve or does not answer as
  `reachable: false` with the problem, instead of failing the call. Bad URLs and non-public
  addresses are still refused as errors. A reachable endpoint now says `reachable: true`.
- `get_account_status` passes on each plan's `kind` (`six`, `twelve`, `free` for the free 100 GB
  trial, or `other`), so the free trial is no longer shown by its internal plan code.
- A server that sends its headers and then stops or cuts off the body counts as an answer: the
  check keeps what arrived instead of failing. A probe cut off before its error code reports its
  verdict as unknown (null, with a note), not as no.

## [0.22.0] — 2026-12-17

### Changed

- Each plan on the welcome page has two buttons: one sets up the account on that plan right in
  the page (it calls `set_up_xns_account` and the page moves on to the setup view), the other
  opens that plan's sign-up page on the XNS website.
- Each Relayer option on the setup page has "Show me the steps", which shows the copy-and-paste
  setup under the cards (from `get_relayer_setup_bundle`), and, when `MCP_OFFER_RELAYER_SETUP` is
  on, "Have Claude set it up", which asks in the chat.
- Plans in the welcome and setup answers carry `signUp`, the plan's sign-up page.
- `get_relayer_setup_bundle` also returns its answer as structured content.
- The page's address is `ui://xns/concierge-<hash>.html`, with a fingerprint of the page, so a
  host that kept an older copy fetches the changed page.

### Fixed

- Buttons that put a line in the chat send it as a list of content blocks, which hosts require.
- A button that fails shows its note right under itself, with the host's reason.

## [0.21.0] — 2026-12-16

### Added

- Hosted connector: `welcome_to_xns`, open to everyone. It returns what XNS is, why people use it,
  the plans, why an account is needed, the demo link and the current `everyone` notices.
- Hosted connector: a page, `ui://xns/concierge.html`, shown inside the chat by hosts that support
  MCP Apps for `welcome_to_xns` and `set_up_xns_account`. Its buttons put a line in the chat
  (start on a plan, set up a Relayer) or open a link (the demo, a notice). It loads nothing from anywhere else.
- Hosted connector: a `get_started` prompt that asks for the welcome page.
- Hosted connector: `MCP_OFFER_RELAYER_SETUP` (`on` by default). When on, Claude offers to set up
  the person's Relayer for them where it can run commands, and only after they say yes.

### Changed

- Hosted connector: the server instructions now tell Claude to lead a new person step by step,
  from the welcome page to the account to the Relayer.
- Hosted connector: `set_up_xns_account` also returns its answer as structured content for the
  page; the text answer is unchanged.
- Hosted connector: the server reports its title as `XNS`.
- Hosted connector: reading the page and the prompt needs no sign-in.

## [0.20.0] — 2026-12-16

### Changed

- Hosted connector: `set_up_xns_account` now creates the account. It needs sign-in, and a person
  new to XNS registers on the sign-in page the client opens. The call asks the account service
  (`POST /api/mcp/account-setup`) to create the signed-in user's storage account on the chosen
  plan when they have none, and returns the account, whether this call created it, the plans and
  the steps to a working S3 address. An account that already exists is returned unchanged and
  keeps its plan. The tool is no longer marked read-only; it is marked non-destructive and
  idempotent. The answer no longer carries sign-up links.
- Hosted connector: two tools answer without sign-in, `estimate_storage_cost` and
  `get_relayer_setup_bundle`.

### Added

- Hosted connector: `set_up_xns_account` returns a `messages` list of notices read from a JSON
  file, `src/hosted/data/messages.json` (empty) or the file `MCP_MESSAGES_FILE` names. Each has a
  title, a text, an optional https link, an audience (`everyone` or `new_accounts`) and optional
  first and last days. The file is read on each call, so an edit is picked up without a restart; a bad edit is
  logged once and the last good list stays in use.

## [0.19.0] — 2026-12-15

### Added

- Hosted connector: `set_up_xns_account`, for a person who has no account yet. It returns the two
  plans with the sign-up link for each, the ways to run a Relayer with what each needs and why a
  Relayer is needed, and how to connect the `xns` command-line tool and other S3 apps. `plan` and
  `relayerLocation` narrow the answer. It returns text and links only. Plan names, prices, terms and
  sign-up links come from the same price file `estimate_storage_cost` reads.

### Changed

- Hosted connector: `set_up_xns_account`, `estimate_storage_cost` and `get_relayer_setup_bundle`
  now answer without sign-in, as do starting a session and listing the tools. The other three
  tools still need sign-in and answer HTTP 401 with `WWW-Authenticate` without it, so a client can
  start sign-in at the first call that needs it. A request with a token is still always checked.
- Hosted connector: without a token, the `server/discover` message some clients send before
  `initialize` reaches the server, and a GET or DELETE on the MCP path gets 405 instead of 401.
  A 401 on either made a client ask for sign-in at connect or hide every tool.
- Hosted connector: the requests that pass without sign-in share one budget in each server
  process (a burst of 60, refilled at 20 a second) and get HTTP 429 with `Retry-After` past it.
  Signed-in requests and requests refused with 401 are never counted.

## [0.18.1] — 2026-12-15

### Fixed

- Hosted connector: each of the five tools now carries its title inside `annotations.title` as well,
  so Claude's directory form reads a human-readable name for every tool.

## [0.18.0] — 2026-12-14

### Added

- Eight tools for the data in the account: `list_buckets`, `list_objects` (paginated, `prefix` and
  `delimiter`), `head_object`, `get_object`, `presign_url`, `create_bucket`, `put_object` and
  `delete_object`. They sign S3 requests with the keys in the active profile of `~/.xns/credentials`
  (`XNS_PROFILE` picks another profile) and send them to that profile's endpoint, or to `XNS_S3_ENDPOINT` when it is set, which overrides it.
  - `get_object` returns UTF-8 text, JSON and Markdown up to 1 MiB inline; a larger or binary object
    returns its metadata and a hint to use `presign_url`.
  - `presign_url` makes a `GET` or `PUT` link valid 60 seconds to 7 days.
  - `put_object` takes inline text (up to 1 MiB) or an absolute local `file_path`. It refuses files in
    `~/.xns`, `~/.ssh`, `~/.aws` and similar key folders, and anything that is not a regular file.
  - `delete_object` does nothing unless called with `confirm: true`.
- A Relayer on a cloud server or another machine. `XNS_RELAYER_URL` (default `http://localhost:8888`)
  sets the Relayer UI address for the tools that call it, and `XNS_S3_ENDPOINT` sets the S3 endpoint
  (default: the profile's endpoint, else `http://localhost:9000`).
- Dependency `@aws-sdk/s3-request-presigner`.

### Changed

- A host that is not loopback, private (RFC 1918) or `.local` must use `https://`. This applies to
  `XNS_RELAYER_URL`, `XNS_S3_ENDPOINT`, and the endpoint in the profile. The server exits at start-up
  on a bad variable; the S3 tools and `setup_cli_credentials` refuse before sending anything. A URL with a
  user name or password is refused.
- The tools that send the sign-in token to the Relayer UI never follow a redirect.
- `setup_cli_credentials`: `ui_port` has no default and, when given, replaces the port of the configured
  Relayer URL. The saved S3 endpoint is `XNS_S3_ENDPOINT` when set, else the Relayer host on `s3_port`.
- `validateHostAllowlist` is unchanged. `verify_storage` still accepts only a loopback or private-network
  Relayer, and `install_relayer` and `check_relayer_health` do not use the new variables.

## [0.17.0] — 2026-12-14

### Added

- A `Dockerfile` that runs the server over stdio on `node:24-alpine` as a non-root user:
  `docker run -i --rm --add-host=host.docker.internal:host-gateway <image>`. Listing the tools needs no
  Docker daemon and no network.
- `setup_cli_credentials` takes `s3_port`, for a Relayer installed with an `s3_port` other than 9000.
- `verify_storage` accepts `host.docker.internal` (the host seen from inside a container) as the Relayer
  host. On Linux Docker Engine the name resolves only with the `--add-host` flag above, and the Relayer
  must listen on an address the host gateway reaches, not `bind_address` 127.0.0.1. `install_relayer`
  still refuses it in `compose_url`.

### Changed

- `server.json` names the GitHub repository (`https://github.com/xns-cloud/relayer-mcp`) as the source, so the
  server can be listed in the GitHub and VS Code MCP catalogs. `package.json` is unchanged.

### Fixed

- `setup_cli_credentials` saved port 9000 in the S3 endpoint whatever port the Relayer was installed on.
- `install_relayer` run inside this image (`RELAYER_MCP_IN_CONTAINER=1`) with no reachable Docker daemon
  stops with a plain message: run the Relayer on the host, then use `verify_storage` with the access keys
  saved there. A container detected only from `/.dockerenv` or a container-runtime cgroup gets this message
  only when the `docker` command is missing, or when the daemon is down and its Docker socket (from
  `DOCKER_HOST` or the active Docker context) is absent.

## [0.16.0] — 2026-12-11

### Added

- `start_registration` and `start_claim` accept `plan: "six"` for the $6 plan beside
  `plan: "twelve"`. Every successful reply now says which plan a new account starts on, and a call
  with no plan tells the assistant to ask the user.

### Changed

- Descriptions, README, manifest and server instructions name both the $6 and the $12 plan, say
  what each is for, and tell the assistant to ask which one the user wants. Version 0.15.0 told it
  to put every new account on the $12 plan.

### Fixed

- `start_claim` fails when the claim link is missing or unreadable, instead of reporting success.
- `start_claim` logs a failed request's error text instead of putting it in the reply.

## [0.15.0] — 2026-12-10

### Added

- `start_claim` and `start_registration` take an optional `plan` input; with `plan: "twelve"` the
  claim URL and the registration URL name the $12 plan, and both replies tell the user its price.

### Changed

- Descriptions, README, manifest and server instructions name the $12 plan and its terms; the
  `zero-egress` keyword is removed.

## [0.14.3] — 2026-11-23

This release also carries the changes of 0.14.0, 0.14.1 and 0.14.2 below, none of which reached
npm.

### Fixed

- **`setup_cli_credentials` makes a key that works.** It created the user `xns-cli` with no
  policy, and the gateway denies every request from such a user: the tool reported success and
  `xns ls` was denied. It now creates a policy, the gateway's ReadWrite actions plus
  `s3:DeleteBucket` on every bucket, and attaches it to the user. A policy `xns-cli` from an
  earlier run is used again; one with other rules is left alone and the next free name is taken
  (`xns-cli-2`). Nothing is saved to `~/.xns/credentials` until the policy is attached. If that
  fails, the user is deleted and the reply says so, or names the user to delete. A key made by an
  earlier version stays denied: delete the user `xns-cli` in the Relayer UI and run the tool
  again. The reply that finds that user already there now says this.

### Changed

- **The npm publish job is pinned to GitLab's hosted runner.** npm refuses a publish with
  provenance from a self-hosted runner. Every other CI job is pinned to self-hosted runners.

## [0.14.2] — 2026-11-23

### Fixed

- **`setup_cli_credentials` keeps the profiles already in `~/.xns/credentials`.** It replaced the
  file with one `default` profile, so every other XNS CLI profile was lost, and a Relayer shows a
  secret key only once. The new keys now go in `default` when that profile is absent or holds no
  secret key, and otherwise in a new profile (`xns-cli`, then `xns-cli-2`). The active profile
  stays as it was, and the reply carries `profile`, `active_profile` and the `xns` command to run.
  A file that is not an XNS credentials file is refused before any user is created, and the file
  is replaced in one step, so a failed write leaves the old one whole. If the keys cannot be saved
  after the user is made, the reply says so and names the user to delete before trying again.

## [0.14.1] — 2026-11-23

Not published to npm, and neither was 0.14.0 below. Both first ship in 0.14.3.

### Changed

- **`install_relayer` tags its default compose download.** The release channel's compose file is
  fetched as `docker-compose.yml?src=mcp`, so a release download can be counted by the install
  path that made it. The tag is a fixed word, never an identifier. The `.env` download and a
  `compose_url` you pass are fetched exactly as before, with no tag.
- **The README install command is tagged and quoted.** It reads
  `curl -fsSL 'https://releases.xns.tech/relayer/install.sh?src=github' | sh`; the quotes stop
  zsh from reading `?` as a pattern ("no matches found").
- **PRIVACY.md and the README name the download tag.** Both now say the default compose download
  URL carries `?src=mcp`, an anonymous source tag used to count downloads by source, with no
  identifier, so the privacy notice and the tool table describe the same request this release
  makes.

## [0.14.0] — 2026-11-14

### Changed

- **The README names both Claude Code plugins.** `xns-relayer` registers this server and
  `xns-storage` adds the skills, so the install block gives three commands. Only `xns-relayer`
  must not sit beside a by-hand registration.
- **`setup_cli_credentials` no longer takes a `muse_token`.** No tool hands that token back, so an
  agent could only ask the person to paste it into chat. The tool now uses the server's own
  sign-in, like `get_host_tags`, and retries once after a fresh sign-in on HTTP 401. It no longer
  takes a `relayer_ui_url`: the token goes only to the server's own Relayer UI base. A new
  optional `ui_port` (default 8888) picks the port for a Relayer installed with another
  `ui_port`; the host is always the server's own.
- **`install_relayer` limits where a `compose_url` can come from.** The compose file runs as root
  through Docker, and any URL was accepted. It must now be https on `releases.xns.tech`, a
  `file://` URL (a path that must be a .yml or .yaml file), or a loopback, private-network or
  `.local` host; any other host is refused before anything is written or downloaded, with the
  `file://` way to use your own compose. The override download no longer follows redirects, is
  capped at 1 MiB, and the reply names the host in `compose_host`. Every curl call skips
  `~/.curlrc`.

### Fixed

- **Sign-in no longer hangs when no browser can open.** The call used to wait 30 minutes with no
  link. It now returns the link at once, for every call while the sign-in is pending, and the
  sign-in keeps waiting. On WSL the Windows browser works. From another machine the port in the
  link has to be forwarded first, and the message says how. `manage_backups` and `verify_storage`
  pass that link through instead of a generic failure.
- **`check_prerequisites` catches a private root mount.** The Relayer compose needs `/` shared or
  slave for the Docker daemon. WSL2 mounts it private, so the containers stayed in "Created" while
  every check passed. The new `root_mount_propagation` check fails with the command that fixes it,
  and on WSL says the fix must be run again after each restart. It is skipped when no Docker
  daemon runs on this machine, when more than one does, or when the daemon's mounts cannot be
  read.

## [0.13.0] — 2026-11-12

### Changed

- **Node.js 24 is now the minimum.** The startup check, `engines`, the bundle runtime and CI all
  require Node 24, because Node 20 no longer gets security fixes. On an older Node the server exits
  with the `nvm install 24` steps instead of starting.
- **`install_relayer` stops instead of falling back to a bundled compose.** The default install
  downloads the release compose and `.env` into a temporary folder and checks them there before it
  creates or writes the install folder. When a download fails, the `.env` has no
  `COMPOSE_PROFILES` line, a `bind_address` is set that the release compose does not use in its
  ports, or the temporary folder cannot be created or read, it stops with a message that names the
  cause and what to do, and the install folder is left as it was. The success reply no longer
  carries `reason` or `note`, and `source` is `channel` or `compose_url`.
- **Product words.** The package, registry and bundle descriptions say "S3-compatible cloud object
  storage from XNS, set up and managed by your AI assistant." The bundle is named XNS Cloud
  Storage, and the `self-hosted` keyword is removed.
- **Tool titles are plain words**, such as "Install the Relayer". Tool names and parameters are
  unchanged.
- **The README opens with the `xns-storage` Claude plugin** and its two install commands, and the
  Claude Code block says to use the plugin or the by-hand registration, not both.

### Added

- **Server instructions.** The `initialize` reply carries instructions: what XNS storage is and
  costs, what the tools do, that `check_prerequisites` comes first, and where Claude users find the
  plugin.

### Removed

- **The bundled compose template** (`src/templates/docker-compose.yml`), from the npm package and
  the `.mcpb` bundle.

### Fixed

- **A `bind_address` must reach every published port.** The install stops unless each `ports`
  entry in the release compose uses `${BIND_ADDRESS}` in the short syntax; before, one mention anywhere in a list
  item, such as an `environment` entry, passed the check while the UI was published on every
  interface.
- **`all_healthy` is false while the Relayer awaits its claim**, since the S3 gateway is not up.
- **The privacy notice names Docker Hub.** An install pulls `prom/node-exporter` from Docker Hub;
  PRIVACY.md and the README privacy summary now list it beside the three XNS services.
- **`check_relayer_health` no longer fails a fresh install.** The Relayer starts its S3 gateway and
  HostIO only after the owner claims it and signs in, so a new install used to poll for 300 seconds
  and report the S3 gateway unhealthy. When the UI answers and the container has no Muse token yet,
  the tool now returns `success: true` with `awaiting_claim: true` and points to `start_claim`, or to
  signing in when the claim is done. A healthy Relayer is no longer sent back to `start_claim`.

## [0.12.3] — 2026-11-05

### Fixed

- **The bundled fallback compose now runs the same services as the release channel.** An install
  that fell back had no Alertmanager, Loki, Alloy or audit-logrotate, so it had no alert delivery
  and no audit-log pipeline. The template adds them, wires the relayer's audit sink and log volumes
  to them, and passes the alert threshold settings to Prometheus. The `.env` written on fallback
  now carries `RELAYER_AUDIT_MODE=loki` and the `COMPOSE_PROFILES` line that starts the audit
  services; set `RELAYER_AUDIT_MODE=off` there to opt out. A `COMPOSE_PROFILES` inherited by the
  MCP process no longer overrides that switch on the channel or fallback install, and a fetched
  release `.env` with no `COMPOSE_PROFILES` line now counts as a failed fetch.

## [0.12.2] — 2026-11-03

### Changed

- **Relayer downloads and images come from releases.xns.tech.** `install_relayer` fetches the
  release compose and its `.env` from `releases.xns.tech`, the bundled fallback compose pulls its
  images from there, `check_prerequisites` probes `https://releases.xns.tech/v2/` and gives the
  `releases.xns.tech` install command, and the image-pull error names that host. The README and
  PRIVACY.md say the same. `releases.scpri.me` still serves the same files for existing installs.

## [0.12.1] — 2026-10-28

### Removed

- **`describe_settings` no longer returns `uploadTuning`.** The Relayer stopped measuring
  its line, so the field it passed through is gone; the tool drops it even when an older
  Relayer still sends it.

## [0.12.0] — 2026-10-06

### Added

- **`check_prerequisites` names each Docker problem separately.** Docker missing gives the
  one-line install command; daemon stopped gives `sudo systemctl start docker`; compose plugin
  missing, a docker group that is not live yet (ports then reported `skipped`), and less than
  10 GB free on the Docker root or install dir are separate checks. Port 9443 is probed with 8888
  and 9000. A port held by this Relayer's own running `xns-relayer` container passes. A foreign
  container named `prometheus` or `alertmanager` fails, naming it. A failing remote `ssh://`
  Docker host is named instead of the local group.

### Changed

- **`install_relayer` installs from the release channel.** It fetches the release compose and its
  `.env` from releases.scpri.me and appends the port lines; the bundled fallback compose now uses
  `:release-latest` images. A failure returns one fixed sentence per cause (port in use, 9443 in
  use, image pull refused, Docker stopped, out of disk, Docker socket permission) with the fixing
  command, and never Docker's raw text. Docker 29 wording is recognized.
- **`bind_address` is honored on the default install.** When it is set and the channel compose
  does not use `BIND_ADDRESS` in its ports, the bundled compose is installed and the response says
  why. A `compose_url` override is unchanged: its compose must use `BIND_ADDRESS` itself.
- **`.env` is written at mode 0600** (it can hold webhook and SMTP secrets).
- README opens with the one-command install and the MCP registration line.

## [0.11.1] — 2026-10-03

### Changed

- **Published source no longer names internal release hosts or tooling (BUG-1172).** Comments in
  `src/tools/installRelayer.js` and `src/templates/docker-compose.yml` (both in the npm tarball)
  named the internal web host and the release command that ship the channel compose. They now
  say only that the compose is published on the XNS releases registry. A test fails if any file
  in package.json `files` names them again. The 0.5.2 entry below drops the same names.
  Comment-only; no behavior change.

## [0.11.0] — 2026-10-03

### Changed

- **`install_relayer` refuses when the Docker daemon is on another machine (BUG-229).** With
  `DOCKER_HOST=ssh://…`/`tcp://…` or an ssh Docker context, it used to write
  `docker-compose.yml` and `.env` on the machine running the MCP and start the containers on the
  Docker host, then report `action_required`/`move_files`. It now returns `isError` naming the
  Docker host before it creates a directory, downloads, writes or starts anything, and says to run
  the MCP on that host. The `action_required`, `move_files` and `file_location` response fields
  are gone. A failed or incomplete host detection still installs locally. Every loopback endpoint
  (`tcp://0.0.0.0`, the whole `127.0.0.0/8` block, `[::]`, IPv4-mapped `[::ffff:127.x.x.x]`,
  upper-case `localhost`) counts as local, so a local daemon reached over tcp is not refused. The
  refusal's `docker_endpoint` and `check_prerequisites`' docker check detail replace any password
  in the endpoint URL with `***`.
  - `install_relayer` no longer returns caught `mkdir`/`curl`/`docker compose` error text to the
    client: the response carries a fixed message and the detail goes to the MCP server log (stderr).
  - `check_prerequisites` fails its `install_file_location` check for a remote daemon (it used to
    warn and pass), and its remediation text no longer recommends an SSH Docker context as the way
    to install.
  - README: the "Moving the install files to the Docker host" section is removed; "Remote Docker
    hosts" and the troubleshooting table describe the refusal.

## [0.10.3] — 2026-09-20

### Changed

- **British spellings removed from source comments and changelog prose (BUG-903).** The
  pre-push `us-spelling` gate is file-scoped, not line-scoped, so the nine pre-existing
  occurrences across five files — `src/tools/installRelayer.js`, `src/lib/dockerUtil.js`, two test files
  and five historical CHANGELOG entries — made every future change to those files inherit a
  blocking finding it did not cause. Comment and prose text only — no code path,
  identifier, or output string changed, and no test behavior changed.

## [0.10.2] — 2026-09-02

### Fixed

- **The install response no longer implies the compose file is on the Docker host when it
  isn't.** With `DOCKER_HOST` or an `ssh://` Docker context the MCP and the Docker daemon are
  different machines: `install_relayer` writes `docker-compose.yml` and `.env` locally with
  `mkdir`/`curl`/`fs` while `docker compose up` starts the containers remotely. The install
  works and no data is at risk — the compose uses named volumes, so everything is stored on
  the Docker host — but restarting, changing ports, or upgrading from that host needs files
  that are not there, and from an ephemeral sandbox the only copy exits with the sandbox.
  The old response reported one `install_path`, true on one machine only.
  - `check_prerequisites` raises an `install_file_location` warning when the daemon is remote,
    before anything is written, offering both fixes (run the MCP on the Docker host, or copy
    the directory after installing). It warns; it never blocks.
  - The ephemeral-environment remediation, which recommends the SSH context in the first
    place, now states that the install files stay in the ephemeral environment.
  - `install_relayer` returns `action_required` as the first field after `success` when the
    daemon is remote, plus a `file_location` block that states where files landed, where
    containers run, and where data lives as separate facts. `compose_path` and `install_path`
    are unchanged for existing callers.
  - Neither tool generates a shell command for the move. Getting one right means guessing the
    scp version, shell, ssh port, bastion, sudo policy and path in use, and a wrong command
    that looks right is worse than none. The response names the README section
    "Moving the install files to the Docker host", which carries three worked examples — an
    ssh Docker context, a non-standard port or bastion, and a host with no ssh route from the
    MCP machine — with the three footguns spelled out: keep the same directory name, copy to
    the parent directory, and create the destination first because scp will not create a
    missing parent.
  - `move_files` carries what a person substitutes into whichever example matches: source and
    destination machine and path, the detected Docker endpoint, the file list, the env-file
    contents, and `compose_source` / `compose_url` naming where the compose file came from.
    That last pair matters because the three sources need different recovery: the channel has
    a URL to re-fetch, a `compose_url` override is the caller's own file, and the bundled
    fallback exists only inside the npm package on the MCP machine, so that file has to travel.
  - **The destination directory must keep the same name.** Compose derives its project name
    from the directory it runs in and prefixes volume names with it, so landing the files in a
    differently-named directory makes `docker compose` there a different project: it would not
    see the running containers, and `docker compose up` would create a second set of empty
    volumes and then fail with a 409, because `container_name: xns-relayer` is pinned and that
    name is already taken. The response and the README both say so now.
  - A failed `mkdir` now names the machine that refused it — this is the first thing to fail
    when a workstation drives a remote daemon and the path is under `/opt`.
  - Both tool descriptions say the install spans two machines, so an agent choosing tools
    reads it before it runs them.

  Host detection is advisory throughout: a missing `getDockerHost`, a throwing one, or a
  remote flag with no nameable host all fall back to local rather than failing an install.

  Remote file staging over the same SSH connection, and a `data_path` option for dedicated
  data disks, remain unimplemented — see the tracker.

## [0.10.1] — 2026-08-19

### Added

- **Releases now carry the `.mcpb` desktop-extension bundle.** The CI jobs that build,
  smoke-test, and attach it landed after `0.10.0` was tagged, so `0.10.0` shipped without an
  artifact. This release is what exercises them: `bundle` packs the extension, unzips it, drives
  it over stdio and asserts the tool count and annotations survive the round trip; `release`
  attaches the result to the GitLab release. Nothing in the npm package changed — the version
  exists so the release path can run at all, because both jobs are gated on a `vX.Y.Z` tag.

## [0.10.0] — 2026-08-19

### Added

- **Ships as a desktop extension (MCPB bundle).** `manifest.json` at the repo root packages
  the existing stdio server as an [MCP Bundle](https://github.com/anthropics/mcpb) for
  one-click install in Claude Desktop, which is the submission route to Anthropic's
  Connectors Directory for a local-first server. Build with `npm run bundle`; validated
  against the 0.3 manifest schema and smoke-tested (initialize + `tools/list` returns all
  15 tools with titles and annotations intact). `manifest.json` `version` must be bumped in
  lockstep with `package.json`.
- **`npm run bundle` is pinned and actually runs.** The first cut called a bare `mcpb` after
  `npm ci --omit=dev`, and the CLI was in neither `dependencies` nor `devDependencies` — the
  script could not have worked. Both scripts now invoke
  `npx --yes @anthropic-ai/mcpb@2.1.2`, the same version the bundle was validated and packed
  with, and the README documents `npm run bundle` instead of an unversioned `npx`.
- **`src/__tests__/mcpbManifest.test.js` pins the manifest to everything it duplicates.**
  `manifest.json` is a fourth place the server's identity is written down, and the CI publish
  job validates only `package.json` and `server.json` against the release tag. The new tests
  pin the version across all three files, pin the manifest tool list to what the server
  actually registers at runtime, and check the fields directory review reads. Verified to bite:
  mutating the version and renaming a tool fails 3 of 8.
- **`PRIVACY.md`, plus a Privacy Policy section in the README.** A missing or incomplete
  privacy policy is an immediate rejection at directory review. `manifest.json` points at the
  canonical policy, `https://xns.tech/privacy-policy/` (live since 2021, verified 200).
  `PRIVACY.md` is a product-specific supplement carrying only claims verifiable in this
  codebase: no telemetry, OIDC tokens held in memory and never written to disk
  (`src/lib/tokenState.js`), the private-network-only host allowlist
  (`src/lib/hostAllowlist.js`), and the three XNS services contacted (`auth.xns.tech`,
  `console.xns.tech`, `releases.scpri.me`). Account-level terms are deliberately left to the
  canonical policy.

## [0.9.3] — 2026-08-18

### Changed

- **Pricing headline is now `$6.00 per TB-month`.** The README previously led with
  `$4.00 per network-TB-month`, which required the reader to apply an expansion ratio to
  reach their actual bill. XNS now quotes the all-in figure: store a terabyte, pay six
  dollars, with the erasure-coded protection included in the rate rather than metered on
  top. Matches `xns.tech/pricing.json` 2026.08.2 and every other public surface.

## [0.9.2] — 2026-08-18

### Fixed

- **Corrected the retention term in the README.** The pricing line claimed *no minimum
  retention* while linking to `xns.tech/pricing` as its authority. The actual term is a
  **30-day minimum with no separate early-delete fee**, which is what `pricing.json`,
  `llms.txt` and the pricing page have all stated throughout — the README was the only
  surface carrying the wrong term, and it had propagated to npm, the GitHub mirror and the
  Glama listing.
- **`package-lock.json` version realigned.** It had read `0.8.1` since that release and was
  not bumped for either 0.9.0 or 0.9.1, so `npm ci` installed a lockfile disagreeing with
  `package.json`. Now tracks the package version.

## [0.9.1] — 2026-08-18

### Fixed

- **`setup_cli_credentials` no longer writes your Muse token to disk.** The
  `~/.xns/credentials` file kept the live Keycloak JWT alongside the S3 keys, for no
  consumer: the `xns` CLI requires the `muse_token` key to be present but never reads its
  value. The token expires within minutes, there is no refresh token to renew it, and until
  it expires anyone who can read the file has Muse-API reach well beyond S3. The key is
  still written, now empty, so the CLI's five-key schema is satisfied. The access and secret
  keys stay — S3 request signing needs them in plaintext, the same as `~/.aws/credentials`.

## [0.9.0] — 2026-08-18

### Added

- **Every tool now declares its risk in machine-readable form.** All 15 tools carry
  explicitly-set `readOnlyHint`, `destructiveHint`, and `openWorldHint` annotations, so a
  client can tell a read-only lookup from an installer by reading `tools/list` — without
  parsing the README. Five tools are marked destructive: `install_relayer`,
  `restart_service`, `manage_backups`, `update_settings`, and `setup_cli_credentials`
  (which overwrites `~/.xns/credentials` outright). Seven are read-only. None of the three
  hints is left to the spec default on any tool — an omitted hint is not the same claim as
  an explicit `false`.
- **Cursor install instructions**, beside the existing Claude Desktop block rather than
  below the fold, pinned to `@latest`.
- **`websiteUrl` in `server.json`**, so the registry card links back to the project.
- Keywords `zero-egress`, `rag-infrastructure`, `agentic-workflows`, and `agentic`.

### Changed

- **Migrated all 15 tools from the deprecated `server.tool` to `registerTool`.** Handler
  behavior is unchanged — every handler body is byte-identical, as are all 15 tool
  descriptions and input schemas. Only the registration call and its metadata moved.
- The runtime server now announces `tech.xns/relayer`, matching the name published to the
  MCP registry and to npm. That name and the version are both read from `package.json`, so
  the runtime, the package, and the registry card cannot drift apart, and a test now pins
  what the running server actually announces rather than only what the JSON files say.

### Internal

- The mock-shape coupling that had 95 registration assertions spread across 18 test files
  reaching into positional argument indexes now goes through one shared accessor, with a
  regression lock that fails the build if a test bypasses it.
- New annotation-presence test: stripping any single annotation fails the build.

## [0.8.1] — 2026-08-14

### Fixed

- **`verify_storage` no longer dead-ends when called without keys or a token
  (BUG-366).** 0.8.0 required a `muse_token` parameter on the self-provisioning
  path, but no tool ever hands the token to the agent — the OIDC session lives
  inside the server. Found by the post-merge functional test; 0.8.0 was never
  published to npm. The tool now reuses the sign-in session established by
  `get_host_tags`/`configure_vpd`, or starts a browser sign-in itself;
  `muse_token` remains as an explicit override.
- **The browser sign-in window is now 30 minutes** (was a hard-coded 5, which
  timed out real humans), overridable via `timeoutMs`.
- **Messages this tool authors itself now reach the client** — input-validation
  and sign-in-guidance text (e.g. the `relayer_ui_url` allowlist reason) is no
  longer hidden behind "See server log for detail". Caught provider/response
  text stays server-side, unchanged.
- **Cleanup no longer cries wolf after a definitive mint refusal.** When the
  server answers a mint with an HTTP error or `success:false`, no user exists,
  so no cleanup is attempted and no `cleanup_warning` is emitted. Lost-response
  cases (timeouts, socket resets) still attempt cleanup as before.
- **OIDC callback pages declare `charset=utf-8`** — the em dash no longer
  renders as mojibake in the browser.

## [0.8.0] — 2026-08-13

### Changed

- **`verify_storage` provisions its own credential — you are never asked for keys.**
  Called with just your OIDC session (`muse_token`), the tool mints a throwaway IAM
  user with a policy scoped to `mcp-verify-*` test buckets, runs the round-trip, and
  deletes the user, the policy, and the test bucket afterwards — pass or fail. A
  cleanup step that cannot complete says so in a `cleanup_warning` (including
  failures the server reports in a response body, not just network errors) and
  never turns a passing verification into a failure. Intent-flagged resources are
  always cleaned up even when the response was lost (timeout, socket reset);
  cleanup suppresses warnings only when the server confirms the resource does not
  exist. All token-carrying requests disable HTTP redirects (`maxRedirects: 0`) to
  prevent an allowlisted host from redirecting the token to a public endpoint.
  Operators who genuinely hold keys can
  still pass `access_key_id`/`secret_access_key` to skip provisioning entirely. The
  word "fullaccess" no longer appears anywhere in the tool surface, and a regression
  test keeps it that way.

- **Mint and provisioning failures name the failing step; full detail goes to the
  server log** rather than the tool response (agent-context hygiene — no provider
  error text is returned to the MCP client). Cleanup warnings use the same pattern.

- **`relayer_ui_url` must point at a loopback or private-network host** (localhost,
  127.0.0.0/8, ::1, 10/8, 172.16/12, 192.168/16, or *.local) and is URL-validated
  at the Zod schema boundary. A public-internet URL is rejected before any request
  carrying the token.

### Added

- **`start_registration` replaces `register_account`.** Sign-up now happens in your
  browser on the Keycloak page — the agent hands over a URL and never sees, asks for,
  or transmits a password; no tool in this package accepts one (also regression-tested).
  `check_email_verified` remains the completion signal. Two honest notes: the final
  browser redirect after sign-up may show a connection error (expected — nothing
  listens on the loopback callback), and registrations made this way do not carry an
  affiliate referral code (the old Console2 path did; accepted for this release).

- **`check_prerequisites` now recognizes an environment that cannot keep your
  install.** Inside an ephemeral container (sandbox, CI runner) it reports the
  environment as ephemeral — as a warning with a concrete next step (point Docker at
  a persistent host over an SSH context, or hand the install to an operator), never
  as a failure. The same guidance is in the README above the install section.

### Removed

- `register_account`, its password parameter, and its broken call against the
  current registration API (it had been failing with a 400 since 2026-05
  independently of this release).

## [0.7.0] — 2026-08-08

### Added

- **`install_relayer` presents its exposure decisions instead of pre-choosing them.**
  The tool description now names each decision on this surface with its default and
  what that default costs, so an agent driving the installer makes the choice
  deliberately rather than inheriting it:
  - `bind_address` — which host interface Docker publishes ports on. Default is empty
    (all interfaces), which is what shipped before and what makes the dashboard answer
    from any machine on the LAN with no configuration. Set `127.0.0.1` for
    loopback-only.
  - `ui_tls_enabled` / `s3_tls_enabled` — both default off, both **described only**.
    They are named here so the decision is visible; they are not wired to behavior in
    this release, and the description and success JSON both say so plainly rather than
    letting a caller believe setting one did something.

  The description also discloses that the prerequisite check binds `0.0.0.0` regardless
  of `bind_address`, because it does.

- **`bind_address` reports whether it was actually applied.** The value is written to
  the `.env` on the channel and bundled-fallback paths; the `compose_url` override path
  writes no `.env` and passes `BIND_ADDRESS` in the Docker Compose process environment
  only. Either way it takes effect only if the compose in use references
  `BIND_ADDRESS` in its port declarations. The bundled fallback compose does; the
  channel compose and any `compose_url` override are fetched remotely and are never read
  by this process. The success JSON's new `bind_address_applied` field therefore says
  `yes` on the bundled path and `unknown` on the others, instead of asserting a
  restriction that may not exist. An operator who sets `127.0.0.1` and is not actually
  bound to loopback needs to be told that, not reassured.

- **`install_relayer` states the binding it composed.** The success JSON now carries a
  `binding` block: the UI and S3 host→container port pairs, where those values were
  written, and an explicitly labeled `reachability` note. The installer is one of the
  three out-of-band channels an operator can consult when a connection is refused, so
  it now says what it published instead of staying silent. Reachability is labeled
  *configured — not verified from this process* and points at `docker port xns-relayer`
  on the host, rather than asserting a publication this process cannot see.
  Container ports are reported only where they are known: on the normal install they
  come from the channel compose this installer fetches, but a caller-supplied
  `compose_url` may remap them and is never read here, so those values are `null` and
  no `.env` is written on that path — the ports are passed to `docker compose` at
  runtime instead.
- **Discovery metadata for agentic clients.** npm keywords expanded from four to
  fourteen (`mcp-server`, `model-context-protocol`, `object-storage`, `s3`,
  `self-hosted`, `ai-agent`, `stdio` and others), aligned with the README, the
  official MCP Registry entry, and the xns.tech machine surfaces. The package was
  live in the registry but effectively invisible in the directories agents actually
  search.
- **README badges and a one-command install.** npm version, license, and supported
  Node badges render from live npm data (so they cannot drift), plus a
  `claude mcp add` snippet alongside the existing `claude_desktop_config.json` block.
- **`CONTRIBUTING.md` and `.github/PULL_REQUEST_TEMPLATE.md`.** A stranger arriving
  at the GitHub mirror is told plainly that the mirror is read-only, that
  development happens on GitLab, and where to file issues and merge requests.
- **Identity contract tests** (`src/__tests__/registryIdentity.test.js`). Thirteen
  tests hold `mcpName`, package name, version, and repository host in agreement
  across `package.json` and `server.json`, and guard the README's tool count and
  keyword invariants against drift.

The four discovery/documentation entries above change no runtime behavior. The
repository URLs stay on GitLab in both `package.json` and `server.json` — that was a
deliberate call, so the registry's ownership verification is unaffected. `server.json`
does carry the new version number, because the registry manifest and the package must
agree; publishing 0.7.0 to npm therefore also needs the registry entry republished.

## [0.6.1] — 2026-06-17

### Added

- **`mcpName` field (`tech.xns/relayer`).** Enables ownership verification for the
  official MCP Registry (`registry.modelcontextprotocol.io`); the registry matches
  this against the `server.json` `name`. npm versions are immutable, so this required
  a new release before the first registry publish.

## [0.6.0] — 2026-06-11

### Added

- **Day-2 management tools (12-15).** `describe_settings` / `update_settings` — a
  curated, whitelist-enforced settings surface (worker/concurrency tuning, backup
  schedule, cost center/CCID) over `GET`/`PUT /api/v1/config`; the full advanced
  catalog is deliberately not exposed, and unknown or protected keys are rejected
  with the allowed list. `restart_service` — per-service or full restart via
  `GET /api/v1/system/restart[/:service]`, standalone because it is disruptive and
  separately confirmable. `manage_backups` — list/start/restore/delete over the
  backup API, with selective-component restore (`db`, `conf`, `hostio`, `samba`).
  `update_settings` requires relayer-ui >= 3.43.3 (the `[REDACTED]` database-password
  round-trip guard).
- **`configure_vpd` `dry_run`.** Routes to HostIO's read-only evaluate endpoint
  (the VPD evaluation single-source-of-truth) and returns matched data/parity host
  counts without applying. Relayer builds that predate the endpoint report
  `preview_supported: false` instead of erroring; no MCP update is needed once the
  endpoint ships.
- **`get_host_tags` read-back.** Now also returns the currently applied VPD
  expressions (`current` with an `is_default` flag) via HostIO `getexpressions`,
  degrading to tags-only if the read-back is unavailable.

### Fixed

- **Both VPD tools were broken in <= 0.5.2 — wrong proxy path.** The tools called
  `/api/v1/proxy/hostio/v1/hostio/...`, but the relayer-ui proxy prepends
  `/v1/hostio/` to the wildcard, producing `/v1/hostio/v1/hostio/...` → HostIO 404
  (verified live). The proxy wraps that failure as HTTP 200
  `{success:false, state}`, which `get_host_tags` then returned as if it were the
  tag list. Paths corrected; proxy-wrapped failures are now detected and reported
  as errors on every HostIO call.
- **`configure_vpd` silently discarded every custom selection — wrong wire keys.**
  The payload used `{data_expression, parity_expression}`, but HostIO's
  `SetExpressionsRequest` decodes `{data, parity}`; both fields arrived empty and
  HostIO substituted the all-hosts default while the tool reported success. The
  wire payload now matches the HostIO contract (tool parameter names unchanged).

## [0.5.2] — 2026-06-09

### Fixed

- **`install_relayer` offline fallback no longer orphans data (tacom beta bug #2).**
  The bundled `src/templates/docker-compose.yml` used a bind mount (`./data:/relayer`)
  while the channel bundle uses the named volume `relayer_data`. Because the default
  install fetches the channel bundle and only writes this template when that fetch
  fails, an online-vs-offline install silently switched the mount target and the
  user's S3 buckets appeared to vanish (data orphaned in the unmounted volume). The
  fallback now uses the same `relayer_data` named volume as the channel bundle. A new
  storage-strategy parity test asserts the named volume + `pull_policy: always` so the
  two composes can never drift on storage again.
  - Migration note: an EXISTING offline-fallback install that already has data in a
    `./data` bind mount must not be silently switched — the install preflight already
    refuses an in-place reinstall while the container exists. To migrate, copy the
    `./data` contents into the `relayer_data` volume, or keep the old layout via a
    custom `compose_url`.

### Fixed

- **`verify_storage` self-cleanup (W3-AC1):** The tool now removes its `mcp-verify-*`
  test bucket and object in a `finally`-style block — whether the verification passes
  or fails. A cleanup failure is non-fatal: it is noted in the response as
  `cleanup_warning` and never flips a passing result to a failure.
- **`verify_storage` fullaccess credential requirement (W3-AC2):** The tool
  description now explicitly states that fullaccess credentials (the admin key pair
  from the Relayer UI IAM page) are required. Credential-error responses include a
  `credential_requirement` field repeating the requirement.
- **`verify_storage` explicit-IP guidance (W3-AC3):** When the endpoint was
  auto-detected from the Docker context, both success and failure responses include
  guidance on passing an explicit `endpoint` IP (e.g. `http://<ip>:9000`) when
  auto-detection cannot reach the host.
- **`install_relayer` injectable channel URL seam (W3-AC4):** The channel compose
  URL (`https://releases.scpri.me/relayer/beta/docker-compose.yml`) is now
  injectable via `options.channelComposeUrl` — no override produces byte-identical
  production behavior; tests can inject a custom URL without network access.
- **`s3Client` delete wrappers:** Added `deleteObject` and `deleteBucket` thin
  wrappers (using `DeleteObjectCommand` / `DeleteBucketCommand` from the AWS SDK)
  so the cleanup path in `verify_storage` can operate through the same injectable
  client interface used for create/put/get.

## [0.5.0] — 2026-06-04

### Fixed

- **`install_relayer` now installs the full channel bundle — monitoring stack
  included.** Beta-tester report: MCP installs shipped no Prometheus/Grafana,
  leaving the dashboards under Monitoring in the web UI dead. The default path
  now fetches the canonical beta channel compose
  (`https://releases.scpri.me/relayer/beta/docker-compose.yml` — relayer +
  Prometheus + Grafana + node-exporter) instead of writing a relayer-only bundled
  template. The bundled template remains as an **offline fallback** only, is
  reconciled to service parity with the channel bundle (monitoring stack +
  `privileged: true`), and jest contract tests now enforce that parity so the
  relayer-only drift cannot silently return. Fallback installs say so in the
  response (`source: "bundled-fallback"` + note).

### Changed

- **`check_relayer_health` now checks the monitoring sidecars.** A missing
  Prometheus or Grafana container reports `degraded: true` with a named
  `components.monitoring` entry and a message suffix — surfaced, never
  swallowed — without blocking the core install/claim flow.

## [0.4.0] — 2026-06-04

Addresses homelab beta-tester feedback: Node 18 on stock Ubuntu, Claude Code on
a jump host with a remote Docker daemon, and install collisions with an
existing alpha-channel deployment.

### Changed

- **`install_relayer` now targets the canonical beta release channel on the XNS
  releases registry: `releases.scpri.me/xns-relayer:beta-latest`** (anonymous
  pull, no `docker login`) — replacing Docker Hub `scprime/xns-relayer:beta`.
  The Hub tag is a production *fleet* registry artifact, not a release channel;
  it had not been refreshed since 2025-08 and installs through it shipped a
  10-month-old Relayer. `compose_url` can point at the full channel bundle
  (relayer + monitoring) at
  `https://releases.scpri.me/relayer/beta/docker-compose.yml`. A regression
  test pins the bundled template to the releases registry so a Hub reference
  can never silently return. `check_prerequisites` now also probes
  `releases.scpri.me` (the registry the install pulls from) alongside
  console/auth connectivity.
- **BREAKING (vs 0.3.0): `install_relayer` param `minio_port` is now `s3_port`**,
  and the generated `.env` / compose interpolation var `MINIO_PORT` is now
  `S3_PORT`. Port 9000 is served by the Relayer **S3 Gateway**; the MinIO
  naming was legacy and is purged from the public API. MCP clients read the
  tool schema live, so agents adapt automatically; only the unpublished-channel
  0.3.0 signature is affected.

### Added

- **Remote Docker host support.** The MCP now resolves WHERE the Docker daemon
  runs (honoring `DOCKER_HOST` and the active `docker context`, e.g.
  `ssh://user@host`) via `dockerUtil.getDockerHost()`:
  - `check_relayer_health` and `verify_storage` probe the Docker host instead
    of hardcoded `localhost` (override with the new `host` / existing
    `endpoint` params).
  - `check_relayer_health` gains `ui_port` / `s3_port` params matching
    `install_relayer`'s custom ports.
  - `check_prerequisites` skips the local port bind-probe when the daemon is
    remote (it would test the wrong machine) and reports the checks as skipped
    with instructions, and names the remote host in the docker check.
- **Fresh-install preflight.** `install_relayer` now detects an existing
  `xns-relayer` container — running or stopped, any channel (including alpha
  installs from `releases.scpri.me`) — via `dockerUtil.findContainer()`
  (`docker ps -a`, exact name) and fails fast with migration steps instead of a
  docker name-conflict error. `check_prerequisites` surfaces the same
  condition early as an `existing_install` warning.
- **Node version guard.** `src/index.js` checks `process.versions.node` before
  loading the SDK; on Node < 20 it exits with nvm/NodeSource install guidance
  (Ubuntu's default apt repo ships Node 18) instead of a dependency stack
  trace.
- README: Requirements section with Node 20 install one-liners, Remote Docker
  hosts guide (`docker context create --docker "host=ssh://..."`), fresh-vs-
  existing-deployment guide, troubleshooting table; tool table now lists all 11
  tools (`setup_cli_credentials` was missing).

### Fixed

- MCP server version reported over the protocol now reads from `package.json`
  instead of a hardcoded stale `'0.1.0'`.
- `check_relayer_health` host input: any scheme prefix (`http://`, `tcp://`,
  `ssh://`) is stripped before composing probe URLs, and loopback aliases
  (`127.0.0.1`, `[::1]`) classify as local, not remote.

## [0.3.0] — 2026-06-03

### Changed
- **License is now Apache-2.0** (permissive, open source) — replaces the prior
  proprietary license. Adds `LICENSE` (full Apache-2.0 text) + `NOTICE`, sets
  `package.json` `license: "Apache-2.0"`, and ships both in the npm tarball
  (`files`). The MCP can now be published to the wider world on release.
- `install_relayer` bundled compose now pins the **pre-release `:beta` channel**
  (`scprime/xns-relayer:beta`) instead of `:stable`, so alpha/beta testers
  exercise the current Relayer agentically. The image tag flips to `:stable` at
  general release — a one-line change in `src/templates/docker-compose.yml`.
  Tool params and the `compose_url` override are unchanged.
- **Packaging:** `files` now lists the runtime subdirs explicitly
  (`src/index.js`, `src/lib/`, `src/tools/`, `src/templates/`) instead of all of
  `src/`, so the published tarball no longer ships the jest suite — 38 → 24
  files, 35.2 kB → 23.8 kB packed. Removed the `.npmignore`, which was dead
  config: a `files` allowlist overrides `.npmignore`, so it never excluded the
  tests it listed. (0.3.0 is not yet published, so this folds into it.)
- **Package scope is `@xns-cloud`**: the npm org is `xns-cloud`, so the package
  publishes as `@xns-cloud/relayer-mcp`. Nothing was ever published under any
  prior scope.

## [0.2.0] — 2026-05-30

### Changed
- `install_relayer` now writes the compose file **and** `.env` for the user — a
  first-time user (who has never heard of a Relayer) no longer hand-authors
  either file. Defaults to the documented released install: Docker Hub
  `scprime/xns-relayer:stable`, relayer-only, ports 8888 (UI) + 9000 (S3).
  Mirrors https://xns.tech/docs/windows-ui/.
  - `compose_url` is now **optional** — kept only as an override for custom
    installs. Omitting it (the normal path) writes the bundled compose.
  - New optional `ui_port` / `minio_port` params (default 8888 / 9000) flow into
    the generated `.env` and the `docker compose` env, so a port conflict found
    by `check_prerequisites` can be remapped without editing files.
- Bundled released compose shipped at `src/templates/docker-compose.yml`
  (covered by `package.json` `files: ["src/"]` — verified in the npm tarball).
  SMB ports 139/445 are intentionally not exposed (445 is held by Windows SMB
  on consumer hosts and would fail the install).

### Fixed
- `index.test.js` asserted 10 registered tools; it has been 11 since
  `setup_cli_credentials` (tool 11) merged. Corrected the count + name list so
  the suite is green on the default branch.

## [0.1.0] — 2026-05-26

### Added
- Initial release of `@xns-cloud/relayer-mcp` — MCP server for XNS Relayer onboarding.
- 10 MCP tools (stdio transport) orchestrating end-to-end Relayer setup:
  - `check_prerequisites` — Docker, ports, disk, connectivity checks with remediation hints.
  - `register_account` — E2 account registration (POST /api/auth/register); 409 skip hint, 422 validation detail.
  - `check_email_verified` — 15s polling with 30-min timeout and auto-resend; three-state response.
  - `install_relayer` — Docker Compose download + `docker compose up -d` via execFile (no shell).
  - `check_relayer_health` — UI/S3/HostIO health polling (300s timeout); HostIO null before auth.
  - `start_claim` — Claim session initiation; 402 payment-required stop (no TTL loop).
  - `check_claim_status` — 10s claim state polling (STATE_1/2/3); 402 stop, 404 expiry.
  - `get_host_tags` — HostIO tags via OIDC-authenticated relayer-ui proxy; 401 re-auth.
  - `configure_vpd` — CEL expression submission; too-few-hosts 400 names 10/20 threshold.
  - `verify_storage` — S3 round-trip (CreateBucket/PutObject/GetObject) at localhost:9000.
- OIDC Authorization Code + PKCE (S256) token acquisition (`src/lib/oidcAuth.js`) for tools 8/9.
  - Loopback `127.0.0.1` listener, browser-based sign-in, code-to-token exchange, refresh.
  - Interface designed for future extraction to `@xns-cloud/relayer-auth` (CLI reuse).
- Shared libraries: httpClient, pollUntil, dockerUtil (execFile only), s3Client.
- npx distribution: `npx @xns-cloud/relayer-mcp@latest` in Claude Desktop config.
