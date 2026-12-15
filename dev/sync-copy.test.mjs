// node dev/sync-copy.test.mjs - scripts/shared/sync/ is a byte-identical moinen-sync copy (Data/dev-shared/moinen-sync/sync.mjs --check).
// Refresh: node ../../dev-shared/moinen-sync/sync.mjs . (from this module's folder). Skipped where dev-shared is not checked out.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
const mod = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const tool = path.resolve(mod, "../../dev-shared/moinen-sync/sync.mjs");
test("the vendored moinen-sync copy matches its source", { skip: !fs.existsSync(tool) && "no dev-shared" }, () => {
  const r = spawnSync(process.execPath, [tool, "--check", mod], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stdout + r.stderr);
});
