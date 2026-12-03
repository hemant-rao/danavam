# Publishing checklist

## 0. Create the GitHub repository (once)

The public repository is `https://github.com/hemant-rao/danavam`.

```bash
gh repo create hemant-rao/danavam --public --source=. --remote=origin
git push -u origin main
```

Before the npm release, users can install the same build from GitHub:

```bash
npm install -g github:hemant-rao/danavam
```

## 1. Before the first release

- `package.json` → `repository`, `bugs`, `homepage` point to `github.com/hemant-rao/danavam`. Push the code there before publishing, or the npm page links to a missing repo.
- The one-liner installers download from `hemant-rao/danavam` (override with `DANAVAM_REPO`).
- Before the first publish, `npm view danavam version` should print a 404. After the first publish it prints the released version.

## 2. Release checks

```bash
npm ci
npm test                 # all suites must pass
npm run selftest         # live test on this machine (browser, shell, proxy)
node bin/cli.js selftest --live   # optional: real provider round-trip with your key
npm audit --omit=dev     # 0 vulnerabilities
npm pack --dry-run       # 52 files: bin/, lib/ (with lib/center-ui/), proxy/, scripts/install*, docs, AGENTS.md, LICENSE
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

Or with provenance through GitHub Actions: add an `NPM_TOKEN` repository secret, create the tag, then publish a GitHub release for it. The release triggers `.github/workflows/publish.yml` (`on: release: published`):

```bash
git tag v<version>
git push origin v<version>
gh release create v<version> --title "Danavam <version>" --notes "First public release."
```

The workflow publishes with `--provenance`. `prepublishOnly` reruns the tests and the production audit either way.

## 5. After publishing

- Confirm the npm page shows the README, license and repository.
- On a clean machine: `npm install -g danavam`, `danavam setup`, `danavam ask "open https://example.com and tell me the heading"`, `claude danavam`.
- This is the first public release (`1.0.0`). There is no earlier public version to upgrade from.
