import * as assert from "assert";
import { readFileSync, unlinkSync, writeFileSync } from "fs";
import { join } from "path";
import { tmpdir } from "os";

import LokiExtentMetadataStore from "../../src/common/persistence/LokiExtentMetadataStore";
import { DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS } from "../../src/common/utils/constants";

describe("LokiExtentMetadataStore", () => {
  let store: LokiExtentMetadataStore;
  let dbPath: string;

  beforeEach(async () => {
    dbPath = join(
      tmpdir(),
      `test-extent-metadata-${Date.now()}-${Math.random()
        .toString(36)
        .slice(2, 11)}.json`
    );
    store = new LokiExtentMetadataStore(dbPath, true);
    await store.init();
  });

  afterEach(async () => {
    if (store && !store.isClosed()) {
      await store.close();
    }
    try {
      unlinkSync(dbPath);
    } catch {
      // ignore cleanup errors
    }
  });

  it("excludes newly inserted extents from GC candidates within the protect window", async () => {
    const now = Date.now();
    const extentId = "extent-new";

    await store.updateExtent({
      id: extentId,
      locationId: "loc1",
      path: "path1",
      size: 100,
      lastModifiedInMS: now
    });

    const queryTime = new Date(now);
    const [candidates] = await store.listExtents(
      undefined,
      5000,
      undefined,
      queryTime,
      DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS
    );

    const candidateIds = candidates.map(extent => extent.id);
    assert.ok(
      !candidateIds.includes(extentId),
      `Newly inserted extent should not be a GC candidate within the protect window; got: ${candidateIds.join(
        ", "
      )}`
    );
  });

  it("includes stale extents as GC candidates outside the protect window", async () => {
    const now = Date.now();
    const staleModifyTime =
      now - DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS - 60 * 1000;
    const extentId = "extent-stale";

    await store.updateExtent({
      id: extentId,
      locationId: "loc1",
      path: "path1",
      size: 100,
      lastModifiedInMS: staleModifyTime
    });

    const queryTime = new Date(now);
    const [candidates] = await store.listExtents(
      undefined,
      5000,
      undefined,
      queryTime,
      DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS
    );

    const candidateIds = candidates.map(extent => extent.id);
    assert.ok(
      candidateIds.includes(extentId),
      `Stale extent should be a GC candidate; got: ${candidateIds.join(", ")}`
    );
  });

  it("excludes recently updated existing extents from GC candidates within the protect window", async () => {
    const now = Date.now();
    const staleModifyTime =
      now - DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS - 60 * 1000;
    const extentId = "extent-updated";

    await store.updateExtent({
      id: extentId,
      locationId: "loc1",
      path: "path1",
      size: 100,
      lastModifiedInMS: staleModifyTime
    });

    await store.updateExtent({
      id: extentId,
      locationId: "loc1",
      path: "path1",
      size: 200,
      lastModifiedInMS: now
    });

    const queryTime = new Date(now);
    const [candidates] = await store.listExtents(
      undefined,
      5000,
      undefined,
      queryTime,
      DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS
    );

    const candidateIds = candidates.map(extent => extent.id);
    assert.ok(
      !candidateIds.includes(extentId),
      `Recently updated extent should not be a GC candidate within the protect window; got: ${candidateIds.join(
        ", "
      )}`
    );
  });

  it("migrates legacy LastModifyInMS so recently appended extents are not GC'd prematurely", async () => {
    const now = Date.now();
    const staleInsertTime =
      now - DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS - 60 * 1000;
    const recentAppendTime = now - 30 * 1000;
    const extentId = "extent-legacy-field";

    const legacyStore = new LokiExtentMetadataStore(dbPath, false);
    await legacyStore.init();
    await legacyStore.updateExtent({
      id: extentId,
      locationId: "loc1",
      path: "path1",
      size: 100,
      lastModifiedInMS: staleInsertTime
    });
    await legacyStore.close();

    const rawDb = JSON.parse(readFileSync(dbPath, "utf8"));
    const extentsColl = rawDb.collections.find(
      (coll: { name: string }) => coll.name === "$EXTENTS_COLLECTION$"
    );
    const extentDoc = extentsColl.data.find(
      (doc: { id: string }) => doc.id === extentId
    );
    extentDoc.LastModifyInMS = recentAppendTime;
    extentDoc.lastModifiedInMS = staleInsertTime;
    writeFileSync(dbPath, JSON.stringify(rawDb));

    store = new LokiExtentMetadataStore(dbPath, false);
    await store.init();

    const queryTime = new Date(now);
    const [candidates] = await store.listExtents(
      undefined,
      5000,
      undefined,
      queryTime,
      DEFAULT_EXTENT_GC_PROTECT_TIME_IN_MS
    );

    const candidateIds = candidates.map(extent => extent.id);
    assert.ok(
      !candidateIds.includes(extentId),
      `Legacy extent with recent LastModifyInMS should not be a GC candidate; got: ${candidateIds.join(
        ", "
      )}`
    );
  });
});