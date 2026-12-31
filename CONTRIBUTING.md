# Contributing

## Branch model

- `main` — released code only. Every commit on `main` is part of a tagged release.
- `develop` — integration branch. Feature and fix branches start here and open PRs back into
  `develop`.
- `feature/<short-name>`, `fix/<short-name>`, `chore/<short-name>` — short-lived branches off
  `develop`, one feature/fix per branch.

Direct pushes to `main` and `develop` are reserved for release emergencies; normal changes go
through a pull request.

## Workflow

1. Branch off `develop`:

   ```bash
   git checkout develop
   git pull
   git checkout -b fix/my-change
   ```

2. Make the change, run the checks locally:

   ```bash
   pnpm typecheck
   pnpm test
   cargo test --workspace --exclude openprint-desktop
   pnpm --filter @openprint/web build:desktop
   cargo check -p openprint-desktop
   ```

3. Commits use conventional prefixes (`feat:`, `fix:`, `docs:`, `chore:`, `ci:`, `release:`).

4. Push the branch and open a PR **into `develop`**. CI must be green (Ubuntu typecheck/tests +
   Windows BLE/WinRT/desktop check). Merge with a merge commit.

5. Never commit directly to `main` for features. When `develop` is ready to ship:

   - Bump versions in `Cargo.toml`, `apps/desktop/src-tauri/Cargo.toml`,
     `apps/desktop/src-tauri/tauri.conf.json`, `package.json`, `apps/web/package.json`,
     `apps/desktop/package.json`, and `packages/*/package.json`; update `CHANGELOG.md`.
   - Open a release PR from `develop` into `main` (optionally via a `release/vX.Y.Z` branch).
   - Merge the release PR into `main`.
   - Tag the merge commit on `main`:

     ```bash
     git checkout main
     git pull
     git tag vX.Y.Z
     git push origin vX.Y.Z
     ```

   - Watch the **Release desktop app** workflow. It verifies that the version fields are
     synchronized and match the tag, builds installers for macOS arm64/x64, Linux and Windows, and
     publishes the GitHub Release. Verify all five assets are present.
   - Merge `main` back into `develop` so the release commit and version bump are shared.

## Release checklist

- [ ] All feature PRs merged into `develop` and CI green
- [ ] `CHANGELOG.md` updated
- [ ] Version bumped in every package manifest
- [ ] Release PR `develop` → `main` merged
- [ ] `vX.Y.Z` tag pushed from `main`
- [ ] Release workflow green on all four platforms
- [ ] GitHub Release has `.dmg` (arm64 + x64), `.AppImage`, `.deb`, and `-setup.exe`
- [ ] `main` merged back into `develop`
