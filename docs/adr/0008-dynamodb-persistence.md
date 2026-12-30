# ADR-0008: Use DynamoDB for Ticket Persistence

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Partial. The table is defined in [dynamodb.tf](../../infrastructure/environments/demo/dynamodb.tf) and deployed to the demo environment. Scoped deployment permissions are defined in [github-dynamodb-permissions.tf](../../infrastructure/bootstrap/github-dynamodb-permissions.tf). No application code uses the table yet.

## Context

The platform must store each ticket's processing state and its analysis result. The same store will coordinate workers that receive duplicate messages, so it must support atomic conditional updates.

The known access patterns are narrow:

| Access pattern | Operation | Key |
| --- | --- | --- |
| Acquire or renew the right to process a ticket | Conditional update | `ticketId` |
| Store the result if still the owner | Conditional update | `ticketId` |
| Return ticket status and result | Get item | `ticketId` |

None of them needs a join, a scan or a multi-row aggregate.

## Decision Drivers

- Atomic conditional writes on a single record
- Durable results
- Low operating effort and low idle cost
- Flexible result schema while prompts and output formats evolve
- Works from Lambda without connection management

## Considered Alternatives

| Criterion | DynamoDB | PostgreSQL on RDS | Amazon S3 | ElastiCache with Valkey |
| --- | --- | --- | --- | --- |
| Access by ticket ID | Native | Native | Native | Native |
| Conditional update | Condition expressions | Transactions and row locks | Conditional writes on whole objects | Atomic commands and scripts |
| Ad hoc queries and joins | Weak | Strong | Needs a query engine | Weak |
| Durability as system of record | Yes | Yes | Yes | Not the intended role |
| Operating effort | Low | Instances, upgrades, connections, networking | Low | Cluster or serverless cache, networking |
| Cost while idle | Storage | Instance and storage | Storage | Provisioned nodes or minimum usage |

PostgreSQL is the strongest alternative. It would handle these patterns well, and pgvector could later support Phase 2 retrieval. For the MVP it adds idle cost, network design and connection management without improving any current access pattern.

## Decision

Store ticket state and results in one DynamoDB table with `ticketId` (string) as the partition key and no sort key.

- Use conditional writes for every state transition.
- Use strongly consistent reads where a decision depends on the latest state. The status endpoint may use eventually consistent reads.
- Add no secondary index until a concrete query requires one.
- Keep large source documents out of the item, because items are limited to 400 KB.
- Store one result per ticket. This key cannot hold several analyses as separate items; [ADR-0011](0011-llm-result-persistence.md) describes the future extension.

Single-item conditional writes are atomic, so the current design needs no DynamoDB transactions. They would be needed if a state change also had to write an audit record or an outbox entry.

### Encryption at rest

Use the default AWS owned key for the demo environment. Terraform expresses this as `server_side_encryption { enabled = false }`.

**This setting does not disable encryption.** DynamoDB always encrypts table data at rest. In the Terraform provider, `enabled` only selects the type of key: `false` uses an AWS owned key, while `true` uses an AWS KMS key, which is the AWS managed key unless `kms_key_arn` is set.

| Criterion | AWS owned key | AWS managed key (`aws/dynamodb`) | Customer managed key |
| --- | --- | --- | --- |
| Security control | Encryption only; key policy not visible | Key policy visible but not editable | Key policy, grants and key disabling controlled by the customer |
| Auditability | Key use not visible to the customer | Key use recorded in AWS CloudTrail | Key use recorded in AWS CloudTrail |
| Operational responsibility | AWS | AWS, including rotation | Customer: policy, rotation settings, access and deletion safeguards |
| Cost | No KMS charge | KMS request charges can apply | Monthly key charge and KMS request charges |

All three protect data at rest with AES-256. The difference is who controls the key and who can audit its use, not the strength of the encryption. None of them replaces IAM: a principal with permission to read the table receives decrypted data.

The default suits this environment because the data is synthetic, the table is disposable, and no requirement calls for key-level audit or revocation. A KMS key would add cost and possible failure modes without reducing a risk that matters here.

For production, evaluate a customer managed key if policy requires control over key access, evidence of key use, or the ability to revoke access by disabling the key. An AWS managed key is a middle option that adds an audit trail but little control. The key type of an existing table can be changed later.

## Consequences

### Positive

- **Reliability:** state and result are committed in one atomic write.
- **Operability:** there are no instances, connection pools or schema migrations to manage.
- **Scalability:** ticket identifiers with high cardinality spread load across partitions, subject to service quotas.

### Negative

- Questions such as "all high-priority tickets from last week" need an index, an export or another store.
- The schema is enforced by application code, so results need a version and validation.
- A poor choice of key is expensive to change after data has accumulated.
- Conditional expressions are DynamoDB-specific and should sit behind a repository interface.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Deployment fails for lack of permissions | Scoped DynamoDB permissions in bootstrap ([github-dynamodb-permissions.tf](../../infrastructure/bootstrap/github-dynamodb-permissions.tf)) | In place |
| Reporting needs lead to table scans | Add an index per proven query, or export to S3 for analytics | Proposed |
| Stored tickets contain personal data | DynamoDB encrypts data at rest by default. Define retention and restrict reads by role before using real data | Partial |
| `enabled = false` is misread as unencrypted storage | Document the meaning here and in reviews | In place |
| Demo key choice is carried into production | Review the key type before storing real customer data | Proposed |
| Result schemas drift | Store schema, prompt and model versions with each result | Proposed |

## Validation

**Confirmed for the deployed table on 2026-12-30:**

| Property | Value |
| --- | --- |
| Table name | `insurance-ai-demo-tickets` |
| Status | `ACTIVE` |
| Billing mode | `PAY_PER_REQUEST` |
| Partition key | `ticketId` (String) |

**Confirmed by inspection of Terraform:** the table has no sort key, secondary index, stream or TTL. It uses the AWS owned encryption key, and point-in-time recovery and deletion protection are disabled ([ADR-0009](0009-dynamodb-on-demand-capacity.md)).

**Executed:** two simulated workers competed for the same ticket, and exactly one conditional write succeeded. See the [experiment report](../experiments/2026-12-30-dynamodb-lease-idempotency.md).

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Many workers, beyond the two already tested, acquire the same ticket at once | Exactly one conditional write succeeds |
| Read status immediately after completion with both consistency modes | Strong reads always return the result; staleness of eventual reads is recorded |
| Measure item size over the synthetic dataset | Largest item stays well below 400 KB |

## Reconsideration Criteria

Prefer a relational database if:

- Reviewers need flexible filtering, sorting and reporting across tickets.
- The model grows to related entities, such as customers, policies and claims, with integrity constraints between them.
- Transactions regularly span many records.
- Phase 2 selects PostgreSQL with pgvector, and running one store is simpler than two.

## References

- [Working with items and condition expressions](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/WorkingWithItems.html)
- [DynamoDB read consistency](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/HowItWorks.ReadConsistency.html)
- [DynamoDB constraints](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Constraints.html)
- [DynamoDB encryption at rest](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/encryption.howitworks.html)
- [AWS KMS keys: customer managed, AWS managed and AWS owned](https://docs.aws.amazon.com/kms/latest/developerguide/concepts.html)
- [Amazon RDS for PostgreSQL](https://docs.aws.amazon.com/AmazonRDS/latest/UserGuide/CHAP_PostgreSQL.html)
- [Terraform aws_dynamodb_table](https://registry.terraform.io/providers/hashicorp/aws/latest/docs/resources/dynamodb_table)
