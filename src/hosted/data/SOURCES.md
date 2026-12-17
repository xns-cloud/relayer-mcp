# Vendored data

Read-only copies, refreshed by hand when the source changes. The hosted connector reads them
from disk and never fetches them at run time.

| File | Source | Version or commit | SHA-256 |
|---|---|---|---|
| `pricing.json` | https://xns.tech/pricing.json | version 2026.12.3, plan names XNS Hold and XNS Flow | `8291447c6fe9d2259ac903fcd0445dd4a913c8985638e2a9e6a544654c4ea3e0` |
| `competitors.json` | https://xns.tech/competitors.json | version 2026.12.2, valid through 2026-12-31 | `024a3d66ba9e91a2ed556e64a667406e3945b344e85ea2f746bfea644c2e912f` |
| `cloud-init.yaml` | relayer-quickstart `cloud/cloud-init.yaml` | commit `bbc80d0cc4adad12d72d4e47c5b987fd28ca7216` | `7ad65cd37421c6b0b6fbcc9af858ce12aaf4d7eb5c1914d28f1c8dd646edfd2d` |

`cloud-init.yaml` is returned unchanged by `get_relayer_setup_bundle`. The competitor prices
expire on the date above; refresh the file before then.
