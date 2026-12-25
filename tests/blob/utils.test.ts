import * as assert from "assert";
import { PassThrough } from "stream";
import StorageErrorFactory from "../../src/blob/errors/StorageErrorFactory";
import {
  computeAndValidateTransactionalChecksums,
  containsXmlIllegalCharacter,
  isNullOrWhitespace,
  isValidBlobTimestamp,
  parseDateFromAssumedString,
  validateListBlobsPrefix
} from "../../src/blob/utils/utils";
import {
  convertRawHeadersToMetadata,
  getCRC64FromStream,
  getCRC64FromString,
  getMD5FromString,
} from "../../src/common/utils/utils";

describe("Utils", () => {
  it("convertRawHeadersToMetadata should work", () => {
    // upper case, lower case keys/values
    const metadata = convertRawHeadersToMetadata([
      "x-ms-meta-Name1",
      "Value",
      "x-ms-meta-name2",
      "234",
      "x-ms-meta-name1",
      "Value",
      "X-Ms-Meta-Name3",
      "Value"
    ]);
    assert.deepStrictEqual(metadata, {
      Name1: "Value",
      name2: "234",
      name1: "Value",
      Name3: "Value"
    });
  });

  it("convertRawHeadersToMetadata should work with duplicated metadata", () => {
    const metadata = convertRawHeadersToMetadata([
      "x-ms-meta-name1",
      "Value",
      "x-ms-meta-name1",
      "234"
    ]);
    assert.deepStrictEqual(metadata, {
      name1: "Value,234"
    });
  });

  it("convertRawHeadersToMetadata should work with empty metadata", () => {
    const metadata = convertRawHeadersToMetadata([
      "x-ms-meta-Name1",
      "",
      "x-ms-meta-name1",
      "234"
    ]);
    assert.deepStrictEqual(metadata, {
      Name1: "",
      name1: "234"
    });
  });

  it("convertRawHeadersToMetadata should work with empty raw headers", () => {
    const metadata = convertRawHeadersToMetadata();
    assert.deepStrictEqual(metadata, undefined);
  });

  it("convertRawHeadersToMetadata should work with empty raw headers array", () => {
    const metadata = convertRawHeadersToMetadata([]);
    assert.deepStrictEqual(metadata, undefined);
  });

  describe("containsXmlIllegalCharacter", () => {
    it("allows XML 1.0 legal characters including supplementary-plane code points", () => {
      assert.strictEqual(containsXmlIllegalCharacter("a😀"), false);
      assert.strictEqual(containsXmlIllegalCharacter("\u{10000}"), false);
      assert.strictEqual(containsXmlIllegalCharacter("\u{10FFFF}"), false);
      assert.strictEqual(containsXmlIllegalCharacter("a\ufdd0"), false);
    });

    it("rejects lone surrogates and XML-illegal control characters", () => {
      assert.strictEqual(containsXmlIllegalCharacter("a\u0000"), true);
      assert.strictEqual(containsXmlIllegalCharacter("a\u0001"), true);
      assert.strictEqual(containsXmlIllegalCharacter("a\ufffe"), true);
      assert.strictEqual(containsXmlIllegalCharacter("a\uffff"), true);
      assert.strictEqual(containsXmlIllegalCharacter("a\uD800"), true);
      assert.strictEqual(containsXmlIllegalCharacter("a\uDFFF"), true);
    });
  });

  describe("validateListBlobsPrefix", () => {
    it("throws InvalidResourceName for lone surrogates and allows supplementary-plane prefixes", () => {
      const expected = StorageErrorFactory.getInvalidResourceName("");
      for (const prefix of ["a\uD800", "a\uDFFF", "a\u0001"]) {
        assert.throws(
          () => validateListBlobsPrefix("req", prefix),
          (err: any) =>
            err.statusCode === expected.statusCode &&
            err.storageErrorCode === expected.storageErrorCode
        );
      }
      assert.doesNotThrow(() => validateListBlobsPrefix("req", "a😀"));
    });
  });

  describe("isNullOrWhitespace", () => {
    it("returns true for undefined", () => {
      assert.strictEqual(isNullOrWhitespace(undefined), true);
    });
    it("returns true for null", () => {
      assert.strictEqual(isNullOrWhitespace(null as any), true);
    });
    it("returns true for empty string", () => {
      assert.strictEqual(isNullOrWhitespace(""), true);
    });
    it("returns true for whitespace-only string", () => {
      assert.strictEqual(isNullOrWhitespace("  \t\n  "), true);
    });
    it("returns false for non-whitespace string", () => {
      assert.strictEqual(isNullOrWhitespace("abc"), false);
    });
  });

  // Expected results were checked against Azure Storage, which returns 400 for each rejected value.
  describe("isValidBlobTimestamp", () => {
    it("accepts a real time with seven fraction digits", () => {
      assert.strictEqual(isValidBlobTimestamp("2023-01-01T12:34:56.1234567Z"), true);
      assert.strictEqual(isValidBlobTimestamp("2024-02-29T10:00:00.0000000Z"), true);
    });
    it("rejects dates and times that do not exist", () => {
      for (const value of [
        "2023-13-40T25:70:70.0000000Z",
        "2023-02-30T10:00:00.0000000Z",
        "2023-04-31T10:00:00.0000000Z",
        "2023-02-29T10:00:00.0000000Z",
        "2023-01-01T24:00:00.0000000Z",
        "2023-01-01T12:34:60.0000000Z"
      ]) {
        assert.strictEqual(isValidBlobTimestamp(value), false, value);
      }
    });
    it("rejects other formats", () => {
      for (const value of [
        "2023-01-01T12:34:56.123Z",
        "2023-01-01T12:34:56Z",
        "2023-01-01T12:34:56.1234567",
        "not-a-date",
        ""
      ]) {
        assert.strictEqual(isValidBlobTimestamp(value), false, value);
      }
    });
  });

  describe("parseDateFromAssumedString", () => {
    it("returns undefined for undefined input", () => {
      assert.strictEqual(parseDateFromAssumedString(undefined), undefined);
    });
    it("returns same Date object when passed a Date", () => {
      const d = new Date();
      assert.strictEqual(parseDateFromAssumedString(d), d);
    });
    it("parses valid ISO string", () => {
      const iso = "2024-12-31T23:59:59.123Z";
      const d = parseDateFromAssumedString(iso)!;
      assert.ok(d instanceof Date);
      assert.strictEqual(d.toISOString(), iso);
    });
    it("returns undefined for whitespace string", () => {
      assert.strictEqual(parseDateFromAssumedString("   "), undefined);
    });
    it("returns undefined for non-date string", () => {
      assert.strictEqual(parseDateFromAssumedString("not-a-date"), undefined);
    });
    it("returns undefined for number input", () => {
      assert.strictEqual(parseDateFromAssumedString(123), undefined);
      assert.strictEqual(parseDateFromAssumedString(0), undefined);
      assert.strictEqual(parseDateFromAssumedString(-1), undefined);
    });
    it("returns undefined for boolean input", () => {
      assert.strictEqual(parseDateFromAssumedString(true), undefined);
      assert.strictEqual(parseDateFromAssumedString(false), undefined);
    });
    it("returns undefined for object input", () => {
      assert.strictEqual(parseDateFromAssumedString({}), undefined);
      assert.strictEqual(
        parseDateFromAssumedString({ date: "2024-01-01" }),
        undefined
      );
    });
    it("returns undefined for array input", () => {
      assert.strictEqual(parseDateFromAssumedString([]), undefined);
      assert.strictEqual(parseDateFromAssumedString(["2024-01-01"]), undefined);
    });
    it("returns undefined for null input", () => {
      assert.strictEqual(parseDateFromAssumedString(null), undefined);
    });
    it("returns undefined for function input", () => {
      const fn = function () {
        return "test";
      };
      assert.strictEqual(parseDateFromAssumedString(fn), undefined);
    });
  });
});

describe("CRC64", () => {
  // CRC-64/NVME check value for "123456789" per the CRC catalogue:
  // https://reveng.sourceforge.io/crc-catalogue/all.htm - the numeric value is
  // 0xae8b14860a799888, serialised on the wire as 8 little-endian bytes.
  it("getCRC64FromString matches the standard CRC-64/NVME check value for '123456789'", () => {
    const result = getCRC64FromString("123456789");
    const hex = Buffer.from(result).toString("hex");
    assert.strictEqual(hex, "8898790a86148bae");
  });

  it("getCRC64FromString produces an 8-byte result", () => {
    assert.strictEqual(getCRC64FromString("").length, 8);
    assert.strictEqual(getCRC64FromString("Hello, World!").length, 8);
  });

  it("getCRC64FromStream matches getCRC64FromString for the same data", async () => {
    const data = "The quick brown fox jumps over the lazy dog";
    const fromString = getCRC64FromString(data);

    const stream = new PassThrough();
    stream.end(Buffer.from(data));
    const fromStream = await getCRC64FromStream(stream);

    assert.deepStrictEqual(Buffer.from(fromString), Buffer.from(fromStream));
  });

  it("getCRC64FromStream produces identical results regardless of chunk boundaries", async () => {
    // Streaming data split across different chunk sizes must produce the same
    // CRC as a single contiguous buffer - chunk boundaries must not affect the result.
    const data = Buffer.from("Azure Blob Storage block integrity check");
    const expected = getCRC64FromString(data.toString());

    // Push as many 3-byte chunks (deliberately misaligned with any word boundary)
    const chunked = new PassThrough();
    for (let i = 0; i < data.length; i += 3) {
      chunked.push(data.slice(i, i + 3));
    }
    chunked.push(null);
    const fromChunked = await getCRC64FromStream(chunked);

    assert.deepStrictEqual(Buffer.from(fromChunked), Buffer.from(expected));
  });

  it("getCRC64FromStream produces distinct values for payloads that differ by a single byte", async () => {
    // Verifies the avalanche property: a one-byte change must alter the checksum.
    const base = Buffer.from("block content for crc64 test");
    const mutated = Buffer.from([...base]);
    mutated[mutated.length - 1] ^= 0x01;

    const baseStream = new PassThrough();
    baseStream.end(base);
    const mutatedStream = new PassThrough();
    mutatedStream.end(mutated);

    const crc1 = await getCRC64FromStream(baseStream);
    const crc2 = await getCRC64FromStream(mutatedStream);

    assert.notDeepStrictEqual(Buffer.from(crc1), Buffer.from(crc2));
  });
});

describe("Transactional Checksum Representation", () => {
  function makeBodyStream(body: string): PassThrough {
    const stream = new PassThrough();
    stream.end(Buffer.from(body));
    return stream;
  }

  it("accepts non-canonical base64 MD5 that decodes to the same 16 bytes", async () => {
    const body = "representation-md5-test";
    const md5 = await getMD5FromString(body);
    const canonical = Buffer.from(md5).toString("base64");
    const nonCanonical = canonical.replace(/=+$/, "");

    await assert.doesNotReject(async () => {
      await computeAndValidateTransactionalChecksums(
        makeBodyStream(body),
        { md5: nonCanonical },
        "test-md5-noncanonical"
      );
    });
  });

  it("accepts non-canonical base64 CRC64 that decodes to the same 8 bytes", async () => {
    const body = "representation-crc64-test";
    const crc64 = getCRC64FromString(body);
    const canonical = Buffer.from(crc64).toString("base64");
    const nonCanonical = canonical.replace(/=+$/, "");

    await assert.doesNotReject(async () => {
      await computeAndValidateTransactionalChecksums(
        makeBodyStream(body),
        { crc64: nonCanonical },
        "test-crc64-noncanonical"
      );
    });
  });

  it("rejects wrong-length MD5 that decodes to fewer than 16 bytes", async () => {
    const body = "representation-md5-invalid-test";
    const malformedMd5 = Buffer.from([1, 2, 3, 4])
      .toString("base64")
      .replace(/=+$/, "");

    await assert.rejects(
      async () => {
        await computeAndValidateTransactionalChecksums(
          makeBodyStream(body),
          { md5: malformedMd5 },
          "test-md5-invalid"
        );
      },
      {
        name: "StorageError",
        storageErrorCode: "InvalidMd5"
      }
    );
  });

  it("rejects wrong-length CRC64 that decodes to fewer than 8 bytes", async () => {
    const body = "representation-crc64-invalid-test";
    const malformedCrc64 = Buffer.from([1, 2, 3, 4])
      .toString("base64")
      .replace(/=+$/, "");

    await assert.rejects(
      async () => {
        await computeAndValidateTransactionalChecksums(
          makeBodyStream(body),
          { crc64: malformedCrc64 },
          "test-crc64-invalid"
        );
      },
      {
        name: "StorageError",
        storageErrorCode: "InvalidHeaderValue"
      }
    );
  });

  it("rejects invalid-base64 MD5 with non-base64 characters", async () => {
    const body = "representation-md5-invalid-base64";

    await assert.rejects(
      async () => {
        await computeAndValidateTransactionalChecksums(
          makeBodyStream(body),
          { md5: "invalid_@md5" },
          "test-md5-invalid-base64"
        );
      },
      {
        name: "StorageError",
        storageErrorCode: "InvalidMd5"
      }
    );
  });

  it("rejects invalid-base64 CRC64 with non-base64 characters", async () => {
    const body = "representation-crc64-invalid-base64";

    await assert.rejects(
      async () => {
        await computeAndValidateTransactionalChecksums(
          makeBodyStream(body),
          { crc64: "invalid_@crc64" },
          "test-crc64-invalid-base64"
        );
      },
      {
        name: "StorageError",
        storageErrorCode: "InvalidHeaderValue"
      }
    );
  });
});
