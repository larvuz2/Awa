# Security policy

AWA holds people's money and acts on their behalf, so a security problem in it can cost someone real money. Thank you
for reporting one responsibly.

## Reporting a vulnerability

Report it privately through GitHub: on this repository, open **Security**, then **Report a vulnerability**
(a private security advisory). Do not open an issue, a pull request, or a discussion, and do not post it anywhere
public until a fix is released.

Include what you can of:

- what an attacker can do, and which principal they start as (an anonymous visitor, a signed-in user, a connected
  service, the agent itself through a prompt or a page it reads);
- the steps to reproduce it, against the in-browser demo or a local `npm run dev` where possible;
- the commit you tested and any logs, with your own keys and tokens removed.

We aim to acknowledge a report within three business days and to agree on a disclosure date with you once the problem
is confirmed. We credit reporters in the advisory unless you ask us not to.

## Scope

In scope is anything that lets the agent or another user **move money** or **read another user's data**, and anything
that weakens the guarantees that prevent it. For example:

- A user, a visitor, or a webhook reaching another user's workspace, ledger, decisions, library, connectors, or
  billing, through the API, the event stream, or the database's row-level security.
- Money moving without passing the risk engine, without a required approval, beyond a user's limits, or from a
  paper treasury into a live one.
- The agent, through a prompt injection in a page, a document, or a connector's data, calling a tool it should not,
  escaping its user's scope, or getting a decision executed that the risk engine should have blocked or held for
  approval.
- A ledger entry being changed or deleted, a balance disagreeing with the ledger, or a claimed result being recorded
  as verified.
- Forged or replayed Stripe webhooks crediting an account or changing a plan; the cron endpoint running without its
  secret.
- Leaks of credentials: Supabase secret keys, Stripe keys, the Anthropic API key, connector tokens, or a user's access
  token.
- Cross-site scripting or other injection on the site that could act as a signed-in user.

Out of scope:

- The agent making a poor economic decision within the user's own policy. That is a bug or a feature request, not a
  vulnerability.
- Problems in a third-party service itself (Supabase, Stripe, Google Cloud, Netlify, Anthropic). Report those to the
  service.
- Findings that need a compromised device or browser of the victim, or physical access.
- Missing best-practice headers or rate limits with no demonstrated impact.

## Supported versions

AWA is developed on `main`, and fixes land there. Deployments should track it.
