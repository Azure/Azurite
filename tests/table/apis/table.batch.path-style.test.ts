import * as assert from "assert";
import TableServer from "../../../src/table/TableServer";
import { getUniqueName } from "../../testutils";
import { getToAzurite, postToAzurite } from "../utils/table.entity.tests.rest.submitter";
import TableTestServerFactory from "../utils/TableTestServerFactory";

describe("table batch requests with product-style URLs disabled", () => {
  let server: TableServer;

  before(async () => {
    server = new TableTestServerFactory().createServer({
      metadataDBPath: "__tableTestsStorage__",
      enableDebugLog: true,
      debugLogFilePath: "",
      loose: false,
      skipApiVersionCheck: true,
      https: false,
      disableProductStyleUrl: true
    });
    await server.start();
  });

  after(async () => {
    await server.close();
  });

  it("routes a batch operation using the configured path-style mode, @loki", async () => {
    const table = getUniqueName("batch");
    const headers = {
      host: "custom.example:11002",
      "Content-Type": "application/json",
      Accept: "application/json;odata=nometadata"
    };
    const created = await postToAzurite("Tables", JSON.stringify({ TableName: table }), headers);
    assert.strictEqual(created.status, 201);

    const body = [
      "--batch_test",
      "Content-Type: multipart/mixed; boundary=changeset_test",
      "",
      "--changeset_test",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "",
      `POST http://custom.example:11002/devstoreaccount1/${table} HTTP/1.1`,
      "Content-Type: application/json",
      "Accept: application/json;odata=nometadata",
      "Prefer: return-no-content",
      "",
      JSON.stringify({ PartitionKey: "p", RowKey: "r" }),
      "--changeset_test--",
      "--batch_test--",
      ""
    ].join("\r\n");
    const result = await postToAzurite("$batch", body, {
      host: "custom.example:11002",
      "Content-Type": "multipart/mixed; boundary=batch_test",
      Accept: "application/json;odata=nometadata"
    });
    assert.strictEqual(result.status, 202);
    assert.match(result.data, /HTTP\/1\.1 204/);
    const entity = await getToAzurite(`${table}(PartitionKey='p',RowKey='r')`, {
      host: "custom.example:11002",
      Accept: "application/json;odata=nometadata"
    });
    assert.strictEqual(entity.status, 200);
  });

  it("rejects an invalid batch table path as a client error, @loki", async () => {
    const body = [
      "--batch_test",
      "Content-Type: multipart/mixed; boundary=changeset_test",
      "",
      "--changeset_test",
      "Content-Type: application/http",
      "Content-Transfer-Encoding: binary",
      "",
      "POST http://custom.example:11002/devstoreaccount1/Foo-Bar HTTP/1.1",
      "Content-Type: application/json",
      "",
      JSON.stringify({ PartitionKey: "p", RowKey: "r" }),
      "--changeset_test--",
      "--batch_test--",
      ""
    ].join("\r\n");
    await assert.rejects(
      postToAzurite("$batch", body, {
        host: "custom.example:11002",
        "Content-Type": "multipart/mixed; boundary=batch_test",
        Accept: "application/json;odata=nometadata"
      }),
      (error: any) => {
        assert.strictEqual(error.response.status, 400);
        assert.strictEqual(error.response.data["odata.error"].code, "InvalidInput");
        return true;
      }
    );
  });
});
