import { queueStorageContextMiddleware } from "../../../src/queue/middlewares/queueStorageContext.middleware";
import { QUEUE_API_VERSION } from "../../../src/queue/utils/constants";
import { testStorageApiVersion } from "../../common/storageApiVersion";

describe("Queue API version @loki", () => {
  testStorageApiVersion(
    queueStorageContextMiddleware,
    QUEUE_API_VERSION,
    "DELETE",
    "/devstoreaccount1/testqueue/messages"
  );
});
