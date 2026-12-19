import { strict as assert } from "assert";
import { AsyncLocalStorage } from "async_hooks";
import { createHash } from "crypto";
import { readFileSync } from "fs";
import { createServer as createHttpServer } from "http";
import * as https from "https";
import { AddressInfo, connect } from "net";
import { hostname } from "os";
import { join } from "path";
import { Duplex } from "stream";
import { gunzipSync } from "zlib";
import {
  Context,
  ContextManager,
  context as otelContext,
  ROOT_CONTEXT,
  trace,
  TraceFlags
} from "@opentelemetry/api";
import { VERSION } from "../../src/blob/utils/constants";
import AzureMonitorTelemetryClient, {
  TelemetryResource
} from "../../src/common/AzureMonitorTelemetryClient";
import { AzuriteTelemetryClient } from "../../src/common/Telemetry";

interface TelemetryEnvelope {
  name: string;
  sampleRate?: number;
  tags?: { [propertyName: string]: string };
  data?: {
    baseType?: string;
    baseData?: {
      name?: string;
      properties?: { [propertyName: string]: string };
      metrics?: { name: string }[];
      id?: string;
    };
  };
}

const telemetryProcessor = AzuriteTelemetryClient as unknown as {
  createAppInsightsClient(
    samplingPercentage: number,
    connectionString?: string
  ): AzureMonitorTelemetryClient;
  createResource(): TelemetryResource;
  GetRequestAuthentication(
    authorizationHeader: string | undefined,
    sigQuery: string | undefined
  ): string;
  GetRequestUri(endpoint: string): string;
  GetContextID(context: {
    contextId?: string;
    contextID?: string;
  }): string | undefined;
  GetAllParameterString(): Promise<string>;
};

// The Azure Monitor exporter always uses HTTPS. Like the other HTTPS tests, this relies on
// NODE_TLS_REJECT_UNAUTHORIZED=0 from the test scripts to accept the test certificate.
async function captureTelemetry(
  send: (client: AzureMonitorTelemetryClient) => void,
  samplingPercentage: number = 100
): Promise<TelemetryEnvelope[]> {
  const envelopes: TelemetryEnvelope[] = [];
  const server = https.createServer(
    {
      cert: readFileSync(join(__dirname, "..", "server.cert")),
      key: readFileSync(join(__dirname, "..", "server.key"))
    },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (chunk: Buffer) => chunks.push(chunk));
      req.on("end", () => {
        let body = Buffer.concat(chunks);
        if ((req.headers["content-encoding"] ?? "").includes("gzip")) {
          body = gunzipSync(body);
        }

        const items: TelemetryEnvelope[] = body.length
          ? [].concat(JSON.parse(body.toString("utf8")))
          : [];
        envelopes.push(...items);
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            itemsReceived: items.length,
            itemsAccepted: items.length,
            errors: []
          })
        );
      });
    }
  );
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", resolve)
  );

  const { port } = server.address() as AddressInfo;
  const client = telemetryProcessor.createAppInsightsClient(
    samplingPercentage,
    `InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:${port}/`
  );
  try {
    send(client);
    await client.flush();
  } finally {
    await client.shutdown();
    await new Promise((resolve) => server.close(resolve));
  }
  return envelopes;
}

async function withTelemetryServer(
  handler: (
    batches: TelemetryEnvelope[][],
    req: import("http").IncomingMessage,
    res: import("http").ServerResponse
  ) => void,
  action: (client: AzureMonitorTelemetryClient) => Promise<void>,
  timeoutMilliseconds?: number,
  retryDelayMilliseconds?: number
): Promise<TelemetryEnvelope[][]> {
  const batches: TelemetryEnvelope[][] = [];
  const server = https.createServer(
    {
      cert: readFileSync(join(__dirname, "..", "server.cert")),
      key: readFileSync(join(__dirname, "..", "server.key"))
    },
    (req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", chunk => chunks.push(chunk));
      req.on("end", () => {
        let body = Buffer.concat(chunks);
        if ((req.headers["content-encoding"] ?? "").includes("gzip")) {
          body = gunzipSync(body);
        }
        const batch = body.length
          ? ([] as TelemetryEnvelope[]).concat(JSON.parse(body.toString()))
          : [];
        batches.push(batch);
        handler(batches, req, res);
      });
    }
  );
  await new Promise<void>(resolve =>
    server.listen(0, "127.0.0.1", resolve)
  );
  const { port } = server.address() as AddressInfo;
  const client = new AzureMonitorTelemetryClient(
    `InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:${port}/`,
    telemetryProcessor.createResource(),
    100,
    timeoutMilliseconds,
    retryDelayMilliseconds
  );
  try {
    await action(client);
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
  return batches;
}

// Stands in for a context manager registered by other OpenTelemetry instrumentation in the process.
class TestContextManager implements ContextManager {
  private readonly storage = new AsyncLocalStorage<Context>();

  public active(): Context {
    return this.storage.getStore() ?? ROOT_CONTEXT;
  }

  public with<A extends unknown[], F extends (...args: A) => ReturnType<F>>(
    context: Context,
    fn: F,
    thisArg?: ThisParameterType<F>,
    ...args: A
  ): ReturnType<F> {
    return this.storage.run(context, () => fn.call(thisArg, ...args));
  }

  public bind<T>(_context: Context, target: T): T {
    return target;
  }

  public enable(): this {
    return this;
  }

  public disable(): this {
    this.storage.disable();
    return this;
  }
}

describe("AzuriteTelemetryClient", () => {
  const telemetryState = AzuriteTelemetryClient as unknown as {
    enableTelemetry: boolean;
    eventClient: AzureMonitorTelemetryClient | undefined;
    requestClient: AzureMonitorTelemetryClient | undefined;
  };
  const resourceMetricEnv =
    "APPLICATIONINSIGHTS_OPENTELEMETRY_RESOURCE_METRIC_DISABLED";

  // Points AzuriteTelemetryClient at the given clients while action runs.
  function withClients(
    clients: { event?: unknown; request?: unknown },
    action: () => void
  ): void {
    const original = {
      enableTelemetry: telemetryState.enableTelemetry,
      eventClient: telemetryState.eventClient,
      requestClient: telemetryState.requestClient
    };
    telemetryState.enableTelemetry = true;
    telemetryState.eventClient = clients.event as AzureMonitorTelemetryClient;
    telemetryState.requestClient = clients.request as AzureMonitorTelemetryClient;
    try {
      action();
    } finally {
      telemetryState.enableTelemetry = original.enableTelemetry;
      telemetryState.eventClient = original.eventClient;
      telemetryState.requestClient = original.requestClient;
    }
  }

  const originalArgv = process.argv;
  const originalSkipApiVersionCheck =
    process.env.AZURITE_SKIP_API_VERSION_CHECK;
  const originalIsVSC = AzuriteTelemetryClient.isVSC;

  afterEach(() => {
    process.argv = originalArgv;
    AzuriteTelemetryClient.isVSC = originalIsVSC;
    if (originalSkipApiVersionCheck === undefined) {
      delete process.env.AZURITE_SKIP_API_VERSION_CHECK;
    } else {
      process.env.AZURITE_SKIP_API_VERSION_CHECK = originalSkipApiVersionCheck;
    }
  });

  it("identifies telemetry as Azurite without the raw machine name", () => {
    const attributes = telemetryProcessor.createResource().attributes;

    assert.deepEqual(attributes, {
      "service.name": "Azurite_V1.0",
      "service.version": VERSION,
      "service.instance.id": createHash("sha256")
        .update(hostname())
        .digest("hex")
    });
  });

  it("sends Azurite role, version, and sample rate through the Application Insights SDK", async () => {
    const originalResourceMetricEnv = process.env[resourceMetricEnv];
    // A value set by the user must survive client creation.
    process.env[resourceMetricEnv] = "false";
    let envelopes: TelemetryEnvelope[];
    try {
      envelopes = await captureTelemetry((client) => {
        client.trackEvent({
          name: "Azurite Start",
          properties: { instanceID: "instance" }
        });
        client.trackRequest({
          name: "B_BlockBlob_Upload",
          url: "",
          duration: 1,
          resultCode: "201",
          success: true,
          id: "request-id",
          properties: {
            apiVersion: "v2026-06-06",
            ReqNo: 2,
            "microsoft.sample_rate": 1
          } as { [key: string]: any }
        });
      });
      assert.equal(process.env[resourceMetricEnv], "false");
    } finally {
      if (originalResourceMetricEnv === undefined) {
        delete process.env[resourceMetricEnv];
      } else {
        process.env[resourceMetricEnv] = originalResourceMetricEnv;
      }
    }

    const event = envelopes.find((e) => e.data?.baseType === "EventData");
    const request = envelopes.find((e) => e.data?.baseType === "RequestData");
    assert.ok(event, "event envelope was not sent");
    assert.ok(request, "request envelope was not sent");

    const expectedRoleInstance = createHash("sha256")
      .update(hostname())
      .digest("hex");
    for (const envelope of [event!, request!]) {
      assert.equal(envelope.tags!["ai.cloud.role"], "Azurite_V1.0");
      assert.equal(envelope.tags!["ai.application.ver"], VERSION);
      assert.equal(
        envelope.tags!["ai.cloud.roleInstance"],
        expectedRoleInstance
      );
      assert.equal(
        envelope.data!.baseData!.properties!["ai.cloud.role"],
        undefined
      );
    }

    assert.equal(request!.data!.baseData!.name, "B_BlockBlob_Upload");
    assert.equal(request!.data!.baseData!.id, "request-id");
    assert.equal(request!.sampleRate, 1);
    assert.deepEqual(request!.data!.baseData!.properties, {
      apiVersion: "v2026-06-06",
      ReqNo: "2"
    });

    const serialized = JSON.stringify(envelopes);
    assert.equal(serialized.includes(`"${hostname()}"`), false);
    assert.equal(serialized.includes("_OTELRESOURCE_"), false);
  });

  it("marks traced requests with a 1% sample rate without leaking it as a property", async () => {
    const envelopes = await captureTelemetry((client) =>
      withClients({ request: client }, () =>
        AzuriteTelemetryClient.TraceRequest({})
      )
    );

    const requests = envelopes.filter(
      (e) => e.data?.baseType === "RequestData"
    );
    assert.equal(requests.length, 1);
    assert.equal(requests[0].sampleRate, 1);
    const propertyNames = Object.keys(requests[0].data!.baseData!.properties!);
    assert.equal(propertyNames.includes("microsoft.sample_rate"), false);
    assert.equal(
      propertyNames.some((name) => name.startsWith("_MS.")),
      false
    );
  });

  it("preserves incoming trace context without a global context manager", async () => {
    const traceId = "0af7651916cd43dd8448eb211c80319c";
    const spanId = "b7ad6b7169203331";
    const envelopes = await captureTelemetry(client =>
      withClients({ request: client }, () =>
        AzuriteTelemetryClient.TraceRequest({
          request: {
            getHeader: (name: string) =>
              name === "traceparent"
                ? `00-${traceId}-${spanId}-01`
                : undefined,
            getQuery: () => undefined,
            getMethod: () => "GET",
            getEndpoint: () => "http://localhost:10000/account"
          },
          response: { getHeader: () => undefined, getStatusCode: () => 200 }
        })
      )
    );

    const request = envelopes.find(
      envelope => envelope.data?.baseType === "RequestData"
    );
    assert.equal(request!.tags!["ai.operation.id"], traceId);
    assert.equal(request!.tags!["ai.operation.parentId"], spanId);
  });

  it("retries only rejected envelopes from partial responses", async () => {
    const batches = await withTelemetryServer(
      (all, _req, res) => {
        if (all.length === 1) {
          res.writeHead(206, { "content-type": "application/json" });
          res.end(JSON.stringify({
            itemsReceived: 2,
            itemsAccepted: 1,
            errors: [{ index: 0, statusCode: 500, message: "retry" }]
          }));
        } else {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ itemsReceived: 1, itemsAccepted: 1, errors: [] }));
        }
      },
      async client => {
        client.trackEvent({ name: "retry" });
        client.trackEvent({ name: "accepted" });
        await client.flush();
        await new Promise(resolve => setTimeout(resolve, 20));
        await client.flush();
      },
      undefined,
      5
    );

    assert.equal(batches.length, 2);
    assert.deepEqual(batches[0].map(item => item.data!.baseData!.name), [
      "retry",
      "accepted"
    ]);
    assert.deepEqual(
      batches[1].map(item => item.data!.baseData!.name),
      ["retry"]
    );
  });

  for (const redirectStatus of [307, 308]) {
    it(`follows ${redirectStatus} redirects and preserves the new ingestion endpoint`, async () => {
      const batches = await withTelemetryServer(
        (all, req, res) => {
          if (req.url === "/v2.1/track") {
            res.writeHead(redirectStatus, { location: "/redirected/track" });
            res.end();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({}));
          }
        },
        async client => {
          client.trackEvent({ name: `redirect-${redirectStatus}` });
          await client.flush();
          const state = client as unknown as { endpoint: URL };
          assert.equal(state.endpoint.pathname, "/redirected/track");
        }
      );

      assert.equal(batches.length, 2);
      assert.deepEqual(
        batches.map(batch => batch[0].data!.baseData!.name),
        [`redirect-${redirectStatus}`, `redirect-${redirectStatus}`]
      );
    });
  }

  it("honors HTTPS_PROXY for telemetry exports", async () => {
    let targetRequests = 0;
    const target = https.createServer(
      {
        cert: readFileSync(join(__dirname, "..", "server.cert")),
        key: readFileSync(join(__dirname, "..", "server.key"))
      },
      (_req, res) => {
        targetRequests++;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({}));
      }
    );
    await new Promise<void>(resolve =>
      target.listen(0, "127.0.0.1", resolve)
    );

    let proxyConnections = 0;
    const proxySockets = new Set<Duplex>();
    const proxy = createHttpServer((_req, res) => {
      res.writeHead(405);
      res.end();
    });
    proxy.on("connect", (req, clientSocket, head) => {
      const separator = req.url!.lastIndexOf(":");
      const upstream = connect(
        Number(req.url!.slice(separator + 1)),
        req.url!.slice(0, separator),
        () => {
          proxyConnections++;
          clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
          if (head.length > 0) {
            upstream.write(head);
          }
          upstream.pipe(clientSocket);
          clientSocket.pipe(upstream);
        }
      );
      proxySockets.add(clientSocket);
      proxySockets.add(upstream);
      clientSocket.on("close", () => proxySockets.delete(clientSocket));
      upstream.on("close", () => proxySockets.delete(upstream));
      upstream.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstream.destroy());
    });
    await new Promise<void>(resolve =>
      proxy.listen(0, "127.0.0.1", resolve)
    );

    const originalProxyEnvironment = {
      HTTPS_PROXY: process.env.HTTPS_PROXY,
      https_proxy: process.env.https_proxy,
      NO_PROXY: process.env.NO_PROXY,
      no_proxy: process.env.no_proxy
    };
    const proxyAddress = proxy.address() as AddressInfo;
    process.env.HTTPS_PROXY =
      `http://127.0.0.1:${proxyAddress.port}`;
    process.env.https_proxy = process.env.HTTPS_PROXY;
    process.env.NO_PROXY = "";
    process.env.no_proxy = "";

    try {
      const targetAddress = target.address() as AddressInfo;
      const client = new AzureMonitorTelemetryClient(
        `InstrumentationKey=00000000-0000-0000-0000-000000000000;IngestionEndpoint=https://127.0.0.1:${targetAddress.port}/`,
        telemetryProcessor.createResource(),
        100,
        2_000
      );
      client.trackEvent({ name: "proxied" });
      await client.flush();
    } finally {
      for (const [name, value] of Object.entries(originalProxyEnvironment)) {
        if (value === undefined) {
          delete process.env[name];
        } else {
          process.env[name] = value;
        }
      }
      for (const socket of proxySockets) {
        socket.destroy();
      }
      await new Promise(resolve => proxy.close(resolve));
      await new Promise(resolve => target.close(resolve));
    }

    assert.equal(proxyConnections, 1);
    assert.equal(targetRequests, 1);
  });

  it("serializes concurrent telemetry exports", async () => {
    let releases = 0;
    const batches = await withTelemetryServer(
      (_all, _req, res) => {
        setTimeout(() => {
          releases++;
          res.writeHead(200);
          res.end();
        }, 20);
      },
      async client => {
        client.trackEvent({ name: "single-flight" });
        await Promise.all([client.flush(), client.flush()]);
      }
    );
    assert.equal(batches.length, 1);
    assert.equal(releases, 1);
  });

  it("bounds retries for rejected envelopes", async () => {
    const batches = await withTelemetryServer(
      (_all, _req, res) => {
        res.writeHead(206, { "content-type": "application/json" });
        res.end(JSON.stringify({
          itemsReceived: 1,
          itemsAccepted: 0,
          errors: [{ index: 0, statusCode: 503, message: "retry" }]
        }));
      },
      async client => {
        client.trackEvent({ name: "retry-limit" });
        for (let attempt = 0; attempt < 5; attempt++) {
          await new Promise(resolve => setTimeout(resolve, 10));
          await client.flush();
        }
      },
      undefined,
      5
    );
    assert.equal(batches.length, 4);
  });

  for (const [header, value, wait] of [
    ["retry-after", "1", 1_100],
    ["x-ms-retry-after-ms", "75", 100]
  ] as const) {
    it(`honors ${header} before retrying`, async () => {
      const batches = await withTelemetryServer(
        (all, _req, res) => {
          if (all.length === 1) {
            res.writeHead(503, { [header]: value });
            res.end();
          } else {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(JSON.stringify({}));
          }
        },
        async client => {
          client.trackEvent({ name: "retry-after" });
          await assert.rejects(client.flush(), /status 503/);
          client.trackEvent({ name: "arrival-during-recovery" });
          await client.flush();
          await new Promise(resolve => setTimeout(resolve, 20));
          assert.equal(
            (client as unknown as { envelopes: unknown[] }).envelopes.length,
            2
          );
          await new Promise(resolve => setTimeout(resolve, wait));
        },
        undefined,
        5
      );

      assert.equal(batches.length, 2);
      assert.equal(batches[1].length, 2);
    });
  }

  it("honors retry delays for full batches and new arrivals", async () => {
    const batches = await withTelemetryServer(
      (all, _req, res) => {
        const statusCode = all.length === 1 ? 503 : 200;
        res.writeHead(statusCode, { "content-type": "application/json" });
        res.end(statusCode === 200 ? JSON.stringify({}) : undefined);
      },
      async client => {
        for (let index = 0; index < 64; index++) {
          client.trackEvent({ name: `retry-delay-${index}` });
        }
        await assert.rejects(client.flush(), /status 503/);
        client.trackEvent({ name: "arrival-during-delay" });
        await new Promise(resolve => setTimeout(resolve, 5));
        assert.equal(
          (client as unknown as { envelopes: unknown[] }).envelopes.length,
          65
        );
        await new Promise(resolve => setTimeout(resolve, 60));
      },
      100,
      50
    );
    assert.equal(batches.length, 3);
  });

  it("bounds a stalled telemetry export request", async () => {
    await withTelemetryServer(
      () => {},
      async client => {
        client.trackEvent({ name: "stalled" });
        await assert.rejects(client.flush(), /timed out/);
      },
      20
    );
  });

  it("bounds the telemetry queue during an export outage", () => {
    const client = telemetryProcessor.createAppInsightsClient(100);
    const state = client as unknown as {
      flushPromise?: Promise<void>;
      envelopes: unknown[];
    };
    state.flushPromise = new Promise(() => {});
    for (let index = 0; index < 4100; index++) {
      client.trackEvent({ name: `event-${index}` });
    }
    assert.equal(state.envelopes.length, 4096);
  });

  it("sends the stop event immediately instead of waiting for the next batch", () => {
    const trackedEvents: string[] = [];
    const flushedClients: string[] = [];
    const fakeClient = (label: string) => ({
      trackEvent: (telemetry: { name: string }) =>
        trackedEvents.push(telemetry.name),
      flush: async () => {
        flushedClients.push(label);
      }
    });

    withClients(
      { event: fakeClient("event"), request: fakeClient("request") },
      () => AzuriteTelemetryClient.TraceStopEvent("Blob")
    );

    assert.deepEqual(trackedEvents, ["Azurite Stop: Blob"]);
    assert.deepEqual(flushedClients, ["event", "request"]);
  });

  it("samples requests at 1% even inside another library's sampled span", async () => {
    const sampledParent = trace.setSpanContext(ROOT_CONTEXT, {
      traceId: "0af7651916cd43dd8448eb211c80319c",
      spanId: "b7ad6b7169203331",
      traceFlags: TraceFlags.SAMPLED
    });
    const requestCount = 200;

    otelContext.setGlobalContextManager(new TestContextManager());
    let envelopes: TelemetryEnvelope[];
    try {
      envelopes = await captureTelemetry(
        (client) =>
          withClients({ request: client }, () =>
            otelContext.with(sampledParent, () => {
              for (let i = 0; i < requestCount; i++) {
                AzuriteTelemetryClient.TraceRequest({});
              }
            })
          ),
        1
      );
    } finally {
      otelContext.disable();
    }

    const requests = envelopes.filter(
      (e) => e.data?.baseType === "RequestData"
    );
    // 1% of 200 is 2; without isolation from the parent span all 200 are sent.
    assert.ok(
      requests.length < 20,
      `expected about 1% of ${requestCount} requests, got ${requests.length}`
    );
  });

  it("reports only known authorization schemes", () => {
    const auth = telemetryProcessor.GetRequestAuthentication;

    assert.equal(auth("SharedKey devstoreaccount1:signature", undefined), "SharedKey");
    assert.equal(auth("sharedkeylite devstoreaccount1:signature", undefined), "SharedKeyLite");
    assert.equal(auth("Bearer token", undefined), "Bearer");
    assert.equal(auth("SharedKey devstoreaccount1:signature", "sig"), "SharedKey,Sas");
    assert.equal(auth("malformed-token-without-a-scheme", undefined), "Other");
    assert.equal(auth(undefined, "sig"), "Sas");
    assert.equal(auth("", undefined), "Anonymous");
    assert.equal(auth(undefined, undefined), "Anonymous");
  });

  it("redacts known local hosts from request URIs", () => {
    assert.equal(
      telemetryProcessor.GetRequestUri("http://localhost:10000/account"),
      "http://[hidden]:10000/account"
    );
    assert.equal(
      telemetryProcessor.GetRequestUri("http://127.0.0.1:10000/account"),
      "http://[hidden]:10000/account"
    );
    assert.equal(
      telemetryProcessor.GetRequestUri(
        "http://host.docker.internal:10000/account"
      ),
      "http://[hidden]:10000/account"
    );
  });

  it("keeps request URIs for unknown hosts", () => {
    const endpoint = "https://storage.example.com/account";

    assert.equal(telemetryProcessor.GetRequestUri(endpoint), endpoint);
  });

  it("reads request IDs from Blob, Queue, and Table contexts", () => {
    assert.equal(
      telemetryProcessor.GetContextID({ contextId: "blob-request" }),
      "blob-request"
    );
    assert.equal(
      telemetryProcessor.GetContextID({ contextID: "queue-table-request" }),
      "queue-table-request"
    );
  });

  it("records env-var activation without recording its value", async () => {
    process.argv = ["node", "azurite"];
    process.env.AZURITE_SKIP_API_VERSION_CHECK = "true";
    AzuriteTelemetryClient.isVSC = false;

    const parameters = await telemetryProcessor.GetAllParameterString();
    const parameterNames = parameters.split(",");

    assert.equal(parameterNames.includes("skipApiVersionCheck"), true);
    assert.equal(parameters.includes("true"), false);
  });

  it("records skipApiVersionCheck once when enabled by CLI and env var", async () => {
    process.argv = ["node", "azurite", "--skipApiVersionCheck"];
    process.env.AZURITE_SKIP_API_VERSION_CHECK = "true";
    AzuriteTelemetryClient.isVSC = false;

    const parameters = await telemetryProcessor.GetAllParameterString();

    assert.equal(
      parameters.split(",").filter((value) => value === "skipApiVersionCheck")
        .length,
      1
    );
  });
});
