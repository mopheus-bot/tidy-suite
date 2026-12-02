# Security policy

## Reporting a vulnerability

If you have found a security issue in this repository, please report it
privately rather than opening a public issue.

- Email: **hello@tidyhq.app**— subject line `security report`
- Include: what the issue is, the file and line if you have it, how to
  reproduce it, and what an attacker would gain.

Please do not open a public issue, pull request, or gist for a security
report, and please do not run automated scans against the live product
at `tidyhq.app`. A report is enough.

## What to expect

| Stage | Target |
|---|---|
| Acknowledgement | 3 business days |
| Triage and severity assessment | 10 business days |
| Fix or documented mitigation | Depends on severity |
| Public disclosure | After a fix ships, or 90 days, whichever comes first |

I will credit you in the advisory if you want to be named, and will
tell you before the disclosure goes out.

## What is in scope

- The source in this repository.
- The deployed application at `tidyhq.app`, within the scope of an
  active test account.

## What is out of scope

- Findings that require an already-compromised Cloudflare account,
  Stripe account, or database credential.
- Denial of service against the live product.
- Automated vulnerability scanning of the live product.
- Missing security headers on the static marketing pages, where the
  pages serve no authenticated content.
- The self-hosted deployment of a fork: that configuration is the
  operator's responsibility.

## Known limitations

This repository is a pre-launch product with no paying users. The
security posture is documented honestly in
[`docs/SECURITY-POSTURE.md`](docs/SECURITY-POSTURE.md), including the
layers that protect cross-tenant data, the layers that protect
authentication, and the residual risks that are known and unmitigated.

Two of those residual risks are worth repeating here because they bound
what a report can achieve:

- The database has no row-level security. Tenant isolation is enforced
  in the application layer, in a CI static guard, in database triggers
  that reject a null organisation id, and in a nightly anomaly
  detector. A bug that bypasses all four would be a cross-tenant leak.
- There is no `pnpm audit` step in CI, so npm supply-chain advisories
  are not watched automatically.
