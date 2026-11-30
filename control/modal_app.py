# This Source Code Form is subject to the terms of the Mozilla Public
# License, v. 2.0. If a copy of the MPL was not distributed with this
# file, You can obtain one at https://mozilla.org/MPL/2.0/.

"""AWA's control plane on Modal: `modal deploy control/modal_app.py`, from the repository root.

The image is `control/Dockerfile`, the same one Cloud Run runs, built with the repository as its
context and Python added for Modal's own runtime. The server runs as one always-on container
(`min_containers=1`, `max_containers=1`): the engine keeps each user's live state in process, so a
second container would run the same users' agents twice, and the in-process scheduler needs the
container awake to wake the agents. Requests are served through `web_server`, which forwards the
container's port as is, so the event stream (server-sent events) passes through unbuffered.

Configuration is the Modal Secret `awa`, the same variables `control/.env.example` documents. It
must name the Supabase project and its secret key, and the site's origin for CORS and Stripe's
return URLs; the server refuses to start in production without Supabase, so a missing key fails the
deploy's health check instead of serving one shared workspace. `ANTHROPIC_API_KEY` turns on the
Claude Agent SDK runtime, and the Stripe keys turn on subscription billing; without them the agent
is scripted and checkout answers 501.

Real money (USDC on Base) is the same Secret's business:

- `CDP_API_KEY_ID`, `CDP_API_KEY_SECRET`, `CDP_WALLET_SECRET`: Coinbase Developer Platform Server
  Wallets, the custody of every agent's own account. Without all three, real money is off.
- `AWA_CHAIN`: `base-sepolia` unless set to `base`; `BASE_RPC_URL`, the Base JSON-RPC endpoint the
  chain is read through (the public one, rate-limited, without it); `CDP_PAYMASTER_URL`, the
  paymaster that pays gas on mainnet.
- `AWA_USDC_VAULT`: the ERC-4626 USDC vault of the savings venue; `AWA_REVENUE_ADDRESS`: where plan
  payments from the balance go.
- `NOWPAYMENTS_API_KEY`, `NOWPAYMENTS_IPN_SECRET`: deposits in other coins, on mainnet, with
  notifications at `<AWA_API_URL>/v1/crypto/webhook`.

The agent's child process receives none of these.
"""

from pathlib import Path

import modal

REPO = Path(__file__).resolve().parent.parent
PORT = 8080

image = modal.Image.from_dockerfile(
    REPO / "control" / "Dockerfile",
    context_dir=REPO,
    add_python="3.12",
    # What the Dockerfile never copies, kept out of the build context.
    ignore=["**/node_modules", "**/dist", ".git", "docs", "web/src", "web/public", "web/app", "supabase", ".github"],
)

app = modal.App("awa-control")
secret = modal.Secret.from_name("awa", required_keys=["SUPABASE_URL", "SUPABASE_SECRET_KEY", "AWA_SITE_URL"])


@app.function(image=image, secrets=[secret], min_containers=1, max_containers=1, cpu=1.0, memory=1024, timeout=86_400)
@modal.concurrent(max_inputs=500)
@modal.web_server(PORT, startup_timeout=120)
def control() -> None:
    """Starts the control plane in the background; Modal routes requests to `PORT` once it listens."""
    import os
    import subprocess

    subprocess.Popen(
        ["node", "dist/main.js"],
        cwd="/app/control",
        env={**os.environ, "HOST": "0.0.0.0", "PORT": str(PORT), "NODE_ENV": "production"},
    )
