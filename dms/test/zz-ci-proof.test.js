const test = require("node:test");
const assert = require("node:assert/strict");
test("deliberate failure to prove CI goes red", () => assert.equal(1, 2));
