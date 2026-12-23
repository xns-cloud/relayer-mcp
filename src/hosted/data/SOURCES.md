# Vendored data

Read-only copies, refreshed by hand when the source changes. The hosted connector reads them
from disk and never fetches them at run time.

| File | Source | Version or commit | SHA-256 |
|---|---|---|---|
| `pricing.json` | https://xns.tech/pricing.json | version 2026.12.3, plan names XNS Hold and XNS Flow | `8291447c6fe9d2259ac903fcd0445dd4a913c8985638e2a9e6a544654c4ea3e0` |
| `competitors.json` | https://xns.tech/competitors.json | version 2026.12.2, valid through 2026-12-31, with the changes below | `e1933d5aaf2b191692f86887dedb9fcbd5e03802bc6be5dd5f83ea6e0f403fb6` |
| `cloud-init.yaml` | relayer-quickstart `cloud/cloud-init.yaml` | commit `bbc80d0cc4adad12d72d4e47c5b987fd28ca7216` | `7ad65cd37421c6b0b6fbcc9af858ce12aaf4d7eb5c1914d28f1c8dd646edfd2d` |

`competitors.json` is ahead of the site's copy: Cloudflare R2 carries its announced January 1, 2027
price (`announced_change`), and Wasabi, Tigris and R2 were read again on 2026-12-22. Carry both
into the site's copy at its next refresh.

`cloud-init.yaml` is returned unchanged by `get_relayer_setup_bundle`. The competitor prices
expire on the date above; refresh the file before then.
