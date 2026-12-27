import StorageErrorFactory from "../errors/StorageErrorFactory";
import * as Models from "../generated/artifacts/models";
import Context from "../generated/Context";
import { HeaderConstants } from "./constants";

export const MAX_BLOB_SEQUENCE_NUMBER = 9223372036854775807n;

/** Page-blob sequence numbers that may exceed Number.MAX_SAFE_INTEGER. */
export type BlobSequenceNumber = number | string;

export function blobSequenceNumberToBigInt(value: BlobSequenceNumber): bigint {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new TypeError("blobSequenceNumber must be an integer");
    }
    return BigInt(value);
  }
  return BigInt(value);
}

export function normalizeBlobSequenceNumberForStorage(
  value: BlobSequenceNumber | bigint
): BlobSequenceNumber {
  const asBigInt =
    typeof value === "bigint" ? value : blobSequenceNumberToBigInt(value);
  if (asBigInt < 0n || asBigInt > MAX_BLOB_SEQUENCE_NUMBER) {
    throw new RangeError("blobSequenceNumber is out of Int64 range");
  }
  if (asBigInt <= BigInt(Number.MAX_SAFE_INTEGER)) {
    return Number(asBigInt);
  }
  return asBigInt.toString();
}

export function formatBlobSequenceNumberForHttpHeader(
  value: BlobSequenceNumber | undefined
): string | undefined {
  if (value === undefined) {
    return undefined;
  }
  return blobSequenceNumberToBigInt(value).toString();
}

export function compareBlobSequenceNumber(
  left: BlobSequenceNumber,
  right: BlobSequenceNumber
): number {
  const diff = blobSequenceNumberToBigInt(left) - blobSequenceNumberToBigInt(right);
  if (diff < 0n) {
    return -1;
  }
  if (diff > 0n) {
    return 1;
  }
  return 0;
}

export function applyBlobSequenceNumberAction(
  current: BlobSequenceNumber | undefined,
  action: Models.SequenceNumberActionType,
  updateValue: BlobSequenceNumber | undefined
): BlobSequenceNumber {
  const currentValue =
    current === undefined ? 0n : blobSequenceNumberToBigInt(current);

  switch (action) {
    case Models.SequenceNumberActionType.Max: {
      if (updateValue === undefined) {
        throw new Error(
          "x-ms-blob-sequence-number is required when x-ms-sequence-number-action is set to max."
        );
      }
      const proposed = blobSequenceNumberToBigInt(updateValue);
      const max =
        currentValue > proposed ? currentValue : proposed;
      return normalizeBlobSequenceNumberForStorage(max);
    }
    case Models.SequenceNumberActionType.Increment: {
      if (updateValue !== undefined) {
        throw new Error(
          "x-ms-blob-sequence-number cannot be provided when x-ms-sequence-number-action is set to increment."
        );
      }
      const next = currentValue + 1n;
      if (next > MAX_BLOB_SEQUENCE_NUMBER) {
        throw new RangeError("blobSequenceNumber overflow");
      }
      return normalizeBlobSequenceNumberForStorage(next);
    }
    case Models.SequenceNumberActionType.Update: {
      if (updateValue === undefined) {
        throw new Error(
          "x-ms-blob-sequence-number is required when x-ms-sequence-number-action is set to update."
        );
      }
      return normalizeBlobSequenceNumberForStorage(updateValue);
    }
    default:
      throw new Error("Unsupported x-ms-sequence-number-action value.");
  }
}

/**
 * Parses x-ms-blob-sequence-number from the raw header string.
 * Rejects partial parses (for example "9junk") and non-integer values.
 */
export function parseBlobSequenceNumberHeader(
  context: Context,
  value: string
): BlobSequenceNumber {
  if (!/^(0|[1-9]\d*)$/.test(value)) {
    throw StorageErrorFactory.getInvalidHeaderValue(context.contextId!, {
      HeaderName: HeaderConstants.X_MS_BLOB_SEQUENCE_NUMBER,
      HeaderValue: value
    });
  }

  const sequenceNumber = BigInt(value);
  if (sequenceNumber < 0n || sequenceNumber > MAX_BLOB_SEQUENCE_NUMBER) {
    throw StorageErrorFactory.getInvalidHeaderValue(context.contextId!, {
      HeaderName: HeaderConstants.X_MS_BLOB_SEQUENCE_NUMBER,
      HeaderValue: value
    });
  }

  return normalizeBlobSequenceNumberForStorage(sequenceNumber);
}

export function deserializeBlobSequenceNumberFromDb(
  value: string | number | null | undefined
): BlobSequenceNumber | undefined {
  if (value === null || value === undefined) {
    return undefined;
  }
  return normalizeBlobSequenceNumberForStorage(value);
}

type BlobSequenceNumberCarrier = {
  blobSequenceNumber?: number;
};

export function setStoredBlobSequenceNumber(
  properties: BlobSequenceNumberCarrier,
  value: BlobSequenceNumber
): void {
  (properties as { blobSequenceNumber?: BlobSequenceNumber }).blobSequenceNumber =
    value;
}

export function getStoredBlobSequenceNumber(
  properties: BlobSequenceNumberCarrier
): BlobSequenceNumber | undefined {
  return (properties as { blobSequenceNumber?: BlobSequenceNumber })
    .blobSequenceNumber;
}