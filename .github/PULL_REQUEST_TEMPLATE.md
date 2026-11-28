<!--
Thanks for contributing to AWA. Fill in each section; delete none. CONTRIBUTING.md has the details.
A pull request that fixes a security problem is not opened here: see SECURITY.md.
-->

## What changed

<!-- What the change does and why. Link the issue it closes (`Closes #123`). -->

## How it was tested

<!-- The commands you ran and what they showed. For a bug: how you reproduced it before the change,
and how you know it is gone after. For the interface: which pages you looked at, in which browsers. -->

- [ ] `npm run typecheck && npm test` passes
- [ ] `npm run build --workspace web` passes (if `web/`, `core/`, or `catalog.json` changed)
- [ ] Tested in the in-browser demo (if the interface or the engine changed)

## Money movement and risk

Does this change touch any of the following? Check each that applies and explain it below.

- [ ] The ledger, the treasury fold, or anything that writes a ledger entry
- [ ] The risk engine's checks, the default policy, or when a decision needs approval
- [ ] The allocator
- [ ] A tool that can move capital, or a connector scope that can
- [ ] Whether a result is `verified` (confirmed by a connector or the paper engine) or claimed
- [ ] Billing, Stripe webhooks, plan prices, or `catalog.json`
- [ ] Authentication, or which user's data a route or query can read
- [ ] A Supabase migration or row-level security policy
- [ ] None of the above

<!-- If you checked anything other than "None", say what can now happen that could not before,
and which tests show the limits still hold. -->

## Checklist

- [ ] New files carry the MPL-2.0 header and a module docblock
- [ ] Money is integer cents; no floats of dollars
- [ ] A price, plan, or connector changed in `catalog.json` only
- [ ] Tests sit beside the code they test and are named for the behavior they hold
- [ ] Docs updated where behavior changed (`README.md`, `docs/`)
