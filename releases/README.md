# Stable releases

Each `aarkanum-STABLE-YYYYMMDD.tar.gz` is a verified snapshot of the repository
at that date. Releases are cut from `main`; nothing is developed inside a
tarball. What changed in each cut is recorded in [`../CHANGELOG.md`](../CHANGELOG.md).

| release | entries | size | self-check |
| --- | --- | --- | --- |
| [`aarkanum-STABLE-20261130.tar.gz`](aarkanum-STABLE-20261130.tar.gz) | 786 | ~8.5 MB | 23/23 probes · pen 54/54 |
| [`aarkanum-STABLE-20260915.tar.gz`](aarkanum-STABLE-20260915.tar.gz) | 738 | ~7.9 MB | previous cut |

The `.sha256` file next to each tarball is the checksum of that exact artifact.

## Verify a download

```bash
sha256sum -c aarkanum-STABLE-20261130.tar.gz.sha256
mkdir -p /tmp/secmesh && tar -xzf aarkanum-STABLE-20261130.tar.gz -C /tmp/secmesh
cd /tmp/secmesh && node selfcheck.mjs        # expect SELFCHECK-OK: 23/23 green
```

`selfcheck.mjs` needs only Node ≥ 18. The bundle ships the one runtime
dependency the UI probes need (`node-tests/node_modules/three`); the rest is
plain ES modules, no install and no build step.

## What a bundle contains, and what it never contains

Bundles are produced with the same rules as `make-backup.mjs`:

```bash
tar -czf releases/aarkanum-STABLE-$(date +%Y%m%d).tar.gz \
  --exclude './.git'      --exclude './.refs'      --exclude './releases' \
  --exclude './app/backups' --exclude './app/logs' --exclude './**/*.log' \
  --exclude './qkd-run.json' --exclude './E200HA-HANDOFF.md' \
  --exclude './relink_supervisor_family.py' \
  --exclude './aarkanum-*.tar.gz' --exclude './**/node_modules/.cache' \
  -C . .
```

Never shipped: `.git`, the `.refs/` reference clones (third-party code kept only
for review), runtime logs, `qkd-run.json`, machine-local ops notes, and prior
tarballs. The exclusion list is deliberate — check it before publishing a new
cut.
