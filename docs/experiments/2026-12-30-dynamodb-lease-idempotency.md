# Experiment: DynamoDB Lease Acquisition and Stale Writer Protection

**Execution date:** 2026-12-30

**Related decision:** [ADR-0010: Implement Lease-Based Idempotency](../adr/0010-lease-based-idempotency.md)

**Result:** PASS for both experiments, within the limitations below

## Objective

Check that DynamoDB conditional writes can support the two central rules of the proposed lease design:

1. Only one of two competing workers acquires a ticket.
2. A worker that has lost its lease cannot overwrite the work of its successor.

## Test Environment

| Item | Value |
| --- | --- |
| Table | `insurance-ai-demo-tickets`, status `ACTIVE` |
| Region | `eu-central-1` |
| Partition key | `ticketId` (String) |
| Billing mode | `PAY_PER_REQUEST` |
| Configuration | [dynamodb.tf](../../infrastructure/environments/demo/dynamodb.tf) |
| Client | AWS CLI, with each worker simulated by separate commands |
| Data | Synthetic |

No Lambda function, SQS message or model call was involved.

## Hypothesis

- **Experiment 1:** when two workers try to acquire the same new ticket, one conditional write succeeds and the other fails with `ConditionalCheckFailedException`.
- **Experiment 2:** after a lease expires, another worker can take over and increase `leaseVersion`. A later write by the first worker, using its old owner ID and version, is rejected.

## AWS CLI Commands

These commands reproduce the experiments. They are a cleaned-up version, not a verbatim transcript, and the lease duration and ticket ID are illustrative. They write to the table, so run them only against the demo environment.

### Setup

```bash
export AWS_REGION=eu-central-1
export AWS_PAGER=""
TABLE=insurance-ai-demo-tickets
TICKET_ID="lease-test-$(date +%s)"
KEY="{\"ticketId\":{\"S\":\"$TICKET_ID\"}}"
LEASE_SECONDS=60

acquire() {
  local worker="$1" now
  now=$(date +%s)
  aws dynamodb update-item \
    --table-name "$TABLE" \
    --key "$KEY" \
    --condition-expression "attribute_not_exists(ticketId) OR (#status = :processing AND lockedUntil < :now)" \
    --update-expression "SET #status = :processing, lockOwner = :owner, lockedUntil = :until ADD leaseVersion :one" \
    --expression-attribute-names '{"#status":"status"}' \
    --expression-attribute-values "{\":processing\":{\"S\":\"PROCESSING\"},\":owner\":{\"S\":\"$worker\"},\":now\":{\"N\":\"$now\"},\":until\":{\"N\":\"$((now + LEASE_SECONDS))\"},\":one\":{\"N\":\"1\"}}" \
    --return-values ALL_NEW
}

complete() {
  local worker="$1" version="$2" result="$3"
  aws dynamodb update-item \
    --table-name "$TABLE" \
    --key "$KEY" \
    --condition-expression "#status = :processing AND lockOwner = :owner AND leaseVersion = :version" \
    --update-expression "SET #status = :completed, #result = :result" \
    --expression-attribute-names '{"#status":"status","#result":"result"}' \
    --expression-attribute-values "{\":processing\":{\"S\":\"PROCESSING\"},\":completed\":{\"S\":\"COMPLETED\"},\":owner\":{\"S\":\"$worker\"},\":version\":{\"N\":\"$version\"},\":result\":{\"S\":\"$result\"}}" \
    --return-values ALL_NEW
}

show() {
  aws dynamodb get-item --table-name "$TABLE" --key "$KEY" --consistent-read
}
```

### Experiment 1: Concurrent Lease Acquisition

```bash
acquire worker-A & acquire worker-B & wait
show
```

Either worker may win when this is repeated. If worker B wins, swap the names in Experiment 2.

### Experiment 2: Lease Expiration and Stale Writer Protection

```bash
sleep $((LEASE_SECONDS + 5))
acquire worker-B
complete worker-A 1 "Result from Worker A"
complete worker-B 2 "Result from Worker B"
show
```

### Cleanup

```bash
aws dynamodb delete-item --table-name "$TABLE" --key "$KEY"
```

## Expected Results

| Experiment | Step | Expected |
| --- | --- | --- |
| 1 | Two workers acquire the same ticket | One success, one `ConditionalCheckFailedException` |
| 1 | Read the record | `PROCESSING`, owned by the winner, `leaseVersion` 1 |
| 2 | Worker B acquires after expiry | Success, `leaseVersion` 2 |
| 2 | Worker A completes with version 1 | `ConditionalCheckFailedException` |
| 2 | Worker B completes with version 2 | Success |
| 2 | Read the record | `COMPLETED`, `leaseVersion` 2, worker B's result |

## Actual Observed Results

| Experiment | Observation | Outcome |
| --- | --- | --- |
| 1 | Worker A acquired the lease | As expected |
| 1 | Worker B received `ConditionalCheckFailedException` | As expected |
| 1 | Record contained `status` `PROCESSING`, `lockOwner` `worker-A`, `leaseVersion` 1 | **PASS** |
| 2 | Worker A's lease expired and worker B acquired the ticket | As expected |
| 2 | `leaseVersion` increased from 1 to 2 | As expected |
| 2 | Worker A's write with `leaseVersion` 1 was rejected with `ConditionalCheckFailedException` | As expected |
| 2 | Worker B stored its result with `leaseVersion` 2 | As expected |
| 2 | Final record contained `status` `COMPLETED`, `leaseVersion` 2, `result` "Result from Worker B" | **PASS** |

Raw command output, latency and consumed capacity were not recorded in this report.

## Architectural Implications

- **Atomic conditional writes** decided ownership inside DynamoDB. The workers needed no separate lock service or prior read.
- **The expiring lease** allowed takeover without any action by worker A. Expiry was evaluated by the acquisition condition, not by DynamoDB TTL.
- **The ownership and state checks** tied completion to the current lease holder and to a ticket still in progress.
- **The fencing token** advanced on takeover and identified worker A's write as belonging to an earlier lease.

The results support continuing with DynamoDB as the coordination store. They do not settle the choice between a custom lease and Powertools for AWS Lambda.

## Limitations

- Workers were simulated with AWS CLI commands, not Lambda invocations.
- Two competing workers do not amount to a load test. Starting commands together also does not prove that their requests overlapped inside DynamoDB.
- No real LLM call was made. The results do not establish exactly-once LLM invocation, and the failure window described in ADR-0010 remains.
- The stale writer test checked owner, state and version together. Worker A's owner ID alone would have caused the rejection, so **the fencing token was not validated in isolation**.
- Lease expiry was tested by letting time pass, not by crashing a worker after it had started work.
- Application-level retries, `inputHash` validation, inference budgets, DLQ handling and SQS redelivery were not tested.
- Duplicate delivery after completion was not tested.

## Conclusion

The deployed table enforced a single lease holder and rejected a stale write in the tested scenarios. This validates the basic conditional write mechanism, not the complete idempotency design.

The next steps are to:

1. Test the fencing token alone by reusing the same `lockOwner` with an old `leaseVersion`.
2. Attempt acquisition after completion to cover late duplicate delivery.
3. Repeat the tests through Lambda and SQS with a stubbed model, higher concurrency and injected crashes.
