import * as assert from "assert";

import IAuthenticator from "../../../src/blob/authentication/IAuthenticator";
import PublicAccessAuthenticator from "../../../src/blob/authentication/PublicAccessAuthenticator";
import BlobStorageContext from "../../../src/blob/context/BlobStorageContext";
import Operation from "../../../src/blob/generated/artifacts/operation";
import IRequest from "../../../src/blob/generated/IRequest";
import IResponse from "../../../src/blob/generated/IResponse";
import AuthenticationMiddlewareFactory from "../../../src/blob/middlewares/AuthenticationMiddlewareFactory";
import IBlobMetadataStore from "../../../src/blob/persistence/IBlobMetadataStore";
import ILogger from "../../../src/common/ILogger";

describe("PublicAccessAuthenticator Unit Tests @loki", () => {
  const logger: ILogger = {
    error: () => {},
    warn: () => {},
    info: () => {},
    verbose: () => {},
    debug: () => {}
  };

  const req = {} as IRequest;

  // A store holding a container whose public access value was written by an
  // Azurite version that did not validate x-ms-blob-public-access.
  function createStore(publicAccess: string | undefined): IBlobMetadataStore {
    return {
      getContainerACL: async () => ({ properties: { publicAccess } })
    } as unknown as IBlobMetadataStore;
  }

  function createContext(operation: Operation): BlobStorageContext {
    const context = new BlobStorageContext({}, "context", req);
    context.account = "devstoreaccount1";
    context.container = "container";
    context.blob = "blob";
    context.operation = operation;
    return context;
  }

  it("treats an unknown stored public access value as no public access", async () => {
    const authenticator = new PublicAccessAuthenticator(
      createStore("private"),
      logger
    );

    const result = await authenticator.validate(
      req,
      createContext(Operation.Blob_Download)
    );

    assert.strictEqual(result, undefined);
  });

  it("still allows anonymous reads for a container with blob public access", async () => {
    const authenticator = new PublicAccessAuthenticator(
      createStore("blob"),
      logger
    );

    const result = await authenticator.validate(
      req,
      createContext(Operation.Blob_Download)
    );

    assert.strictEqual(result, true);
  });

  it("lets the next authenticator handle requests on a container with an unknown stored value", async () => {
    const sharedKey: IAuthenticator = { validate: async () => true };
    const factory = new AuthenticationMiddlewareFactory(logger);

    const pass = await factory.authenticate(
      createContext(Operation.Container_Delete),
      req,
      {} as IResponse,
      [new PublicAccessAuthenticator(createStore("private"), logger), sharedKey]
    );

    assert.strictEqual(pass, true);
  });
});
