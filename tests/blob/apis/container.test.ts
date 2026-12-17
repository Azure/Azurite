import {
  AccountSASPermissions,
  AccountSASResourceTypes,
  AccountSASServices,
  AnonymousCredential,
  BlobServiceClient,
  ContainerClient,
  generateAccountSASQueryParameters,
  newPipeline,
  StorageSharedKeyCredential,
  Tags
} from "@azure/storage-blob";
import * as assert from "assert";
import StorageErrorFactory from "../../../src/blob/errors/StorageErrorFactory";
import { decodeBlobListMarker } from "../../../src/blob/persistence/BlobListMarker";

import { configLogger } from "../../../src/common/Logger";
import BlobTestServerFactory from "../../BlobTestServerFactory";
import {
  base64encode,
  EMULATOR_ACCOUNT_KEY,
  EMULATOR_ACCOUNT_NAME,
  getTestServerBaseURL,
  getUniqueName,
  sleep
} from "../../testutils";
import CustomHeaderPolicyFactory from "../RequestPolicy/CustomHeaderPolicyFactory";
import QueryRequestPolicyFactory from "../RequestPolicy/QueryRequestPolicyFactory";
import {
  assertInvalidProposedLeaseId,
  bracedGuid,
  parenthesizedGuid,
  xFormatGuid,
  xFormatGuidUppercasePrefix,
  xFormatGuidExtraClosingBrace
} from "./leaseTestUtils";

// Set to true enable debug log
configLogger(false);

describe("ContainerAPIs", () => {
  const factory = new BlobTestServerFactory();
  const server = factory.createServer();

  const baseURL = getTestServerBaseURL(server);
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
  let blobLeaseClient = containerClient.getBlobLeaseClient();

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
    blobLeaseClient = containerClient.getBlobLeaseClient();
  });

  afterEach(async () => {
    await containerClient.delete();
  });

  it("setMetadata @loki @sql", async () => {
    const metadata = {
      key0: "val0",
      keya: "vala",
      keyb: "valb"
    };
    await containerClient.setMetadata(metadata);

    const result = await containerClient.getProperties();
    assert.deepEqual(result.metadata, metadata);
  });

  it("setMetadata should work with conditional headers @loki @sql", async () => {
    // const properties = await containerClient.getProperties();
    await containerClient.setMetadata(
      {},
      {
        conditions: {
          ifModifiedSince: new Date("2018/01/01")
        }
      }
    );
  });

  it("setMetadata should not work with invalid conditional headers @loki @sql", async () => {
    try {
      await containerClient.setMetadata(
        {},
        {
          conditions: {
            ifModifiedSince: new Date("2118/01/01")
          }
        }
      );
    } catch (error) {
      assert.deepStrictEqual(error.statusCode, 412);
      return;
    }

    assert.fail();
  });

  it("getProperties @loki @sql", async () => {
    const result = await containerClient.getProperties();
    assert.ok(result.etag!.length > 0);
    assert.ok(result.lastModified);
    assert.ok(!result.leaseDuration);
    assert.equal(result.leaseState, "available");
    assert.equal(result.leaseStatus, "unlocked");
    assert.ok(result.requestId);
    assert.ok(result.version);
    assert.ok(result.date);
    assert.ok(!result.blobPublicAccess);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );
  });

  it("getProperties should return 404 for non existed container @loki @sql", async () => {
    const nonExistedContainerURL = serviceClient.getContainerClient(
      "404container-a"
    );
    let expectedError = false;
    try {
      await nonExistedContainerURL.getProperties();
    } catch (err) {
      if (err.response.status === 404) {
        expectedError = true;
      }
    }
    assert.ok(expectedError);
  });

  it("getProperties should return 404 for non existed system container @loki @sql", async () => {
    const nonExistedContainerURL = serviceClient.getContainerClient("$logs");
    let expectedError = false;
    try {
      await nonExistedContainerURL.getProperties();
    } catch (err) {
      if (err.response.status === 404) {
        expectedError = true;
      }
    }
    assert.ok(expectedError);
  });

  it("create with default parameters @loki @sql", (done) => {
    // create() with default parameters has been tested in beforeEach
    done();
  });

  it("create with all parameters configured @loki @sql", async () => {
    const cURL = serviceClient.getContainerClient(getUniqueName(containerName));
    const metadata = { key: "value" };
    const access = "container";
    const result_create = await cURL.create({ metadata, access });
    assert.equal(
      result_create._response.request.headers.get("x-ms-client-request-id"),
      result_create.clientRequestId
    );
    const result = await cURL.getProperties();
    assert.deepEqual(result.blobPublicAccess, access);
    assert.deepEqual(result.metadata, metadata);
  });

  it("create with invalid container name @loki @sql", async () => {
    // invalid name since format not right
    let invalidName = ["abc-", "abc--d", "Acontainer", "-abc", "dev_public"];
    let expectedError = StorageErrorFactory.getInvalidResourceName("");

    for (const item in invalidName) {
      try {
        let cURL = serviceClient.getContainerClient(invalidName[item]);
        const result = await cURL.create();
        assert.deepStrictEqual(
          result._response.status,
          expectedError.statusCode
        );
      } catch (error) {
        assert.strictEqual(error.statusCode, expectedError.statusCode);
        assert.strictEqual(
          error.code,
          expectedError.storageErrorCode
        );
        assert.strictEqual(
          error.response.parsedBody.message.includes(
            expectedError.storageErrorMessage
          ),
          true
        );
      }
    }

    // invalid name since length not right
    invalidName = [
      "a",
      "ab",
      "abcd123456789012345678901234567890123456789012345678901234567890"
    ];
    expectedError = StorageErrorFactory.getOutOfRangeName("");
    for (const item in invalidName) {
      try {
        let cURL = serviceClient.getContainerClient(invalidName[item]);
        const result = await cURL.create();
        assert.deepStrictEqual(
          result._response.status,
          expectedError.statusCode
        );
      } catch (error) {
        assert.strictEqual(error.statusCode, expectedError.statusCode);
        assert.strictEqual(
          error.code,
          expectedError.storageErrorCode
        );
        assert.strictEqual(
          error.response.parsedBody.message.includes(
            expectedError.storageErrorMessage
          ),
          true
        );
      }
    }
  });

  it("delete @loki @sql", (done) => {
    // delete() with default parameters has been tested in afterEach
    done();
  });

  it("create should fail when metadata names are invalid C# identifiers @loki @sql", async () => {
    let invalidNames = [
      "1invalid",
      "invalid.name",
      "invalid-name",
    ]
    for (let i = 0; i < invalidNames.length; i++) {
      const metadata = {
        [invalidNames[i]]: "value"
      };
      let hasError = false;
      try {
        const cURL = serviceClient.getContainerClient(getUniqueName(containerName));
        const access = "container";
        await cURL.create({ metadata, access });
      } catch (error) {
        assert.deepStrictEqual(error.statusCode, 400);
        assert.strictEqual(error.code, 'InvalidMetadata');
        hasError = true;
      }
      if (!hasError) {
        assert.fail();
      }
    }
  });

  it("listBlobHierarchySegment with default parameters @loki @sql", async () => {
    const blobClients = [];
    const metadata = {
      keya: "a",
      keyb: "c"
    };
    for (let i = 0; i < 3; i++) {
      const blobClient = containerClient.getBlobClient(
        getUniqueName(`blockblob${i}/${i}`)
      );
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0, {
        metadata
      });
      blobClients.push(blobClient);
    }

    const delimiter = "/";
    const result = (
      await containerClient.listBlobsByHierarchy(delimiter).byPage().next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );
    assert.deepStrictEqual(result.continuationToken, "");
    assert.deepStrictEqual(result.delimiter, delimiter);
    assert.deepStrictEqual(
      result.segment.blobPrefixes!.length,
      blobClients.length
    );

    for (const blob of blobClients) {
      let i = 0;
      assert.ok(blob.url.indexOf(result.segment.blobPrefixes![i++].name));
    }

    for (const prefix of result.segment.blobPrefixes) {
      const prefixResult = (
        await containerClient.listBlobsByHierarchy(delimiter, { prefix: prefix.name }).byPage().next()
      ).value;

      assert.deepStrictEqual(prefixResult.segment.blobItems!.length, 1);
      assert.deepStrictEqual(prefixResult.segment.blobItems![0].metadata, undefined);
    }

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("listBlobHierarchySegment with all parameters configured @loki @sql", async () => {
    const blobClients = [];
    const prefix = "blockblob";
    const metadata = {
      keya: "a",
      keyb: "c"
    };
    const delimiter = "/";
    for (let i = 0; i < 2; i++) {
      const blobClient = containerClient.getBlobClient(
        getUniqueName(`${prefix}${i}${delimiter}${i}`)
      );
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0, {
        metadata
      });
      blobClients.push(blobClient);
    }

    const result = (
      await containerClient
        .listBlobsByHierarchy(delimiter, {
          includeCopy: true,
          includeDeleted: true,
          includeMetadata: true,
          includeSnapshots: true,
          includeUncommitedBlobs: true,
          prefix
        })
        .byPage({ maxPageSize: 1 })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.deepStrictEqual(result.segment.blobPrefixes!.length, 1);
    assert.deepStrictEqual(result.segment.blobItems!.length, 0);
    assert.ok(blobClients[0].url.indexOf(result.segment.blobPrefixes![0].name));
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const result2 = (
      await containerClient
        .listBlobsByHierarchy(delimiter, {
          includeCopy: true,
          includeDeleted: true,
          includeMetadata: true,
          includeSnapshots: true,
          includeUncommitedBlobs: true,
          prefix
        })
        .byPage({
          continuationToken: result.continuationToken,
          maxPageSize: 2
        })
        .next()
    ).value;
    assert.ok(result2.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result2.containerName));
    assert.deepStrictEqual(result2.segment.blobPrefixes!.length, 1);
    assert.deepStrictEqual(result2.segment.blobItems!.length, 0);
    assert.ok(
      blobClients[0].url.indexOf(result2.segment.blobPrefixes![0].name)
    );

    const result3 = (
      await containerClient
        .listBlobsByHierarchy(delimiter, {
          includeCopy: true,
          includeDeleted: true,
          includeMetadata: true,
          includeSnapshots: true,
          includeUncommitedBlobs: true,
          prefix: `${prefix}0${delimiter}`
        })
        .byPage({ maxPageSize: 2 })
        .next()
    ).value;
    assert.ok(result3.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result3.containerName));
    assert.deepStrictEqual(result3.continuationToken, "");
    assert.deepStrictEqual(result3.delimiter, delimiter);
    assert.deepStrictEqual(result3.segment.blobItems!.length, 1);
    assert.deepStrictEqual(result3.segment.blobItems![0].metadata, {
      ...metadata
    });
    assert.ok(blobClients[0].url.indexOf(result3.segment.blobItems![0].name));
    const getResult = await blobClients[0].getProperties();
    assert.equal(
      getResult.etag,
      '"' + result3.segment.blobItems![0].properties.etag + '"'
    );

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("acquireLease_available_proposedLeaseId_fixed @loki @sql", async () => {
    const guid = "ca761232-ed42-11ce-bacd-00aa0057b223";
    const duration = 30;
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    const result_acquire = await blobLeaseClient.acquireLease(duration);
    assert.equal(
      result_acquire._response.request.headers.get("x-ms-client-request-id"),
      result_acquire._response.request.requestId
    );

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "fixed");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const result_release = await blobLeaseClient.releaseLease();
    assert.equal(
      result_release._response.request.headers.get("x-ms-client-request-id"),
      result_release._response.request.requestId
    );
  });

  it("acquireLease_available_proposedLeaseId_guidFormats @loki @sql", async () => {
    const duration = 30;
    for (const guid of [
      bracedGuid,
      parenthesizedGuid,
      xFormatGuid,
      xFormatGuidUppercasePrefix
    ]) {
      blobLeaseClient = containerClient.getBlobLeaseClient(guid);
      const result = await blobLeaseClient.acquireLease(duration);
      assert.equal(result.leaseId, guid);

      await blobLeaseClient.releaseLease();
    }
  });

  it("acquireLease_malformed_proposedLeaseId @loki @sql", async () => {
    blobLeaseClient = containerClient.getBlobLeaseClient(
      xFormatGuidExtraClosingBrace
    );

    try {
      await blobLeaseClient.acquireLease(30);
      assert.fail("Should not reach here");
    } catch (error) {
      assertInvalidProposedLeaseId(error, xFormatGuidExtraClosingBrace);
    }
  });

  it("acquireLease_available_NoproposedLeaseId_infinite @loki @sql", async () => {
    const leaseResult = await blobLeaseClient.acquireLease(-1);
    const leaseId = leaseResult.leaseId;
    assert.ok(leaseId);

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "infinite");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    await blobLeaseClient.releaseLease();
  });

  it("releaseLease @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    const duration = -1;
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(duration);

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "infinite");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");

    await blobLeaseClient.releaseLease();
  });

  it("renewLease @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    const duration = 15;
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(duration);

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "fixed");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");

    await sleep(16 * 1000);
    const result2 = await containerClient.getProperties();
    assert.ok(!result2.leaseDuration);
    assert.equal(result2.leaseState, "expired");
    assert.equal(result2.leaseStatus, "unlocked");

    await blobLeaseClient.renewLease();
    const result3 = await containerClient.getProperties();
    assert.equal(result3.leaseDuration, "fixed");
    assert.equal(result3.leaseState, "leased");
    assert.equal(result3.leaseStatus, "locked");

    await blobLeaseClient.releaseLease();
  });

  it("changeLease @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    const duration = 15;
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(duration);

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "fixed");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");

    const newGuid = "3c7e72ebb4304526bc53d8ecef03798f";
    const result_change = await blobLeaseClient.changeLease(newGuid);
    assert.equal(
      result_change._response.request.headers.get("x-ms-client-request-id"),
      result_change._response.request.requestId
    );

    await containerClient.getProperties();
    await blobLeaseClient.releaseLease();
  });

  it("changeLease_malformed_proposedLeaseId @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    const invalidGuid = "not-a-guid";
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(30);

    try {
      await blobLeaseClient.changeLease(invalidGuid);
      assert.fail("Should not reach here");
    } catch (error) {
      assertInvalidProposedLeaseId(error, invalidGuid);
    } finally {
      await blobLeaseClient.releaseLease();
    }
  });

  it("changeLease_available_proposedLeaseId_guidFormats @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(30);

    try {
      for (const proposedGuid of [
        bracedGuid,
        parenthesizedGuid,
        xFormatGuid,
        xFormatGuidUppercasePrefix
      ]) {
        const result = await blobLeaseClient.changeLease(proposedGuid);
        assert.equal(result.leaseId, proposedGuid);
        blobLeaseClient = containerClient.getBlobLeaseClient(proposedGuid);
      }
    } finally {
      await blobLeaseClient.releaseLease();
    }
  });

  it("breakLease @loki @sql", async () => {
    const guid = "ca761232ed4211cebacd00aa0057b223";
    const duration = 15;
    blobLeaseClient = containerClient.getBlobLeaseClient(guid);
    await blobLeaseClient.acquireLease(duration);

    const result = await containerClient.getProperties();
    assert.equal(result.leaseDuration, "fixed");
    assert.equal(result.leaseState, "leased");
    assert.equal(result.leaseStatus, "locked");

    const breakDuration = 30;
    let breaklefttime = breakDuration;
    while (breaklefttime > 0) {
      const breakResult = await blobLeaseClient.breakLease(breakDuration);

      assert.equal(breakResult.leaseTime! <= breaklefttime, true);
      assert.equal(
        breakResult._response.request.headers.get("x-ms-client-request-id"),
        breakResult._response.request.requestId
      );
      breaklefttime = breakResult.leaseTime!;

      const result2 = await containerClient.getProperties();
      assert.ok(!result2.leaseDuration);
      if (breaklefttime !== 0) {
        assert.equal(result2.leaseState, "breaking");
        assert.equal(result2.leaseStatus, "locked");
      }

      await sleep(500);
    }

    const result3 = await containerClient.getProperties();
    assert.ok(!result3.leaseDuration);
    assert.equal(result3.leaseState, "broken");
    assert.equal(result3.leaseStatus, "unlocked");
  });

  it("should correctly list all blobs in the container using listBlobFlatSegment with default parameters @loki @sql", async () => {
    const blobClients = [];
    const metadata = {
      keya: "a",
      keyb: "c"
    };
    for (let i = 0; i < 3; i++) {
      const blobClient = containerClient.getBlobClient(
        getUniqueName(`blockblob${i}/${i}`)
      );
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0, {
        metadata
      });
      blobClients.push(blobClient);
    }

    const inputmarker = undefined;
    const result = (
      await containerClient
        .listBlobsFlat()
        .byPage({ continuationToken: inputmarker })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.deepStrictEqual(result.continuationToken, "");
    assert.deepStrictEqual(
      result.segment.blobItems!.length,
      blobClients.length
    );

    let i = 0;
    for (const blob of blobClients) {
      assert.ok(blob.url.indexOf(result.segment.blobItems![i].name));
      const getResult = await blob.getProperties();
      assert.equal(
        getResult.etag,
        '"' + result.segment.blobItems![i].properties.etag + '"'
      );
      assert.deepStrictEqual(result.segment.blobItems![i].snapshot, undefined);
      assert.deepStrictEqual(result.segment.blobItems![i].metadata, undefined);
      i++;
    }

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("should list append blobs in container with sealed property @loki", async () => {
    const appendBlobClients = [];
    const metadata = {
      keya: "a",
      keyb: "c"
    };
    for (let i = 0; i < 3; i++) {
      const appendBlobClient = containerClient.getAppendBlobClient(
        getUniqueName(`blockblob${i}/${i}`)
      );
      appendBlobClient.create({ metadata: metadata });
      appendBlobClient.seal();
      appendBlobClients.push(appendBlobClient);
    }

    const inputmarker = undefined;
    const result = (
      await containerClient
        .listBlobsFlat()
        .byPage({ continuationToken: inputmarker })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.deepStrictEqual(result.continuationToken, "");
    assert.deepStrictEqual(
      result.segment.blobItems!.length,
      appendBlobClients.length
    );

    let i = 0;
    for (const blob of appendBlobClients) {
      assert.ok(blob.url.indexOf(result.segment.blobItems![i].name));
      assert.deepStrictEqual(result.segment.blobItems![i].properties.isSealed, true);
      i++;
    }
  });

  // TODO: azure/storage-blob 12.9.0 will fail on  list uncommitted blob from container, will skip the case until this is fix in SDK or Azurite
  it.skip("should only show uncommitted blobs in listBlobFlatSegment with uncommittedblobs option @loki @sql", async () => {
    const blobClient = containerClient.getBlobClient(
      getUniqueName("uncommittedblob")
    );
    const blockBlobClient = blobClient.getBlockBlobClient();

    const body = "HelloWorld";
    await blockBlobClient.stageBlock(base64encode("1"), body, body.length);

    const result1 = (
      await containerClient
        .listBlobsFlat({
          includeUncommitedBlobs: true
        })
        .byPage()
        .next()
    ).value;
    assert.equal(result1.segment.blobItems.length, 1);

    const result2 = (await containerClient.listBlobsFlat().byPage().next())
      .value;
    assert.equal(result2.segment.blobItems.length, 0);
  });

  it("should only show uncommitted blobs in listBlobHierarchySegment with uncommittedblobs option @loki @sql", async () => {
    const delimiter = "/";
    const blobClient = containerClient.getBlobClient(
      getUniqueName("path/uncommittedblob")
    );
    const blockBlobClient = blobClient.getBlockBlobClient();

    const body = "HelloWorld";
    await blockBlobClient.stageBlock(base64encode("1"), body, body.length);

    const result1 = (
      await containerClient
        .listBlobsByHierarchy(delimiter, {
          includeUncommitedBlobs: true
        })
        .byPage()
        .next()
    ).value;
    assert.equal(result1.segment.blobPrefixes!.length, 1);

    const result2 = (
      await containerClient.listBlobsByHierarchy(delimiter).byPage().next()
    ).value;
    assert.equal(result2.segment.blobPrefixes!.length, 0);
  });

  it("should correctly order all blobs in the container @loki @sql", async () => {
    const blobClients = [];
    const blobNames: Array<string> = [];

    for (let i = 1; i < 4; i++) {
      const name = `blockblob${i}/abc-00${i}`;
      const blobClient = containerClient.getBlobClient(name);
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
      blobNames.push(name);
    }

    const inputmarker = undefined;
    const result = (
      await containerClient
        .listBlobsFlat({
          prefix: "blockblob"
        })
        .byPage({ continuationToken: inputmarker })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const gotNames: Array<string> = [];

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    assert.deepStrictEqual(gotNames, blobNames);

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("returns no continuationToken when squashed by delimiter @loki @sql", async () => {
    const blobClients = [];
    let blobNames: Array<string> = [
      "blockblob/abc-001",
      "blockblob/abc-003",
      "blockblob/abc-002",
      "blockblob/abc-004"
    ];
    for (let i = 0; i < blobNames.length; i++) {
      const blobClient = containerClient.getBlobClient(blobNames[i]);
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }

    const inputmarker = undefined;
    let result = (
      await containerClient
        .listBlobsByHierarchy("/", {
          prefix: ""
        })
        .byPage({
          continuationToken: inputmarker,
          maxPageSize: 2
        })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.equal(result.continuationToken, "");
    assert.equal(result.segment.blobItems.length, 0);
    assert.equal(result.segment.blobPrefixes.length, 1);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const gotPrefixes: Array<string> = [];

    for (const item of result.segment.blobPrefixes) {
      gotPrefixes.push(item.name);
    }

    assert.deepStrictEqual(gotPrefixes, ["blockblob/"]);

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("returns a valid, correct continuationToken @loki @sql", async () => {
    const blobClients = [];
    let blobNames: Array<string> = [
      "blockblob/abc-001",
      "blockblob/abc-004",
      "blockblob/abc-009",
      "blockblob/abc-003",
      "blockblob/abc-006",
      "blockblob/abc-000",
      "blockblob/abc-007",
      "blockblob/abc-002",
      "blockblob/abc-005",
      "blockblob/abc-008"
    ];

    for (let i = 0; i < 10; i++) {
      const blobClient = containerClient.getBlobClient(blobNames[i]);
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }

    // Sort blob names for comparison
    blobNames = blobNames.sort();

    const inputmarker = undefined;
    let result = (
      await containerClient
        .listBlobsFlat()
        .byPage({ continuationToken: inputmarker, maxPageSize: 4 })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.strictEqual(
      decodeBlobListMarker(result.continuationToken).name,
      "blockblob/abc-003"
    );
    assert.equal(result.segment.blobItems.length, 4);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const gotNames: Array<string> = [];

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    result = (
      await containerClient
        .listBlobsFlat()
        .byPage({
          continuationToken: result.continuationToken,
          maxPageSize: 4
        })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.strictEqual(
      decodeBlobListMarker(result.continuationToken).name,
      "blockblob/abc-007"
    );
    assert.equal(result.segment.blobItems.length, 4);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    result = (
      await containerClient
        .listBlobsFlat()
        .byPage({
          continuationToken: result.continuationToken,
          maxPageSize: 4
        })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.strictEqual(result.continuationToken, "");
    assert.equal(result.segment.blobItems.length, 2);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    assert.deepStrictEqual(gotNames, blobNames);

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("list blobs whose name are all number, continuationToken works @loki @sql", async () => {
    const blobClients = [];

    for (let i = 0; i < 20; i++) {
      const blobClient = containerClient.getBlobClient(i.toString());
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }

    let blobNames: Array<string> = [
      "0",
      "1",
      "10",
      "11",
      "12",
      "13",
      "14",
      "15",
      "16",
      "17",
      "18",
      "19",
      "2",
      "3",
      "4",
      "5",
      "6",
      "7",
      "8",
      "9"
    ];

    const inputmarker = undefined;
    let result = (
      await containerClient
        .listBlobsFlat()
        .byPage({ continuationToken: inputmarker, maxPageSize: 10 })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.strictEqual(
      decodeBlobListMarker(result.continuationToken).name,
      blobNames[9]
    );
    assert.equal(result.segment.blobItems.length, 10);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    const gotNames: Array<string> = [];

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    result = (
      await containerClient
        .listBlobsFlat()
        .byPage({
          continuationToken: result.continuationToken,
          maxPageSize: 10
        })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.equal(result.continuationToken, "");
    assert.equal(result.segment.blobItems.length, 10);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );

    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }

    assert.deepStrictEqual(gotNames, blobNames);

    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("getAccessPolicy @loki @sql", async () => {
    const result = await containerClient.getAccessPolicy();
    assert.ok(result.etag!.length > 0);
    assert.ok(result.lastModified);
    assert.ok(result.requestId);
    assert.ok(result.version);
    assert.ok(result.date);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );
  });

  it("setAccessPolicy_publicAccess @loki @sql", async () => {
    const access = "blob";
    const containerAcl = [
      {
        accessPolicy: {
          expiresOn: new Date("2018-12-31T11:22:33.4567890Z"),
          permissions: "rwd",
          startsOn: new Date("2017-12-31T11:22:33.4567890Z")
        },
        id: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI="
      }
    ];
    await containerClient.setAccessPolicy(access, containerAcl);
    const result = await containerClient.getAccessPolicy();
    // assert.deepEqual(result.signedIdentifiers, containerAcl);
    assert.deepEqual(result.blobPublicAccess, access);
    assert.equal(
      result._response.request.headers.get("x-ms-client-request-id"),
      result.clientRequestId
    );
  });

  function clientWithPublicAccessHeader(name: string, value: string) {
    const pipeline = newPipeline(
      new StorageSharedKeyCredential(EMULATOR_ACCOUNT_NAME, EMULATOR_ACCOUNT_KEY),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    // Runs before the shared key policy, so the rewritten header is signed.
    pipeline.factories.unshift(
      new CustomHeaderPolicyFactory("x-ms-blob-public-access", value)
    );
    return new BlobServiceClient(baseURL, pipeline).getContainerClient(name);
  }

  function assertInvalidPublicAccess(error: any, headerValue: string) {
    assert.deepStrictEqual(error.statusCode, 400);
    assert.deepStrictEqual(error.code, "InvalidHeaderValue");
    const body = error.response?.bodyAsText ?? "";
    assert.deepStrictEqual(
      /<HeaderName>([^<]*)</.exec(body)?.[1],
      "x-ms-blob-public-access"
    );
    assert.deepStrictEqual(/<HeaderValue>([^<]*)</.exec(body)?.[1], headerValue);
  }

  it("setAccessPolicy rejects an undefined public access value and keeps the container usable @loki @sql", async () => {
    await containerClient.setAccessPolicy("blob");
    const blobClient = containerClient.getBlockBlobClient("blob");
    await blobClient.upload("abc", 3);

    try {
      await clientWithPublicAccessHeader(
        containerName,
        "private"
      ).setAccessPolicy("container");
      assert.fail("Expected setAccessPolicy to fail with InvalidHeaderValue");
    } catch (err) {
      assertInvalidPublicAccess(err, "private");
    }

    // Nothing was stored, so the container keeps working.
    const properties = await containerClient.getProperties();
    assert.deepStrictEqual(properties.blobPublicAccess, "blob");
    const download = await blobClient.downloadToBuffer();
    assert.deepStrictEqual(download.toString(), "abc");
  });

  it("create rejects an undefined public access value @loki @sql", async () => {
    const name = getUniqueName("container");
    try {
      await clientWithPublicAccessHeader(name, "private").create({
        access: "container"
      });
      assert.fail("Expected create to fail with InvalidHeaderValue");
    } catch (err) {
      assertInvalidPublicAccess(err, "private");
    }
    assert.deepStrictEqual(
      await serviceClient.getContainerClient(name).exists(),
      false
    );
  });

  // Skip since getAccessPolicy can't get signedIdentifiers now
  it("setAccessPolicy_signedIdentifiers @loki @sql", async () => {
    const access = "container";
    const containerAcl = [
      {
        accessPolicy: {
          expiresOn: new Date("2018-12-31T11:22:33.4567890Z"),
          permissions: "rwdl",
          startsOn: new Date("2017-12-31T11:22:33.4567890Z")
        },
        id: "MTIzNDU2Nzg5MDEyMzQ1Njc4OTAxMjM0NTY3ODkwMTI="
      },
      {
        accessPolicy: {
          expiresOn: new Date("2030-11-31T11:22:33.4567890Z"),
          permissions: "w",
          startsOn: new Date("2017-12-31T11:22:33.4567890Z")
        },
        id: "policy2"
      }
    ];

    const result_set = await containerClient.setAccessPolicy(
      access,
      containerAcl
    );
    assert.equal(
      result_set._response.request.headers.get("x-ms-client-request-id"),
      result_set.clientRequestId
    );
    const result = await containerClient.getAccessPolicy();
    assert.deepEqual(result.signedIdentifiers, containerAcl);
    assert.deepEqual(result.blobPublicAccess, access);
  });

  it("list container should success with include as empty string or deleted @loki @sql", async () => {
    // create account sas
    const storageSharedKeyCredential = new StorageSharedKeyCredential(
      EMULATOR_ACCOUNT_NAME,
      EMULATOR_ACCOUNT_KEY
    );
    const tmr = new Date();
    tmr.setDate(tmr.getDate() + 1);
    const sas = generateAccountSASQueryParameters(
      {
        expiresOn: tmr,
        permissions: AccountSASPermissions.parse("rl"),
        resourceTypes: AccountSASResourceTypes.parse("sco").toString(),
        services: AccountSASServices.parse("b").toString(),
        version: "2020-04-08"
      },
      storageSharedKeyCredential as StorageSharedKeyCredential
    ).toString();

    // list with include as empty string
    // create service client 
    let pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=")
    );
    let serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    // list containers
    let result = (
      await serviceClientForOptions
        .listContainers({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;

    assert.ok(result);

    // list with include as deleted
    // create service client 
    pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=deleted")
    );
    serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    // list containers
    result = (
      await serviceClientForOptions
        .listContainers({
          includeMetadata: true,
        })
        .byPage()
        .next()
    ).value;

    assert.ok(result);
  });

  it("list container should success with different include string @loki @sql", async () => {
    // prepare blobs
    const blobClients = [];
    for (let i = 0; i < 3; i++) {
      const blobClient = containerClient.getBlobClient(
        getUniqueName(`blockblob${i}/${i}`)
      );
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }
    await blobClients[0].createSnapshot();

    // create account sas
    const storageSharedKeyCredential = new StorageSharedKeyCredential(
      EMULATOR_ACCOUNT_NAME,
      EMULATOR_ACCOUNT_KEY
    );
    const tmr = new Date();
    tmr.setDate(tmr.getDate() + 1);
    const sas = generateAccountSASQueryParameters(
      {
        expiresOn: tmr,
        permissions: AccountSASPermissions.parse("rl"),
        resourceTypes: AccountSASResourceTypes.parse("sco").toString(),
        services: AccountSASServices.parse("b").toString(),
        version: "2020-04-08"
      },
      storageSharedKeyCredential as StorageSharedKeyCredential
    ).toString();

    // list with empty include
    // create container client for 
    let pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=")
    );
    let serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    let ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with empty include
    let result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.equal(result.segment.blobItems.length, 3);

    // list with  include as upcase Snapshot
    // create container client for 
    pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=Snapshots")
    );
    serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with include as upcase Snapshot
    result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.equal(result.segment.blobItems.length, 4);

    // list with multiple include
    // create container client for 
    pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=snapshots,metadata,uncommittedblobs,copy,deleted,tags,versions,deletedwithversions,immutabilitypolicy,legalhold,permissions")
    );
    serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with  multiple include
    result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.equal(result.segment.blobItems.length, 4);
  });

  it("list container should have isCurrentVersion and versionId as undefined @loki @sql", async () => {
    // prepare blobs
    const blobClients = [];
    for (let i = 0; i < 3; i++) {
      const blobClient = containerClient.getBlobClient(
        getUniqueName(`blockblob${i}/${i}`)
      );
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }
    await blobClients[0].createSnapshot();

    // create account sas
    const storageSharedKeyCredential = new StorageSharedKeyCredential(
      EMULATOR_ACCOUNT_NAME,
      EMULATOR_ACCOUNT_KEY
    );
    const tmr = new Date();
    tmr.setDate(tmr.getDate() + 1);
    const sas = generateAccountSASQueryParameters(
      {
        expiresOn: tmr,
        permissions: AccountSASPermissions.parse("rl"),
        resourceTypes: AccountSASResourceTypes.parse("sco").toString(),
        services: AccountSASServices.parse("b").toString(),
        version: "2020-04-08"
      },
      storageSharedKeyCredential as StorageSharedKeyCredential
    ).toString();

    // list with empty include
    // create container client for 
    let pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=")
    );
    let serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    let ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with empty include
    let result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.strictEqual(result.segment.blobItems.length, 3);

    for (const blob of result.segment.blobItems) {
      assert.strictEqual(blob.isCurrentVersion, undefined);
      assert.strictEqual(blob.versionId, undefined);
    }

    // list with  include as upcase Snapshot
    // create container client for 
    pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=Snapshots")
    );
    serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with include as upcase Snapshot
    result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.strictEqual(result.segment.blobItems.length, 4);

    for (const blob of result.segment.blobItems) {
      assert.strictEqual(blob.isCurrentVersion, undefined);
      assert.strictEqual(blob.versionId, undefined);
    }

    // list with multiple include
    // create container client for 
    pipeline = newPipeline(
      new AnonymousCredential(),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("include=metadata", "include=snapshots,metadata,uncommittedblobs,copy,deleted,tags,versions,deletedwithversions,immutabilitypolicy,legalhold,permissions")
    );
    serviceClientForOptions = new BlobServiceClient(`${baseURL}?${sas}`, pipeline);

    ContainerClientForOptions = serviceClientForOptions.getContainerClient(containerName);

    // list blob with  multiple include
    result = (
      await ContainerClientForOptions
        .listBlobsFlat({
          includeMetadata: true
        })
        .byPage()
        .next()
    ).value;
    assert.ok(result);
    assert.strictEqual(result.segment.blobItems.length, 4);

    for (const blob of result.segment.blobItems) {
      assert.strictEqual(blob.isCurrentVersion, undefined);
      assert.strictEqual(blob.versionId, undefined);
    }
  });

  it("filter blob by tags should work on container @loki @sql", async () => {
    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    const tags1 = {
      key1: "value1",
      key2: "default"
    }
    await appendBlobClient1.create({ tags: tags1 });

    const blobName2 = getUniqueName("blobname2");
    const appendBlobClient2 = containerClient.getAppendBlobClient(blobName2);
    const tags2: Tags = {
      key1: "value2",
      key2: "default"
    }
    await appendBlobClient2.create({ tags: tags2 });

    const blobName3 = getUniqueName("blobname3");
    const appendBlobClient3 = containerClient.getAppendBlobClient(blobName3);
    const tags3 = {
      key1: "value3",
      key3: "default"
    }
    await appendBlobClient3.create({ tags: tags3 });

    const resultWithoutWhere = await (
      containerClient as any
    ).storageClientContext.container.filterBlobs();
    assert.strictEqual(resultWithoutWhere.where, "");
    assert.deepStrictEqual(resultWithoutWhere.blobs, []);

    const expectedTags1: Tags = {};
    expectedTags1['key1'] = tags1['key1'];
    for await (const blob of containerClient.findBlobsByTags(`key1='${tags1["key1"]}'`)) {
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, expectedTags1);
      assert.deepStrictEqual(blob.tagValue, tags1["key1"]);
    }

    const blobsWithTag2 = [];
    for await (const segment of containerClient.findBlobsByTags(`key2='default'`).byPage({
      maxPageSize: 1,
    })) {
      assert.ok(segment.blobs.length <= 1);
      for (const blob of segment.blobs) {
        blobsWithTag2.push(blob);
      }
    }
    assert.deepStrictEqual(blobsWithTag2.length, 2);
  });

  it("filter blob by tags with greater or less should work on container @loki @sql", async () => {
    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    const tags1 = {
      key1: "a1",
      key2: "1a"
    }
    await appendBlobClient1.create({ tags: tags1 });

    const expectedTags1 = {
      key1: "a1"
    }

    const expectedTags2 = {
      key2: "1a"
    }

    let blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(`key1>'a 1'`)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, expectedTags1);
      assert.deepStrictEqual(blob.tagValue, tags1["key1"]);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob should be returned.");

    blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(`key2>'1 a'`)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, expectedTags2);
      assert.deepStrictEqual(blob.tagValue, tags1["key2"]);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob should be returned.");

    blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(`key1<='a11'`)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, expectedTags1);
      assert.deepStrictEqual(blob.tagValue, tags1["key1"]);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob should be returned.");

    blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(`key2<='1aa'`)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, expectedTags2);
      assert.deepStrictEqual(blob.tagValue, tags1["key2"]);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob should be returned.");
  });

  it("filter blob by tags with more than limited conditions on container @loki @sql", async () => {
    const tags: Tags = {};
    const tagsLength = 10;

    let queryString = '';
    for (let i = 0; i < tagsLength; ++i) {
      const key = getUniqueName("key" + i);
      const value = getUniqueName("val" + i);
      tags[key] = value;
      queryString += `${key}='${value}' and `;
    }

    queryString += `anotherkey='anotherValue'`;

    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    await appendBlobClient1.create({ tags: tags });

    await appendBlobClient1.createSnapshot();

    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query: there can be at most 10 unique tags in a query'));
    }
  });

  it("filter blob by tags with conditions number equal to limitation on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const tags: Tags = {};
    const tagsLength = 10;

    let queryString = '';
    for (let i = 0; i < tagsLength; ++i) {
      const key = getUniqueName("key" + i);
      const value = getUniqueName("val" + i);
      tags[key] = value;
      queryString += `${key}='${value}'`;
      queryString += ` and `;
    }

    queryString = queryString.substring(0, queryString.length - 5);

    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    await appendBlobClient1.create({ tags: tags });

    await appendBlobClient1.createSnapshot();

    let blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(queryString)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, tags);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob with snapshot should not be returned.");

    await containerClient.delete();
  });

  it("filter blob by tags with invalid key chars on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();
    let queryString = `'key 1'='valffffff'`;

    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position'));
    }

    queryString = `'key-1'='valffffff'`;

    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position'));
    }

    containerClient.delete();
  });

  it("filter blob by tags with valid special key chars on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const tags: Tags = {
      " key 1 +-.:=_/": "value_1"
    };
    const queryString = `" key 1 +-.:=_/"='value_1'`;

    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    await appendBlobClient1.create({ tags: tags });

    await appendBlobClient1.createSnapshot();

    let blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(queryString)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, tags);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob with snapshot should not be returned.");

    await containerClient.delete();
  });

  it("filter blob by tags with long key on container @loki @sql", async function () {
    const queryString = `key12345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890='value'`;
    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position')
        && (err as any).details.message.includes('tag must be between 1 and 128 characters in length'));
    }
  });

  it("filter blob by tags with invalid value chars on container @loki @sql", async function () {
    const queryString = `key1='valffffff @'`;

    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position')
        && (err as any).details.message.includes('not permitted in tag name or value'));
    }
  });

  it("filter blob by tags with valid special value chars on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const tags: Tags = {
      key_1: 'value +-.:=_/'
    };
    const queryString = `key_1='value +-.:=_/' and @container='${containerName}'`;

    const blobName1 = getUniqueName("blobname1");
    const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
    await appendBlobClient1.create({ tags: tags });

    await appendBlobClient1.createSnapshot();

    let blobCountCount = 0;
    for await (const blob of containerClient.findBlobsByTags(queryString)) {
      ++blobCountCount;
      assert.deepStrictEqual(blob.containerName, containerName);
      assert.deepStrictEqual(blob.name, blobName1);
      assert.deepStrictEqual(blob.tags, tags);
    }
    assert.deepStrictEqual(blobCountCount, 1, "Blob with snapshot should not be returned.");

    await containerClient.delete();
  });

  it("filter blob by tags with long value on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const queryString = `key_1='value12345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890123456789012345678901234567890'`;
    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position')
        && (err as any).details.message.includes('tag value must be between 0 and 256 characters in length'));
    }
    containerClient.delete();
  });

  it("filter blob by tags with invalid query string @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    let queryString = `astring`;
    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position'));
    }

    queryString = `key1<>'ab'`;
    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position'));
    }

    queryString = `key1='ab' or key2='cd'`;
    try {
      (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
      assert.fail('Should not reach here');
    }
    catch (err) {
      assert.deepStrictEqual((err as any).statusCode, 400);
      assert.deepStrictEqual((err as any).code, 'InvalidQueryParameterValue');
      assert.deepStrictEqual((err as any).details.errorCode, 'InvalidQueryParameterValue');
      assert.ok((err as any).details.message.startsWith('Error parsing query at or near character position'));
    }
    containerClient.delete();
  });

  it("filter blob by tags with continuationToken on container @loki @sql", async function () {
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const tags: Tags = {
      key_1: 'value_1'
    };
    const queryString = `key_1='value_1'`;

    for (let index = 0; index < 5002; ++index) {
      const blobName1 = getUniqueName("blobname" + index);
      const appendBlobClient1 = containerClient.getAppendBlobClient(blobName1);
      await appendBlobClient1.create({ tags: tags });
    }

    let result = (await containerClient.findBlobsByTags(queryString).byPage().next()).value;
    assert.ok(result.continuationToken !== undefined);

    await containerClient.delete();
  });

  // Skip the case currently since js sdk caculate the stringToSign with "+" in prefix instead of decode to space
  it.skip("List blob should success with '+' in query @loki @sql", async () => {
    const blobClients = [];
    let blobNames: Array<string> = [
      "block blob/abc-001",
      "block blob/abc-002"
    ];

    for (let i = 0; i < 2; i++) {
      const blobClient = containerClient.getBlobClient(blobNames[i]);
      const blockBlobClient = blobClient.getBlockBlobClient();
      await blockBlobClient.upload("", 0);
      blobClients.push(blobClient);
    }

    // list with prefix has "+" instead of "%20" for space
    // create service client 
    let pipeline = newPipeline(
      new StorageSharedKeyCredential(
        EMULATOR_ACCOUNT_NAME,
        EMULATOR_ACCOUNT_KEY
      ),
      {
        retryOptions: { maxTries: 1 },
        // Make sure socket is closed once the operation is done.
        keepAliveOptions: { enable: false }
      }
    );
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory("prefix=block%20blob", "prefix=block+blob")
    );
    const serviceClientForOptions = new BlobServiceClient(`${baseURL}`, pipeline);
    const containerClientForOptions = serviceClientForOptions.getContainerClient(containerClient.containerName);

    // List blobs
    const inputmarker = undefined;
    const result = (
      await containerClientForOptions
        .listBlobsFlat({
          prefix: "block blob"
        })
        .byPage({ continuationToken: inputmarker })
        .next()
    ).value;
    assert.ok(result.serviceEndpoint.length > 0);
    assert.ok(containerClient.url.indexOf(result.containerName));
    assert.equal(result.segment.blobItems.length, 2);

    // verify list out blob names   
    const gotNames: Array<string> = [];
    for (const item of result.segment.blobItems) {
      gotNames.push(item.name);
    }
    assert.deepStrictEqual(gotNames, blobNames);

    // clean up
    for (const blob of blobClients) {
      await blob.delete();
    }
  });

  it("Delete a container with block blob, then create container/blob with same name, and delete container should success. @loki @sql", async function () {
    //create container and block blob
    const containerName = getUniqueName("container1");
    const containerClient = serviceClient.getContainerClient(containerName);
    await containerClient.create();

    const blobName1 = getUniqueName("blobname1");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName1);
    const body = "HelloWorld";
    await blockBlobClient.stageBlock(base64encode("1"), body, body.length);
    await blockBlobClient.stageBlock(base64encode("2"), body, body.length);
    await blockBlobClient.commitBlockList(
      [base64encode("1"), base64encode("2")]
    );

    // delete container
    await containerClient.delete();

    assert.strictEqual(false, await containerClient.exists());
    assert.strictEqual(false, await blockBlobClient.exists());

    //recreate
    await containerClient.create();

    await blockBlobClient.stageBlock(base64encode("1"), body, body.length);
    await blockBlobClient.stageBlock(base64encode("2"), body, body.length);
    await blockBlobClient.commitBlockList(
      [base64encode("1"), base64encode("2")]
    );

    // delete container
    await containerClient.delete();

    assert.strictEqual(false, await containerClient.exists());
    assert.strictEqual(false, await blockBlobClient.exists());
  });

  it("listBlobsFlat with startFrom should begin at that blob name @loki @sql", async () => {
    // "b&c" needs encoding to survive the query string: a bare & ends the
    // parameter, leaving a startFrom of "b" that admits one blob too many.
    const names = ["a", "b", "b&c", "c"];
    for (const name of names) {
      await containerClient.getBlockBlobClient(name).upload("", 0);
    }

    const listFrom = async (startFrom: string) => {
      const page = (
        await listBlobsWithStartFrom(startFrom).listBlobsFlat().byPage().next()
      ).value;
      return page.segment.blobItems.map((item: any) => item.name);
    };

    // startFrom is inclusive, unlike the marker
    assert.deepStrictEqual(await listFrom("b"), ["b", "b&c", "c"]);
    assert.deepStrictEqual(await listFrom("b&c"), ["b&c", "c"]);
    // A name no blob carries still starts the listing at the right place
    assert.deepStrictEqual(await listFrom("b0"), ["c"]);
    // One before every blob returns them all, as delta lake asks for
    assert.deepStrictEqual(await listFrom("0"), names);

    // Paging composes with startFrom: every page request carries both
    // parameters, and the exclusive marker advances past the inclusive
    // startFrom blob rather than re-admitting it.
    const pages: string[][] = [];
    for await (const page of listBlobsWithStartFrom("b")
      .listBlobsFlat()
      .byPage({ maxPageSize: 1 })) {
      pages.push(page.segment.blobItems.map((item: any) => item.name));
    }
    assert.deepStrictEqual(pages, [["b"], ["b&c"], ["c"]]);

    for (const name of names) {
      await containerClient.getBlockBlobClient(name).delete();
    }
  });

  it("listBlobsFlat lists a blob's snapshots before the blob across pages @loki @sql", async () => {
    const blobClient = containerClient.getBlockBlobClient("blob-a");
    await blobClient.upload("a", 1);
    const first = await blobClient.createSnapshot();
    const second = await blobClient.createSnapshot();
    await containerClient.getBlockBlobClient("blob-b").upload("b", 1);

    const listed: string[] = [];
    for await (const page of containerClient
      .listBlobsFlat({ includeSnapshots: true })
      .byPage({ maxPageSize: 1 })) {
      listed.push(
        ...page.segment.blobItems.map((item) =>
          item.snapshot ? `${item.name} ${item.snapshot}` : item.name
        )
      );
    }

    assert.deepStrictEqual(listed, [
      `blob-a ${first.snapshot}`,
      `blob-a ${second.snapshot}`,
      "blob-a",
      "blob-b"
    ]);
  });

  it("listBlobsByHierarchy returns a folder prefix once when its snapshots span several pages @loki @sql", async () => {
    // "dir/" holds 6 records (dir/x, 4 of its snapshots, and dir/y), more than any page size used below.
    const nested = containerClient.getBlockBlobClient("dir/x");
    await nested.upload("x", 1);
    for (let i = 0; i < 4; i++) {
      await nested.createSnapshot();
    }
    await containerClient.getBlockBlobClient("dir/y").upload("y", 1);
    await containerClient.getBlockBlobClient("file.txt").upload("f", 1);
    await containerClient.getBlockBlobClient("z/last").upload("z", 1);

    for (const maxPageSize of [1, 2, 3, 4, 10]) {
      const prefixes: string[] = [];
      const items: string[] = [];
      for await (const page of containerClient
        .listBlobsByHierarchy("/", { includeSnapshots: true })
        .byPage({ maxPageSize })) {
        prefixes.push(...(page.segment.blobPrefixes ?? []).map((prefix) => prefix.name));
        items.push(...page.segment.blobItems.map((item) => item.name));
      }

      assert.deepStrictEqual(prefixes, ["dir/", "z/"], `maxPageSize=${maxPageSize}`);
      assert.deepStrictEqual(items, ["file.txt"], `maxPageSize=${maxPageSize}`);
    }
  });

  it("list blobs returns no version fields for blobs without versions @loki @sql", async () => {
    await containerClient.getBlockBlobClient("blob-a").upload("a", 1);

    const flat = (await containerClient.listBlobsFlat().byPage().next()).value;
    const hierarchy = (
      await containerClient.listBlobsByHierarchy("/").byPage().next()
    ).value;

    for (const page of [flat, hierarchy]) {
      const item = page.segment.blobItems[0];
      assert.strictEqual(item.versionId, undefined);
      assert.strictEqual(item.isCurrentVersion, undefined);
      assert.ok(!page._response.bodyAsText.includes("VersionId"));
    }
  });

  it("listBlobsByHierarchy with startFrom should begin at that blob name @loki @sql", async () => {
    const names = ["a/1", "a/2", "b/1", "c"];
    for (const name of names) {
      await containerClient.getBlockBlobClient(name).upload("", 0);
    }

    const listFrom = async (startFrom: string) => {
      const page = (
        await listBlobsWithStartFrom(startFrom)
          .listBlobsByHierarchy("/")
          .byPage()
          .next()
      ).value;
      return [
        (page.segment.blobPrefixes ?? []).map((p: any) => p.name),
        page.segment.blobItems.map((item: any) => item.name)
      ];
    };

    // startFrom selects blobs before the delimiter squashes them into
    // prefixes, so a prefix survives only while one of its blobs does.
    assert.deepStrictEqual(await listFrom("0"), [["a/", "b/"], ["c"]]);
    assert.deepStrictEqual(await listFrom("a/2"), [["a/", "b/"], ["c"]]);
    assert.deepStrictEqual(await listFrom("b/"), [["b/"], ["c"]]);
    assert.deepStrictEqual(await listFrom("c"), [[], ["c"]]);

    for (const name of names) {
      await containerClient.getBlockBlobClient(name).delete();
    }
  });

  // The JS SDK has no startFrom yet, so put it on the wire by rewriting the
  // query of a SAS-authenticated request.  A blob name is arbitrary text, so
  // it is encoded the way a client would have to encode it.
  function listBlobsWithStartFrom(startFrom: string): ContainerClient {
    const storageSharedKeyCredential = new StorageSharedKeyCredential(
      EMULATOR_ACCOUNT_NAME,
      EMULATOR_ACCOUNT_KEY
    );
    const tmr = new Date();
    tmr.setDate(tmr.getDate() + 1);
    const sas = generateAccountSASQueryParameters(
      {
        expiresOn: tmr,
        permissions: AccountSASPermissions.parse("rl"),
        resourceTypes: AccountSASResourceTypes.parse("sco").toString(),
        services: AccountSASServices.parse("b").toString(),
        version: "2020-04-08"
      },
      storageSharedKeyCredential as StorageSharedKeyCredential
    ).toString();

    const pipeline = newPipeline(new AnonymousCredential(), {
      retryOptions: { maxTries: 1 },
      keepAliveOptions: { enable: false }
    });
    pipeline.factories.unshift(
      new QueryRequestPolicyFactory(
        "restype=container",
        `restype=container&startFrom=${encodeURIComponent(startFrom)}`
      )
    );
    return new BlobServiceClient(
      `${baseURL}?${sas}`,
      pipeline
    ).getContainerClient(containerName);
  }
});
