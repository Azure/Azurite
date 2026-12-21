import * as assert from "assert";

import * as Models from "../../src/blob/generated/artifacts/models";
import SqlBlobMetadataStore from "../../src/blob/persistence/SqlBlobMetadataStore";

describe("SqlBlobMetadataStore access tier persistence @loki", () => {
  // The converter does not touch the database, so no SQL instance is needed.
  const store: any = Object.create(SqlBlobMetadataStore.prototype);

  function toDbModel(accessTierInferred: boolean | undefined): any {
    return store.convertBlobModelToDbModel({
      name: "blob",
      deleted: false,
      snapshot: "",
      accountName: "account",
      containerName: "container",
      isCommitted: true,
      properties: {
        lastModified: new Date(),
        etag: "etag",
        blobType: Models.BlobType.BlockBlob,
        accessTier: Models.AccessTier.Cool,
        accessTierInferred
      }
    });
  }

  it("keeps explicit accessTierInferred=false when converting to db model", () => {
    assert.strictEqual(toDbModel(false).accessTierInferred, false);
  });

  it("keeps accessTierInferred=true and undefined when converting to db model", () => {
    assert.strictEqual(toDbModel(true).accessTierInferred, true);
    assert.strictEqual(toDbModel(undefined).accessTierInferred, null);
  });
});
