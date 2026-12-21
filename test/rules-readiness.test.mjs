import test from "node:test";
import assert from "node:assert/strict";
import { findProblems } from "../scripts/check-rules-readiness.mjs";

test("a healthy business has nothing to report", () => {
  assert.deepEqual(findProblems({ adminUid: "o" }, [{ id: "a_b_com", uid: "s", email: "A@b.com" }, { id: "x", uid: "o" }]), []);
});
test("logins the new rules would lock out are named", () => {
  const problems = findProblems({}, [{ id: "a_b_com", email: "a@b.com" }, { id: "wrong", uid: "s", email: "a@b.com" }, { id: "old", status: "inactive" }]);
  assert.equal(problems.length, 3);
});
