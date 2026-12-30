# ADR-0007: Implement Retry and Dead-Letter Queue Strategies

## Status

**Decision:** Accepted for the queue topology. The application-level retry behavior and the final receive count are Proposed.

**Date:** 2026-12-30

**Implementation:** Partial. The queues and redrive policy are defined in [sqs.tf](../../infrastructure/environments/demo/sqs.tf). There is no worker, event source mapping, alarm or redrive procedure.

## Context

Ticket processing can fail for reasons that call for different responses. Throttling usually passes with time, while a malformed message will fail on every attempt. Retrying is not free either: each attempt that reaches the model may consume tokens.

## Decision Drivers

- Recover from transient failures without manual work
- Isolate messages that cannot succeed
- Bound the cost of repeated inference
- Preserve failed messages long enough to investigate
- Keep technical failures apart from cases that need human judgment

## Considered Alternatives

| Option | Strengths | Weaknesses in this context |
| --- | --- | --- |
| No DLQ, retry until retention expires | Simplest | Poison messages consume capacity and tokens for days, then disappear |
| Retries only inside the worker | Fine control of backoff | Lost on a crash, and billed as Lambda time while waiting |
| Retries only through SQS | Survives crashes | Coarse timing, and every failure repeats the whole attempt |
| Short in-process retries, then SQS redelivery, then a DLQ | Fits both brief and long failures | Attempts multiply and need an explicit budget |

## Decision

Use layered retries with a dead-letter queue as the final stop.

### Current queue configuration

| Setting | Main queue | DLQ | Purpose |
| --- | --- | --- | --- |
| Visibility timeout | 180 s | Default | Hides an in-flight message from other consumers |
| Message retention | 345,600 s (4 days) | 1,209,600 s (14 days) | Outage tolerance and time to investigate |
| Receive wait time | 20 s | Default | Long polling, to avoid empty responses |
| Maximum receive count | 3 | Not applicable | Attempts before the message moves to the DLQ |
| Encryption | SQS managed | SQS managed | Protection at rest |
| Redrive permission | Not applicable | `byQueue`, main queue only | Prevents other queues from using this DLQ |

For Standard queues, moving a message to the DLQ keeps its original enqueue timestamp. A message that spent three days in the main queue has about 11 days left in the DLQ, not 14.

### Proposed application behavior

| Failure | Examples | Response |
| --- | --- | --- |
| Transient | Throttling, timeouts, temporary service errors | At most one or two in-process retries using exponential backoff with full jitter, then return the message to SQS |
| Permanent | Invalid message schema, unsupported version | Acquire the lease, record `FAILED` without calling the model, then acknowledge. If no valid ticket ID can be read, leave the message to reach the DLQ |
| Invalid model output | Response does not match the schema | One repair call if the inference budget allows, then route to human review |
| Uncertain but valid output | Ambiguous or critical ticket | Complete normally with `humanReviewRequired: true` |

The last case is a business outcome, not a failure. **Human review belongs in the ticket workflow, and the DLQ belongs to operators.** Using the DLQ as a review queue would hide urgent customer cases among technical faults.

### Retry budget

Three counts are easily confused, and none can stand in for another:

| Count | Increases when | Maintained by | Suitable for |
| --- | --- | --- | --- |
| SQS receive count | The message is received, including lease conflicts and failures before inference | SQS, as `ApproximateReceiveCount` | Deciding when a message moves to the DLQ |
| Processing attempts | A worker acquires the lease | Ticket record | Diagnosing crashes and repeated failures |
| Inference attempts | A model request is about to be sent | Ticket record | Limiting model calls per ticket |

One delivery may cause no inference, and another may cause several. If each delivery can send `n` requests, three receives allow up to `3 x n`, and a manual redrive starts a new series. `maxReceiveCount` is therefore not a cost control.

The proposal is a **persistent inference attempt budget** on the ticket record:

- The worker reserves an attempt with a conditional write **before** each model request, including repair calls. [ADR-0010](0010-lease-based-idempotency.md) defines the write.
- The count survives crashes, redelivery and redrive. Only an explicit operator action may raise the limit.
- When the budget is exhausted, the ticket becomes `FAILED` with a specific reason, and the message is acknowledged.
- SDK retries are invisible to the application. Set the Bedrock client to one attempt in total, so every request is reserved individually. If SDK retries stay enabled, reserve the configured maximum. AWS SDKs commonly default to three attempts.
- A timeout or lost connection is ambiguous: the provider may have processed and billed the request. It counts as used.
- A crash after reservation but before sending also uses an attempt. The count may overstate actual requests, which is the safe direction for cost.

An illustrative limit is 3 per ticket, to be set from measured failure rates. Counting explicit throttling rejections protects the bound but could exhaust tickets during a long throttling event. Whether to return those attempts to the budget is an open question.

The budget limits requests per ticket ID. It does not limit tokens per request, and it cannot detect the same content submitted under another ID.

### Timeout budget

AWS recommends a visibility timeout of at least six times the function timeout, plus the batching window. With 180 seconds and no batching window, the worker timeout should be at most 30 seconds. **This cannot be verified yet because no Lambda configuration exists.** If inference needs longer, increase the visibility timeout and the lease duration in [ADR-0010](0010-lease-based-idempotency.md) together.

### Maximum receive count

AWS recommends at least 5 for queues that feed Lambda, because receives can be used up by throttling rather than by processing failures. The current value of 3 limits inference cost but leaves less tolerance. The recommendation is to raise it to 5 when the worker is introduced and to control inference cost through the lease and the persistent inference budget instead.

### Partial batches

Start with a batch size of 1, so one ticket cannot cause others to be repeated. If batching is adopted later, enable `ReportBatchItemFailures`. Lambda does not apply its own backoff when a function returns such a response, so the worker or the concurrency limit must then control the pace during throttling.

## Consequences

### Positive

- **Reliability:** transient faults recover without the caller's involvement.
- **Cost efficiency:** queue deliveries are limited today, and the proposed budget would also limit model requests.
- **Operability:** failed messages stay available for diagnosis.

### Negative

- After a crash, a ticket waits for the rest of the visibility timeout, up to three minutes with current settings.
- Several timeouts have to be changed together.
- Without monitoring, a DLQ only turns a visible failure into a silent one.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Retries worsen model throttling | Backoff with jitter and a maximum concurrency setting | Proposed |
| DLQ messages expire unnoticed | Alarm when the DLQ is not empty, with an owner and a runbook | Proposed |
| Ticket remains `PROCESSING` after its message reaches the DLQ | A DLQ handler or reconciliation job records `FAILED`, but only if no worker holds a valid lease ([ADR-0010](0010-lease-based-idempotency.md)) | Proposed |
| Redrive repeats the original failure | Fix the cause first, redrive a small sample, limit the rate | Proposed |
| Redrive repeats completed work | Idempotency check before inference | Proposed |
| Redriven message is ignored because its ticket is `FAILED` | Reopen the ticket first, as described in [ADR-0010](0010-lease-based-idempotency.md) | Proposed |

## Validation

**Confirmed by inspection:** the configuration table matches Terraform.

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Submit a malformed message | `FAILED` recorded, with no model call |
| Inject throttling for a fixed period | Tickets recover, and inference attempts per ticket stay within the persistent budget across redeliveries |
| Fail every attempt | Message reaches the DLQ after the configured number of receives, and the alarm fires |
| Terminate the worker mid-invocation | Message reappears after the visibility timeout and completes |
| Reopen a failed ticket and redrive its message | Completes once, with no duplicate result |

## Reconsideration Criteria

- Measured p99 processing time exceeds half of the worker timeout.
- More than an agreed share of DLQ messages would have succeeded with another attempt.
- Different failure types need delays longer than the visibility timeout allows. Evaluate a delayed retry queue or Step Functions.

## References

- [Configuring an SQS queue for Lambda](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-configure.html)
- [Handling errors for an SQS event source in Lambda](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-errorhandling.html)
- [Amazon SQS dead-letter queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-dead-letter-queues.html)
- [Configure a dead-letter queue redrive](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-configure-dead-letter-queue-redrive.html)
- [Short and long polling](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-short-and-long-polling.html)
- [Amazon SQS ReceiveMessage](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/APIReference/API_ReceiveMessage.html)
- [AWS SDK retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)
- [Timeouts, retries and backoff with jitter](https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/)
