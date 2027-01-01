# Privacy — XNS Relayer MCP server and XNS Cloud Storage connector

**The canonical XNS privacy policy is <https://xns.tech/privacy-policy/>.** It governs your
XNS account and the services this software talks to, and it takes precedence over anything
here.

This file is a product-specific supplement, not account-level terms. It has two parts, one
for each piece of software. The first is the XNS Relayer MCP server, the package that runs on
your machine. The second, near the end, is the XNS Cloud Storage connector, which XNS runs for
use in Claude. Every claim about the package is verifiable in the source.

## What this software is

The XNS Relayer MCP server is a local process that an AI agent starts over stdio. It runs on
your own machine and collects nothing. No XNS service sits in the middle: nothing of ours observes your
conversation, your prompts, or the agent's tool calls.

## The server collects nothing

There is no analytics, no telemetry, no crash reporting, and no usage counter in this
package. It does not phone home. The one tag it sends is on the default compose download of
`install_relayer`, fetched as `docker-compose.yml?src=mcp`: `src=mcp` is an anonymous source
tag, the same fixed word for every user and carrying no identifier, used to count downloads by
source. The `.env` download and a `compose_url` you pass carry no tag.

## What leaves your machine, and where it goes

Only through the ordinary, visible operation of the tools you ask the agent to run:

| Tool activity | What travels | Which service |
|---|---|---|
| Creating an account, signing in | Your credentials, entered by you in your own browser | `auth.xns.tech` (Keycloak) |
| Claiming a Relayer to your account | The claim session and the installation's identity | `console.xns.tech` |
| Reading or changing settings, host selection, backups | The setting values you ask to read or change | `console.xns.tech` |
| Installing or updating the Relayer | An anonymous download of the Docker Compose bundle and images; the default compose URL carries the source tag `?src=mcp`, with no identifier | `releases.xns.tech`; the `prom/node-exporter` image comes from Docker Hub |

The agent never handles your password. Sign-in happens in your browser against our identity
service; the extension receives only a short-lived access token.

How XNS handles what those services receive is covered by the canonical policy above.

## What stays on your machine

- **Access tokens are held in memory only** (`src/lib/tokenState.js`) and are discarded when
  the process exits. They are never written to disk.
- **S3 credentials** provisioned by `setup_cli_credentials` are written to
  `~/.xns/credentials`, mode `0600`, on your machine, for your CLI to use.
- **Relayer management requests carry no stored objects.** The tools that set up and manage
  the Relayer send it settings, claims and credentials, never your files.
- **The file tools do pass object data through this process.** Files in your own storage go
  between your machine and your own endpoint, not through XNS. `get_object` returns an
  object's text to the assistant in its reply (up to 1 MiB), and `put_object` reads the text
  or the local file you name and uploads it to your S3 endpoint. These requests are signed
  with your S3 keys and go to the endpoint you configured, not to XNS. `presign_url` makes
  a link and sends no object data.

Both are yours to delete at any time.

## Network boundary

No tool sends your sign-in token to a Relayer over plain http on the public internet. The tools that carry the token
(`setup_cli_credentials`, `get_host_tags`, `configure_vpd`, the settings, restart and backup
tools) send it only to the Relayer UI you configured with `XNS_RELAYER_URL` (by default
`http://localhost:8888`). A host that is not `localhost`, loopback, private or `*.local` must be
`https://`, or the server refuses to start; redirects are never followed on those requests.
The S3 data tools (`list_buckets` and the rest) send signed S3 requests, never the token, to the
endpoint in `XNS_S3_ENDPOINT` or your `~/.xns/credentials` profile, under the same https rule;
a request signature carries the access key id, never the secret. `put_object` reads a local file
only when you or the assistant name its absolute path, and refuses files in `~/.xns`, `~/.ssh`,
`~/.aws` and similar key folders. `verify_storage` runs the Relayer host it is given through an allowlist
that permits only `localhost`, loopback, RFC 1918 private ranges (`10/8`, `172.16/12`,
`192.168/16`), and `*.local` (`src/lib/hostAllowlist.js`). Two inputs are not limited to
private addresses: the `host` of `check_relayer_health`, which gets plain HTTP health probes;
and the S3 `endpoint` of `verify_storage` (by default port 9000 on the Docker host), which gets the
round-trip test as S3 requests signed with a throwaway key (or the keys you pass). A signed
request carries the access key id and a signature, never the secret. The tool deletes a
throwaway key after the test, pass or fail; if that deletion fails, the reply carries a
`cleanup_warning` and the key stays until you remove it. The `compose_url` of
`install_relayer`, which is downloaded and run by Docker as root, is limited the same way
plus `https://releases.xns.tech` and `file://` URLs; any other host is refused before
anything is downloaded. Apart from those, the only public hosts the package contacts are the
three XNS services named above and, for the `prom/node-exporter` image that an install
pulls, Docker Hub.

## Stopping it

Nothing runs in the background. Quitting the agent stops the server; uninstalling the
extension removes it entirely.

## The XNS Cloud Storage connector

The connector is the server XNS runs at `https://mcp.xns.tech/mcp` for use in Claude. It is
separate from the package above.

- What you save in the sandbox passes through the connector to our demo server. The contents
  are deleted when the sandbox ends: after 30 minutes without use, and after 2 hours at most.
- File names can stay in access logs for 30 days.
- Files in your own storage never touch the connector.
- The connector's own log holds the time, the tool, a code derived from your account if you
  signed in, the outcome and how long it took. It never holds file contents or names.

## Contact

<https://xns.tech> — see the canonical policy for the current contact address.
