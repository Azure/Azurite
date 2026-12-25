import { NextFunction, Request, RequestHandler, Response } from "express";
import { randomUUID as uuid } from "crypto";

import logger from "../../common/Logger";
import { IP_REGEX } from "../../common/utils/constants";
import { NO_ACCOUNT_HOST_NAMES } from "../../common/utils/constants";
import BlobStorageContext from "../context/BlobStorageContext";
import StorageErrorFactory from "../errors/StorageErrorFactory";
import IRequest from "../generated/IRequest";
import IResponse from "../generated/IResponse";
import {
  DEFAULT_CONTEXT_PATH,
  HeaderConstants,
  SECONDARY_SUFFIX,
  ValidAPIVersions,
  VERSION
} from "../utils/constants";
import { checkApiVersion, validateContainerName } from "../utils/utils";

/**
 * Resolves whether blob versioning is enabled for an account.
 */
export type BlobVersioningResolver = (account: string) => boolean;

export default function createStorageBlobContextMiddleware(
  skipApiVersionCheck?: boolean,
  disableProductStyleUrl?: boolean,
  loose?: boolean,
  resolveBlobVersioning?: BlobVersioningResolver
): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    return blobStorageContextMiddleware(
      req,
      res,
      next,
      skipApiVersionCheck,
      disableProductStyleUrl,
      loose,
      resolveBlobVersioning);
  };
}

/**
 * A middleware extract related blob service context.
 *
 * @export
 * @param {Request} req An express compatible Request object
 * @param {Response} res An express compatible Response object
 * @param {NextFunction} next An express middleware next callback
 */
export function internalBlobStorageContextMiddleware(
  blobContext: BlobStorageContext,
  req: IRequest,
  res: IResponse,
  reqHost: string,
  reqPath: string,
  next: NextFunction,
  skipApiVersionCheck?: boolean,
  disableProductStyleUrl?: boolean,
  loose?: boolean,
  resolveBlobVersioning?: BlobVersioningResolver
): void {
  // Set server header in every Azurite response
  res.setHeader(HeaderConstants.SERVER, `Azurite-Blob/${VERSION}`);
  const requestID = uuid();

  if (!skipApiVersionCheck) {
    const apiVersion = req.getHeader(HeaderConstants.X_MS_VERSION);
    if (apiVersion !== undefined) {
      checkApiVersion(apiVersion, ValidAPIVersions, requestID);
    }
  }

  blobContext.startTime = new Date();
  blobContext.disableProductStyleUrl = disableProductStyleUrl;
  blobContext.loose = loose;

  blobContext.xMsRequestID = requestID;

  logger.info(
    `BlobStorageContextMiddleware: RequestMethod=${req.getMethod()} RequestURL=${req.getUrl()} RequestHeaders:${JSON.stringify(
      req.getHeaders()
    )} ClientIP=${req.getEndpoint()} Protocol=${req.getProtocol()} HTTPVersion=version`,
    requestID
  );

  const [account, container, blob, isSecondary] = extractStoragePartsFromPath(
    reqHost,
    reqPath,
    disableProductStyleUrl
  );

  blobContext.account = account;
  blobContext.container = container;
  blobContext.blob = blob;
  blobContext.isSecondary = isSecondary;

  // Emulator's URL pattern is like http://hostname[:port]/account/container
  // (or, alternatively, http[s]://account.localhost[:port]/container)
  // Create a router to exclude account name from req.path, as url path in swagger doesn't include account
  // Exclude account name from req.path for dispatchMiddleware
  blobContext.dispatchPattern = container
    ? blob
      ? `/container/blob`
      : `/container`
    : "/";

  blobContext.authenticationPath = reqPath;
  if (isSecondary) {
    const pos = blobContext.authenticationPath!.search(SECONDARY_SUFFIX);
    if (pos !== -1)
    {
      blobContext.authenticationPath =
      blobContext.authenticationPath!.substr(0, pos) +
      blobContext.authenticationPath!.substr(pos + SECONDARY_SUFFIX.length);
    }
  }

  if (!account) {
    const handlerError = StorageErrorFactory.getInvalidQueryParameterValue(
      requestID
    );

    logger.error(
      `BlobStorageContextMiddleware: BlobStorageContextMiddleware: ${handlerError.message}`,
      requestID
    );

    return next(handlerError);
  }

  // validate container name, when container name has value (not undefined or empty string)
  // skip validate system container
  if (container && !container.startsWith("$")) {
    validateContainerName(requestID, container);
  }

  blobContext.isBlobVersioningEnabled =
    resolveBlobVersioning !== undefined && resolveBlobVersioning(account);

  logger.info(
    `BlobStorageContextMiddleware: Account=${account} Container=${container} Blob=${blob}`,
    requestID
  );
  next();
}

/**
 * A middleware extract related blob service context.
 *
 * @export
 * @param {Request} req An express compatible Request object
 * @param {Response} res An express compatible Response object
 * @param {NextFunction} next An express middleware next callback
 */
export function blobStorageContextMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
  skipApiVersionCheck?: boolean,
  disableProductStyleUrl?: boolean,
  loose?: boolean,
  resolveBlobVersioning?: BlobVersioningResolver
): void {
  // Set server header in every Azurite response
  res.setHeader(HeaderConstants.SERVER, `Azurite-Blob/${VERSION}`);
  const requestID = uuid();

  if (!skipApiVersionCheck) {
    const apiVersion = req.header(HeaderConstants.X_MS_VERSION);
    if (apiVersion !== undefined) {
      checkApiVersion(apiVersion, ValidAPIVersions, requestID);
    }
  }

  const blobContext = new BlobStorageContext(res.locals, DEFAULT_CONTEXT_PATH);
  blobContext.startTime = new Date();
  blobContext.disableProductStyleUrl = disableProductStyleUrl;
  blobContext.loose = loose;

  blobContext.xMsRequestID = requestID;

  logger.info(
    `BlobStorageContextMiddleware: RequestMethod=${req.method} RequestURL=${
      req.protocol
    }://${req.hostname}${req.url} RequestHeaders:${JSON.stringify(
      req.headers
    )} ClientIP=${req.ip} Protocol=${req.protocol} HTTPVersion=${
      req.httpVersion
    }`,
    requestID
  );

  const [account, container, blob, isSecondary] = extractStoragePartsFromPath(
    req.hostname,
    req.path,
    disableProductStyleUrl
  );

  blobContext.account = account;
  blobContext.container = container;
  blobContext.blob = blob;
  blobContext.isSecondary = isSecondary;

  // Emulator's URL pattern is like http://hostname[:port]/account/container
  // (or, alternatively, http[s]://account.localhost[:port]/container)
  // Create a router to exclude account name from req.path, as url path in swagger doesn't include account
  // Exclude account name from req.path for dispatchMiddleware
  blobContext.dispatchPattern = container
    ? blob
      ? `/container/blob`
      : `/container`
    : "/";

  blobContext.authenticationPath = req.path;
  if (isSecondary) {
    const pos = blobContext.authenticationPath.search(SECONDARY_SUFFIX);
    if (pos !== -1)
    {
      blobContext.authenticationPath =
      blobContext.authenticationPath.substr(0, pos) +
      blobContext.authenticationPath.substr(pos + SECONDARY_SUFFIX.length);
    }
  }

  if (!account) {
    const handlerError = StorageErrorFactory.getInvalidQueryParameterValue(
      requestID
    );

    logger.error(
      `BlobStorageContextMiddleware: BlobStorageContextMiddleware: ${handlerError.message}`,
      requestID
    );

    return next(handlerError);
  }

  // validate container name, when container name has value (not undefined or empty string)
  // skip validate system container
  if (container && !container.startsWith("$")) {
    validateContainerName(requestID, container);
  }

  blobContext.isBlobVersioningEnabled =
    resolveBlobVersioning !== undefined && resolveBlobVersioning(account);

  logger.info(
    `BlobStorageContextMiddleware: Account=${account} Container=${container} Blob=${blob}`,
    requestID
  );
  next();
}

/**
 * Resolve the "." and ".." segments between the literal slashes of a URL path,
 * where a dot can be encoded as "%2E" but a slash as "%2F" separates nothing.
 * Other segments of only dots, such as "...", are ordinary ones here.
 *
 * @param {string} path
 * @param {number} keep Number of leading segments that ".." cannot remove
 * @returns {string}
 */
function resolveLiteralDotSegments(path: string, keep: number): string {
  const segments = path.split("/");
  const resolved: string[] = [];

  segments.forEach((segment, index) => {
    const decoded = segment.replace(/%2e/gi, ".");
    if (decoded !== "." && decoded !== "..") {
      resolved.push(segment);
      return;
    }
    if (decoded === ".." && resolved.length > keep) {
      resolved.pop();
    }
    if (index === segments.length - 1) {
      resolved.push("");
    }
  });

  return resolved.join("/");
}

/**
 * Normalize the container and blob segments of a decoded URL path like Azure
 * Storage does. ".." removes the segment before it, which can be the container.
 * Any other segment loses its trailing dots, and is dropped when it has nothing
 * but dots. A dropped last segment leaves a trailing "/".
 *
 * For example, "a/../b" becomes "b", "a./b." becomes "a/b", and "a/." becomes
 * "a/". Empty segments, as in "a//b", are kept.
 *
 * @param {string[]} segments
 * @returns {string[]}
 */
function normalizePathSegments(segments: string[]): string[] {
  const normalized: string[] = [];

  segments.forEach((segment, index) => {
    let end = segment.length;
    while (end > 0 && segment[end - 1] === ".") {
      end--;
    }

    if (segment === "..") {
      normalized.pop();
    }
    if (end > 0 || segment === "") {
      normalized.push(segment.substring(0, end));
    } else if (index === segments.length - 1) {
      normalized.push("");
    }
  });

  return normalized;
}

/**
 * Whether a host name carries the account, like "account.blob.localhost", so
 * that the URL path does not. If hostname is not an IP address or a known host
 * name, and has a dot inside, we assume user wants to access emulator with a
 * production-like URL.
 *
 * @param {string} hostname
 * @returns {boolean}
 */
export function isProductStyleHostName(hostname: string): boolean {
  return (
    !IP_REGEX.test(hostname) &&
    !NO_ACCOUNT_HOST_NAMES.has(hostname.toLowerCase()) &&
    hostname.indexOf(".") > 0
  );
}

/**
 * The path of a copy source as the client sent it. URL.pathname has its dot
 * segments resolved, which Azure does not do for an asynchronous copy, and
 * which can remove the account from a path-style URL.
 *
 * @param {string} copySource
 * @returns {string}
 */
export function getRawCopySourcePath(copySource: string): string {
  const match = /^[^:/?#]+:\/\/[^/?#]*([^?#]*)/.exec(copySource);
  return match ? match[1] : new URL(copySource).pathname;
}

/**
 * The path to request a copy source with, so that it names the same blob as a
 * request which sends the path of the copy source as given. An HTTP client
 * resolves dot segments without keeping the account of a path-style URL, so
 * none are left for it.
 *
 * @param {string} hostname
 * @param {string} copySource
 * @param {boolean} [disableProductStyleUrl]
 * @returns {string}
 */
export function getCopySourceRequestPath(
  hostname: string,
  copySource: string,
  disableProductStyleUrl?: boolean
): string {
  const isProductStyleUrl =
    !disableProductStyleUrl && isProductStyleHostName(hostname);
  return resolveLiteralDotSegments(
    getRawCopySourcePath(copySource),
    isProductStyleUrl ? 1 : 2
  ).replace(/\\/g, "%5C"); // An HTTP client would take "\" as a literal "/"
}

/**
 * Extract storage account, container, and blob from URL path.
 *
 * Azure normalizes the path of a request twice: between its literal slashes,
 * and again once it is decoded. The order shows in "a/.../../b", which names
 * "a/b", while "a%2F...%2F..%2Fb" names "b". The source of an asynchronous Copy
 * Blob is only normalized decoded, so there both name "b".
 *
 * @param {string} hostname
 * @param {string} path
 * @param {boolean} [disableProductStyleUrl]
 * @param {boolean} [resolveLiteral=true] Whether to normalize between the
 *   literal slashes first, as for a request
 * @returns {([string | undefined, string | undefined, string | undefined, boolean | undefined])}
 */
export function extractStoragePartsFromPath(
  hostname: string,
  path: string,
  disableProductStyleUrl?: boolean,
  resolveLiteral: boolean = true
): [
  string | undefined,
  string | undefined,
  string | undefined,
  boolean | undefined
] {
  let account;
  let container;
  let blob;
  let isSecondary = false;

  const isProductStyleUrl =
    !disableProductStyleUrl && isProductStyleHostName(hostname);

  if (resolveLiteral) {
    // Keep the empty segment before the starting "/", and the account
    path = resolveLiteralDotSegments(path, isProductStyleUrl ? 1 : 2);
  }

  const decodedPath = decodeURIComponent(path);
  const normalizedPath = decodedPath.startsWith("/")
    ? decodedPath.substr(1)
    : decodedPath; // Remove starting "/"

  const parts = normalizedPath.split("/");

  let urlPartIndex = 0;
  if (isProductStyleUrl) {
    account = hostname.substring(0, hostname.indexOf("."));
  } else {
    account = parts[urlPartIndex++];
  }

  const segments = normalizePathSegments(
    parts
      .slice(urlPartIndex)
      .join("/")
      .replace(/\\/g, "/") // Azure Storage Server will replace "\" with "/" in the blob names
      .split("/")
  );
  // A path with only the account names no container
  container = parts.length > urlPartIndex ? segments[0] : undefined;
  blob = segments.slice(1).join("/");

  if (account.endsWith(SECONDARY_SUFFIX)) {
    account = account.substr(0, account.length - SECONDARY_SUFFIX.length);
    isSecondary = true;
  }

  return [account, container, blob, isSecondary];
}
