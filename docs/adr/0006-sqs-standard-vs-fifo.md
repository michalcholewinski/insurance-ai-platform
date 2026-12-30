# ADR-0006: Use Amazon SQS Standard Queues Instead of FIFO

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Implemented at infrastructure level in [sqs.tf](../../infrastructure/environments/demo/sqs.tf). No producer or consumer exists yet.

## Context

[ADR-0005](0005-asynchronous-ticket-processing.md) requires a durable buffer between submission and processing. The choice of transport determines what the consumer must tolerate, chiefly duplicates and reordering.

Each ticket is a self-contained request. Classifying one does not depend on the result of another, so processing order does not affect correctness. Order would matter if messages represented successive changes to the same ticket, but the MVP has no such messages.

## Decision Drivers

- Reliable delivery with little to operate
- Tolerance of bursts
- Low cost at small and irregular volume
- Simple integration with Lambda
- Correctness that does not rest on transport guarantees

## Considered Alternatives

| Criterion | SQS Standard | SQS FIFO | Amazon MSK / Kafka | Amazon EventBridge |
| --- | --- | --- | --- | --- |
| Delivery | At least once | Deduplicated sends within a 5-minute interval | At least once in typical consumers | At least once |
| Ordering | Best effort | Per message group | Per partition | Not guaranteed |
| Throughput | Very high | Lower, with quotas and message group design | High, with partition planning | High, subject to quotas |
| Cost model | Per request | Per request, at a higher rate | Cluster or serverless capacity charges | Per event |
| Operating effort | Low | Low, plus group and deduplication IDs | Highest | Low |
| Best suited to | Independent work items | Ordered work per entity | Replayable streams with many consumers | Routing events to many targets |

EventBridge routes events well but does not provide a backlog that a worker drains at its own pace. Kafka's replay and fan-out address needs the platform does not have.

### Why FIFO does not remove the need for idempotency

FIFO is the closest alternative, and its "exactly-once processing" label is easy to misread. It concerns the queue, not the side effects of the consumer:

- A repeated send with the same deduplication ID is suppressed only within the 5-minute interval.
- A message that is not deleted before its visibility timeout expires is delivered again.
- If a worker calls the model and crashes before deleting the message, the model is called again after redelivery.

FIFO would therefore reduce one source of duplicates while leaving the expensive one in place. The consumer would still need the mechanism in [ADR-0010](0010-lease-based-idempotency.md).

## Decision

Use SQS Standard queues for ticket processing. Treat duplicate and out-of-order delivery as normal conditions that every consumer must handle.

## Consequences

### Positive

- **Reliability:** correctness is enforced in the persistence layer, where the side effects are recorded.
- **Performance efficiency:** a slow ticket does not block others, as it could within a FIFO message group.
- **Cost efficiency:** no broker capacity is paid for while idle.
- **Maintainability:** there are no message groups or deduplication IDs to design.

### Negative

- Consumers cannot be deployed safely without idempotency.
- Duplicate deliveries can cause duplicate inference if protection fails, which has a direct token cost.
- Standard queues have no replay. Reprocessing needs the original input from another store.
- Later introduction of multi-message ticket workflows would need explicit version checks.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Duplicate delivery triggers duplicate inference | Lease and stored result, keyed by ticket ID | Proposed |
| A future update message overtakes an earlier one | Version number per ticket and conditional writes | Not needed for the MVP |
| Message exceeds the SQS size limit | Keep the payload small, and store large attachments in S3 with a reference | Proposed |
| Personal data in message bodies | Queue encryption is enabled. Limit consumers with IAM and avoid logging bodies | Partial |

## Validation

**Confirmed by inspection:** neither queue sets `fifo_queue`, so both are Standard queues.

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Send the same ticket twice, both concurrently and after completion | One stored result, with the number of model calls recorded |
| Process a shuffled set of independent tickets | The set of processed tickets and their stored states match the ordered run |
| Terminate a worker between inference and message deletion | Behavior matches the failure matrix in ADR-0010 |

Model output can vary between runs, so the second test compares processing outcomes, not generated text.

## Reconsideration Criteria

- Messages for the same ticket must be applied in sequence, and version checks prove insufficient. Evaluate FIFO with the ticket ID as message group.
- Several independent consumers need the same events. Add SNS or EventBridge in front of the queues.
- Replay of a long event history becomes a requirement. Evaluate a streaming platform.

## References

- [Amazon SQS standard queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/standard-queues.html)
- [Exactly-once processing in Amazon SQS FIFO queues](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/FIFO-queues-exactly-once-processing.html)
- [Amazon SQS visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html)
- [What is Amazon MSK?](https://docs.aws.amazon.com/msk/latest/developerguide/what-is-msk.html)
- [What is Amazon EventBridge?](https://docs.aws.amazon.com/eventbridge/latest/userguide/eb-what-is.html)
