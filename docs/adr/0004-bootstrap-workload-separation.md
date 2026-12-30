# ADR-0004: Separate Bootstrap and Workload Infrastructure

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Implemented as two root configurations, [bootstrap](../../infrastructure/bootstrap/) and [environments/demo](../../infrastructure/environments/demo/).

## Context

Some infrastructure must exist before anything can be deployed: the state bucket, the GitHub identity provider and the deployment role. The rest is a workload that should be easy to change and destroy.

If both lived in one configuration, the pipeline would manage the role that defines its own permissions, and destroying the demo would put the state bucket at risk.

## Decision Drivers

- The deployment role must not be able to raise its own privileges
- The demo must be disposable without endangering its foundations
- Permissions should be least privilege and easy to review
- Effort should be proportionate to a single-account demo

## Considered Alternatives

| Criterion | One configuration | Separate configurations, one account | Separate AWS accounts |
| --- | --- | --- | --- |
| Lifecycle isolation | None | Strong within Terraform | Strong |
| Isolation boundary | None | IAM policy | Account boundary, plus IAM |
| Effect of an IAM mistake | Entire platform | Potentially any resource in the account | Mostly contained in one account |
| Service quotas and billing | Shared | Shared | Separate |
| Operating effort | Lowest | Low | Higher: organization, cross-account roles, more bootstrap |

Dedicated accounts provide the stronger boundary and are the production recommendation. For one demo with synthetic data, separate configurations capture most of the lifecycle benefit at much lower effort.

## Decision

Keep bootstrap and workload infrastructure in separate root configurations, with separate state keys in one bucket.

| | Bootstrap | Demo workload |
|---|---|---|
| Contents | State bucket, OIDC provider, deployment role and its policies | Queues, table, future application resources |
| State key | `bootstrap/terraform.tfstate` | `demo/terraform.tfstate` |
| Applied by | Administrator, outside CI | GitHub Actions deployment role |
| Lifecycle | Long-lived and protected | Disposable |

Two rules follow:

1. The deployment role receives no access to bootstrap state and no IAM management permissions.
2. Permissions for a new workload resource type are added in bootstrap first, then the workload is deployed.

## Consequences

### Positive

- **Security:** a compromised demo pipeline cannot use its granted permissions to rewrite its own role.
- **Reliability:** destroying the demo does not touch the state bucket or the identity provider.
- **Maintainability:** each new permission appears as an explicit, reviewable bootstrap change.

### Negative

- Adding a service takes two ordered steps, and forgetting the first makes the deployment fail.
- Queue names are repeated in [IAM policies](../../infrastructure/bootstrap/github-sqs-permissions.tf) and in the workload, so they can drift.
- Bootstrap changes depend on an administrator and do not pass through a pipeline.

The first cost is visible now. A local, uncommitted change in `infrastructure/environments/demo/dynamodb.tf` defines a DynamoDB table, but bootstrap grants the deployment role no DynamoDB permissions. Unless access exists outside this repository, a deployment that includes this change will be denied when it tries to create the table.

A related tension lies ahead. Lambda functions need execution roles, so the pipeline will need either limited IAM permissions, such as `iam:PassRole` for named roles, or roles created in bootstrap. Creating the roles in bootstrap best preserves rule 1.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Demo pipeline reads bootstrap state | Object-level IAM permissions, with a negative test in each deployment | In place |
| An IAM error exposes shared account resources | Dedicated accounts for production | Accepted for the demo |
| An account administrator can reach both states | Restrict administrator access and log it | Outside this repository |
| Bootstrap is deleted by accident | `prevent_destroy` on the bucket. The role and identity provider lack this guard | Partial |
| Demo resources are left running | Scheduled or on-demand destroy workflow. None exists today | Proposed |

## Validation

**Automated:** [deploy-demo.yml](../../.github/workflows/deploy-demo.yml) contains a negative authorization test named "Verify bootstrap state isolation". It calls `head-object` on the bootstrap state and stops the deployment if the call succeeds. Any error other than an access denial also fails the job. The test runs before Terraform.

The test detects a loss of isolation. The IAM policy is what prevents access. It also has limits:

- It covers reading object metadata, which uses `s3:GetObject`. It does not test writing, deleting or listing.
- S3 returns 403 for a missing object when the caller cannot list the bucket. A pass therefore does not prove that the object exists at that key.
- Run history was not reviewed for this ADR, so no result is claimed here.

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Simulate `PutObject` and `DeleteObject` on bootstrap state with the IAM policy simulator | Both denied |
| Attempt `iam:PutRolePolicy` on the deployment role from CI | Denied |
| Destroy and recreate the demo | Bootstrap plan shows no changes |

## Reconsideration Criteria

- A production environment or non-synthetic data is introduced. Move to separate accounts first.
- More than one team deploys to the account.
- Demo load affects quotas shared with other workloads, particularly Bedrock and Lambda concurrency.

## References

- [Bootstrap state permissions](../../infrastructure/bootstrap/github-permissions.tf)
- [Organizing Your AWS Environment Using Multiple Accounts](https://docs.aws.amazon.com/whitepapers/latest/organizing-your-aws-environment/organizing-your-aws-environment.html)
- [IAM security best practices](https://docs.aws.amazon.com/IAM/latest/UserGuide/best-practices.html)
- [Amazon S3 HeadObject](https://docs.aws.amazon.com/AmazonS3/latest/API/API_HeadObject.html)
- [Terraform S3 backend permissions](https://developer.hashicorp.com/terraform/language/backend/s3)
