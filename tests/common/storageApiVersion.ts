import * as assert from "assert";
import { request as expressRequest, Request, RequestHandler, Response } from "express";

export function testStorageApiVersion(
  middleware: RequestHandler,
  currentVersion: string,
  method: string,
  path: string
): void {
  function dispatch(version: string): void {
    const request: Partial<Request> = {
      method,
      path,
      url: path,
      hostname: "127.0.0.1",
      headers: { "x-ms-version": version },
      query: {},
      header: expressRequest.header
    };
    const response: Partial<Response> = {
      locals: {},
      setHeader(this: Response) {
        return this;
      }
    };
    let called = false;
    middleware(request as Request, response as Response, error => {
      assert.ifError(error);
      called = true;
    });
    assert.ok(called);
  }

  it("uses 2026-10-06 for responses", () => {
    assert.strictEqual(currentVersion, "2026-10-06");
  });

  for (const version of ["2026-10-06", "2026-06-06"]) {
    it(`accepts x-ms-version ${version}`, () => {
      dispatch(version);
    });
  }

  it("still rejects unknown versions", () => {
    assert.throws(() => dispatch("2099-01-01"), {
      statusCode: 400,
      storageErrorCode: "InvalidHeaderValue"
    });
  });
}
