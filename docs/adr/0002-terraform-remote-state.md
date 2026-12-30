# ADR-0002: Use Amazon S3 for Terraform Remote State

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Implemented in [state-backend.tf](../../infrastructure/bootstrap/state-backend.tf), with S3 backends configured for [bootstrap](../../infrastructure/bootstrap/backend.tf) and [demo](../../infrastructure/environments/demo/backend.tf).

## Context

Terraform runs from two places: an administrator's workstation for bootstrap, and GitHub-hosted runners for the demo workload. Runners are ephemeral, so local state would be lost after each job. State can also contain sensitive values in plain text, which makes its location a security decision as well as an operational one.

Three similarly named artifacts serve different purposes:

| Artifact | Purpose | Location | Commit to Git? |
| --- | --- | --- | --- |
| `.terraform.lock.hcl` | Pins provider versions and checksums | Each root configuration | Yes |
| `terraform.tfstate` | Maps configuration to real resources and their attributes | S3, one key per configuration | No |
| `terraform.tfstate.tflock` | Marks an operation in progress to block concurrent writers | S3, beside the state, for the duration of the operation | No |

The first makes provider selection repeatable, the second records reality, and the third protects the second.

## Decision Drivers

- State must survive ephemeral CI runners
- Concurrent writes must be prevented
- State must be encrypted, access-controlled and recoverable
- No additional vendor or always-on component

## Considered Alternatives

| Criterion | Local state | S3 with native locking | HCP Terraform |
| --- | --- | --- | --- |
| Works with ephemeral runners | No | Yes | Yes |
| Locking | Local machine only | Conditional lock object in the same bucket | Managed |
| Access control | File system | IAM, per object key | Platform teams and tokens |
| Recovery | Manual backups | S3 object versions | Managed state history |
| Additional dependency | None | None beyond AWS | Vendor account, credentials and plan limits |
| Run history and policy checks | None | Must be assembled from CI | Built in |

HCP Terraform is a strong option for teams that need managed runs, policy enforcement and a state UI. Here it would add a second control plane and trust relationship to solve a problem that S3 and IAM already cover.

DynamoDB-based locking was not considered further. It needs an extra table, and the Terraform S3 backend documentation marks it as deprecated.

## Decision

Store state in a dedicated S3 bucket with native locking (`use_lockfile = true`) and a separate key for each root configuration.

The bucket is configured with:

- Versioning, for recovery
- Default server-side encryption with S3 managed keys (`AES256`)
- All four public access block settings
- `prevent_destroy = true` and `force_destroy = false`

## Consequences

### Positive

- **Reliability:** state outlives any runner or workstation, and earlier versions can be restored.
- **Security:** access is granted per object key, which makes [ADR-0004](0004-bootstrap-workload-separation.md) possible.
- **Operability:** locking needs no separate table.
- **Cost efficiency:** the footprint is limited to small objects, their versions and requests.

### Negative

- The bucket has to exist before it can be used as a backend, so bootstrap starts with local state and migrates.
- Versioning retains old copies of any secret that has ever entered state.
- Anyone who can read a state object can read every value in it. S3 permissions cannot hide individual attributes.
- Native locking requires Terraform 1.10 or later, which both `versions.tf` files enforce.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Concurrent deployments corrupt state | S3 lock object, plus a workflow concurrency group in [deploy-demo.yml](../../.github/workflows/deploy-demo.yml) | In place |
| State is overwritten or deleted | Bucket versioning; the CI role cannot delete the state object | In place |
| Secrets leak through state | Keep secrets out of Terraform inputs and outputs, and restrict read access | Partial: access restricted, no automated check |
| A crashed run leaves a stale lock | Confirm no run is active, then use `terraform force-unlock` | Procedure not yet documented |
| Old state versions accumulate | Lifecycle rule for noncurrent versions | Proposed |
| Insufficient audit or key control for production | Customer managed KMS key, a TLS-only bucket policy and data event logging | Accepted for the demo |
| `prevent_destroy` gives false confidence | It only constrains Terraform. Console or API deletion needs IAM or service control policies | Accepted for the demo |

## Validation

**Confirmed by inspection:** both configurations use distinct keys, locking and encryption are enabled in both backends, and both dependency lock files select AWS provider 6.75.0.

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Start two plans against the demo state at the same time | One fails to acquire the lock and state is unchanged |
| Restore an earlier version of a non-critical state object | `terraform plan` shows the expected difference, and the time to recover is recorded |
| Scan state for known secret patterns | No matches |

## Reconsideration Criteria

- Several teams need approval workflows, policy as code or run history that CI does not provide.
- Compliance requires customer-controlled keys or a separate account for state.
- State must be shared across cloud providers with no AWS dependency.

## References

- [Terraform S3 backend](https://developer.hashicorp.com/terraform/language/backend/s3)
- [Terraform state locking](https://developer.hashicorp.com/terraform/language/state/locking)
- [Terraform dependency lock file](https://developer.hashicorp.com/terraform/language/files/dependency-lock)
- [Manage sensitive data in Terraform](https://developer.hashicorp.com/terraform/language/manage-sensitive-data)
- [HCP Terraform documentation](https://developer.hashicorp.com/terraform/cloud-docs)
- [Amazon S3 Versioning](https://docs.aws.amazon.com/AmazonS3/latest/userguide/Versioning.html)
