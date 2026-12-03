# Security Policy

## Threat model

Sound Bank Audio verifies untrusted binary audio files submitted by external contributors. The security boundary enforces five invariants:

1. **No binaries in git**: pull requests contain only small JSON manifests (`<= 16 KiB`) referencing content-addressed SHA-256 hashes in quarantine storage.
2. **Quarantine before verification**: newly uploaded binaries are stored in a private quarantine bucket and are never served on the public origin until verification succeeds.
3. **Manifest-bound fetch before network cut**: the CI workflow downloads only the exact SHA-256 hashes declared in the gated manifest and verifies both byte size and SHA-256 before disabling network access.
4. **Secret-free, network-free sandbox**: binary parsing runs inside a pinned container digest (`@sha256:...`) with `--network=none`, read-only root filesystem, dropped capabilities, memory/CPU/PID caps, read-only mounted assets, and no host secrets.
5. **Cookie-less public origin and strict headers**: promoted assets are served from a dedicated cookie-less origin with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: sandbox; default-src 'none'`, and `Cross-Origin-Resource-Policy: cross-origin`.

## Reporting a vulnerability or abusive asset

- Security vulnerabilities in the checker, manifest gate, or sandbox runner: report privately to security@loopfunder.com with reproduction details. Do not open a public issue with exploit payloads.
- Copyright, harmful, or abusive audio assets: report through the desk `report_asset` action or email abuse@loopfunder.com with the asset SHA-256 hash and slot id. Confirmed reports purge objects from both quarantine and public buckets and add the SHA-256 to the blocklist.
