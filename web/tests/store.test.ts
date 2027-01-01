import test from "node:test";
import assert from "node:assert/strict";
import { strongEtag } from "../lib/store";

test("weak ETags from get() are made strong for conditional writes", () => {
  assert.equal(strongEtag('W/"abc123"'), '"abc123"');
  assert.equal(strongEtag(' W/"abc123" '), '"abc123"');
});

test("strong and missing ETags are left alone", () => {
  assert.equal(strongEtag('"abc123"'), '"abc123"');
  assert.equal(strongEtag(""), undefined);
  assert.equal(strongEtag(undefined), undefined);
});
