# ADR-0011: Persist LLM Results Instead of Introducing a Dedicated Cache

## Status

**Decision:** Proposed

**Date:** 2026-12-30

**Implementation:** Not started. The table is deployed from [dynamodb.tf](../../infrastructure/environments/demo/dynamodb.tf), but no application code writes results to it.

## Context

Model calls are likely to be the most expensive and slowest step in the pipeline, so avoiding unnecessary ones is worthwhile. Several mechanisms are loosely called "caching", but they answer different questions:

| Mechanism | Question it answers | Avoids a model call? | In scope |
| --- | --- | --- | --- |
| Idempotency | Has this ticket already been handled? | For repeats of the same ticket | [ADR-0010](0010-lease-based-idempotency.md) |
| Result persistence | What was the outcome for this ticket? | Indirectly, by supporting idempotency | This ADR |
| Response caching | Has this exact input been answered before? | For identical inputs across tickets | Not adopted |
| Prompt caching | Has the provider already processed this prompt prefix? | No, it reduces input processing cost and latency | Evaluate later |
| Semantic caching | Has a similar input been answered before? | For inputs judged similar enough | Rejected for triage |

The result is a business record that reviewers will act on. A cache entry can be evicted without consequence, but a business record cannot.

## Decision Drivers

- Results must be durable and auditable
- Redelivered messages should not repeat completed inference
- No reuse of one customer's result for another
- Infrastructure justified by measurements

## Considered Alternatives

| Option | Strengths | Weaknesses in this context |
| --- | --- | --- |
| No persistence | Simplest | No status endpoint, and every redelivery repeats inference |
| **Results in DynamoDB** | Durable, atomic with ticket state, already in the design | Not optimized for reuse across tickets |
| ElastiCache with Valkey | Very low latency, rich expiry | Extra cost, networking and consistency concerns, and still needs a durable store |
| In-memory cache in Lambda | No infrastructure | Per environment, lost unpredictably, no use for coordination |
| Provider prompt caching | Can cut cost and latency for long shared prefixes | Still invokes the model; depends on model support, minimum prefix length and expiry |

Valkey would sit in front of a DynamoDB read that is already fast compared with inference. Its real value would be response caching, and free-text tickets rarely repeat exactly.

Semantic caching carries a specific danger here. "Water was leaking" and "water is still leaking" are close in meaning but may need different priorities. Returning a similar ticket's result could misroute an urgent case or expose another customer's data.

## Decision

Persist each validated result in the ticket's DynamoDB record, in the same conditional write that marks it `COMPLETED`. Do not introduce a dedicated cache for the MVP.

- Store the model ID, prompt version, schema version, token usage and completion time with the result.
- Store exactly one result per ticket and treat it as immutable once completed. The MVP does not support re-analysis of a completed ticket.
- Evaluation runs must bypass stored results and write their output outside the ticket record. Otherwise they would measure old output or conflict with the one-result rule.

Immutability avoids most cache invalidation. A new prompt version does not make an old result wrong, because it remains the accurate record of what was produced at the time.

### Future extension: versioned re-analysis

The table in [ADR-0008](0008-dynamodb-persistence.md) has `ticketId` as its only key, so it holds one item per ticket. Keeping several immutable analyses requires a change to the data model, not just new attributes:

| Option | Assessment |
| --- | --- |
| Separate analyses table keyed by `ticketId` and `analysisVersion` | Preferred candidate. The ticket record keeps the lifecycle and points to the current analysis |
| Replacement table with a composite key | One table, but existing data must be migrated because a table's key schema cannot be changed |
| List of versions inside the ticket item | No key change, but the item grows toward the 400 KB limit and every version shares one lease |

Re-analysis would also need its own idempotency key, such as `ticketId` with `analysisVersion`, and its own lease and inference budget. With `ticketId` alone, a re-analysis request looks like a duplicate of completed work. This extension is out of scope for the MVP and should have its own ADR.

Reopening a `FAILED` ticket is not re-analysis, because no completed result exists.

## Consequences

### Positive

- **Reliability:** state and result cannot disagree, because one write commits both.
- **Cost efficiency:** redelivery after completion needs a database operation, not inference.
- **Auditability:** every recommendation can be traced to a model and prompt version.
- **Maintainability:** there is no second store to operate or keep consistent.

### Negative

- Identical content submitted under different ticket IDs is analyzed again.
- A completed ticket cannot be analyzed again with a better prompt or model until the data model is extended.
- Stored results increase the amount of sensitive data at rest.
- Persistence does not close the failure window described in ADR-0010.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Personal data is kept longer than necessary | Define a retention period and apply DynamoDB TTL, allowing for delayed deletion | Proposed; no TTL is configured |
| Summaries reveal sensitive details | Least-privilege reads, no result bodies in logs, synthetic data only in the demo | Proposed |
| Invalid output is stored as a success | Validate against the schema before completion | Proposed |
| Early expiry allows repeated processing | Retention must exceed DLQ retention and the redrive period | Proposed |

## Validation

Nothing in this section has been executed.

| Experiment | Measure | Pass criterion |
| --- | --- | --- |
| Redeliver completed tickets | Model calls | No additional calls |
| Hash normalized ticket content in the dataset | Exact duplicate rate | Recorded. Synthetic data only tests the method; the rate needs representative traffic |
| Compare prompt caching on and off with the same prompts | Input token cost, latency, quality | Adopted only if the prompt qualifies and the saving is measurable |
| Trace a sample of results | Presence of model and prompt versions | 100% traceable |

## Reconsideration Criteria

Set the thresholds from a cost baseline before testing. Reopen the decision if:

- Reviewers need completed tickets analyzed again, or need several analyses compared. Design the versioned extension first.
- Representative traffic shows an exact duplicate rate at which avoided inference would cost more than running a cache.
- Status reads become a measured latency or cost problem that DynamoDB read options cannot solve.
- A long, stable prompt prefix makes up a large share of input tokens. Evaluate prompt caching first, since it needs no new infrastructure.
- Phase 2 introduces repeated knowledge queries that contain no customer data. Response caching is safer there than for tickets, provided keys include document permissions and index version.

## References

- [Amazon Bedrock prompt caching](https://docs.aws.amazon.com/bedrock/latest/userguide/prompt-caching.html)
- [DynamoDB Time to Live](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/TTL.html)
- [DynamoDB read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)
- [What is Amazon ElastiCache?](https://docs.aws.amazon.com/AmazonElastiCache/latest/dg/WhatIs.html)
