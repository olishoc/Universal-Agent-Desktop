import test from "node:test";
import assert from "node:assert/strict";
import github from "../desktop/github.cjs";

test("public GitHub links, search and bounded PR descriptions", async () => {
  const row = {
    id: 42,
    number: 7,
    title: "Review",
    pull_request: {},
    body: "x".repeat(15000),
  };
  for (const [q, path, result] of [
    [
      "https://github.com/team/project/pull/7",
      "repos/team/project/issues/7",
      row,
    ],
    ["team/project#7", "repos/team/project/issues/7", row],
    [
      "https://github.com/team/project/issues/7",
      "repos/team/project/issues/7",
      row,
    ],
    ["team/project", "repos/team/project/issues?state=open&per_page=20", [row]],
    [
      "a & b",
      "search/repositories?q=a%20%26%20b&per_page=12",
      { items: [row] },
    ],
  ]) {
    const [item] = await github({ q }, async (url, options) => {
      assert.equal(url, "https://api.github.com/" + path);
      assert.equal(options.redirect, "error");
      return Response.json(result);
    });
    assert.equal(item.title, "PR #7 · Review");
    assert.equal(item.body.length, 12000);
  }
});
test("reject foreign hosts and traversal before requesting", async () => {
  for (const q of [
    "https://github.com.example.org/a/b",
    "https://github.com/a/..",
    "file:///test",
  ])
    await assert.rejects(
      github({ q }, () => assert.fail()),
      /Use a github.com/,
    );
});
