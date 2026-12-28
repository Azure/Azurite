import { randomBytes } from "crypto";
import { gzip } from "zlib";
import { Attributes, SpanContext } from "@opentelemetry/api";
import {
  createDefaultHttpClient,
  createEmptyPipeline,
  createHttpHeaders,
  createPipelineRequest,
  HttpClient,
  HttpHeaders,
  Pipeline,
  proxyPolicy
} from "@azure/core-rest-pipeline";

export interface EventTelemetry {
  name: string;
  properties?: Attributes;
}

export interface RequestTelemetry {
  name: string;
  url?: string;
  duration: number;
  resultCode: number | string;
  success: boolean;
  properties?: Attributes;
  id?: string;
  spanContext?: SpanContext;
}

export interface TelemetryResource {
  attributes: Attributes;
}

interface TelemetryEnvelope {
  name: string;
  time: string;
  iKey: string;
  sampleRate?: number;
  tags: Attributes;
  data: {
    baseType: "EventData" | "RequestData";
    baseData: {
      ver: number;
      name: string;
      properties: Record<string, string>;
      duration?: string;
      id?: string;
      responseCode?: string;
      success?: boolean;
      url?: string;
    };
  };
}

interface QueuedEnvelope {
  envelope: TelemetryEnvelope;
  attempts: number;
}

interface IngestionResponse {
  retryAfterMilliseconds?: number;
  errors?: Array<{
    index: number;
    statusCode: number;
    message?: string;
  }>;
}

class IngestionError extends Error {
  public constructor(
    message: string,
    public readonly statusCode?: number,
    public readonly retryAfterMilliseconds?: number
  ) {
    super(message);
  }
}

const MAX_QUEUE_LENGTH = 4096;
const MAX_BATCH_LENGTH = 64;
const MAX_RETRY_ATTEMPTS = 3;
const FLUSH_INTERVAL_MILLISECONDS = 15_000;
const RETRY_DELAY_MILLISECONDS = 1_000;
const REQUEST_TIMEOUT_MILLISECONDS = 15_000;
const MAX_REDIRECTS = 3;
const MAX_TIMER_DELAY_MILLISECONDS = 60_000;

export default class AzureMonitorTelemetryClient {
  private readonly instrumentationKey: string;
  private endpoint: URL;
  private readonly resource: Attributes;
  private readonly httpClient: HttpClient;
  private readonly pipeline: Pipeline;
  private readonly envelopes: QueuedEnvelope[] = [];
  private flushTimer?: NodeJS.Timeout;
  private flushPromise?: Promise<void>;
  private retryAt = 0;

  public constructor(
    connectionString: string,
    resource: TelemetryResource,
    private readonly samplingPercentage: number,
    private readonly requestTimeoutMilliseconds = REQUEST_TIMEOUT_MILLISECONDS,
    private readonly retryDelayMilliseconds = RETRY_DELAY_MILLISECONDS
  ) {
    const settings = this.parseConnectionString(connectionString);
    this.instrumentationKey = settings["InstrumentationKey"];
    this.endpoint = new URL(
      "v2.1/track",
      settings["IngestionEndpoint"] ??
        "https://dc.services.visualstudio.com/"
    );
    this.resource = resource.attributes;
    this.httpClient = createDefaultHttpClient();
    this.pipeline = createEmptyPipeline();
    this.pipeline.addPolicy(proxyPolicy());
  }

  public trackEvent(telemetry: EventTelemetry): void {
    this.enqueue(
      this.createEnvelope("EventData", telemetry.name, telemetry.properties)
    );
  }

  public trackRequest(telemetry: RequestTelemetry): void {
    if (Math.random() * 100 >= this.samplingPercentage) {
      return;
    }

    const properties = { ...telemetry.properties };
    const sampleRate = Number(
      properties["microsoft.sample_rate"] ?? this.samplingPercentage
    );
    delete properties["microsoft.sample_rate"];
    const operation = this.getOperationContext(telemetry.spanContext);
    const envelope = this.createEnvelope(
      "RequestData",
      telemetry.name,
      properties
    );
    envelope.time = new Date(
      Date.now() - Math.max(0, telemetry.duration)
    ).toISOString();
    envelope.data.baseData.duration = this.formatDuration(telemetry.duration);
    envelope.data.baseData.id = telemetry.id ?? operation.spanId;
    envelope.data.baseData.responseCode = `${telemetry.resultCode}`;
    envelope.data.baseData.success = telemetry.success;
    envelope.data.baseData.url = telemetry.url;
    envelope.tags["ai.operation.id"] = operation.traceId;
    if (telemetry.spanContext) {
      envelope.tags["ai.operation.parentId"] = telemetry.spanContext.spanId;
    }
    if (sampleRate < 100) {
      envelope.sampleRate = sampleRate;
    }
    this.enqueue(envelope);
  }

  public async flush(): Promise<void> {
    this.clearFlushTimer();
    if (this.flushPromise) {
      return this.flushPromise;
    }
    if (this.retryAt > Date.now()) {
      this.scheduleFlush();
      return;
    }
    if (this.envelopes.length === 0) {
      return;
    }

    this.flushPromise = this.exportBatches().finally(() => {
      this.flushPromise = undefined;
      if (this.envelopes.length > 0 && !this.flushTimer) {
        this.scheduleFlush();
      }
    });
    return this.flushPromise;
  }

  public async shutdown(): Promise<void> {
    await this.flush();
  }

  private async exportBatches(): Promise<void> {
    while (this.envelopes.length > 0) {
      const batch = this.envelopes.splice(0, MAX_BATCH_LENGTH);
      try {
        const response = await this.post(
          JSON.stringify(batch.map(item => item.envelope))
        );
        if (this.requeueRejectedItems(batch, response.errors ?? []) > 0) {
          this.deferRetry(response.retryAfterMilliseconds);
          return;
        }
      } catch (error) {
        this.requeueFailedBatch(batch, error);
        throw error;
      }
    }
  }

  private enqueue(envelope: TelemetryEnvelope): void {
    if (this.envelopes.length >= MAX_QUEUE_LENGTH) {
      this.envelopes.shift();
      process.emitWarning(
        "Azurite telemetry queue is full; dropping the oldest envelope"
      );
    }
    this.envelopes.push({ envelope, attempts: 0 });
    this.scheduleFlush();
  }

  private scheduleFlush(delay = FLUSH_INTERVAL_MILLISECONDS): void {
    if (this.retryAt > Date.now()) {
      if (!this.flushTimer) {
        this.flushTimer = setTimeout(() => {
          this.flushTimer = undefined;
          if (this.retryAt > Date.now()) {
            this.scheduleFlush();
            return;
          }
          this.retryAt = 0;
          void this.flush().catch(error =>
            process.emitWarning(
              `Failed to send Azurite telemetry: ${error.message}`
            )
          );
        }, Math.min(this.retryAt - Date.now(), MAX_TIMER_DELAY_MILLISECONDS));
        this.flushTimer.unref();
      }
      return;
    }
    this.retryAt = 0;
    if (this.envelopes.length >= MAX_BATCH_LENGTH && !this.flushPromise) {
      void this.flush().catch(error =>
        process.emitWarning(`Failed to send Azurite telemetry: ${error.message}`)
      );
    } else if (!this.flushTimer && !this.flushPromise) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = undefined;
        void this.flush().catch(error =>
          process.emitWarning(
            `Failed to send Azurite telemetry: ${error.message}`
          )
        );
      }, delay);
      this.flushTimer.unref();
    }
  }

  private clearFlushTimer(): void {
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = undefined;
    }
  }

  private requeueRejectedItems(
    batch: QueuedEnvelope[],
    errors: NonNullable<IngestionResponse["errors"]>
  ): number {
    let requeued = 0;
    for (const error of errors) {
      const item = batch[error.index];
      if (
        item &&
        this.isRetryableStatus(error.statusCode) &&
        item.attempts < MAX_RETRY_ATTEMPTS
      ) {
        item.attempts++;
        this.requeue(item);
        requeued++;
      }
    }
    return requeued;
  }

  private requeueFailedBatch(batch: QueuedEnvelope[], error: unknown): void {
    if (!(error instanceof IngestionError) || this.isRetryableStatus(error.statusCode)) {
      let requeued = false;
      for (const item of batch) {
        if (item.attempts < MAX_RETRY_ATTEMPTS) {
          item.attempts++;
          this.requeue(item);
          requeued = true;
        }
      }
      if (requeued) {
        this.deferRetry(
          error instanceof IngestionError
            ? error.retryAfterMilliseconds
            : undefined
        );
      }
    }
  }

  private deferRetry(retryAfterMilliseconds?: number): void {
    this.retryAt =
      Date.now() +
      Math.max(this.retryDelayMilliseconds, retryAfterMilliseconds ?? 0);
  }

  private requeue(item: QueuedEnvelope): void {
    if (this.envelopes.length >= MAX_QUEUE_LENGTH) {
      this.envelopes.shift();
      process.emitWarning(
        "Azurite telemetry queue is full; dropping the oldest envelope"
      );
    }
    this.envelopes.push(item);
  }

  private isRetryableStatus(statusCode?: number): boolean {
    return (
      statusCode === undefined ||
      statusCode === 408 ||
      statusCode === 429 ||
      (statusCode >= 500)
    );
  }

  private createEnvelope(
    baseType: "EventData" | "RequestData",
    name: string,
    properties: Attributes = {}
  ): TelemetryEnvelope {
    return {
      name: `Microsoft.ApplicationInsights.${baseType === "EventData" ? "Event" : "Request"}`,
      time: new Date().toISOString(),
      iKey: this.instrumentationKey,
      tags: {
        "ai.cloud.role": this.resource["service.name"],
        "ai.application.ver": this.resource["service.version"],
        "ai.cloud.roleInstance": this.resource["service.instance.id"]
      },
      data: {
        baseType,
        baseData: {
          ver: 2,
          name,
          properties: this.stringifyProperties(properties)
        }
      }
    };
  }

  private stringifyProperties(properties: Attributes): Record<string, string> {
    const result: Record<string, string> = {};
    for (const [name, value] of Object.entries(properties)) {
      if (value !== undefined) {
        result[name] = typeof value === "string" ? value : String(value);
      }
    }
    return result;
  }

  private getOperationContext(spanContext?: SpanContext): {
    traceId: string;
    spanId: string;
  } {
    return {
      traceId: spanContext?.traceId ?? randomBytes(16).toString("hex"),
      spanId: randomBytes(8).toString("hex")
    };
  }

  private parseConnectionString(connectionString: string): Record<string, string> {
    return Object.fromEntries(
      connectionString
        .split(";")
        .map(component => component.split("=", 2))
        .filter(component => component.length === 2)
    );
  }

  private formatDuration(durationInMilliseconds: number): string {
    const milliseconds = Math.max(0, durationInMilliseconds);
    const hours = Math.floor(milliseconds / 3_600_000);
    const minutes = Math.floor((milliseconds % 3_600_000) / 60_000);
    const seconds = Math.floor((milliseconds % 60_000) / 1000);
    const fraction = (milliseconds % 1000).toFixed(0).padStart(3, "0");
    return `${hours.toString().padStart(2, "0")}:${minutes
      .toString()
      .padStart(2, "0")}:${seconds
      .toString()
      .padStart(2, "0")}.${fraction}`;
  }

  private getRetryAfterMilliseconds(
    headers: HttpHeaders
  ): number | undefined {
    const milliseconds = headers.get("x-ms-retry-after-ms");
    if (milliseconds !== undefined) {
      const value = Number(milliseconds);
      if (Number.isFinite(value) && value >= 0) {
        return value;
      }
    }

    const retryAfter = headers.get("retry-after");
    if (retryAfter === undefined) {
      return undefined;
    }

    const seconds = Number(retryAfter);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return seconds * 1000;
    }

    const timestamp = Date.parse(retryAfter);
    return Number.isFinite(timestamp)
      ? Math.max(0, timestamp - Date.now())
      : undefined;
  }

  private async post(payload: string): Promise<IngestionResponse> {
    const body = await new Promise<Buffer>((resolve, reject) =>
      gzip(payload, (error, result) => (error ? reject(error) : resolve(result)))
    );

    return this.postToEndpoint(body, this.endpoint, 0);
  }

  private async postToEndpoint(
    body: Buffer,
    endpoint: URL,
    redirects: number
  ): Promise<IngestionResponse> {
    const request = createPipelineRequest({
      url: endpoint.toString(),
      method: "POST",
      headers: createHttpHeaders({
        "content-encoding": "gzip",
        "content-length": body.length.toString(),
        "content-type": "application/json"
      }),
      body,
      timeout: this.requestTimeoutMilliseconds,
      disableKeepAlive: true
    });

    let response;
    try {
      response = await this.pipeline.sendRequest(this.httpClient, request);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new IngestionError("Azure Monitor ingestion timed out");
      }
      throw error;
    }

    if (response.status === 307 || response.status === 308) {
      if (redirects >= MAX_REDIRECTS) {
        throw new IngestionError(
          `Azure Monitor ingestion exceeded ${MAX_REDIRECTS} redirects`,
          response.status
        );
      }
      const location = response.headers.get("location");
      if (!location) {
        throw new IngestionError(
          "Azure Monitor ingestion returned a redirect without a location",
          response.status
        );
      }
      let redirect: URL;
      try {
        redirect = new URL(location, endpoint);
      } catch (error) {
        throw new IngestionError(
          `Azure Monitor ingestion returned an invalid redirect: ${
            error instanceof Error ? error.message : String(error)
          }`,
          response.status
        );
      }
      if (
        redirect.protocol !== "https:" ||
        redirect.username.length > 0 ||
        redirect.password.length > 0
      ) {
        throw new IngestionError(
          "Azure Monitor ingestion redirected to a non-HTTPS endpoint",
          response.status
        );
      }
      this.endpoint = redirect;
      return this.postToEndpoint(body, redirect, redirects + 1);
    }

    if (response.status < 200 || response.status >= 300) {
      throw new IngestionError(
        `Azure Monitor ingestion failed with status ${response.status}`,
        response.status,
        this.getRetryAfterMilliseconds(response.headers)
      );
    }

    return {
      ...(response.bodyAsText ? JSON.parse(response.bodyAsText) : {}),
      retryAfterMilliseconds: this.getRetryAfterMilliseconds(response.headers)
    };
  }
}
