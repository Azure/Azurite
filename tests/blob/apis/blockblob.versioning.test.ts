import {
  AnonymousCredential,
  BlobClient,
  BlobSASPermissions,
  BlockBlobClient,
  PageBlobClient,
  StorageSharedKeyCredential,
  BlobServiceClient,
  generateBlobSASQueryParameters,
  newPipeline,
  RestError,
  Tags
} from "@azure/storage-blob";
import assert = require("assert");

import { configLogger } from "../../../src/common/Logger";
import BlobTestServerFactory from "../../BlobTestServerFactory";
import {
  base64encode,
  bodyToString,
  EMULATOR_ACCOUNT_KEY,
  EMULATOR_ACCOUNT_NAME,
  generateJWTToken,
  getUniqueName,
  listBlobVersions,
  sleep
} from "../../testutils";
import { SimpleTokenCredential } from "../../simpleTokenCredential";
import { parseDateFromAssumedString } from "../../../src/blob/utils/utils";
import { BlobSASResourceType } from "../../../src/blob/authentication/BlobSASResourceType";
import {
  generateBlobSASSignature,
  generateBlobSASSignatureWithUDK
} from "../../../src/blob/authentication/IBlobSASSignatureValues";
import { AccountModel } from "../../../src/common/account/AccountModel";
import LokiAccountModelStore from "../../../src/common/account/LokiAccountModelStore";

// Set true to enable debug log
configLogger(false);

const ACCOUNT_DB_FILE = "__test_db_account_models_blockblob_versioning__.json";

function createAccountModelStore(accountModel: AccountModel, inMemory: boolean = false): LokiAccountModelStore {
  const accountModels = new Map<string, AccountModel>();
  accountModels.set(accountModel.key || "devstoreaccount1", accountModel);
  return new LokiAccountModelStore(ACCOUNT_DB_FILE, inMemory, accountModels);
}

describe("BlockBlobVersioningAPIs @loki", () => {
  const factory = new BlobTestServerFactory();
  const accountModel: AccountModel =
  {
    key: "devstoreaccount1",
    isBlobVersioningEnabled: true
  }
  const accountModelStore = createAccountModelStore(accountModel, true);
  const server = factory.createServer(false, false, false, undefined, accountModelStore);

  const baseURL = `http://${server.config.host}:${server.config.port}/devstoreaccount1`;
  const serviceClient = new BlobServiceClient(
    baseURL,
    newPipeline(
      new StorageSharedKeyCredential(
        EMULATOR_ACCOUNT_NAME,
        EMULATOR_ACCOUNT_KEY
      ),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    )
  );

  let containerName: string = getUniqueName("container");
  let containerClient = serviceClient.getContainerClient(containerName);
  let blobName: string = getUniqueName("blob");
  let blobClient = containerClient.getBlobClient(blobName);
  let blockBlobClient = blobClient.getBlockBlobClient();

  before(async () => {
    await server.start();
  });

  after(async () => {
    await server.close();
    await server.clean();
  });

  beforeEach(async () => {
    containerName = getUniqueName("container");
    containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();
    blobName = getUniqueName("blob");
    blobClient = containerClient.getBlobClient(blobName);
    blockBlobClient = blobClient.getBlockBlobClient();
  });

  afterEach(async () => {
    await containerClient.delete();
  });

  // ===================== BLOCK BLOB SPECIFIC TESTS =====================

  it("should return versionId when uploading a block blob with versioning enabled", async () => {
    const content = "Hello, Versioned World!";
    const uploadResponse = await blockBlobClient.upload(
      content,
      content.length
    );

    // Verify versionId is returned and is a valid date
    assert.ok(
      uploadResponse.versionId,
      "versionId should be present in upload response"
    );
    assert.ok(
      parseDateFromAssumedString(uploadResponse.versionId),
      "versionId should be a valid ISO date string"
    );

    // Verify other response properties
    assert.strictEqual(uploadResponse._response.status, 201);
    assert.ok(uploadResponse.etag);
    assert.ok(uploadResponse.lastModified);
  });

  it("should create new versions when uploading to same blob multiple times", async () => {
    const content1 = "Version 1 content";
    const content2 = "Version 2 content";

    // Upload first version
    const upload1 = await blockBlobClient.upload(content1, content1.length);
    assert.ok(upload1.versionId);
    const version1Id = upload1.versionId!;

    // Small delay to ensure different timestamps
    await sleep(100);

    // Upload second version
    const upload2 = await blockBlobClient.upload(content2, content2.length);
    assert.ok(upload2.versionId);
    const version2Id = upload2.versionId!;

    // Verify different version IDs
    assert.notStrictEqual(version1Id, version2Id);

    // Verify both are valid dates and version2 > version1
    const v1Date = parseDateFromAssumedString(version1Id)!;
    const v2Date = parseDateFromAssumedString(version2Id)!;
    assert.ok(v1Date instanceof Date);
    assert.ok(v2Date instanceof Date);
    assert.ok(v2Date > v1Date, "Second version should have later timestamp");

    const versions = await listBlobVersions(containerClient, blobName);
    assert.strictEqual(versions.length, 2, "Should have two versions listed");
    assert.strictEqual(versions[0].versionId, version1Id);
    assert.strictEqual(versions[1].versionId, version2Id);
  });

  it("should return versionId when committing block list with versioning enabled", async () => {
    const blockIds = [
      base64encode("block1"),
      base64encode("block2"),
      base64encode("block3")
    ];
    const blockContents = [
      "Block 1 content",
      "Block 2 content",
      "Block 3 content"
    ];

    // Stage blocks
    for (let i = 0; i < blockIds.length; i++) {
      await blockBlobClient.stageBlock(
        blockIds[i],
        blockContents[i],
        blockContents[i].length
      );
    }

    // Commit block list
    const commitResponse = await blockBlobClient.commitBlockList(blockIds);

    // Verify versionId is returned
    assert.ok(
      commitResponse.versionId,
      "versionId should be present in commit response"
    );
    assert.ok(
      parseDateFromAssumedString(commitResponse.versionId),
      "versionId should be a valid ISO date string"
    );

    // Verify other response properties
    assert.strictEqual(commitResponse._response.status, 201);
    assert.ok(commitResponse.etag);
    assert.ok(commitResponse.lastModified);
  });

  it("should create new versions when committing block lists multiple times", async () => {
    const blockId1 = base64encode("block1");
    const blockId2 = base64encode("block2");
    const content1 = "First commit content";
    const content2 = "Second commit content";

    // First commit
    await blockBlobClient.stageBlock(blockId1, content1, content1.length);
    const commit1 = await blockBlobClient.commitBlockList([blockId1]);
    assert.ok(commit1.versionId);
    const version1Id = commit1.versionId!;

    await sleep(100);

    // Second commit
    await blockBlobClient.stageBlock(blockId2, content2, content2.length);
    const commit2 = await blockBlobClient.commitBlockList([blockId2]);
    assert.ok(commit2.versionId);
    const version2Id = commit2.versionId!;

    // Verify different version IDs
    assert.notStrictEqual(version1Id, version2Id);

    // Verify chronological order
    const v1Date = parseDateFromAssumedString(version1Id)!;
    const v2Date = parseDateFromAssumedString(version2Id)!;
    assert.ok(v2Date > v1Date, "Second commit should have later timestamp");

    const versions = await listBlobVersions(containerClient, blobName);
    assert.strictEqual(versions.length, 2, "Should have two versions listed");
    assert.strictEqual(versions[0].versionId, version1Id);
    assert.strictEqual(versions[1].versionId, version2Id);
  });

  // ===================== GENERAL BLOB API TESTS =====================
  it("should return versionId when setting blob metadata with versioning enabled", async () => {
    // First create a blob
    const content = "Test blob for metadata";
    const uploadResponse = await blockBlobClient.upload(
      content,
      content.length
    );
    const originalVersionId = uploadResponse.versionId!;

    await sleep(100);

    // Set metadata (this should create a new version)
    const metadata = { key1: "value1", key2: "value2" };
    const setMetadataResponse = await blobClient.setMetadata(metadata);

    // Verify versionId is returned and is different from original
    assert.ok(
      setMetadataResponse.versionId,
      "versionId should be present in setMetadata response"
    );
    assert.ok(
      parseDateFromAssumedString(setMetadataResponse.versionId),
      "versionId should be a valid ISO date string"
    );
    assert.notStrictEqual(
      setMetadataResponse.versionId,
      originalVersionId,
      "setMetadata should create new version"
    );

    // Verify the new version is later
    const originalDate = parseDateFromAssumedString(originalVersionId)!;
    const newDate = parseDateFromAssumedString(setMetadataResponse.versionId!)!;
    assert.ok(
      newDate > originalDate,
      "New version should have later timestamp"
    );

    const versions = await listBlobVersions(containerClient, blobName);
    assert.strictEqual(versions.length, 2, "Should have two versions listed");
    assert.strictEqual(versions[0].versionId, originalVersionId);
    assert.strictEqual(versions[1].versionId, setMetadataResponse.versionId!);
  });

  it("should download specific blob version by versionId", async () => {
    const content1 = "Version 1 content";
    const content2 = "Version 2 content";
    const metadata1 = { version: "1" };
    const metadata2 = { version: "2" };

    // Create first version
    const upload1 = await blockBlobClient.upload(content1, content1.length, {
      metadata: metadata1
    });
    const version1Id = upload1.versionId!;

    await sleep(100);

    // Create second version
    const upload2 = await blockBlobClient.upload(content2, content2.length, {
      metadata: metadata2
    });
    const version2Id = upload2.versionId!;

    // Download current version (should be version 2)
    const currentDownload = await blobClient.download();
    const currentContent = await bodyToString(
      currentDownload,
      currentDownload.contentLength
    );
    assert.strictEqual(currentContent, content2);
    assert.strictEqual(currentDownload.metadata?.version, "2");
    assert.strictEqual(currentDownload.versionId, version2Id);
    assert.strictEqual(currentDownload.isCurrentVersion, true);

    // Download specific version 1
    const version1Download = await blobClient
      .withVersion(version1Id)
      .download();
    const version1Content = await bodyToString(
      version1Download,
      version1Download.contentLength
    );
    assert.strictEqual(version1Content, content1);
    assert.strictEqual(version1Download.metadata?.version, "1");
    assert.strictEqual(version1Download.versionId, version1Id);
    assert.strictEqual(version1Download.isCurrentVersion, undefined);

    // Download specific version 2
    const version2Download = await blobClient
      .withVersion(version2Id)
      .download();
    const version2Content = await bodyToString(
      version2Download,
      version2Download.contentLength
    );
    assert.strictEqual(version2Content, content2);
    assert.strictEqual(version2Download.metadata?.version, "2");
    assert.strictEqual(version2Download.versionId, version2Id);
    assert.strictEqual(version2Download.isCurrentVersion, true);
  });

  it("should get properties for specific blob version by versionId", async () => {
    const content = "Test content";
    const metadata1 = { version: "1", author: "user1" };
    const metadata2 = { version: "2", author: "user2" };

    // Create first version
    const upload1 = await blockBlobClient.upload(content, content.length, {
      metadata: metadata1
    });
    const version1Id = upload1.versionId!;

    await sleep(100);

    // Create second version by setting metadata
    const setMetadata = await blobClient.setMetadata(metadata2);
    const version2Id = setMetadata.versionId!;

    // Get properties for version 1
    const props1 = await blobClient.withVersion(version1Id).getProperties();
    assert.strictEqual(props1.versionId, version1Id);
    assert.strictEqual(props1.metadata?.version, "1");
    assert.strictEqual(props1.metadata?.author, "user1");
    assert.strictEqual(props1.isCurrentVersion, undefined);

    // Get properties for version 2
    const props2 = await blobClient.withVersion(version2Id).getProperties();
    assert.strictEqual(props2.versionId, version2Id);
    assert.strictEqual(props2.metadata?.version, "2");
    assert.strictEqual(props2.metadata?.author, "user2");
    assert.strictEqual(props2.isCurrentVersion, true);

    // Get properties for current version (should be version 2)
    const currentProps = await blobClient.getProperties();
    assert.strictEqual(currentProps.versionId, version2Id);
    assert.strictEqual(currentProps.metadata?.version, "2");
    assert.strictEqual(currentProps.metadata?.author, "user2");
    assert.strictEqual(currentProps.isCurrentVersion, true);
  });

  it("should delete specific blob version by versionId", async () => {
    const content1 = "Version 1 content";
    const content2 = "Version 2 content";
    const content3 = "Version 3 content";

    // Create three versions
    const upload1 = await blockBlobClient.upload(content1, content1.length);
    const version1Id = upload1.versionId!;

    await sleep(100);
    const upload2 = await blockBlobClient.upload(content2, content2.length);
    const version2Id = upload2.versionId!;

    await sleep(100);
    const upload3 = await blockBlobClient.upload(content3, content3.length);
    const version3Id = upload3.versionId!;

    // Delete version 2 specifically
    await blobClient.withVersion(version2Id).delete();

    // Verify current version (version 3) still exists
    const currentDownload = await blobClient.download();
    const currentContent = await bodyToString(
      currentDownload,
      currentDownload.contentLength
    );
    assert.strictEqual(currentContent, content3);
    assert.strictEqual(currentDownload.versionId, version3Id);

    // Verify version 1 still exists
    const version1Download = await blobClient
      .withVersion(version1Id)
      .download();
    const version1Content = await bodyToString(
      version1Download,
      version1Download.contentLength
    );
    assert.strictEqual(version1Content, content1);

    // Verify version 2 is deleted
    try {
      await blobClient.withVersion(version2Id).download();
      assert.fail("Should have thrown error for deleted version");
    } catch (error: any) {
      assert.ok(error.statusCode === 404 || error.code === "BlobNotFound");
    }
  });

  it("should set and get tags for specific blob version", async () => {
    const content = "Test content for tags";
    const tags1: Tags = { environment: "dev", version: "1.0" };
    const tags2: Tags = { environment: "prod", version: "2.0" };

    // Create first version with tags
    const upload1 = await blockBlobClient.upload(content, content.length, {
      tags: tags1
    });
    const version1Id = upload1.versionId!;

    await sleep(100);

    // Create second version (new blob content creates new version)
    const upload2 = await blockBlobClient.upload(
      content + " updated",
      (content + " updated").length,
      { tags: tags2 }
    );
    const version2Id = upload2.versionId!;

    // Get tags for version 1
    const version1Tags = await blobClient.withVersion(version1Id).getTags();
    assert.deepStrictEqual(version1Tags.tags, tags1);

    // Get tags for version 2
    const version2Tags = await blobClient.withVersion(version2Id).getTags();
    assert.deepStrictEqual(version2Tags.tags, tags2);

    // Get tags for current version (should be version 2)
    const currentTags = await blobClient.getTags();
    assert.deepStrictEqual(currentTags.tags, tags2);
  });

  it("should set tags on specific blob version", async () => {
    const content = "Test content";
    const originalTags: Tags = { original: "true" };
    const newTags: Tags = { updated: "true", version: "modified" };

    // Create blob with original tags
    const upload = await blockBlobClient.upload(content, content.length, {
      tags: originalTags
    });
    const versionId = upload.versionId!;

    // Set new tags on the specific version
    await blobClient.withVersion(versionId).setTags(newTags);

    // Verify tags were updated on that version
    const updatedTags = await blobClient.withVersion(versionId).getTags();
    assert.deepStrictEqual(updatedTags.tags, newTags);

    // Verify current version also has the updated tags (since it's the same version)
    const currentTags = await blobClient.getTags();
    assert.deepStrictEqual(currentTags.tags, newTags);
  });

  it("should list blobs with version information", async () => {
    const blobName1 = getUniqueName("blob1");
    const blobName2 = getUniqueName("blob2");
    const content1 = "Content for blob 1";
    const content2 = "Content for blob 2";

    // Create blobs with multiple versions
    const blob1Client = containerClient.getBlockBlobClient(blobName1);
    const blob2Client = containerClient.getBlockBlobClient(blobName2);

    const upload1v1 = await blob1Client.upload(content1, content1.length);
    await sleep(100);
    const upload1v2 = await blob1Client.upload(
      content1 + " v2",
      (content1 + " v2").length
    );
    await sleep(100);
    const upload2v1 = await blob2Client.upload(content2, content2.length);

    // List blobs with versions
    const listResponse = containerClient.listBlobsFlat({
      includeVersions: true
    });
    const blobs = [];
    for await (const blob of listResponse) {
      blobs.push(blob);
    }

    // Should have 3 versions total (2 for blob1, 1 for blob2)
    assert.strictEqual(blobs.length, 3);

    // Find blob1 versions
    const blob1Versions = blobs
      .filter((b) => b.name === blobName1)
      .sort(
        (a, b) =>
          new Date(a.versionId!).getTime() - new Date(b.versionId!).getTime()
      );
    assert.strictEqual(blob1Versions.length, 2);
    assert.strictEqual(blob1Versions[0].versionId, upload1v1.versionId);
    assert.strictEqual(blob1Versions[1].versionId, upload1v2.versionId);
    assert.strictEqual(blob1Versions[0].isCurrentVersion, undefined);
    assert.strictEqual(blob1Versions[1].isCurrentVersion, true);

    // Find blob2 version
    const blob2Versions = blobs.filter((b) => b.name === blobName2);
    assert.strictEqual(blob2Versions.length, 1);
    assert.strictEqual(blob2Versions[0].versionId, upload2v1.versionId);
    assert.strictEqual(blob2Versions[0].isCurrentVersion, true);
  });

  it("should handle blob versioning with delete operations", async () => {
    const content1 = "Version 1";
    const content2 = "Version 2";

    // Create two versions
    const upload1 = await blockBlobClient.upload(content1, content1.length);
    const version1Id = upload1.versionId!;

    await sleep(100);
    const upload2 = await blockBlobClient.upload(content2, content2.length);
    const version2Id = upload2.versionId!;

    // Delete current version (without specifying version)
    await blobClient.delete();

    // Current version should no longer exist
    try {
      await blobClient.download();
      assert.fail("Should have thrown error for deleted current blob");
    } catch (error: any) {
      assert.ok(error.statusCode === 404 || error.code === "BlobNotFound");
    }

    // But specific versions should still be accessible
    const version1Download = await blobClient
      .withVersion(version1Id)
      .download();
    const version1Content = await bodyToString(
      version1Download,
      version1Download.contentLength
    );
    assert.strictEqual(version1Content, content1);

    const version2Download = await blobClient
      .withVersion(version2Id)
      .download();
    const version2Content = await bodyToString(
      version2Download,
      version2Download.contentLength
    );
    assert.strictEqual(version2Content, content2);
  });

  it("should validate versionId format in API calls", async () => {
    const content = "Test content";
    await blockBlobClient.upload(content, content.length);

    // Test with invalid versionId format
    const invalidVersionIds = [
      "invalid-date",
      "2024-13-01T00:00:00.000Z", // Invalid month
      "not-a-date-at-all",
      "2024/01/01 00:00:00" // Wrong format
    ];

    for (const invalidVersionId of invalidVersionIds) {
      try {
        await blobClient.withVersion(invalidVersionId).download();
        assert.fail(
          `Should have thrown error for invalid versionId: ${invalidVersionId}`
        );
      } catch (error: any) {
        // Should throw an error for invalid versionId format
        assert.ok(
          error.statusCode === 400 ||
            error.code === "InvalidInput" ||
            error.statusCode === 404
        );
      }
    }
  });

  it("should create snapshot and return versionId when versioning enabled", async () => {
    const content = "Content for snapshot test";

    // Create initial blob
    const upload = await blockBlobClient.upload(content, content.length);
    const originalVersionId = upload.versionId!;

    await sleep(100);

    // Create snapshot (should also create new version)
    const snapshotResponse = await blobClient.createSnapshot();

    // Verify snapshot properties
    assert.ok(
      snapshotResponse.snapshot,
      "snapshot identifier should be present"
    );
    assert.ok(
      snapshotResponse.versionId,
      "versionId should be present in snapshot response"
    );
    assert.ok(
      parseDateFromAssumedString(snapshotResponse.versionId),
      "versionId should be valid date"
    );

    // New version should be different from original
    assert.notStrictEqual(snapshotResponse.versionId, originalVersionId);

    // Verify chronological order
    const originalDate = parseDateFromAssumedString(originalVersionId)!;
    const snapshotDate = parseDateFromAssumedString(
      snapshotResponse.versionId!
    )!;
    assert.ok(
      snapshotDate > originalDate,
      "Snapshot should create later version"
    );
  });

  // Restoring a version in Azure is a copy from that version onto the blob.
  for (const copyMethod of ["beginCopyFromURL", "syncCopyFromURL"] as const) {
    it(`${copyMethod} from a previous version restores its content as a new current version @loki`, async () => {
      const first = await blockBlobClient.upload("version1", 8);
      const second = await blockBlobClient.upload("version2", 8);
      const sourceUrl = blockBlobClient.withVersion(first.versionId!).url;

      const copiedVersionId =
        copyMethod === "beginCopyFromURL"
          ? (await (await blockBlobClient.beginCopyFromURL(sourceUrl)).pollUntilDone())
              .versionId
          : (await blockBlobClient.syncCopyFromURL(sourceUrl)).versionId;

      assert.ok(copiedVersionId);
      assert.strictEqual(
        await bodyToString(await blockBlobClient.download(), 8),
        "version1"
      );
      const versions = await listBlobVersions(containerClient, blobName);
      assert.deepStrictEqual(
        versions.map((item: any) => [item.versionId, item.isCurrentVersion]),
        [
          [first.versionId, undefined],
          [second.versionId, undefined],
          [copiedVersionId, true]
        ]
      );
      // The source version is unchanged.
      assert.strictEqual(
        await bodyToString(
          await blockBlobClient.withVersion(first.versionId!).download(),
          8
        ),
        "version1"
      );
    });
  }

  it("copies a previous version to another blob without changing the source blob @loki", async () => {
    const first = await blockBlobClient.upload("version1", 8);
    const second = await blockBlobClient.upload("version2", 8);
    const destination = containerClient.getBlockBlobClient(getUniqueName("restored"));

    const copy = await (
      await destination.beginCopyFromURL(blockBlobClient.withVersion(first.versionId!).url)
    ).pollUntilDone();

    assert.ok(copy.versionId);
    assert.strictEqual(await bodyToString(await destination.download(), 8), "version1");
    assert.strictEqual(await bodyToString(await blockBlobClient.download(), 8), "version2");
    assert.deepStrictEqual(
      (await listBlobVersions(containerClient, blobName)).map((item: any) => item.versionId),
      [first.versionId, second.versionId]
    );
  });

  it("copies from a snapshot and keeps the overwritten version @loki", async () => {
    await blockBlobClient.upload("version1", 8);
    const snapshot = await blockBlobClient.createSnapshot();
    const beforeCopy = await blockBlobClient.upload("version2", 8);

    const copy = await (
      await blockBlobClient.beginCopyFromURL(
        blockBlobClient.withSnapshot(snapshot.snapshot!).url
      )
    ).pollUntilDone();

    assert.ok(copy.versionId);
    assert.notStrictEqual(copy.versionId, beforeCopy.versionId);
    assert.strictEqual(await bodyToString(await blockBlobClient.download(), 8), "version1");
    assert.strictEqual(
      await bodyToString(
        await blockBlobClient.withVersion(beforeCopy.versionId!).download(),
        8
      ),
      "version2"
    );
  });

  it("listBlobsByHierarchy returns a folder prefix once when its versions span several pages @loki", async () => {
    // "dir/" holds 6 records (5 versions of dir/x plus dir/y), more than any page size used below.
    const nested = containerClient.getBlockBlobClient("dir/x");
    for (let i = 0; i < 5; i++) {
      await nested.upload(`x${i}`, 2);
    }
    await containerClient.getBlockBlobClient("dir/y").upload("y", 1);
    const fileVersions: string[] = [];
    for (let i = 0; i < 3; i++) {
      fileVersions.push(
        (await containerClient.getBlockBlobClient("file.txt").upload(`f${i}`, 2)).versionId!
      );
    }
    await containerClient.getBlockBlobClient("z/last").upload("z", 1);

    for (const maxPageSize of [1, 2, 3, 4, 10]) {
      const prefixes: string[] = [];
      const items: string[] = [];
      for await (const page of containerClient
        .listBlobsByHierarchy("/", { includeVersions: true })
        .byPage({ maxPageSize })) {
        prefixes.push(...(page.segment.blobPrefixes ?? []).map((prefix) => prefix.name));
        items.push(...page.segment.blobItems.map((item) => `${item.name} ${item.versionId}`));
      }

      assert.deepStrictEqual(prefixes, ["dir/", "z/"], `maxPageSize=${maxPageSize}`);
      assert.deepStrictEqual(
        items,
        fileVersions.map((versionId) => `file.txt ${versionId}`),
        `maxPageSize=${maxPageSize}`
      );
    }
  });

  it("listBlobsByHierarchy marks only the current version, like listBlobsFlat @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    const second = await blockBlobClient.upload("v2", 2);

    const flat = (
      await containerClient.listBlobsFlat({ includeVersions: true }).byPage().next()
    ).value;
    const hierarchy = (
      await containerClient
        .listBlobsByHierarchy("/", { includeVersions: true })
        .byPage()
        .next()
    ).value;

    for (const page of [flat, hierarchy]) {
      assert.deepStrictEqual(
        page.segment.blobItems.map((item: any) => [item.versionId, item.isCurrentVersion]),
        [
          [first.versionId, undefined],
          [second.versionId, true]
        ]
      );
      assert.ok(!page._response.bodyAsText.includes("<IsCurrentVersion>false"));
    }
  });

  it("putBlobFromUrl returns the version ID of the new current version @loki", async () => {
    const previous = await blockBlobClient.upload("v1", 2);
    const sourceClient = containerClient.getBlockBlobClient(getUniqueName("source"));
    await sourceClient.upload("source", 6);
    const sourceUrl = await sourceClient.generateSasUrl({
      permissions: BlobSASPermissions.parse("r"),
      expiresOn: new Date(Date.now() + 60 * 60 * 1000)
    });

    const result = await blockBlobClient.syncUploadFromURL(sourceUrl);

    assert.ok(result.versionId);
    assert.notStrictEqual(result.versionId, previous.versionId);
    const properties = await blockBlobClient.getProperties();
    assert.strictEqual(properties.versionId, result.versionId);
    assert.strictEqual(properties.isCurrentVersion, true);
  });

  // A SAS for a version (signed resource bv) signs the version ID where a SAS
  // for a snapshot signs the snapshot time.
  it("a SAS for a version reads that version @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    await blockBlobClient.upload("v2", 2);
    const sasUrl = await blockBlobClient
      .withVersion(first.versionId!)
      .generateSasUrl({
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      });
    assert.strictEqual(new URL(sasUrl).searchParams.get("sr"), "bv");

    const sasClient = new BlobClient(
      sasUrl,
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );
    const properties = await sasClient.getProperties();
    assert.strictEqual(properties.versionId, first.versionId);
    assert.strictEqual(await bodyToString(await sasClient.download(), 2), "v1");
  });

  it("a SAS for a version reads no other version @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    const second = await blockBlobClient.upload("v2", 2);
    const sasUrl = await blockBlobClient
      .withVersion(first.versionId!)
      .generateSasUrl({
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      });

    const otherVersion = new URL(sasUrl);
    otherVersion.searchParams.set("versionid", second.versionId!);
    const currentBlob = new URL(sasUrl);
    currentBlob.searchParams.delete("versionid");
    for (const url of [otherVersion, currentBlob]) {
      const sasClient = new BlobClient(
        url.toString(),
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      );
      await assert.rejects(
        sasClient.download(),
        (err: RestError) => err.statusCode === 403
      );
    }
  });

  // A version SAS grants the version it names and not the base blob, so an
  // operation that ignores versionid, and would act on the base blob, is
  // refused whatever the permissions.
  it("a SAS for a version does not reach the base blob @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    await blockBlobClient.upload("v2", 2);
    const sasUrl = await blockBlobClient
      .withVersion(first.versionId!)
      .generateSasUrl({
        permissions: BlobSASPermissions.parse("racwt"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      });
    const sasClient = new BlockBlobClient(
      sasUrl,
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );

    for (const request of [
      () => sasClient.setMetadata({ key: "value" }),
      () => sasClient.upload("v3", 2),
      () => sasClient.getBlockList("committed")
    ]) {
      await assert.rejects(
        request(),
        (err: RestError) =>
          err.statusCode === 403 &&
          err.code === "AuthorizationResourceTypeMismatch"
      );
    }

    const current = await blockBlobClient.getProperties();
    assert.deepStrictEqual(current.metadata, {});
    assert.strictEqual(
      await bodyToString(await blockBlobClient.download(), 2),
      "v2"
    );
  });

  // Deleting a version takes the Delete version permission, x; d alone, which
  // deletes a base blob, does not.
  it("a SAS for a version deletes it with x and not d @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    const second = await blockBlobClient.upload("v2", 2);
    const sasClientWith = async (permissions: string) =>
      new BlobClient(
        await blockBlobClient.withVersion(first.versionId!).generateSasUrl({
          permissions: BlobSASPermissions.parse(permissions),
          expiresOn: new Date(Date.now() + 60 * 60 * 1000)
        }),
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      );

    await assert.rejects(
      (await sasClientWith("d")).delete(),
      (err: RestError) =>
        err.statusCode === 403 &&
        err.code === "AuthorizationPermissionMismatch"
    );
    assert.deepStrictEqual(
      (await listBlobVersions(containerClient, blobName)).map(
        (v) => v.versionId
      ),
      [first.versionId, second.versionId]
    );

    await (await sasClientWith("x")).delete();
    assert.deepStrictEqual(
      (await listBlobVersions(containerClient, blobName)).map(
        (v) => v.versionId
      ),
      [second.versionId]
    );
    assert.strictEqual(
      await bodyToString(await blockBlobClient.download(), 2),
      "v2"
    );
  });

  // Signing formats before 2018-11-09 sign neither the resource nor the
  // snapshot time or version ID, so they could not bind a snapshot or version
  // SAS to what it names.  The same token for the blob itself is accepted,
  // which shows it is otherwise well formed.
  it("a SAS for a snapshot or version needs a 2018-11-09 signature @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    const snapshot = (await blockBlobClient.createSnapshot()).snapshot!;
    await blockBlobClient.upload("v2", 2);
    const expiryTime =
      new Date(Date.now() + 60 * 60 * 1000).toISOString().split(".")[0] + "Z";
    const legacyClient = (resource: BlobSASResourceType, url: string) => {
      const [sig] = generateBlobSASSignature(
        {
          version: "2017-11-09",
          permissions: "r",
          expiryTime,
          containerName,
          blobName,
          signedResource: resource
        },
        resource,
        EMULATOR_ACCOUNT_NAME,
        Buffer.from(EMULATOR_ACCOUNT_KEY, "base64")
      );
      const sas = new URLSearchParams({
        sv: "2017-11-09",
        sr: resource,
        sp: "r",
        se: expiryTime,
        sig
      });
      return new BlobClient(
        `${url}${url.includes("?") ? "&" : "?"}${sas}`,
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      );
    };

    assert.strictEqual(
      await bodyToString(
        await legacyClient(BlobSASResourceType.Blob, blockBlobClient.url)
          .download(),
        2
      ),
      "v2"
    );
    for (const client of [
      legacyClient(
        BlobSASResourceType.BlobVersion,
        blockBlobClient.withVersion(first.versionId!).url
      ),
      legacyClient(
        BlobSASResourceType.BlobSnapshot,
        blockBlobClient.withSnapshot(snapshot).url
      )
    ]) {
      await assert.rejects(
        client.download(),
        (err: RestError) => err.statusCode === 403
      );
    }
  });

  // A request without the selector acts on the base blob, so a SAS signed for
  // no snapshot or version is refused. The same token for the blob itself is
  // accepted, which shows it is otherwise well formed.
  it("a SAS for a snapshot or version must name one @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    const snapshot = (await blockBlobClient.createSnapshot()).snapshot!;
    await blockBlobClient.upload("v2", 2);
    const versions = await listBlobVersions(containerClient, blobName);
    const expiryTime =
      new Date(Date.now() + 60 * 60 * 1000).toISOString().split(".")[0] + "Z";
    const clientFor = (
      resource: BlobSASResourceType,
      signed: string,
      query: Record<string, string>
    ) => {
      const [sig] = generateBlobSASSignature(
        {
          version: "2020-12-06",
          permissions: "rxd",
          expiryTime,
          containerName,
          blobName,
          signedResource: resource,
          snapshot: signed
        },
        resource,
        EMULATOR_ACCOUNT_NAME,
        Buffer.from(EMULATOR_ACCOUNT_KEY, "base64")
      );
      const sas = new URLSearchParams({
        sv: "2020-12-06",
        sr: resource,
        sp: "rxd",
        se: expiryTime,
        sig,
        ...query
      });
      return new BlobClient(
        `${blockBlobClient.url}?${sas}`,
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      );
    };

    const { Blob, BlobSnapshot, BlobVersion } = BlobSASResourceType;
    for (const [client, content] of [
      [clientFor(Blob, "", {}), "v2"],
      [clientFor(BlobSnapshot, snapshot, { snapshot }), "v1"],
      [clientFor(BlobVersion, first.versionId!, { versionid: first.versionId! }), "v1"]
    ] as [BlobClient, string][]) {
      assert.strictEqual(await bodyToString(await client.download(), 2), content);
    }

    for (const client of [
      clientFor(BlobVersion, "", {}),
      clientFor(BlobVersion, "", { versionid: "" }),
      clientFor(BlobVersion, " ", { versionid: " " }),
      clientFor(BlobVersion, snapshot, { snapshot }),
      clientFor(BlobSnapshot, "", {}),
      clientFor(BlobSnapshot, "", { snapshot: "" }),
      clientFor(BlobSnapshot, " ", { snapshot: " " }),
      clientFor(BlobSnapshot, first.versionId!, { versionid: first.versionId! })
    ]) {
      for (const operation of [
        () => client.download(),
        () => client.delete()
      ]) {
        await assert.rejects(
          operation(),
          (err: RestError) =>
            err.statusCode === 403 && err.code === "AuthenticationFailed"
        );
      }
    }

    // Nor can a request name both, or something malformed
    const both = { snapshot, versionid: first.versionId! };
    for (const [client, statusCode] of [
      [clientFor(BlobVersion, first.versionId!, both), 400],
      [clientFor(BlobSnapshot, snapshot, both), 400],
      [clientFor(BlobVersion, "junk", { versionid: "junk" }), 400],
      [clientFor(BlobSnapshot, "junk", { snapshot: "junk" }), 404]
    ] as [BlobClient, number][]) {
      await assert.rejects(
        client.delete(),
        (err: RestError) => err.statusCode === statusCode
      );
    }

    assert.deepStrictEqual(
      await listBlobVersions(containerClient, blobName),
      versions
    );
    assert.strictEqual(
      await bodyToString(await blockBlobClient.download(), 2),
      "v2"
    );
  });

  // A snapshot SAS likewise grants the snapshot and not the base blob.
  it("a SAS for a snapshot does not reach the base blob @loki", async () => {
    await blockBlobClient.upload("v1", 2);
    const snapshot = (await blockBlobClient.createSnapshot()).snapshot!;
    await blockBlobClient.upload("v2", 2);
    const sasClient = new BlockBlobClient(
      await blockBlobClient.withSnapshot(snapshot).generateSasUrl({
        permissions: BlobSASPermissions.parse("racwt"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      }),
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );

    assert.strictEqual(await bodyToString(await sasClient.download(), 2), "v1");
    await assert.rejects(
      sasClient.setMetadata({ key: "value" }),
      (err: RestError) =>
        err.statusCode === 403 &&
        err.code === "AuthorizationResourceTypeMismatch"
    );
    assert.deepStrictEqual(
      (await blockBlobClient.getProperties()).metadata,
      {}
    );
  });

  // What reads a snapshot through a snapshot SAS reads the snapshot: its
  // committed blocks, none of the blocks staged on the base blob, and the
  // page ranges of a page blob snapshot.
  it("a SAS for a snapshot reads its block list and page ranges @loki", async () => {
    await blockBlobClient.stageBlock(base64encode("1"), "a", 1);
    await blockBlobClient.commitBlockList([base64encode("1")]);
    const blockSnapshot = (await blockBlobClient.createSnapshot()).snapshot!;
    await blockBlobClient.stageBlock(base64encode("2"), "b", 1);
    const blockSasClient = new BlockBlobClient(
      await blockBlobClient.withSnapshot(blockSnapshot).generateSasUrl({
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      }),
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );
    for (const listType of ["committed", "all"] as const) {
      const list = await blockSasClient.getBlockList(listType);
      assert.deepStrictEqual(
        list.committedBlocks!.map((block) => block.name),
        [base64encode("1")]
      );
      assert.deepStrictEqual(list.uncommittedBlocks ?? [], []);
    }

    const pageBlobClient = containerClient.getPageBlobClient(
      getUniqueName("page")
    );
    await pageBlobClient.create(1024);
    await pageBlobClient.uploadPages("a".repeat(512), 0, 512);
    const pageSnapshot = (await pageBlobClient.createSnapshot()).snapshot!;
    await pageBlobClient.uploadPages("b".repeat(512), 512, 512);
    const pageSasClient = new PageBlobClient(
      await pageBlobClient.withSnapshot(pageSnapshot).generateSasUrl({
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      }),
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );
    // Only the first page, which the snapshot holds; the second was written
    // to the base blob after it.  The SDK reports a range's last byte as
    // count.
    const ranges = await pageSasClient.getPageRanges();
    assert.deepStrictEqual(ranges.pageRange, [{ offset: 0, count: 511 }]);
  });

  it("copies from a SAS URL for a version @loki", async () => {
    const first = await blockBlobClient.upload("v1", 2);
    await blockBlobClient.upload("v2", 2);
    const sasUrl = await blockBlobClient
      .withVersion(first.versionId!)
      .generateSasUrl({
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      });

    // Put Blob From URL
    const putTarget = containerClient.getBlockBlobClient(getUniqueName("put"));
    await putTarget.syncUploadFromURL(sasUrl);
    assert.strictEqual(await bodyToString(await putTarget.download(), 2), "v1");

    // Copy Blob
    const copyTarget = containerClient.getBlobClient(getUniqueName("copy"));
    const poller = await copyTarget.beginCopyFromURL(sasUrl);
    await poller.pollUntilDone();
    assert.strictEqual(await bodyToString(await copyTarget.download(), 2), "v1");
  });

  // Batch sub-requests must inherit the versioning setting of the batch request's account.
  // deleteSnapshots=include is the delete path whose outcome depends on that setting.
  it("should keep previous versions when deleting through a blob batch @loki", async () => {
    await blockBlobClient.upload("v1", 2);
    await blockBlobClient.upload("v2", 2);

    const resp = await serviceClient
      .getBlobBatchClient()
      .deleteBlobs(
        [blockBlobClient.url],
        new StorageSharedKeyCredential(EMULATOR_ACCOUNT_NAME, EMULATOR_ACCOUNT_KEY),
        { deleteSnapshots: "include" }
      );
    assert.strictEqual(resp.subResponsesSucceededCount, 1);

    const versions = [];
    for await (const item of containerClient.listBlobsFlat({
      includeVersions: true
    })) {
      versions.push(item);
    }
    assert.strictEqual(versions.length, 2);
    assert.ok(versions.every((item) => item.isCurrentVersion !== true));
  });

  // Azure returns one HasVersionsOnly entry per deleted blob for this include.
  // Azurite does not support it yet and treats the request as if it were absent.
  it("should ignore include=deletedwithversions when listing blobs @loki", async () => {
    await blockBlobClient.upload("v1", 2);
    await blockBlobClient.upload("v2", 2);
    await blockBlobClient.delete();

    const deletedWithVersions = [];
    for await (const item of containerClient.listBlobsFlat({
      includeDeletedWithVersions: true
    })) {
      deletedWithVersions.push(item);
    }
    assert.deepStrictEqual(deletedWithVersions, []);

    const versions = [];
    for await (const item of containerClient.listBlobsFlat({
      includeVersions: true
    })) {
      versions.push(item);
    }
    assert.strictEqual(versions.length, 2);
    assert.ok(versions.every((item) => item.isCurrentVersion !== true));
  });
});

describe("BlockBlobVersioningAPIs - concurrent blob batches on accounts with different versioning settings", () => {
  const VERSIONED_ACCOUNT = EMULATOR_ACCOUNT_NAME;
  const UNVERSIONED_ACCOUNT = "devstoreaccount2";
  const BLOB_COUNT = 20;

  const factory = new BlobTestServerFactory();
  const accountModels = new Map<string, AccountModel>([
    [VERSIONED_ACCOUNT, { key: VERSIONED_ACCOUNT, isBlobVersioningEnabled: false }],
    [UNVERSIONED_ACCOUNT, { key: UNVERSIONED_ACCOUNT, isBlobVersioningEnabled: false }]
  ]);
  const accountModelStore = new LokiAccountModelStore(
    "__test_db_account_models_batch_accounts__.json",
    true,
    accountModels
  );
  const server = factory.createServer(false, false, false, undefined, accountModelStore);
  const previousAccounts = process.env.AZURITE_ACCOUNTS;
  let versioningEnabledFor: (account: string) => boolean = () => false;

  const serviceClientFor = (account: string) =>
    new BlobServiceClient(
      `http://${server.config.host}:${server.config.port}/${account}`,
      newPipeline(new StorageSharedKeyCredential(account, EMULATOR_ACCOUNT_KEY), {
        retryOptions: { maxTries: 1 },
        keepAliveOptions: { enable: false }
      })
    );

  before(async () => {
    process.env.AZURITE_ACCOUNTS = `${VERSIONED_ACCOUNT}:${EMULATOR_ACCOUNT_KEY};${UNVERSIONED_ACCOUNT}:${EMULATOR_ACCOUNT_KEY}`;
    await server.start();
    // The account setting is read on every request, so it can change while the server runs.
    accountModelStore.isBlobVersioningEnabled = (account: string) =>
      versioningEnabledFor(account);
  });

  after(async () => {
    await server.close();
    await server.clean();
    if (previousAccounts === undefined) {
      delete process.env.AZURITE_ACCOUNTS;
    } else {
      process.env.AZURITE_ACCOUNTS = previousAccounts;
    }
  });

  it("each batch uses its own account's versioning setting @loki", async () => {
    const containerName = getUniqueName("container");
    const clients = [VERSIONED_ACCOUNT, UNVERSIONED_ACCOUNT].map((account) => {
      const serviceClient = serviceClientFor(account);
      return {
        account,
        serviceClient,
        containerClient: serviceClient.getContainerClient(containerName)
      };
    });

    // Blobs created before versioning is enabled have no version ID, so only
    // the versioning setting decides whether a delete keeps them.
    versioningEnabledFor = () => false;
    for (const { containerClient } of clients) {
      await containerClient.create();
      for (let i = 0; i < BLOB_COUNT; i++) {
        await containerClient.getBlockBlobClient(`blob-${i}`).upload("data", 4);
      }
    }

    versioningEnabledFor = (account: string) => account === VERSIONED_ACCOUNT;

    // Slow down the versioned account's deletes so both batches are in progress at the same time.
    const metadataStore = (server as any).metadataStore;
    const deleteBlob = metadataStore.deleteBlob.bind(metadataStore);
    metadataStore.deleteBlob = async (context: any, account: string, ...rest: any[]) => {
      if (account === VERSIONED_ACCOUNT) {
        await sleep(25);
      }
      return deleteBlob(context, account, ...rest);
    };

    try {
      await Promise.all(
        clients.map(({ account, serviceClient, containerClient }) =>
          serviceClient.getBlobBatchClient().deleteBlobs(
            Array.from({ length: BLOB_COUNT }, (_, i) =>
              containerClient.getBlobClient(`blob-${i}`).url
            ),
            new StorageSharedKeyCredential(account, EMULATOR_ACCOUNT_KEY)
          )
        )
      );
    } finally {
      metadataStore.deleteBlob = deleteBlob;
    }

    const remaining = await Promise.all(
      clients.map(async ({ containerClient }) => {
        const items = [];
        for await (const item of containerClient.listBlobsFlat({ includeVersions: true })) {
          items.push(item);
        }
        return items;
      })
    );

    assert.strictEqual(remaining[0].length, BLOB_COUNT);
    assert.ok(remaining[0].every((item) => item.versionId && !item.isCurrentVersion));
    assert.strictEqual(remaining[1].length, 0);
  });
});

describe("BlockBlobVersioningAPIs - user delegation SAS @loki", () => {
  const factory = new BlobTestServerFactory();
  const accountModelStore = createAccountModelStore(
    { key: EMULATOR_ACCOUNT_NAME, isBlobVersioningEnabled: true },
    true
  );
  const server = factory.createServer(
    false,
    false,
    true,
    "basic",
    accountModelStore
  );
  const baseURL = `https://${server.config.host}:${server.config.port}/${EMULATOR_ACCOUNT_NAME}`;
  const token = generateJWTToken(
    new Date("2019/01/01"),
    new Date("2019/01/01"),
    new Date("2100/01/01"),
    "https://sts.windows-ppe.net/ab1f708d-50f6-404c-a006-d71b2ac7a606/",
    "https://storage.azure.com",
    "user_impersonation",
    "23657296-5cd5-45b0-a809-d972a7f4dfe1",
    "dd0d0df1-06c3-436c-8034-4b9a153097ce"
  );
  const serviceClient = new BlobServiceClient(
    baseURL,
    newPipeline(new SimpleTokenCredential(token), {
      retryOptions: { maxTries: 1 },
      keepAliveOptions: { enable: false }
    })
  );

  before(async () => {
    await server.start();
  });

  after(async () => {
    await server.close();
    await server.clean();
  });

  // A user delegation SAS signs the version ID, or the snapshot time, in its
  // signedSnapshotTime field just as a service SAS does.
  for (const target of ["version", "snapshot"]) {
    it(`a user delegation SAS for a ${target} reads it @loki`, async () => {
      const containerClient = serviceClient.getContainerClient(
        getUniqueName("container")
      );
      await containerClient.create();
      const blobName = getUniqueName("blob");
      const blockBlobClient = containerClient.getBlockBlobClient(blobName);
      const first = await blockBlobClient.upload("v1", 2);
      const snapshot =
        target === "snapshot"
          ? (await blockBlobClient.createSnapshot()).snapshot
          : undefined;
      await blockBlobClient.upload("v2", 2);

      const startsOn = new Date(Date.now() - 60 * 60 * 1000);
      const expiresOn = new Date(Date.now() + 60 * 60 * 1000);
      const userDelegationKey = await serviceClient.getUserDelegationKey(
        startsOn,
        expiresOn
      );
      const sas = generateBlobSASQueryParameters(
        {
          containerName: containerClient.containerName,
          blobName,
          versionId: snapshot === undefined ? first.versionId : undefined,
          snapshotTime: snapshot,
          permissions: BlobSASPermissions.parse("r"),
          expiresOn
        },
        userDelegationKey,
        EMULATOR_ACCOUNT_NAME
      );
      assert.strictEqual(sas.resource, snapshot === undefined ? "bv" : "bs");
      const targetClient =
        snapshot === undefined
          ? blockBlobClient.withVersion(first.versionId!)
          : blockBlobClient.withSnapshot(snapshot);

      const sasClient = new BlobClient(
        `${targetClient.url}&${sas}`,
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      );
      assert.strictEqual(
        await bodyToString(await sasClient.download(), 2),
        "v1"
      );
    });
  }

  it("a user delegation SAS for a snapshot or version must name one @loki", async () => {
    const containerClient = serviceClient.getContainerClient(
      getUniqueName("container")
    );
    await containerClient.create();
    const blobName = getUniqueName("blob");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    await blockBlobClient.upload("v1", 2);

    const time = (offset: number) =>
      new Date(Date.now() + offset).toISOString().split(".")[0] + "Z";
    const udk = await serviceClient.getUserDelegationKey(
      new Date(Date.now() - 60 * 60 * 1000),
      new Date(Date.now() + 60 * 60 * 1000)
    );
    const expiryTime = time(30 * 60 * 1000);
    const signedStartsOn = udk.signedStartsOn.toISOString().split(".")[0] + "Z";
    const signedExpiresOn =
      udk.signedExpiresOn.toISOString().split(".")[0] + "Z";
    const remove = (resource: BlobSASResourceType) => {
      const [sig] = generateBlobSASSignatureWithUDK(
        {
          version: "2020-12-06",
          permissions: "xd",
          expiryTime,
          containerName: containerClient.containerName,
          blobName,
          signedObjectId: udk.signedObjectId,
          signedTenantId: udk.signedTenantId,
          signedStartsOn,
          signedExpiresOn,
          signedService: udk.signedService,
          signedVersion: udk.signedVersion
        },
        resource,
        EMULATOR_ACCOUNT_NAME,
        Buffer.from(udk.value, "base64")
      );
      const sas = new URLSearchParams({
        sv: "2020-12-06",
        sr: resource,
        sp: "xd",
        se: expiryTime,
        skoid: udk.signedObjectId,
        sktid: udk.signedTenantId,
        skt: signedStartsOn,
        ske: signedExpiresOn,
        sks: udk.signedService,
        skv: udk.signedVersion,
        sig
      });
      return new BlobClient(
        `${blockBlobClient.url}?${sas}`,
        newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
      ).delete();
    };

    for (const resource of [
      BlobSASResourceType.BlobVersion,
      BlobSASResourceType.BlobSnapshot
    ]) {
      await assert.rejects(
        remove(resource),
        (err: RestError) =>
          err.statusCode === 403 && err.code === "AuthenticationFailed"
      );
      assert.ok(await blockBlobClient.exists());
    }
    // The same token for the blob itself is accepted
    await remove(BlobSASResourceType.Blob);
    assert.strictEqual(await blockBlobClient.exists(), false);
  });

  it("a writable user delegation SAS for a snapshot does not reach the base blob @loki", async () => {
    const containerClient = serviceClient.getContainerClient(
      getUniqueName("container")
    );
    await containerClient.create();
    const blobName = getUniqueName("blob");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);
    await blockBlobClient.upload("v1", 2);
    const snapshot = (await blockBlobClient.createSnapshot()).snapshot!;

    const expiresOn = new Date(Date.now() + 60 * 60 * 1000);
    const userDelegationKey = await serviceClient.getUserDelegationKey(
      new Date(Date.now() - 60 * 60 * 1000),
      expiresOn
    );
    const sas = generateBlobSASQueryParameters(
      {
        containerName: containerClient.containerName,
        blobName,
        snapshotTime: snapshot,
        permissions: BlobSASPermissions.parse("rw"),
        expiresOn
      },
      userDelegationKey,
      EMULATOR_ACCOUNT_NAME
    );
    const sasClient = new BlobClient(
      `${blockBlobClient.withSnapshot(snapshot).url}&${sas}`,
      newPipeline(new AnonymousCredential(), { retryOptions: { maxTries: 1 } })
    );

    await assert.rejects(
      sasClient.setMetadata({ key: "value" }),
      (err: RestError) =>
        err.statusCode === 403 &&
        err.code === "AuthorizationResourceTypeMismatch"
    );
    assert.deepStrictEqual(
      (await blockBlobClient.getProperties()).metadata,
      {}
    );
  });
});
