// Writes throwaway posts for the previous/next page arrows e2e suite.
// Removed by tests/e2e/global-teardown.js.
import fs from "node:fs";
import path from "node:path";
import { PAGER_FIXTURES } from "./pager-fixture-constants.js";

for (const fixture of PAGER_FIXTURES) {
  fs.mkdirSync(path.dirname(fixture.path), { recursive: true });
  fs.writeFileSync(fixture.path, fixture.contents);
  console.log(`[e2e] wrote pager fixture post to ${fixture.path}`);
}
