import * as dns from "dns";
import * as http from "http";

import {
  BlobSASPermissions,
  BlobServiceClient,
  generateBlobSASQueryParameters,
  newPipeline,
  StorageSharedKeyCredential,
  BlockBlobClient
} from "@azure/storage-blob";
import * as assert from "assert";

import { configLogger } from "../../src/common/Logger";
import BlobTestServerFactory from "../BlobTestServerFactory";
import {
  appendToURLPath,
  EMULATOR_ACCOUNT_KEY,
  EMULATOR_ACCOUNT_NAME,
  getUniqueName
} from "../testutils";

// Set true to enable debug log
configLogger(false);

describe("SpecialNaming", () => {
  const factory = new BlobTestServerFactory();
  const server = factory.createServer();

  const baseURL = `http://${server.config.host}:${server.config.port}/devstoreaccount1`;
  const baseSecondaryURL = `http://${server.config.host}:${server.config.port}/devstoreaccount1-secondary`;
  const productionStyleHostName = "devstoreaccount1.blob.localhost"; // Use hosts file to make this resolve
  const productionStyleHostNameForSecondary = "devstoreaccount1-secondary.blob.localhost";
  const noAccountHostName = "host.docker.internal";
  const noAccountHostNameConnectionString = `DefaultEndpointsProtocol=http;AccountName=${EMULATOR_ACCOUNT_NAME};AccountKey=${EMULATOR_ACCOUNT_KEY};BlobEndpoint=http://${noAccountHostName}:${server.config.port}/${EMULATOR_ACCOUNT_NAME};`;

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

  const containerName: string = getUniqueName("1container-with-dash");
  const containerClient = serviceClient.getContainerClient(containerName);

  before(async () => {
    await server.start();
    await containerClient.create();
  });

  after(async () => {
    await containerClient.delete();
    await server.close();
    await server.clean();
  });

  it("Should work with special container and blob names with spaces @loki @sql", async () => {
    const blobName: string = getUniqueName("blob empty");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special container and blob names with unicode @loki @sql", async () => {
    const blobName: string = getUniqueName("unicod\u00e9");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
    assert.deepStrictEqual(response.segment.blobItems[0].name, blobName);
  });

  it("Should work with special container and blob names with spaces in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("blob empty");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special container and blob names with / @loki @sql", async () => {
    const blobName: string = getUniqueName("////blob/empty /another");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special container and blob names with / in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("////blob/empty /another");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special container and blob names uppercase @loki @sql", async () => {
    const blobName: string = getUniqueName("////Upper/blob/empty /another");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special container and blob names uppercase in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("////Upper/blob/empty /another");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob names Chinese characters @loki @sql", async () => {
    const blobName: string = getUniqueName(
      "////Upper/blob/empty /another 汉字"
    );
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob names Chinese characters in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName(
      "////Upper/blob/empty /another 汉字"
    );
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name characters @loki @sql", async () => {
    const blobName: string = getUniqueName(
      "汉字. special ~!@#$%^&*()_+`1234567890-={}|[]\\:\";'<>?,/'"
    );
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy(
          "b", // A char doesn't exist in blob name
          {
            // NOTICE: Azure Storage Server will replace "\" with "/" in the blob names
            prefix: blobName.replace(/\\/g, "/")
          }
        )
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name characters in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName(
      "汉字. special ~!@#$%^&*()_+`1234567890-={}|[]\\:\";'<>?,/'"
    );
    const blockBlobClient = new BlockBlobClient(
      // There are 2 special cases for a URL string:
      // Escape "%" when creating XXXURL object with URL strings
      // Escape "?" otherwise string after "?" will be treated as URL parameters
      appendToURLPath(
        containerClient.url,
        blobName.replace(/%/g, "%25").replace(/\?/g, "%3F")
      ),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy(
          "b", // "b" doesn't exist in blob name
          {
            // NOTICE: Azure Storage Server will replace "\" with "/" in the blob names
            prefix: blobName.replace(/\\/g, "/")
          }
        )
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Russian URI encoded @loki @sql", async () => {
    const blobName: string = getUniqueName("ру́сский язы́к");
    const blobNameEncoded: string = encodeURIComponent(blobName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobNameEncoded);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobNameEncoded
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Russian @loki @sql", async () => {
    const blobName: string = getUniqueName("ру́сский язы́к");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Russian in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("ру́сский язы́к");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Arabic URI encoded @loki @sql", async () => {
    const blobName: string = getUniqueName("عربي/عربى");
    const blobNameEncoded: string = encodeURIComponent(blobName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobNameEncoded);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobNameEncoded
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Arabic @loki @sql", async () => {
    const blobName: string = getUniqueName("عربي/عربى");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Arabic in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("عربي/عربى");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Japanese URI encoded @loki @sql", async () => {
    const blobName: string = getUniqueName("にっぽんご/にほんご");
    const blobNameEncoded: string = encodeURIComponent(blobName);
    const blockBlobClient = containerClient.getBlockBlobClient(blobNameEncoded);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobNameEncoded
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Japanese @loki @sql", async () => {
    const blobName: string = getUniqueName("にっぽんご/にほんご");
    const blockBlobClient = containerClient.getBlockBlobClient(blobName);

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  it("Should work with special blob name Japanese in URL string @loki @sql", async () => {
    const blobName: string = getUniqueName("にっぽんご/にほんご");
    const blockBlobClient = new BlockBlobClient(
      appendToURLPath(containerClient.url, blobName),
      (containerClient as any).pipeline
    );

    await blockBlobClient.upload("A", 1);
    await blockBlobClient.getProperties();
    const response = (
      await containerClient
        .listBlobsByHierarchy("$", {
          prefix: blobName
        })
        .byPage()
        .next()
    ).value;
    assert.notDeepEqual(response.segment.blobItems.length, 0);
  });

  const credential = new StorageSharedKeyCredential(
    EMULATOR_ACCOUNT_NAME,
    EMULATOR_ACCOUNT_KEY
  );

  // Clients resolve a literal "a/../b" before they send it, so encode the
  // slashes to have the server receive the name that is not normalized.
  const getEncodedBlobClient = (name: string) =>
    new BlockBlobClient(
      `${containerClient.url}/${encodeURIComponent(name)}`,
      credential
    );

  const getSAS = (blobName?: string, snapshotTime?: string) =>
    generateBlobSASQueryParameters(
      {
        containerName,
        blobName,
        snapshotTime,
        permissions: BlobSASPermissions.parse("r"),
        expiresOn: new Date(Date.now() + 60 * 60 * 1000)
      },
      credential
    ).toString();

  // Send the path as given, unlike fetch() and the SDK.
  const getRaw = (path: string, sas: string) =>
    new Promise<{ status?: number; body: string }>((resolve, reject) => {
      http
        .get(
          {
            host: server.config.host,
            port: server.config.port,
            path: `/${EMULATOR_ACCOUNT_NAME}/${containerName}/${path}?${sas}`,
            agent: false
          },
          (res) => {
            let body = "";
            res.on("data", (chunk) => (body += chunk));
            res.on("end", () => resolve({ status: res.statusCode, body }));
          }
        )
        .on("error", reject);
    });

  it("Should normalize dot segments and trailing dots in blob names @loki @sql", async () => {
    const prefix = getUniqueName("dots");
    for (const [name, normalized] of [
      ["a/../b", "b"],
      ["a/./c", "a/c"],
      ["d.", "d"],
      ["e./f..", "e/f"]
    ]) {
      const client = getEncodedBlobClient(`${prefix}/${name}`);
      await client.upload(name, name.length);

      const names: string[] = [];
      for await (const item of containerClient.listBlobsFlat({
        prefix: `${prefix}/`
      })) {
        names.push(item.name);
      }
      assert.deepStrictEqual(names, [`${prefix}/${normalized}`]);

      // Both spellings address the same blob, also as a copy source
      const copy = containerClient.getBlobClient(`${prefix}-copy`);
      const poller = await copy.beginCopyFromURL(client.url);
      await poller.pollUntilDone();
      assert.strictEqual((await copy.downloadToBuffer()).toString(), name);

      await containerClient.deleteBlob(`${prefix}/${normalized}`);
      assert.strictEqual(await client.exists(), false);
      await copy.delete();
    }
  });

  it("Should resolve literal dot segments in a request but not in an asynchronous copy source @loki @sql", async () => {
    const prefix = getUniqueName("literal");
    for (const name of ["a/b", "b"]) {
      await containerClient
        .getBlockBlobClient(`${prefix}/${name}`)
        .upload(name, name.length);
    }
    const path = `${prefix}/a/.../../b`;
    const sas = getSAS();

    assert.deepStrictEqual(await getRaw(path, sas), {
      status: 200,
      body: "a/b"
    });

    const source = `${containerClient.url}/${path}`;
    const copy = containerClient.getBlockBlobClient(`${prefix}-copy`);

    await (await copy.beginCopyFromURL(source)).pollUntilDone();
    assert.strictEqual((await copy.downloadToBuffer()).toString(), "b");
  });

  it("Should check a copy source SAS against the blob that the copy reads @loki @sql", async () => {
    const prefix = getUniqueName("copysas");
    for (const name of ["a/b", "b"]) {
      await containerClient
        .getBlockBlobClient(`${prefix}/${name}`)
        .upload(name, name.length);
    }
    const copy = containerClient.getBlobClient(`${prefix}-copy`);

    for (const [path, read, other] of [
      ["a/.../../b", "b", "a/b"],
      ["a%2F...%2F..%2Fb", "b", "a/b"],
      ["a./b", "a/b", "b"]
    ]) {
      const source = `${containerClient.url}/${prefix}/${path}`;
      await assert.rejects(
        copy.beginCopyFromURL(`${source}?${getSAS(`${prefix}/${other}`)}`),
        { statusCode: 403, code: "CannotVerifyCopySource" }
      );
      assert.strictEqual(await copy.exists(), false);

      const poller = await copy.beginCopyFromURL(
        `${source}?${getSAS(`${prefix}/${read}`)}`
      );
      await poller.pollUntilDone();
      assert.strictEqual((await copy.downloadToBuffer()).toString(), read);
      await copy.delete();
    }
  });

  it("Should keep the snapshot of a copy source that is not normalized @loki @sql", async () => {
    const prefix = getUniqueName("copysnapshot");
    const normalized = `${prefix}/b c+%/é`;
    const client = containerClient.getBlockBlobClient(normalized);
    await client.upload("v1", 2);
    const { snapshot } = await client.createSnapshot();
    await client.upload("v2", 2);

    const name = encodeURIComponent(`${prefix}/x/../b c+%./é.`);
    const copy = containerClient.getBlobClient(`${prefix}-copy`);
    const poller = await copy.beginCopyFromURL(
      `${containerClient.url}/${name}?snapshot=${encodeURIComponent(
        snapshot!
      )}&${getSAS(normalized, snapshot)}`
    );
    await poller.pollUntilDone();
    assert.strictEqual((await copy.downloadToBuffer()).toString(), "v1");
  });

  it("Should resolve literal dot segments in a synchronous copy source @loki", async () => {
    const prefix = getUniqueName("sync");
    for (const name of ["a/b", "b"]) {
      await containerClient
        .getBlockBlobClient(`${prefix}/${name}`)
        .upload(name, name.length);
    }
    const source = `${containerClient.url}/${prefix}/a/.../../b?${getSAS()}`;

    const copied = containerClient.getBlockBlobClient(`${prefix}-copied`);
    await copied.syncCopyFromURL(source);
    assert.strictEqual((await copied.downloadToBuffer()).toString(), "a/b");

    const uploaded = containerClient.getBlockBlobClient(`${prefix}-uploaded`);
    await uploaded.syncUploadFromURL(source);
    assert.strictEqual((await uploaded.downloadToBuffer()).toString(), "a/b");
  });

  it("Should not remove the account from a copy source @loki", async () => {
    const prefix = getUniqueName("account");
    await containerClient.getBlockBlobClient(`${prefix}/b`).upload("b", 1);
    const copy = containerClient.getBlockBlobClient(`${prefix}-copy`);

    // The request path names the same blob
    for (const dots of ["..", "%2E%2E", "x/../../.."]) {
      const path = `${dots}/${containerName}/${prefix}/b`;
      assert.deepStrictEqual(await getRaw(`../${path}`, getSAS()), {
        status: 200,
        body: "b"
      });

      const source = `${baseURL}/${path}?${getSAS()}`;
      for (const read of [
        () => copy.syncCopyFromURL(source),
        () => copy.syncUploadFromURL(source),
        async () => {
          await copy.stageBlockFromURL("MQ==", source);
          await copy.commitBlockList(["MQ=="]);
        },
        async () => (await copy.beginCopyFromURL(source)).pollUntilDone()
      ]) {
        await read();
        assert.strictEqual((await copy.downloadToBuffer()).toString(), "b");
        await copy.delete();
      }
    }
  });

  it("Should refuse a blob path that normalizes to no blob name @loki @sql", async () => {
    const client = getEncodedBlobClient("a/..");
    await assert.rejects(client.upload("", 0), { statusCode: 400 });
    await assert.rejects(client.delete(), { statusCode: 400 });
    assert.ok(await containerClient.exists());
  });

  it("Should check a SAS against the normalized blob name @loki @sql", async () => {
    const prefix = getUniqueName("sas");
    await containerClient.getBlockBlobClient(`${prefix}/b`).upload("hello", 5);

    for (const path of [`${prefix}/a/../b`, `${prefix}%2Fa%2F..%2Fb`]) {
      const signed = await getRaw(path, getSAS(`${prefix}/b`));
      assert.deepStrictEqual(signed, { status: 200, body: "hello" });
      const other = await getRaw(path, getSAS(`${prefix}/a/../b`));
      assert.strictEqual(other.status, 403);
    }
  });

  it(`Should work with production style URL when ${productionStyleHostName} is resolvable`, async () => {
    await dns.promises.lookup(productionStyleHostName).then(
      async (lookupAddress) => {
        const baseURLProductionStyle = `http://${productionStyleHostName}:${server.config.port}`;
        const serviceClientProductionStyle = new BlobServiceClient(
          baseURLProductionStyle,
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
        const containerClientProductionStyle = serviceClientProductionStyle.getContainerClient(
          containerName
        );

        const blobName: string = getUniqueName("myblob");
        const blockBlobClient = containerClientProductionStyle.getBlockBlobClient(
          blobName
        );

        await blockBlobClient.upload("ABC", 3);
        const response = (
          await containerClientProductionStyle
            .listBlobsByHierarchy("$", {
              prefix: blobName
            })
            .byPage()
            .next()
        ).value;
        assert.notDeepEqual(response.segment.blobItems.length, 0);
      },
      () => {
        // Cannot perform this test. We need devstoreaccount1.localhost to resolve to 127.0.0.1.
        // On Linux, this should just work,
        // On Windows, we can't spoof DNS record for specific process.
        // So we have options of running our own DNS server (overkill),
        // or editing hosts files (machine global operation; and requires running as admin).
        // So skip the test case.
        assert.ok(
          `Skipping test case - it needs ${productionStyleHostName} to be resolvable`
        );
      }
    );
  });

  it(`Should work with no account host name URL when ${noAccountHostName} is resolvable`, async () => {
    await dns.promises.lookup(noAccountHostName).then(
      async (lookupAddress) => {
        const serviceClientNoHostName = BlobServiceClient.fromConnectionString(
          noAccountHostNameConnectionString,
          {
            retryOptions: { maxTries: 1 },
            // Make sure socket is closed once the operation is done.
            keepAliveOptions: { enable: false }
          }
        );
        const containerClientProductionStyle = serviceClientNoHostName.getContainerClient(
          containerName
        );

        const blobName: string = getUniqueName("myblob");
        const blockBlobClient = containerClientProductionStyle.getBlockBlobClient(
          blobName
        );

        await blockBlobClient.upload("ABC", 3);
        const response = (
          await containerClientProductionStyle
            .listBlobsByHierarchy("$", {
              prefix: blobName
            })
            .byPage()
            .next()
        ).value;
        assert.notDeepEqual(response.segment.blobItems.length, 0);
      },
      () => {
        // Cannot perform this test. We need host.docker.internal to resolve to 127.0.0.1.
        // On Windows, we can't spoof DNS record for specific process.
        // So we have options of running our own DNS server (overkill),
        // or editing hosts files (machine global operation; and requires running as admin).
        // So skip the test case.
        assert.ok(
          `Skipping test case - it needs ${noAccountHostName} to be resolvable`
        );
      }
    );
  });

  it(`Should work with production style URL when ${productionStyleHostNameForSecondary} is resolvable`, async () => {
    await dns.promises.lookup(productionStyleHostNameForSecondary).then(
      async (lookupAddress) => {
        const baseURLProductionStyle = `http://${productionStyleHostNameForSecondary}:${server.config.port}`;
        const serviceClientProductionStyle = new BlobServiceClient(
          baseURLProductionStyle,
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
        const containerClientProductionStyle = serviceClientProductionStyle.getContainerClient(
          containerName
        );

        const response =
          await containerClientProductionStyle.getProperties();

        assert.deepStrictEqual(response._response.status, 200);
      },
      () => {
        // Cannot perform this test. We need devstoreaccount1-secondary.blob.localhost to resolve to 127.0.0.1.
        // On Linux, this should just work,
        // On Windows, we can't spoof DNS record for specific process.
        // So we have options of running our own DNS server (overkill),
        // or editing hosts files (machine global operation; and requires running as admin).
        // So skip the test case.
        assert.ok(
          `Skipping test case - it needs ${productionStyleHostNameForSecondary} to be resolvable`
        );
      }
    );
  });

  it(`Should work with non-production secondary url when ${baseSecondaryURL} is resolvable`, async () => {
    const secondaryServiceClient = new BlobServiceClient(
      baseSecondaryURL,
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
    const containerClientSecondary = secondaryServiceClient.getContainerClient(
      getUniqueName("container")
    );

    const response = await containerClientSecondary.createIfNotExists();
    assert.deepStrictEqual(response._response.status, 201);
  });
});
