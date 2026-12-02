# Publishing checklist

## 1. Before the first release

- `package.json` → `repository`, `bugs`, `homepage` point to `github.com/hemant-rao/danavam`. Push the code there before publishing, or the npm page links to a missing repo.
- The one-liner installers download from `hemant-rao/danavam` (override with `DANAVAM_REPO`).
- Check that the name is free: `npm view danavam version` should print a 404 (it did on 2026-12-02).

## 2. Release checks

```bash
npm ci
npm test                 # all suites must pass
npm run selftest         # live test on this machine (browser, shell, proxy)
node bin/cli.js selftest --live   # optional: real provider round-trip with your key
npm audit --omit=dev     # 0 vulnerabilities
npm pack --dry-run       # 15 files: bin/, lib/, proxy/, scripts/install*, docs, LICENSE
```

The tarball must not contain tests, keys, `~/.danavam` files or backups.

## 3. Smoke-test the real tarball

```bash
npm pack
npm install -g ./danavam-<version>.tgz
danavam --version
danavam selftest
danavam doctor
```

There is no `postinstall` script: installing runs no code. Users run `danavam setup`.

## 4. Publish

Manual:

```bash
npm login
npm publish --access public
```

Or with provenance through GitHub Actions: add an `NPM_TOKEN` repository secret, then

```bash
git tag v<version>
git push origin v<version>
```

`.github/workflows/publish.yml` publishes with `--provenance`. `prepublishOnly` reruns the tests and the production audit either way.

## 5. After publishing

- Confirm the npm page shows the README, license and repository.
- On a clean machine: `npm install -g danavam`, `danavam setup`, `danavam ask "open https://example.com and tell me the heading"`, `claude danavam`.
- Users upgrading from 1.0.0: `npm update -g danavam`, then `danavam proxy restart` and `danavam autostart disable` (or `enable`) to replace the old startup `.bat`.
