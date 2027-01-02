import * as assert from "assert";
import { request as expressRequest, Request, Response } from "express";

import logger from "../../../src/common/Logger";
import StrictModelMiddlewareFactory, {
  UnsupportedHeadersBlocker
} from "../../../src/blob/middlewares/StrictModelMiddlewareFactory";

describe("Strict Blob request headers @loki", () => {
  const validate = new StrictModelMiddlewareFactory(logger, [
    UnsupportedHeadersBlocker
  ]).createStrictModelMiddleware();

  function check(comp: string, headers: Record<string, string>) {
    const req: Partial<Request> = {
      method: "PUT",
      query: { comp },
      headers,
      header: expressRequest.header
    };
    return new Promise<void>((resolve, reject) => {
      validate(req as Request, { locals: {} } as Response, error => {
        if (error) {
          reject(error);
        } else {
          resolve();
        }
      });
    });
  }

  for (const comp of ["appendblock", "block"]) {
    for (const value of ["XSM/1.0; properties=crc64", "bogus", ""]) {
      it(`rejects ${comp} with x-ms-structured-body="${value}"`, async () => {
        await assert.rejects(check(comp, { "x-ms-structured-body": value }), {
          statusCode: 500,
          storageErrorCode: "FeatureNotSupported",
          message: /x-ms-structured-body/
        });
      });
    }

    it(`allows ordinary ${comp} requests with a checksum header`, async () => {
      await check(comp, { "x-ms-content-crc64": "v4CFDHNZiz0=" });
    });
  }
});
