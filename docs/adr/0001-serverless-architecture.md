# ADR-0001: Adopt a Serverless Architecture

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Partial. The [SQS queues](../../infrastructure/environments/demo/sqs.tf) and [DynamoDB table](../../infrastructure/environments/demo/dynamodb.tf) are defined in Terraform. No Lambda function, API Gateway or Bedrock integration exists in the repository yet.

## Context

The platform receives insurance tickets, calls a large language model and stores a structured result. The demo environment is used intermittently and should be cheap to leave idle and easy to recreate. The project's focus is AI engineering, so time spent operating compute is time taken from evaluation, routing and retrieval quality.

The worker is I/O-bound: it spends most of its time waiting for a model response. It needs neither a GPU nor local model weights, because inference is delegated to Amazon Bedrock.

## Decision Drivers

- Low operational effort for a small team
- Low cost when idle
- Repeatable creation and destruction through Terraform
- Ability to cap concurrency to protect model quotas
- A credible path to containers if the workload changes

## Considered Alternatives

| Criterion | AWS Lambda | ECS with Fargate | Amazon EKS | Amazon EC2 |
| --- | --- | --- | --- | --- |
| Operational effort | Lowest: runtime and scaling are managed | Moderate: images, services, networking, scaling policies | High: cluster lifecycle, add-ons, upgrades | High: patching, capacity, process supervision |
| Idle compute cost | None for on-demand functions | Charged while tasks run; scaling to zero needs extra design | Cluster charge plus worker capacity | Charged while instances run |
| Start latency | Cold starts on new execution environments | Task start, avoided by running warm tasks | Pod start, plus node start if capacity is short | None once running |
| Execution limit | 15 minutes per invocation | No equivalent limit | No equivalent limit | None |
| SQS integration | Managed event source mapping | Polling loop to write and scale | Polling loop, commonly with an event-driven autoscaler | Polling loop to write and scale |
| Paying while waiting for a model | Per invocation, for the full wait | Shared across concurrent requests in a task | Shared across concurrent requests | Shared across concurrent requests |

Fargate is the closest alternative. It wins on long-running work and on I/O concurrency, since one task can await many model calls at once. It was not chosen because, at demo volumes, a continuously running or custom-scaled consumer adds cost and effort without a matching benefit. EKS and EC2 offer control that no current requirement needs.

## Decision

Use AWS Lambda for request handling and ticket processing, combined with managed services for messaging, persistence and inference.

Business logic must stay independent of the Lambda handler. The handler translates the event, and the processing module knows nothing about Lambda. This keeps a later move to containers a packaging change rather than a rewrite.

## Consequences

### Positive

- **Cost efficiency:** no compute charge accrues while no tickets are processed.
- **Operability:** no hosts, clusters or autoscaling policies to maintain.
- **Reliability:** each invocation is an isolated unit of failure, which suits per-ticket retries.
- **Disposability:** the workload contains no servers to drain or patch before it is destroyed.

### Negative

- Lambda is billed while it waits for the model, so slow inference raises compute cost as well as latency.
- Cold starts add latency. This matters for the synchronous API, but is minor for a worker dominated by inference time.
- The execution limit rules out long agentic loops or large document ingestion in one invocation.
- Local reproduction of event source behavior is imperfect, so failure handling needs tests in AWS.
- Business logic can stay portable, but the event model, IAM and delivery semantics remain AWS-specific.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Lambda scales faster than Bedrock quotas allow | Set maximum concurrency on the event source mapping ([ADR-0005](0005-asynchronous-ticket-processing.md)) | Proposed |
| "Serverless" is read as free | Budget alarms and teardown after use; stored data, logs, KMS usage, queue polling and inference can still be charged | Proposed |
| Function timeout conflicts with queue visibility | Timeout budget defined in [ADR-0007](0007-retry-and-dead-letter-queues.md) | Proposed |
| Logic becomes coupled to the handler | Keep handler and processing modules separate, and unit test the latter without Lambda types | Proposed |

## Validation

Nothing in this section has been executed.

| Experiment | Measure | Pass criterion |
| --- | --- | --- |
| Cold and warm submission requests | p50 and p95 API latency, initialization duration | Meets an API latency objective agreed before the test |
| Worker timing breakdown | Share of duration spent waiting for the model | Recorded and used to size memory and timeout |
| Idle environment for 7 days | Charges by service, using the cost allocation tags | No compute charges; remaining charges explained |
| Destroy and recreate the demo | Success and duration | Completes without manual repair |

## Reconsideration Criteria

Move the worker to Fargate if one or more of these holds:

- A single processing step approaches the 15-minute limit and cannot be split sensibly.
- Measured compute cost at sustained load exceeds an equivalent Fargate service, including the effort to operate it.
- The workload needs CPU-only dependencies that do not fit Lambda packaging limits.
- Cold starts breach the API latency objective, and provisioned concurrency costs more than warm containers.

**GPU workloads need a different path, because Fargate does not support GPUs on either ECS or EKS.** If self-hosted models or GPU-based processing become necessary, compare:

- **Amazon SageMaker AI endpoints**, when the need is model hosting and the team prefers a managed inference service.
- **Amazon ECS on GPU-enabled EC2 instances or ECS Managed Instances**, when custom containers are needed without Kubernetes.
- **Amazon EKS with GPU nodes**, when a Kubernetes platform already exists or several GPU workloads share capacity.

Only the inference component would need to move. The worker could stay on Lambda and call it as it would call Bedrock. GPU capacity that stays running also changes the idle cost assumption behind this ADR.

EKS for general compute would need a stronger case, such as an existing Kubernetes platform team or several services that benefit from shared cluster capabilities.

## References

- [Project README: Target Architecture](../../README.md#target-architecture)
- [AWS Lambda quotas](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html)
- [Lambda execution environment lifecycle](https://docs.aws.amazon.com/lambda/latest/dg/lambda-runtime-environment.html)
- [AWS Fargate for Amazon ECS](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/AWS_Fargate.html)
- [Amazon ECS task definitions for GPU workloads](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/ecs-gpu.html)
- [AWS Fargate considerations for Amazon EKS](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html)
- [Amazon SageMaker AI real-time inference](https://docs.aws.amazon.com/sagemaker/latest/dg/realtime-endpoints.html)
- [What is Amazon EKS?](https://docs.aws.amazon.com/eks/latest/userguide/what-is-eks.html)
- [Serverless Applications Lens](https://docs.aws.amazon.com/wellarchitected/latest/serverless-applications-lens/welcome.html)
