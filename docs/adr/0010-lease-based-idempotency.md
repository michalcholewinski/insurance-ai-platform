# ADR-0010: Implement Lease-Based Idempotency

## Status

**Decision:** Proposed

**Date:** 2026-12-30

**Implementation:** Not complete. The supporting table is deployed from [dynamodb.tf](../../infrastructure/environments/demo/dynamodb.tf), and basic lease acquisition and stale writer rejection were validated manually with the AWS CLI. No worker code exists, and Lambda integration is pending.

## Context

SQS Standard delivers at least once ([ADR-0006](0006-sqs-standard-vs-fifo.md)), so two workers can receive the same ticket, at the same time or minutes apart. Each unnecessary model call costs tokens, uses quota and may return a different answer.

A simple "already processed" flag is not enough. If it is set before inference, a crash loses the ticket. If it is set afterwards, concurrent workers both call the model. The design needs temporary ownership that expires when a worker disappears.

## Decision Drivers

- No accepted ticket is lost because a worker crashed
- Concurrent duplicates should not cause concurrent inference in normal operation
- A late worker must not overwrite a newer result
- No additional infrastructure
- Honest, testable limits on what is guaranteed

## Considered Alternatives

| Option | Concurrent duplicates | Crash recovery | Main limitation |
| --- | --- | --- | --- |
| Processed-message flag | Not prevented if written after the work | Ticket lost if written before the work | Cannot represent work in progress |
| Optimistic version locking alone | Detected only at the final write | Good | Both workers have already paid for inference |
| Distributed lock in Valkey | Prevented while the lock holds | Through key expiry | Extra infrastructure, and lock and result live in different stores |
| SQS FIFO deduplication | Reduced at the queue | Redelivers after visibility timeout | Covers sends within 5 minutes, not consumer side effects |
| Powertools for AWS Lambda idempotency | Prevented through an in-progress record | Through in-progress expiry | Separate idempotency record, less control over domain states and fencing |
| **DynamoDB lease** | Prevented while the lease is valid | Through lease expiry | Custom logic that must be tested thoroughly |

Powertools is the closest alternative. It is maintained, supports DynamoDB and also stores results. A custom lease is proposed because ticket state, ownership and result can then change in one atomic write, and because ownership can be checked explicitly on completion. The cost is owning concurrency code. A short spike should compare both before this ADR is accepted.

## Decision

Use `ticketId` as the idempotency key, and make each worker acquire an expiring lease on the ticket record before it calls the model.

### Record

| Attribute | Purpose |
| --- | --- |
| `ticketId` | Partition key and idempotency key |
| `inputHash` | SHA-256 of the canonical ticket payload, set once and never changed |
| `status` | `PROCESSING`, `COMPLETED` or `FAILED`, plus `RECEIVED` if the API creates the record |
| `lockOwner` | Unique ID generated for each processing attempt |
| `lockedUntil` | Lease expiry, as epoch time |
| `leaseVersion` | Counter increased whenever ownership changes, used as the fencing token |
| `processingAttempts` | Number of successful lease acquisitions |
| `inferenceAttempts` | Number of model requests reserved |
| `result`, `modelId`, `promptVersion` | Outcome and its provenance |

`RECEIVED` depends on the open question in [ADR-0005](0005-asynchronous-ticket-processing.md). `COMPLETED` and `FAILED` are terminal for automatic processing. `FAILED` means a permanent failure or an exhausted budget.

The hash must cover only business content, in a versioned canonical form. Timestamps and trace identifiers would make identical retries look different.

The expressions below are simplified. Real code needs aliases for reserved words such as `status`.

### Atomic acquisition

```text
UpdateItem  Key: ticketId
Condition:  attribute_not_exists(ticketId)
            OR (inputHash = :inputHash
                AND (status = RECEIVED
                     OR (status = PROCESSING AND lockedUntil < :now)))
Update:     SET status = PROCESSING,
                inputHash = if_not_exists(inputHash, :inputHash),
                lockOwner = :attemptId, lockedUntil = :now + :lease,
                inferenceAttempts = if_not_exists(inferenceAttempts, :zero)
            ADD leaseVersion 1, processingAttempts 1
```

DynamoDB evaluates the condition and applies the update atomically, so only one of several competing workers succeeds. If the API always creates the record first, remove the `attribute_not_exists` branch, so that a message without a record is treated as an anomaly.

If the condition fails, request the existing item in the response with `ReturnValuesOnConditionCheckFailure` and evaluate it **in this order**:

| Order | Existing item | Worker action |
| --- | --- | --- |
| 1 | `inputHash` differs, in **any** state | Reject as a payload mismatch |
| 2 | `lockOwner` is this attempt's ID | Continue: an earlier write succeeded but its response was lost |
| 3 | `COMPLETED` or `FAILED` | Acknowledge the message; do not call the model |
| 4 | Anything else, normally `PROCESSING` with a valid lease | Do **not** acknowledge; let SQS redeliver |

The last rule matters. If the duplicate were acknowledged and the lease holder then crashed, no message might remain to trigger recovery.

### Payload mismatch

Reusing a ticket ID with different content is an error, not a duplicate. The hash is checked before the status, so a completed ticket cannot make a different payload look successfully processed.

- **At the API:** return `409 Conflict`, and do not enqueue the request or return the stored result.
- **At the worker:** do not call the model and do not change the existing record. Send the message to the DLQ with a `PAYLOAD_MISMATCH` reason, and acknowledge the original only after that send succeeds. Emit a metric and log the ticket ID and hashes, but not the content.

### Ownership rules

Every worker write after acquisition uses the same ownership condition:

```text
OWNED := status = PROCESSING AND lockOwner = :attemptId AND leaseVersion = :myVersion
```

| Transition | Actor | Condition | Effect |
| --- | --- | --- | --- |
| Create `RECEIVED` | API | `attribute_not_exists(ticketId)` | Set `inputHash` |
| Acquire | Worker | As above | New owner and version |
| Reserve inference | Lease owner | `OWNED AND lockedUntil > :now AND inferenceAttempts < :max` | `ADD inferenceAttempts 1` |
| Release after a transient error | Lease owner | `OWNED` | Stay `PROCESSING`, set `lockedUntil` to zero, remove `lockOwner` |
| Complete | Lease owner | `OWNED` | `COMPLETED`, store result, remove lease attributes |
| Fail permanently | Lease owner | `OWNED` | `FAILED` with reason, remove lease attributes |
| Fail after DLQ transfer | DLQ handler | `inputHash = :inputHash AND (status = RECEIVED OR (status = PROCESSING AND lockedUntil < :now))` | `FAILED` with reason, remove lease attributes, `ADD leaseVersion 1` |
| Reopen before redrive | Operator | `status = FAILED AND inputHash = :inputHash AND leaseVersion = :observed` | `PROCESSING` with `lockedUntil` zero, `ADD leaseVersion 1`, optional explicit budget increase |

A failed ownership condition means the worker must make no further changes. It re-reads the record with strong consistency, and acknowledges only if the hash matches and the state is terminal.

A worker that paused beyond its lease and was replaced therefore cannot complete, fail or release the ticket. Completion deliberately ignores `lockedUntil`: if the lease has expired but nobody has taken over, saving a result that has already been paid for is safe and useful.

This applies optimistic locking at every transition, while the lease avoids most wasted work beforehand. The fencing token protects DynamoDB only. Bedrock does not know about it, so a stale worker's model call can be ignored but not undone.

**DLQ handler.** A message can reach the DLQ while another delivery of the same ticket is still being processed. The condition above prevents the handler from failing a ticket whose lease is valid. In that case it must leave the message unacknowledged and check again after the lease expires. The hash check also stops a mismatched message from failing the legitimate ticket. Before acknowledging any DLQ message, the handler must keep its payload and reason in durable storage. Otherwise nothing would remain to investigate or redrive.

**Redrive.** `FAILED` is terminal, so a redriven message would be acknowledged without being processed unless an operator reopens the ticket first.

### Inference attempt budget

[ADR-0007](0007-retry-and-dead-letter-queues.md) explains why SQS receives, processing attempts and inference attempts must be counted separately. The reservation above is made before every model request. If it fails because the budget is exhausted, the owner records `FAILED` with the reason `INFERENCE_BUDGET_EXHAUSTED`.

Reservations are never returned after an ambiguous outcome, such as a timeout. A reservation whose own response was lost may be counted twice when the SDK retries it. Both cases overstate usage and so preserve the limit. With SDK retries disabled for inference, the number of requests sent for a ticket cannot exceed its reservations. The number of billed requests may be lower.

### Timing

Let `T` be the function timeout, `L` the lease and `V` the visibility timeout:

- `L > T`, so a lease normally outlives the invocation that holds it.
- `T + L < V`, so a crashed attempt's lease has expired when SQS redelivers, even if it was acquired late in the invocation.

An illustrative starting point is `T = 30 s`, `L = 60 s` and the configured `V = 180 s`. These values have not been tested. The margins must also cover clock differences between execution environments, because `lockedUntil` is compared with the worker's own clock.

### Lease expiry is not DynamoDB TTL

DynamoDB TTL deletes expired items in the background, typically within a few days. It cannot release a lease on time. Lease expiry is a comparison made during acquisition. TTL may be added separately for data retention, using a different attribute, and it must outlast the DLQ retention and any redrive period. Otherwise a redriven message would look like a new ticket.

### Processing and crash recovery

```mermaid
sequenceDiagram
    participant Q as SQS
    participant A as Worker A
    participant B as Worker B
    participant D as DynamoDB
    participant M as Bedrock

    rect rgb(235, 245, 235)
    Note over Q,M: Successful processing
    Q->>A: Deliver ticket 1
    A->>D: Acquire lease if hash matches (version 1)
    D-->>A: Acquired
    A->>D: Reserve inference attempt 1
    D-->>A: Reserved
    A->>M: Invoke model
    M-->>A: Result
    A->>D: Complete if owner and version match
    D-->>A: Stored
    A->>Q: Acknowledge
    end

    rect rgb(250, 238, 235)
    Note over Q,M: Crash and recovery
    Q->>A: Deliver ticket 2
    A->>D: Acquire lease if hash matches (version 1)
    D-->>A: Acquired
    A->>D: Reserve inference attempt 1
    D-->>A: Reserved
    A->>M: Invoke model
    M-->>A: Result
    Note over A: Crash before the result is stored
    Note over Q,D: Lease expires, then visibility timeout ends
    Q->>B: Redeliver ticket 2
    B->>D: Acquire expired lease if hash matches (version 2)
    D-->>B: Acquired
    B->>D: Reserve inference attempt 2
    D-->>B: Reserved
    B->>M: Invoke model again (duplicate cost)
    M-->>B: Result
    B->>D: Complete if owner and version match
    D-->>B: Stored
    B->>Q: Acknowledge
    end
```

### The unavoidable failure window

Between receiving a model response and storing it, the result exists only in the worker's memory. If the worker fails in that interval, the inference has been paid for and nothing records it. The next worker has to call the model again if the inference budget allows it.

No ordering of these steps closes the window, because the model call and the DynamoDB write cannot share a transaction. The design makes the window small and its effect harmless: at most one stored result, with a possible duplicate charge. **It does not guarantee exactly-once model invocation.**

### Failure scenarios

| Scenario | Outcome | Duplicate inference? |
| --- | --- | --- |
| Duplicate arrives after completion | Acknowledged, stored result kept | No |
| Duplicate arrives during a valid lease | Not acknowledged, checked again after redelivery | No |
| Crash before the model call | Lease expires, next delivery continues; a reservation may have been used | No |
| Crash during the model call | Lease expires, next delivery calls again | Possible |
| Crash after the response, before the write | Lease expires, next delivery calls again | Yes |
| Crash after the write, before acknowledgment | Redelivery finds `COMPLETED` | No |
| Completion write times out with unknown result | Strongly consistent read, then retry the write if still owner | No, if resolved in the same invocation |
| Slow worker is replaced, then finishes | Its write is rejected by the fencing check | Yes |
| Transient model error | Lease released if still owner, message returned to SQS | Depends on whether the provider processed the request |
| Model request times out | Attempt counted as used, retry only within the budget | Possible |
| Same ticket ID with different content, including after completion | Rejected as a mismatch, existing record unchanged | No |
| Inference budget exhausted | Owner records `FAILED`, message acknowledged | No further automatic calls |
| DynamoDB unavailable at acquisition | Model not called, message returned to SQS | No |
| Receive count exhausted, no valid lease | Message moves to the DLQ, handler records `FAILED` | No further automatic calls |
| Receive count exhausted while a worker holds a valid lease | Handler's write is rejected and it checks again later; the worker can still complete | No |

## Consequences

### Positive

- **Reliability:** a crashed worker delays a ticket but does not strand it while deliveries remain.
- **Cost efficiency:** most duplicates stop before inference.
- **Maintainability:** one record holds ownership, state and result.

### Negative

- A successfully processed ticket needs at least three conditional writes: acquire, reserve and complete.
- Timeouts, lease and visibility form a coupled configuration.
- A delivery that meets a valid lease still increases the SQS receive count. With a maximum of 3, this can send a healthy ticket's message to the DLQ.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Lease shorter than processing time | Derive `L` from `T`, and fail startup if the timing rules are broken | Proposed |
| Receives used up by lease conflicts | Raise the maximum receive count to 5, as recommended in [ADR-0007](0007-retry-and-dead-letter-queues.md) | Proposed |
| Record stuck in `PROCESSING` after DLQ transfer | DLQ handler that records `FAILED` only when no valid lease exists | Proposed |
| New ticket ID generated when a client retries | Client idempotency key at the API. The lease cannot detect this case | Proposed |
| Same ID with different content | `inputHash` in the acquisition condition, checked before status on failure | Proposed |
| Equivalent payloads produce different hashes | Versioned canonical form, tested with shared examples at the API and worker | Proposed |
| SDK retries bypass the inference budget | One total attempt configured on the Bedrock client, verified by a test | Proposed |

## Validation

### Executed experiments

Both experiments ran on 2026-12-30 against the deployed `insurance-ai-demo-tickets` table. Commands and details are in the [experiment report](../experiments/2026-12-30-dynamodb-lease-idempotency.md).

| Experiment | Observed | Result |
| --- | --- | --- |
| 1. Concurrent lease acquisition | Worker A acquired the lease. Worker B received `ConditionalCheckFailedException`. The record showed `PROCESSING`, `lockOwner` `worker-A` and `leaseVersion` 1 | **PASS** |
| 2. Lease expiration and stale writer protection | After worker A's lease expired, worker B acquired the ticket and `leaseVersion` rose from 1 to 2. Worker A's write with version 1 was rejected with `ConditionalCheckFailedException`. Worker B stored its result with version 2, leaving the record `COMPLETED` with "Result from Worker B" | **PASS** |

Each mechanism contributed differently:

- **Atomic conditional writes** let DynamoDB choose one owner, with no gap between checking and writing.
- **The expiring lease** let worker B take over without cooperation from worker A.
- **Ownership and state checks** limited completion to the current owner of a ticket still in `PROCESSING`.
- **The fencing token** distinguished the new lease from the old one.

**Limitations**

- Workers were simulated with AWS CLI commands, not Lambda invocations, and no real LLM call was made.
- The stale writer test validates the combined ownership, state and version check. Worker A's owner ID alone would have failed the condition, so the fencing token was not tested in isolation.
- The results do not establish exactly-once LLM invocation. The failure window described above remains.
- Load, application-level retries, `inputHash` validation and crash recovery still need implementation and validation.
- Duplicate delivery after completion has not been tested.

### Proposed experiments

None of the following has been executed. Tests that involve a worker should count model calls through a stub.

| Experiment | Pass criterion |
| --- | --- |
| Stale `leaseVersion` with an unchanged `lockOwner` | Write rejected because of the version alone |
| Duplicate delivery after completion | Message acknowledged, no model call, stored result unchanged |
| 50 concurrent deliveries of one ticket | One acquisition succeeds, one model call, one result |
| Crash injected at each step of the matrix | Observed outcome matches the matrix |
| Lambda worker paused beyond its lease and replaced | Late complete, fail and release writes are all rejected |
| Different payload sent for a `PROCESSING`, `COMPLETED` and `FAILED` ticket | Rejected each time, with no model call and no change to the record |
| DLQ handler runs during a valid lease | Ticket is not marked `FAILED`, and the worker completes |
| Repeated crashes after reservation | Model requests never exceed the configured budget |
| Clock offset of several seconds | No early takeover within the configured margin |
| Normal load over the synthetic dataset | Duplicate inference rate measured and reported |

## Reconsideration Criteria

- The spike shows that Powertools covers the required states and stale-writer protection with less code.
- Processing exceeds the Lambda limit or needs lease renewal by heartbeat. Evaluate Step Functions.
- The model provider supports idempotency keys for inference, which would allow the failure window to be narrowed.

## References

- [DynamoDB condition expressions and conditional writes](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)
- [DynamoDB condition expression examples](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Expressions.ConditionExpressions.html)
- [AWS SDK retry behavior](https://docs.aws.amazon.com/sdkref/latest/guide/feature-retry-behavior.html)
- [DynamoDB Time to Live](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)
- [Amazon SQS visibility timeout](https://docs.aws.amazon.com/AWSSimpleQueueService/latest/SQSDeveloperGuide/sqs-visibility-timeout.html)
- [Powertools for AWS Lambda (TypeScript): Idempotency](https://docs.aws.amazon.com/powertools/typescript/latest/features/idempotency/)
- [Making retries safe with idempotent APIs](https://aws.amazon.com/builders-library/making-retries-safe-with-idempotent-APIs/)
