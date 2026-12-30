# Architecture Decision Records

This directory records the significant architectural decisions behind the Insurance AI Platform: the problem, the alternatives, the trade-offs and the conditions under which each decision should be reopened.

An ADR is written when a choice is costly to reverse, affects several components, or changes security, reliability or cost. Routine implementation choices belong in code and pull requests.

## Index

| ADR | Decision | Decision status | Implementation status |
| --- | --- | --- | --- |
| [0001](0001-serverless-architecture.md) | Adopt a serverless architecture | Accepted | Partial: no compute yet |
| [0002](0002-terraform-remote-state.md) | Use Amazon S3 for Terraform remote state | Accepted | Implemented |
| [0003](0003-github-actions-oidc.md) | Use GitHub Actions with OIDC federation | Accepted | Implemented |
| [0004](0004-bootstrap-workload-separation.md) | Separate bootstrap and workload infrastructure | Accepted | Implemented |
| [0005](0005-asynchronous-ticket-processing.md) | Adopt asynchronous ticket processing | Accepted | Partial: queues only |
| [0006](0006-sqs-standard-vs-fifo.md) | Use Amazon SQS Standard queues instead of FIFO | Accepted | Queues defined, no producer or consumer |
| [0007](0007-retry-and-dead-letter-queues.md) | Implement retry and dead-letter queue strategies | Accepted for queue topology, Proposed for application retries | Partial: queues only |
| [0008](0008-dynamodb-persistence.md) | Use DynamoDB for ticket persistence | Accepted | Partial: table deployed, no application code |
| [0009](0009-dynamodb-on-demand-capacity.md) | Use on-demand DynamoDB capacity | Accepted | Implemented for the demo |
| [0010](0010-lease-based-idempotency.md) | Implement lease-based idempotency | Proposed | Not complete: core conditional writes [validated with the AWS CLI](../experiments/2026-12-30-dynamodb-lease-idempotency.md), Lambda integration pending |
| [0011](0011-llm-result-persistence.md) | Persist LLM results instead of introducing a dedicated cache | Proposed | Not started |

Implementation status was checked on 2026-12-30 against tracked files at commit `dc13a3e`. The DynamoDB table was also confirmed as deployed. For other resources, the status describes committed configuration and does not confirm deployment.

## Decision Status and Implementation Status

These are independent. **Decision status** says whether the team has agreed on a direction. **Implementation status** says what exists in the repository. An accepted decision may have no code behind it, and code may exist as an experiment for a decision that is still proposed.

| Decision status | Meaning |
| --- | --- |
| Proposed | Under discussion or awaiting evidence |
| Accepted | Agreed, and to be followed by new work |
| Deprecated | No longer recommended, with no direct replacement |
| Superseded | Replaced by a newer ADR, which is linked |

"Implemented" means that the configuration or code is committed. It does not mean that the experiments in the Validation section have been run. Completed experiments are reported in `docs/experiments/` and linked from the relevant ADR.

## Working with ADRs

**Create**

1. Copy [template.md](template.md) to `NNNN-short-title.md`, using the next free number. Numbers are never reused.
2. Start with the status Proposed, and compare realistic alternatives, including the simplest one.
3. Link to the files that implement the decision, and define measurable validation criteria.
4. Add the ADR to the index and submit it for review with the related change where possible.

**Update**

- Proposed ADRs can be edited freely.
- In accepted ADRs, change only the implementation status, validation results, links and factual errors.
- Record experiment results with their date, configuration and a link to the evidence.

**Supersede**

1. Write a new ADR that explains what changed.
2. Mark the old one as `Superseded by ADR-NNNN` and link both ways.
3. Keep the old file. The reasoning behind it is part of the project's history.
