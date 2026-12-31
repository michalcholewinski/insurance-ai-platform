data "aws_iam_policy_document" "github_lambda" {
  statement {
    sid    = "PassWorkerExecutionRole"
    effect = "Allow"

    actions = [
      "iam:PassRole"
    ]

    resources = [
      aws_iam_role.lambda_worker.arn
    ]

    condition {
      test     = "StringEquals"
      variable = "iam:PassedToService"
      values   = ["lambda.amazonaws.com"]
    }
  }

  statement {
    sid    = "ManageWorkerFunction"
    effect = "Allow"

    actions = [
      "lambda:CreateFunction",
      "lambda:GetFunction",
      "lambda:GetFunctionConfiguration",
      "lambda:UpdateFunctionCode",
      "lambda:UpdateFunctionConfiguration",
      "lambda:DeleteFunction",
      "lambda:GetFunctionConcurrency",
      "lambda:PutFunctionConcurrency",
      "lambda:DeleteFunctionConcurrency",
      "lambda:GetFunctionCodeSigningConfig",
      "lambda:ListTags",
      "lambda:TagResource",
      "lambda:UntagResource",
      "lambda:ListVersionsByFunction",
    ]

    resources = [
      "arn:aws:lambda:eu-central-1:549035589261:function:insurance-ai-demo-ticket-worker"
    ]
  }

  statement {
    sid    = "ManageWorkerLogGroup"
    effect = "Allow"

    actions = [
      "logs:CreateLogGroup",
      "logs:DeleteLogGroup",
      "logs:PutRetentionPolicy",
      "logs:DeleteRetentionPolicy",
      "logs:ListTagsForResource",
      "logs:TagResource",
      "logs:UntagResource"
    ]

    resources = [
      "arn:aws:logs:eu-central-1:549035589261:log-group:/aws/lambda/insurance-ai-demo-ticket-worker",
      "arn:aws:logs:eu-central-1:549035589261:log-group:/aws/lambda/insurance-ai-demo-ticket-worker:*"
    ]
  }

  statement {
    sid    = "DescribeLogGroups"
    effect = "Allow"

    actions = [
      "logs:DescribeLogGroups"
    ]

    resources = ["*"]

    condition {
      test     = "StringEquals"
      variable = "aws:RequestedRegion"
      values   = ["eu-central-1"]
    }
  }

  statement {
    sid    = "CreateWorkerEventSourceMapping"
    effect = "Allow"

    actions = [
      "lambda:CreateEventSourceMapping"
    ]

    resources = ["*"]

    condition {
      test     = "ArnEquals"
      variable = "lambda:FunctionArn"

      values = [
        "arn:aws:lambda:eu-central-1:549035589261:function:insurance-ai-demo-ticket-worker"
      ]
    }
  }

  statement {
    sid    = "ManageWorkerEventSourceMapping"
    effect = "Allow"

    actions = [
      "lambda:GetEventSourceMapping",
      "lambda:UpdateEventSourceMapping",
      "lambda:DeleteEventSourceMapping"
    ]

    resources = [
      "arn:aws:lambda:eu-central-1:549035589261:event-source-mapping:*"
    ]

    condition {
      test     = "ArnEquals"
      variable = "lambda:FunctionArn"

      values = [
        "arn:aws:lambda:eu-central-1:549035589261:function:insurance-ai-demo-ticket-worker"
      ]
    }
  }

  statement {
    sid    = "TagDemoEventSourceMapping"
    effect = "Allow"

    actions = [
      "lambda:TagResource"
    ]

    resources = [
      "arn:aws:lambda:eu-central-1:549035589261:event-source-mapping:*"
    ]

    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/Project"
      values   = ["insurance-ai-platform"]
    }

    condition {
      test     = "StringEquals"
      variable = "aws:RequestTag/Environment"
      values   = ["demo"]
    }
  }

  statement {
    sid    = "ReadDemoEventSourceMappingTags"
    effect = "Allow"

    actions = [
      "lambda:ListTags"
    ]

    resources = [
      "arn:aws:lambda:eu-central-1:549035589261:event-source-mapping:*"
    ]

    condition {
      test     = "StringEquals"
      variable = "aws:ResourceTag/Project"
      values   = ["insurance-ai-platform"]
    }
  }
}

resource "aws_iam_role_policy" "github_lambda" {
  name   = "demo-lambda-management"
  role   = aws_iam_role.github_deployment.name
  policy = data.aws_iam_policy_document.github_lambda.json
}