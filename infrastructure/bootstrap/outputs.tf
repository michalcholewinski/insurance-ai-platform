output "github_oidc_provider_arn" {
  value = aws_iam_openid_connect_provider.github.arn
}

output "github_deployment_role_arn" {
  value = aws_iam_role.github_deployment.arn
}