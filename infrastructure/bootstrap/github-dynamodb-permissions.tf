data "aws_iam_policy_document" "github_dynamodb" {
  statement {
    sid    = "ManageDemoDynamoDBTable"
    effect = "Allow"

    actions = [
      "dynamodb:CreateTable",
      "dynamodb:DescribeTable",
      "dynamodb:UpdateTable",
      "dynamodb:DeleteTable",
      "dynamodb:DescribeTimeToLive",
      "dynamodb:UpdateTimeToLive",
      "dynamodb:DescribeContinuousBackups",
      "dynamodb:UpdateContinuousBackups",
      "dynamodb:ListTagsOfResource",
      "dynamodb:TagResource",
      "dynamodb:UntagResource"
    ]

    resources = [
      "arn:aws:dynamodb:eu-central-1:549035589261:table/insurance-ai-demo-tickets"
    ]
  }
}

resource "aws_iam_role_policy" "github_dynamodb" {
  name   = "demo-dynamodb-management"
  role   = aws_iam_role.github_deployment.name
  policy = data.aws_iam_policy_document.github_dynamodb.json
}