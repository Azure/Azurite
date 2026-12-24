import * as assert from "assert";

import { extractStoragePartsFromPath } from "../../../src/blob/middlewares/blobStorageContext.middleware";

describe("extractStoragePartsFromPath", () => {
  // Encoded blob path in the request, and the name Azure Storage gave the blob.
  const names: [string, string][] = [
    ["a/../b", "b"],
    ["a/./b", "a/b"],
    ["./a", "a"],
    ["a/b/../../c", "c"],
    ["a/.", "a/"],
    ["a/./", "a/"],
    ["a/b/..", "a/"],
    ["a/b/../", "a/"],
    ["a.", "a"],
    ["a...", "a"],
    ["a./b", "a/b"],
    ["a../b", "a/b"],
    ["a/b./c.", "a/b/c"],
    ["a/.../b", "a/b"],
    ["a/...", "a/"],
    [".../a", "a"],
    ["x../", "x/"],
    [".a", ".a"],
    ["..a", "..a"],
    ["a/..b", "a/..b"],
    ["a.b.", "a.b"],
    ["a//b", "a//b"],
    ["a//../b", "a/b"],
    ["a/..//b", "/b"],
    ["a/.//b", "a//b"],
    ["//a", "//a"],
    ["a//", "a//"],
    ["a%2F..%2Fb", "b"],
    ["a/%2E%2E/b", "b"],
    ["a%2E", "a"],
    ["a%5C..%5Cb", "b"],
    ["a.%5Cb", "a/b"],
    ["a%252E%252E/b", "a%2E%2E/b"],
    ["a.%20", "a. "],
    ["a%20.", "a "],
    ["a/..%20/b", "a/.. /b"],
    ["a/%20../b", "a/ /b"],
    ["a%EF%BC%8E", "a\uFF0E"]
  ];

  for (const [path, name] of names) {
    it(`Should name the blob "${name}" for path "${path}" @loki @sql`, () => {
      assert.deepStrictEqual(
        extractStoragePartsFromPath("127.0.0.1", `/account/container/${path}`),
        ["account", "container", name, false]
      );
      assert.deepStrictEqual(
        extractStoragePartsFromPath(
          "account.blob.localhost",
          `/container/${path}`
        ),
        ["account", "container", name, false]
      );
    });
  }

  it("Should resolve dot segments through the container but not the account @loki @sql", () => {
    const extract = (path: string) =>
      extractStoragePartsFromPath("127.0.0.1", path).slice(0, 3);

    assert.deepStrictEqual(extract("/account/first/../second/a"), [
      "account",
      "second",
      "a"
    ]);
    assert.deepStrictEqual(extract("/account/container./a"), [
      "account",
      "container",
      "a"
    ]);
    assert.deepStrictEqual(extract("/account/../../container/a"), [
      "account",
      "container",
      "a"
    ]);
    assert.deepStrictEqual(extract("/account/container/a/.."), [
      "account",
      "container",
      ""
    ]);
  });

  it("Should not name a container for a path with only the account @loki @sql", () => {
    assert.deepStrictEqual(extractStoragePartsFromPath("127.0.0.1", "/account"), [
      "account",
      undefined,
      "",
      false
    ]);
  });
});
