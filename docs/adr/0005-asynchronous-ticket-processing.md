# ADR-0005: Adopt Asynchronous Ticket Processing

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Partial. The [queues](../../infrastructure/environments/demo/sqs.tf) are defined. The submission API, worker and status endpoint are not implemented.

## Context

Model inference is slow and variable compared with a typical API call, and it is subject to provider quotas. Ticket triage does not need an answer within the same HTTP request: a ticket is reviewed by a person later.

Coupling the caller to inference would expose it to every model delay, throttle and outage. It would also tie request duration to API Gateway limits. HTTP APIs, for example, have a maximum integration timeout of 30 seconds that cannot be raised.

## Decision Drivers

- Accepted tickets must survive model unavailability
- Submission latency must be independent of inference latency
- Calls to the model must stay within quota
- Failures must be retried without involving the caller
- The first release should have few moving parts

## Considered Alternatives

| Criterion | Synchronous API to LLM | Queue-based processing | Step Functions |
| --- | --- | --- | --- |
| Submission latency | Includes inference | Validation and enqueue only | Validation and start of execution |
| Model throttling | Reaches the caller | Absorbed as queue delay | Handled by per-state retries |
| Buffering | None | Built in | Not a natural backlog; admission needs extra design |
| Result delivery | In the response | Polling or notification | Polling or notification |
| Workflow visibility | Request logs | Must be built through correlation | Built-in execution history |
| Complexity | Lowest | Moderate | Moderate to high, depending on the workflow |

Synchronous processing is simplest and would suit an interactive assistant that streams its answer. Step Functions is attractive for multi-step workflows, but the MVP has one meaningful step. The two approaches can be combined later, with SQS as the buffer in front of a state machine.

## Decision

Accept tickets through an API that validates the request, enqueues it and returns `202 Accepted` with a ticket identifier. A worker processes the queue at a controlled concurrency, and clients read the outcome from a status endpoint.

`202` means that the request was durably enqueued. It does not mean that the ticket was processed or will succeed. The API must return it only after SQS confirms the send. If a transactional outbox is adopted, the equivalent point is the commit of the ticket and its outbox entry.

Two latencies are tracked separately:

| Measure | Covers | Mainly driven by |
| --- | --- | --- |
| API response latency | Request received to `202` returned | Validation, cold start, SQS send |
| End-to-end latency | Request received to result stored | Queue wait, inference, retries, concurrency limit |

A fast API can hide a growing backlog, so good API latency alone is not evidence of a healthy system.

## Consequences

### Positive

- **Reliability:** a model outage delays tickets instead of rejecting them, within the four-day queue retention.
- **Performance efficiency:** bursts are absorbed, and submission stays responsive.
- **Cost efficiency:** a concurrency limit restricts the rate of inference spend, although not the total.

### Negative

- Clients must handle eventual consistency and poll for results.
- Under sustained overload, waiting time grows without the caller seeing an error.
- Tracing a ticket needs a correlation identifier carried through the API, queue, worker and model call.
- At-least-once delivery makes idempotency mandatory ([ADR-0010](0010-lease-based-idempotency.md)).

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Workers exceed Bedrock request or token quotas | Maximum concurrency on the event source mapping, sized from measured tokens per ticket | Proposed |
| Arrival rate stays above processing rate | Alarm on age of the oldest message; reject or defer submissions beyond an agreed backlog | Proposed |
| Urgent tickets wait behind routine ones | Rule-based screening at submission and a separate priority queue if measurements justify it | Open question |
| Status request arrives before the worker has created a record, or a ticket is recorded but never enqueued | See the open question below | Open question |
| A client retries after a lost response and creates a second ticket | Accept a client idempotency key and derive the ticket identifier from it | Proposed |

### Open question: initial record and dual write

In the README flow, only the worker writes to DynamoDB, so a client that polls straight after `202` may find no record. Writing a `RECEIVED` record at submission solves this, but the API must then update DynamoDB and SQS, which share no transaction. Either write can succeed without the other:

| Order | Failure | Result | Recovery |
| --- | --- | --- | --- |
| Record, then send | Send fails, or the API crashes before it | `RECEIVED` record with no message; the ticket is stranded | Reconciliation, or a client retry with the same idempotency key |
| Record, then send | Send succeeds but the response is lost | Message exists, API cannot tell | Send again; the consumer tolerates the duplicate |
| Send, then record | Record write fails | Message exists with no record; status is temporarily unknown | Worker creates the record when it acquires the lease |
| Send, then record | Worker runs before the API writes | Late API write could reset newer state | Create `RECEIVED` only if the item does not exist |

Whichever order is used, creation must be conditional on `attribute_not_exists(ticketId)`. A repeated request with the same `inputHash` returns the existing ticket. One with a different hash is rejected with `409 Conflict` ([ADR-0010](0010-lease-based-idempotency.md)).

Two approaches can close the stranded-ticket gap:

| Criterion | Record first, with reconciliation | Transactional outbox with DynamoDB Streams |
| --- | --- | --- |
| Mechanism | API writes and sends. A scheduled job resends tickets that stay `RECEIVED` too long | API commits only to DynamoDB. A stream consumer sends to SQS |
| Atomic acceptance | No, the gap is repaired later | Yes, the intent to send is committed with the ticket |
| Recovery delay | Age threshold plus job interval | Normally short; retries while the stream record is retained |
| Data required | Payload or a durable reference, plus an efficient way to find old `RECEIVED` records, such as a sparse index | Payload or reference in the item or outbox entry; stream enabled |
| Duplicates | Possible | Possible, because Lambda processes stream records at least once |
| Main failure risk | Job stops running unnoticed | Consumer blocked for longer than the 24-hour stream retention |
| Added components | Schedule, function, index | Stream, function, failure destination |

The new ticket item can act as the outbox entry if the consumer reacts only to inserts. A separate outbox item, written with `TransactWriteItems`, is clearer when one change produces several events. An outbox still needs a reconciliation check for outages beyond stream retention.

Reconciliation has fewer moving parts on the normal path, while the outbox gives a stronger acceptance guarantee. **The choice remains open.** It depends on the tolerable recovery delay and must be settled before the API contract is fixed. The alternative of writing no initial record remains possible if the status endpoint can return "accepted or unknown". Neither a stream nor an index is configured today.

## Validation

Nothing in this section has been executed.

| Experiment | Measure | Pass criterion |
| --- | --- | --- |
| Synchronous versus asynchronous processing under the same load | API latency, end-to-end latency, throughput, error rate | Asynchronous API latency does not follow injected model delay |
| Burst above worker capacity | Queue depth, age of oldest message, time to drain | No accepted ticket is lost, and the backlog drains |
| Concurrency sweep | Model throttling rate, throughput | A limit is chosen that keeps throttling below an agreed threshold |
| Fail the API between the record write and the send | Stranded tickets, time to recovery | Every accepted ticket is eventually enqueued within the agreed delay |
| Model unavailable for 10 minutes | Tickets completed after recovery, DLQ count | Outcome matches the retry budget in ADR-0007 |

## Reconsideration Criteria

- Users need results during an interactive session. Add a streaming path beside the queue.
- Processing grows into several steps with branching, compensation or human approval. Evaluate Step Functions.
- Polling becomes a significant share of API traffic. Evaluate callbacks or WebSocket notifications.

## References

- [Project README: Processing Flow](../../README.md#processing-flow)
- [Quotas for API Gateway HTTP APIs](https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-quotas.html)
- [Lambda scaling behavior for SQS event sources](https://docs.aws.amazon.com/lambda/latest/dg/services-sqs-scaling.html)
- [Amazon Bedrock quotas](https://docs.aws.amazon.com/bedrock/latest/userguide/quotas.html)
- [Transactional outbox pattern](https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/transactional-outbox.html)
- [Change data capture for DynamoDB Streams](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Streams.html)
- [Using Lambda with DynamoDB Streams](https://docs.aws.amazon.com/lambda/latest/dg/with-ddb.html)
- [What is AWS Step Functions?](https://docs.aws.amazon.com/step-functions/latest/dg/welcome.html)
