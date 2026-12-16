import assert from "node:assert/strict";
import { test } from "node:test";
import { createTaskList } from "../src/tasklist.mjs";

test("remaining counts tasks that are not done", () => {
  const list = createTaskList();
  list.add("write docs");
  list.add("ship release");
  assert.equal(list.remaining(), 2);
  list.complete(0);
  assert.equal(list.remaining(), 1);
});

test("adding an empty title is refused", () => {
  const list = createTaskList();
  assert.throws(() => list.add("   "), /non-empty string/);
});

test("completing an unknown index is refused", () => {
  const list = createTaskList();
  assert.throws(() => list.complete(3), /no task at index/);
});
