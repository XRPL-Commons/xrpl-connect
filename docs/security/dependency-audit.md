---
description: Dependency audit results for the XRPL Connect workspace and its production dependencies.
---

# Dependency security audit

Last verified: 2026-12-03

These commands audit the complete workspace dependency graph, including development
tools, and its production dependencies only:

```sh
pnpm audit
pnpm audit --prod
```

## Result

Both commands report zero known vulnerabilities. The workspace lockfile addresses
all six Dependabot alerts open on December 3.

| Dependabot alerts | Package     | Previous version | Resolved version |
| ----------------- | ----------- | ---------------- | ---------------- |
| 156, 157          | Vite+       | 1.5.0            | 1.5.1            |
| 158               | cross-spawn | 7.0.6            | 7.1.2            |
| 159, 160          | minimatch   | 11.0.5           | 11.0.10          |
| 8                 | elliptic    | 6.6.1            | Removed          |

The registry audit also identified advisories in `ws`, `node-forge`, and
`minimatch`. The workspace resolves `ws` to 7.5.14 for WalletConnect and 8.23.1
for its other consumers. It resolves `node-forge` to 1.4.4.

## Removing elliptic

The advisory for `elliptic` covers every published release through 6.6.1. Two
independent changes removed it from the workspace. [GHSA-848j-6mx2-7j84](https://github.com/advisories/GHSA-848j-6mx2-7j84)

- Crossmark's public SDK declarations use transaction types from `xrpl@2.14.1`
  and `@transia/xrpl@2.7.3-alpha.28`. The workspace patch supplies the same
  self-contained transaction declaration shipped in the published package. The
  Crossmark typings can now resolve those types without installing either legacy
  ledger client or its cryptography dependencies.
- The vanilla examples load their browser Buffer shim before the wallet SDKs.
  Removing the general-purpose Node polyfill plugin also removes its
  `crypto-browserify` dependency tree.

## November 2026 audit

The 2026-11-06 dependency update addressed the 59 GitHub Dependabot alerts open at
the time, across all dependencies:

| Severity | Before (all dependencies) | After (all dependencies) |
| -------- | ------------------------: | -----------------------: |
| Critical |                         2 |                        0 |
| High     |                        38 |                        0 |
| Moderate |                        27 |                        0 |
| Low      |                        11 |                        1 |

That update excluded the affected versions for 58 of 59 alerts. The December
update subsequently removed the remaining dependency, `elliptic`.

### Dependency changes

- Upgrade the coordinated Vite+ packages to 1.5.0, including Vitest 5.1.0 and
  Tinypool 2.2.0, and Vue to 3.5.45.
- Constrain affected transitive ranges to patched releases of Babel, URI and
  query-string parsers, CSS and Markdown tooling, browser mappings, multipart
  handling, cryptographic helpers, and glob expansion. Upgrade `node-forge` to
  1.4.3, including the fixes published after its original alert.
- Keep `gray-matter` on the compatible `js-yaml` 3.x API with a patched minimum
  of 3.15.2. Its parent-specific override must also be updated because it takes
  precedence over the general `js-yaml` override.
- Require the patched Zod 4.6.6 range for `abitype`'s optional peer. `abitype`
  already supports Zod 4; no application code uses that peer, so resolving the
  updated constraint removes Zod from the lockfile. This does not claim that
  Zod 4's legacy `zod/v3` entry point is patched.
- Upgrade the two tooling paths using Minimatch 10 to the patched 11.x line.
  API Extractor and `vitepress-plugin-llms` use the retained named `minimatch`
  function, not the removed `AST` or `makeRe` exports. Verify this override with
  the React declaration build and documentation build.

Since that update, the optional Privy package added `@privy-io/js-sdk-core`
(pinned to 0.79.4), `@privy-io/routes`, `viem`, and `@noble/curves`, and the Xaman
adapter added `@noble/hashes` for PKCE sign-in. The audit above includes them and
reports no advisory for them.

Vite+ now requires Node.js 22.18+, 24.11+, or 26+ for development. Published
packages retain their Node.js 20.19 support: CI builds the Node 20 consumer lane
with Node 22, then switches to Node 20 to run the packed-package compatibility
suite. The other lanes exercise consumers on Node 22 and 24.
