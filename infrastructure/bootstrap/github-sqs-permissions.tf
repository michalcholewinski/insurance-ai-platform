
data "aws_iam_policy_document" "github_sqs" {
  statement {
    sid    = "ManageDemoQueues"
    effect = "Allow"

    actions = [
      "sqs:CreateQueue",
      "sqs:DeleteQueue",
      "sqs:GetQueueAttributes",
      "sqs:GetQueueUrl",
      "sqs:SetQueueAttributes",
      "sqs:ListQueueTags",
      "sqs:TagQueue",
      "sqs:UntagQueue"
    ]

    resources = [
      "arn:aws:sqs:eu-central-1:549035589261:insurance-ai-demo-tickets",
      "arn:aws:sqs:eu-central-1:549035589261:insurance-ai-demo-tickets-dlq"
    ]
  }
}

resource "aws_iam_role_policy" "github_sqs" {
  name   = "terraform-demo-sqs-access"
  role   = aws_iam_role.github_deployment.name
  policy = data.aws_iam_policy_document.github_sqs.json
}
