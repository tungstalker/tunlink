# TunLink Workspace Rules

## Mandatory Release & GitHub Auto-Update Rule

1. **Always Bump Version After Any Code/Feature/Fix Change**:
   - Before finishing any task that modifies TunLink source code, UI, config, or assets, ALWAYS increment the version number (e.g. patch `v5.18.41` -> `v5.18.42`) in **both** places:
     - `package.json` (`"version"`)
     - `src/server.mjs` (`let APP_VERSION = '...'`)
2. **Verify Tests Before Pushing**:
   - Run relevant `node --test tests/*.test.mjs` suites and syntax checks (`node --check`) after the version bump and ensure all pass.
3. **Commit & Push to GitHub (`origin/main`)**:
   - Stage only legitimate project files (NEVER commit `data/`, vault files, keys, tokens, `.env`, or local credentials).
   - Commit using the standard TunLink release message format:
     `vX.Y.Z: <concise summary of changes>`
   - Push immediately to `origin main` (`git push origin main`) so all connected TunLink machines in the swarm can auto-update to the new version.
