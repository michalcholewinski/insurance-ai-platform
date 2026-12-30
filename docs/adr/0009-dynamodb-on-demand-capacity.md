# ADR-0009: Use On-Demand DynamoDB Capacity

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Local only. `infrastructure/environments/demo/dynamodb.tf` sets `billing_mode = "PAY_PER_REQUEST"` as an uncommitted change. It is absent from the committed repository, and deployment has not been confirmed.

## Context

The demo receives traffic in short sessions separated by long idle periods. There is no production history from which to forecast throughput. The same Terraform resource also sets data protection options that suit a disposable environment but not a production one.

## Decision Drivers

- No charge for unused throughput
- No capacity planning without traffic data
- Tolerance of sudden test bursts
- Safe defaults if the design moves to production

## Considered Alternatives

| Criterion | On-demand (`PAY_PER_REQUEST`) | Provisioned | Provisioned with auto scaling |
| --- | --- | --- | --- |
| Throughput cost while idle | None | Full provisioned amount | Configured minimum |
| Capacity planning | None initially | Required | Minimum, maximum and target utilization |
| Sudden bursts | Usually absorbed, within quotas and adaptation limits | Throttled beyond provisioned and burst capacity | Scaling reacts after the load has changed |
| Cost predictability | Varies with requests | High | Bounded by the configured maximum |
| Best fit | Unknown, spiky or low utilization | Steady, well understood load | Gradual, predictable variation |

On-demand has a higher price per unit of throughput than fully used provisioned capacity. The comparison therefore turns on **utilization**: a table that is busy most of the time can cost less with provisioned capacity, while one that is mostly idle usually does not. No break-even figure is given here because it depends on region, current pricing and measured traffic.

## Decision

Use on-demand capacity for the demo environment.

For the demo only, also keep point-in-time recovery and deletion protection disabled:

| Setting | Demo | Reason | Production recommendation |
| --- | --- | --- | --- |
| Point-in-time recovery | Disabled | Synthetic data can be regenerated | Enable, and test restoration |
| Deletion protection | Disabled | `terraform destroy` must work without manual steps | Enable |

These are risk decisions based on the value of the data, not general cost optimizations. Production configuration should differ through explicit variables, so demo values cannot carry over unnoticed.

### Cost control

On-demand tables accept a maximum throughput setting, but AWS applies it on a best-effort basis. It is a target that burst capacity can temporarily exceed, **not a guaranteed spending ceiling**. Four kinds of control serve different purposes:

| Control | Example | What it does | What it does not do |
| --- | --- | --- | --- |
| Monitoring | CloudWatch consumed capacity, tokens per ticket | Shows usage | Notify or stop anything |
| Alerting | CloudWatch alarm, AWS Budgets notification | Prompts a person to act | Stop spending. Billing data is delayed, so costs can pass the threshold first |
| Rate limiting | Worker concurrency, maximum table throughput | Slows the rate of spend | Cap the total over time |
| Budget enforcement | Per-ticket inference budget ([ADR-0007](0007-retry-and-dead-letter-queues.md)), application check before inference, AWS Budgets action | Refuses or restricts further work | Guarantee an exact limit |

Enforcement also differs in speed. An application check can refuse the next model call, while a Budgets action depends on delayed billing data and is only a late safeguard. None of these controls is configured in the repository.

## Consequences

### Positive

- **Cost efficiency:** idle periods incur no throughput charge.
- **Operability:** there are no scaling policies to tune.
- **Performance efficiency:** test bursts do not need prior capacity changes.

### Negative

- A runaway retry loop increases cost instead of reaching a provisioned ceiling.
- Spending is harder to forecast until traffic is understood.
- With both protections disabled, an accidental deletion or bad write loses data permanently.
- Storage and other table features remain chargeable while the table exists.

For this workload, model inference is likely to matter more than DynamoDB requests in the cost per ticket. That is an assumption to verify, not a measurement.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Faulty code generates excessive requests | Worker concurrency limit and a best-effort maximum throughput setting to slow it, usage alarms to detect it, and a per-ticket inference budget to limit model calls | Proposed |
| Throttling still occurs | High-cardinality key, SDK backoff and throttling alarms. On-demand capacity is not unlimited | Partial: key only |
| Demo settings reach production | Environment-specific variables and a policy check in CI | Proposed |

## Validation

Nothing in this section has been executed.

| Experiment | Measure | Pass criterion |
| --- | --- | --- |
| Process the synthetic dataset | Read and write units per ticket | Recorded as the basis for a cost model |
| Burst after a long idle period | Throttled requests, write latency | No failed tickets |
| Compare modes using measured traffic and current AWS pricing | Projected monthly cost | Decision confirmed or reopened with figures |
| Production readiness only: restore a table | Recovery time and completeness | Meets agreed recovery objectives |

## Reconsideration Criteria

- At least one month of representative traffic shows steady utilization, and a calculation with current prices favors provisioned capacity.
- Finance needs predictable throughput charges more than flexibility. Provisioned capacity bounds throughput charges only, not storage or inference.
- The table begins to hold data that cannot be regenerated. Enable recovery and deletion protection at that point, whatever the capacity mode.

## References

- [DynamoDB on-demand capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode.html)
- [Maximum throughput for on-demand tables](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/on-demand-capacity-mode-max-throughput.html)
- [Managing costs with AWS Budgets](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-managing-costs.html)
- [Configuring AWS Budgets actions](https://docs.aws.amazon.com/cost-management/latest/userguide/budgets-controls.html)
- [DynamoDB provisioned capacity mode](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/provisioned-capacity-mode.html)
- [Managing throughput with auto scaling](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/AutoScaling.html)
- [Point-in-time recovery](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/Point-in-time-recovery.html)
