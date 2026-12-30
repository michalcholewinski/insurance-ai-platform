# Insurance AI Platform

A cloud-native reference architecture for AI-assisted insurance service request processing, designed around resilience, security, observability and cost efficiency.

> **Status:** Under active development. The architecture and roadmap below describe the intended design, not completed functionality.

## Project Objectives

The primary focus is AI architecture and engineering: retrieval quality, agent integration, continuous evaluation, security, observability and cost-quality-latency trade-offs. AWS provides a practical execution environment; cloud infrastructure is intentionally kept simple.

## Business Context

Insurance companies receive large volumes of customer requests related to policies, payments, documents and claim status. Manual triage can increase processing time and operational costs.

This project explores how AI can support insurance operations by:

- Classifying and prioritizing incoming service requests.
- Summarizing customer messages and suggesting next actions.
- Retrieving relevant information from insurance documentation.
- Supporting human reviewers with traceable, evidence-based recommendations.

The platform uses synthetic data. It does not autonomously decide claim eligibility, coverage or payments.

## MVP: Intelligent Insurance Ticket Triage

The first release is useful without RAG. It classifies incoming requests, extracts entities, assigns urgency using explicit rules, summarizes the message and suggests a routing destination or human review. It does not infer policy coverage or make claims decisions.

Example synthetic input:

> My apartment was flooded yesterday. Water is still leaking through the ceiling. My policy number is 12345678.

Illustrative expected output (not a measured model response):

```json
{
  "category": "property_damage",
  "priority": "high",
  "policyNumber": "12345678",
  "department": "property_claims",
  "summary": "Customer reports ongoing water damage.",
  "nextAction": "urgent_human_contact",
  "humanReviewRequired": true
}
```

Business hypothesis: AI-assisted triage can reduce manual handling time while preserving correct routing and detection of critical cases. Measure handling time with and without AI assistance, review effort, correction rate and total cost per request. Estimated time savings are not realized financial savings; include inference, infrastructure and human review costs.

## Target Architecture

```mermaid
flowchart LR
    A[AI Agent / MCP Host] --> M[MCP Server]
    M --> B[API Gateway]
    B --> C[Submission Lambda]
    C --> Q[Amazon SQS]
    Q --> W[Worker Lambda]
    Q -. Redrive .-> D[Dead Letter Queue]
    W --> R[Model Router]
    R --> L[Amazon Bedrock]
    W --> DB[(DynamoDB)]
    B --> S[Status Lambda]
    S --> DB
    W -. Planned retrieval .-> K[RAG and Knowledge Retrieval - Phase 2]
    W -. Telemetry .-> O[CloudWatch / X-Ray]
    C -. Telemetry .-> O
```

### Processing Flow

1. An agent submits an insurance service request through an MCP tool.
2. The ingestion API validates the request and enqueues it for processing.
3. The API returns an HTTP 202 response with a request identifier after successful enqueueing.
4. A Lambda worker consumes the message and invokes an appropriate model through Amazon Bedrock.
5. The analysis result is stored in DynamoDB and exposed through a status endpoint.
6. Failed messages are retried and eventually redirected to a dead-letter queue according to the redrive policy.
7. Recommendations remain subject to human review.

## Architectural Drivers

| Quality attribute | Design approach |
| --- | --- |
| Resilience | Asynchronous processing, retries, dead-letter queues and idempotent consumers |
| Scalability | Serverless execution, workload buffering and controlled concurrency |
| Security | Least-privilege IAM, temporary CI/CD credentials, input validation and data isolation |
| Observability | Structured logs, distributed tracing, correlation IDs and operational metrics |
| Cost efficiency | On-demand infrastructure, model routing, token accounting and budget controls |
| Maintainability | Infrastructure as Code, automated tests and Architecture Decision Records |
| AI governance | Human oversight, evaluation datasets, auditability and prompt versioning |

## Technology Stack

| Area | Planned technology |
| --- | --- |
| Cloud | AWS |
| API | Amazon API Gateway, AWS Lambda |
| Messaging | Amazon SQS Standard Queue, DLQ |
| AI inference | Amazon Bedrock |
| Persistence | Amazon DynamoDB |
| Agent integration | Model Context Protocol (MCP), TypeScript SDK |
| Infrastructure as Code | Terraform, S3 remote state with native locking |
| CI/CD | GitHub Actions, AWS IAM OIDC federation |
| Observability | OpenTelemetry, Amazon CloudWatch, AWS X-Ray |
| Retrieval | Hybrid lexical and vector search, reranking; storage engine to be evaluated |
| AI evaluation | Versioned golden dataset, custom evaluation runner; framework comparison later |
| Scheduled evaluation | EventBridge Scheduler, Lambda, S3 |
| Quality monitoring | CloudWatch custom metrics, dashboards, alarms and SNS |

## Phase 1: Core AI Evaluation

Create a versioned, manually reviewed dataset of approximately 100 synthetic tickets with expected categories, priorities, extracted entities and review requirements. Include rare critical cases, ambiguous requests and adversarial inputs. Keep development examples separate from held-out evaluation cases; record dataset, prompt and model versions.

| Metric | Purpose |
| --- | --- |
| Classification accuracy and macro F1 | Overall and per-class classification quality |
| Critical case recall | Detection of urgent cases |
| Entity extraction F1 | Correct extraction of expected fields |
| Schema validity rate | Conformance to the structured output schema |
| Unsupported claim rate | Frequency of unsupported factual claims, using reviewed labels |
| Summary faithfulness | Consistency with the source ticket |
| Prompt injection success rate | Fraction of defined adversarial tests achieving a prohibited outcome |
| Human review and correction rates | Operational usefulness and escalation behavior |

Compare at least two models and two prompt strategies on the same held-out cases. Compare routing with fixed-model baselines; record quality, token usage, latency and cost. Define thresholds after baseline measurement, with particular attention to critical-case recall and sample size. Validate judge-based scores against human labels where used.

## Phase 2: RAG and Knowledge Retrieval

Add domain knowledge after the core triage baseline is established. Store synthetic source documents in S3; evaluate OpenSearch (initially local Docker) against alternatives such as PostgreSQL with pgvector. The search engine and AWS connectivity/deployment design remain proposed, not finalized.

```mermaid
flowchart LR
    S[Synthetic insurance documents / S3] --> P[Parsing and chunking]
    P --> E[Embeddings]
    P --> I[(Search index)]
    E --> I
    Q[Query] --> V[Vector search]
    Q --> L[Lexical search]
    I --> V
    I --> L
    V --> H[Hybrid fusion / RRF]
    L --> H
    H --> R[Reranking]
    R --> C[Authorized context assembly]
    C --> B[Bedrock]
```

Enforce document-level authorization during retrieval and before context assembly. Compare LLM-only, vector retrieval, hybrid retrieval and hybrid retrieval with reranking on common answer-quality tasks. Measure retrieval metrics only for retrieval-enabled variants. RAG provides evidence for human-reviewed recommendations, not autonomous coverage decisions.

## Continuous AI Evaluation and Quality Monitoring

For Phase 2, a versioned golden dataset of synthetic insurance queries will contain relevant document or chunk identifiers and graded relevance labels. A lightweight evaluation runner will compare retrieval results against these labels.

| Metric | Purpose |
| --- | --- |
| Precision@K | Fraction of retrieved results that are relevant |
| Recall@K | Fraction of known relevant results retrieved |
| Hit Rate@K | Fraction of queries with at least one relevant result in the top K |
| MRR | Mean reciprocal rank of the first relevant result |
| F1@K | Harmonic mean of precision and recall at the same K |
| nDCG@K | Ranking quality relative to an ideal graded ranking |

```mermaid
flowchart LR
    G[Versioned Golden Dataset] --> E[Evaluation Runner]
    CI[GitHub Actions] --> E
    S[EventBridge Scheduler] --> L[Evaluator Lambda]
    L --> E
    E --> R[Core AI or RAG Pipeline]
    R --> E
    E --> Q[CI Quality Gate]
    E --> C[CloudWatch Custom Metrics]
    C --> D[Quality Dashboard]
    C --> A[CloudWatch Alarms]
    A --> N[SNS Notifications]
```

- **Pre-deployment:** evaluate candidate configurations and block regressions using GitHub Actions.
- **Scheduled evaluation:** run synthetic queries against the deployed system using EventBridge Scheduler and Lambda.
- **Production evaluation (future):** sample real requests with appropriate privacy controls, expert labels and validated judge-based proxies. True recall cannot generally be measured without relevance labels.
- **Quality gates:** establish a measured baseline, dataset-specific absolute thresholds and acceptable regression margins. No universal thresholds are assumed.
- **Dashboard:** track retrieval quality alongside latency, token usage and cost; retain versioned evaluation reports for reproducibility.
- **Answer quality:** evaluate groundedness, correctness and citation quality separately from retrieval metrics.

GitHub Actions is selected for CI/CD simplicity and public repository integration. Standard hosted runners are free for public repositories under GitHub pricing terms; AWS usage and optional paid runner types may incur charges. Scheduled evaluations will be configurable and disabled when the demo is inactive.

## Roadmap

### Phase 1: Core AI Platform (MVP)

- [X] Minimal AWS foundation, Terraform state, IAM and GitHub Actions OIDC
- [ ] Asynchronous ticket processing and structured output
- [ ] MCP integration and progressive tool discovery
- [ ] Versioned ticket dataset, prompt and model comparisons
- [ ] Model routing, fallback, token accounting and budget controls
- [ ] Distributed tracing, quality metrics, dashboards and CI quality gates
- [ ] Security, failure and prompt injection tests
- [ ] Document baseline results and architectural decisions

### Phase 2: Knowledge-Augmented AI

- [ ] Document ingestion, chunking and embeddings
- [ ] Vector and lexical retrieval, hybrid fusion and reranking
- [ ] Document-level authorization and grounded answers
- [ ] Retrieval golden dataset and comparative evaluation
- [ ] Scheduled quality monitoring and regression alerts
- [ ] Integration tests, architecture review and demonstration

The initial learning sprint prioritizes AI engineering over infrastructure breadth. Full evaluation and RAG may require additional time; the roadmap is not a delivery guarantee.

### MVP Definition of Done

- [ ] End-to-end ticket submission, processing and result retrieval
- [ ] Approximately 100 reviewed synthetic ticket cases
- [ ] At least two models and two prompt strategies compared
- [ ] Automated quality evaluation and measured baseline
- [ ] Model routing and cost measurement
- [ ] Quality, cost and latency dashboard
- [ ] CI quality gate tested with a deliberately degraded candidate
- [ ] Failure handling, duplicate delivery and prompt injection tests
- [ ] Reproducible experiment reports and ADRs

## Architecture Decisions

Significant decisions are documented as Architecture Decision Records, including context, alternatives, consequences and validation criteria. The [ADR index](docs/adr/README.md) lists each decision with its decision status and its implementation status. An accepted decision describes the agreed direction and does not imply that the functionality has been built.

Documented decisions:

- [Serverless versus container-based execution](docs/adr/0001-serverless-architecture.md)
- [Terraform remote state](docs/adr/0002-terraform-remote-state.md)
- [CI/CD authentication through OIDC federation](docs/adr/0003-github-actions-oidc.md)
- [Bootstrap and workload separation](docs/adr/0004-bootstrap-workload-separation.md)
- [Asynchronous versus synchronous AI processing](docs/adr/0005-asynchronous-ticket-processing.md)
- [SQS Standard versus FIFO queues and alternative messaging systems](docs/adr/0006-sqs-standard-vs-fifo.md)
- [Retries and dead-letter queues](docs/adr/0007-retry-and-dead-letter-queues.md)
- [Ticket persistence in DynamoDB](docs/adr/0008-dynamodb-persistence.md) and its [capacity mode](docs/adr/0009-dynamodb-on-demand-capacity.md)
- [Idempotency and duplicate inference costs](docs/adr/0010-lease-based-idempotency.md) (proposed)
- [LLM result persistence versus caching](docs/adr/0011-llm-result-persistence.md) (proposed)

Planned topics:

- Model routing and budget enforcement.
- Progressive MCP tool discovery.
- Hybrid retrieval and document-level access control.
- Golden dataset design, evaluation metrics and regression thresholds.
- CI/CD versus runtime evaluation and monitoring.

## Validation and Experiments

The project will evaluate architectural assumptions through reproducible experiments rather than relying solely on theoretical benefits.

| Experiment | Measurements |
| --- | --- |
| Synchronous vs. asynchronous processing | API latency, end-to-end latency, throughput |
| Controlled worker concurrency | Queue age, throttling, throughput |
| Simulated inference failures | Retry behavior, recovery time, DLQ handling |
| Duplicate message delivery | Duplicate side effects and inference calls |
| Model routing vs. fixed models | Quality, latency, cost per request |
| Prompt strategy comparison | Classification, extraction, schema validity, faithfulness, token usage |
| Progressive tool discovery | Tool selection accuracy, task success, context tokens, latency |
| Prompt injection and escalation | Attack success rate, critical case recall, review behavior |
| Manual vs. AI-assisted triage | Handling time, correction rate, review effort, total cost |
| LLM-only vs. RAG | Answer correctness, unsupported claims, latency and cost |
| Vector vs. hybrid retrieval vs. reranking | Precision@K, Recall@K, MRR, Hit Rate, F1, nDCG, latency |
| Chunking and embedding changes | Quality regression against a fixed dataset and baseline |
| Quality gate validation | Detection and rejection of deliberately degraded configurations |
| Retrieval depth and model routing | Quality, latency, token usage and cost per query |

Results will be published when experiments have been executed.

## Repository Structure

Proposed layout:

```text
insurance-ai-platform/
├── infrastructure/
│   ├── bootstrap/
│   ├── modules/
│   └── environments/demo/
├── docs/
│   ├── architecture/
│   └── adr/
├── .github/workflows/
├── .gitignore
└── README.md
```

## Deployment and Cost Management

Deployment instructions will be added as the infrastructure is implemented.

The demo environment is intended to be reproducible and disposable. Terraform-managed resources should be destroyed when no longer needed. Remote state, retained logs and other persistent resources may continue to incur charges. Scheduled evaluations, model inference, custom metrics and alarms also incur potential usage costs. Evaluation schedules must be disabled when not needed.

AWS credentials must never be committed to this repository. CI/CD will use short-lived credentials through OIDC federation.

## Scope and Limitations

This is an independent reference implementation using synthetic insurance data. It is not a production insurance system, a certified compliance solution or an autonomous claims decision engine. Production adoption would require additional security, privacy, regulatory and operational validation.
