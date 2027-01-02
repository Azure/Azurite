import { tableStorageContextMiddleware } from "../../../src/table/middleware/tableStorageContext.middleware";
import { TABLE_API_VERSION } from "../../../src/table/utils/constants";
import { testStorageApiVersion } from "../../common/storageApiVersion";

describe("Table API version @loki", () => {
  testStorageApiVersion(
    tableStorageContextMiddleware,
    TABLE_API_VERSION,
    "GET",
    "/devstoreaccount1/Tables"
  );
});
