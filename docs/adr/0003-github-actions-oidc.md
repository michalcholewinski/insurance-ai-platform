# ADR-0003: Use GitHub Actions with OIDC Federation

## Status

**Decision:** Accepted

**Date:** 2026-12-30

**Implementation:** Implemented. See the [identity provider](../../infrastructure/bootstrap/github-oidc.tf), [role trust policy](../../infrastructure/bootstrap/github-role.tf), [authentication test](../../.github/workflows/aws-oidc-test.yml) and [deployment workflow](../../.github/workflows/deploy-demo.yml).

## Context

CI needs AWS access to deploy the demo. The source is hosted on GitHub, and a leaked long-lived key would be usable from anywhere until someone noticed and revoked it. The project needs an approach that leaves no AWS secret in GitHub.

## Decision Drivers

- No long-lived AWS credentials outside AWS
- Access limited to one repository and one branch
- Small blast radius if a workflow is compromised
- Low cost and little additional infrastructure

## Considered Alternatives

| Criterion | Static access keys | GitHub Actions with OIDC | CodePipeline and CodeBuild |
| --- | --- | --- | --- |
| Credential lifetime | Until revoked | Limited by the role session | Temporary, through service roles |
| Rotation | Manual | New credentials for each session | Managed by AWS |
| Secret stored in GitHub | Yes | No | No, but a source connection is required |
| Binding to repository and branch | None in the key itself | Enforced by the trust policy | Configured in the pipeline |
| Additional infrastructure | IAM user | Identity provider and role | Pipeline, build projects, roles, connection |
| Main weakness | Replayable from anywhere | A trusted workflow can be abused | More to operate, and separate from the pull request experience |

CodePipeline and CodeBuild keep execution inside AWS, which suits organizations that must run CI within their own network. That requirement does not exist here.

## Decision

Authenticate GitHub Actions to AWS through OIDC federation. The workflow requests a signed token from GitHub, and AWS STS exchanges it for temporary credentials through `AssumeRoleWithWebIdentity`.

```mermaid
sequenceDiagram
    participant W as Workflow job
    participant G as GitHub OIDC provider
    participant S as AWS STS
    participant A as AWS APIs
    W->>G: Request token (id-token: write)
    G-->>W: Signed JWT with aud and sub
    W->>S: AssumeRoleWithWebIdentity
    S->>S: Verify signature and trust policy
    S-->>W: Temporary credentials
    W->>A: API call
    A->>A: Evaluate role permissions
```

**Authentication** is settled by the trust policy, which decides who may obtain a session. Both conditions use `StringEquals`:

- `aud` must be `sts.amazonaws.com`, so tokens issued for another audience are rejected.
- `sub` must identify this repository and `refs/heads/main`. It uses GitHub's immutable subject format, which includes the numeric owner and repository IDs. A recreated account or repository with the same name therefore does not match.

**Authorization** is settled separately by the policies attached to the role, which currently cover [demo state](../../infrastructure/bootstrap/github-permissions.tf), [demo queues](../../infrastructure/bootstrap/github-sqs-permissions.tf) and the [demo table](../../infrastructure/bootstrap/github-dynamodb-permissions.tf). A valid token grants nothing beyond them.

The role's maximum session duration is one hour.

## Consequences

### Positive

- **Security:** no AWS key is stored in GitHub, and stolen session credentials expire.
- **Operability:** there are no keys to rotate.
- **Auditability:** AWS CloudTrail can associate activity with the role and session name.

### Negative

- Any workflow on `main` that can request an ID token can assume the role. The trust policy does not distinguish between workflows.
- Pull requests and other branches cannot assume the role, so there is no plan against real state before merge.
- Renaming the default branch or adopting a GitHub environment changes `sub` and requires a bootstrap change.

## Risks and Mitigations

| Risk | Mitigation | State |
| --- | --- | --- |
| Malicious code is merged to `main` | Branch protection and required reviews; permissions scoped to demo resources | Scoping in place. Branch protection cannot be confirmed from the repository |
| A compromised third-party action uses the session | Pin actions to full commit SHAs. Workflows currently use mutable major-version tags | Proposed |
| Apply runs without review of the plan | GitHub environment with required reviewers, and `sub` updated to match | Proposed |
| Debug output exposes token data | The test workflow prints selected claims, not the token. Remove the step once it is no longer needed | Accepted |
| Trust policy is loosened with wildcards | Review bootstrap changes and keep `StringEquals` | In place by convention |

## Validation

**Automated in workflows:** both workflows call `aws sts get-caller-identity` after assuming the role. Run history was not reviewed for this ADR, so no result is claimed here.

**Proposed:**

| Experiment | Pass criterion |
| --- | --- |
| Request credentials from a non-`main` branch | STS denies the request |
| Request a token with a different audience | STS denies the request |
| Call an API outside the role's policies, such as listing IAM users | `AccessDenied` |
| Search the repository and its GitHub secrets for AWS keys | None found |

## Reconsideration Criteria

- Deployments must run inside a private network or a compliance boundary.
- Production is introduced. It should have its own role and account, and a protected environment.
- Plans on pull requests become necessary. Add a separate read-only role rather than widening this one.

## References

- [GitHub: OpenID Connect](https://docs.github.com/en/actions/concepts/security/openid-connect)
- [GitHub: OIDC reference, including immutable subject claims](https://docs.github.com/en/actions/reference/security/oidc)
- [GitHub: Configuring OIDC in AWS](https://docs.github.com/en/actions/how-tos/secure-your-work/security-harden-deployments/oidc-in-aws)
- [GitHub: Secure use reference](https://docs.github.com/en/actions/reference/security/secure-use)
- [AWS STS: AssumeRoleWithWebIdentity](https://docs.aws.amazon.com/STS/latest/APIReference/API_AssumeRoleWithWebIdentity.html)
- [AWS IAM: Create an OIDC identity provider](https://docs.aws.amazon.com/IAM/latest/UserGuide/id_roles_providers_create_oidc.html)
- [What is AWS CodePipeline?](https://docs.aws.amazon.com/codepipeline/latest/userguide/welcome.html)
