resource "aws_iam_role" "lambda_worker" {
  name = "insurance-ai-demo-worker"

  assume_role_policy = jsonencode({
    Version = "2012-10-17"

    Statement = [{
      Effect = "Allow"

      Principal = {
        Service = "lambda.amazonaws.com"
      }

      Action = "sts:AssumeRole"
    }]
  })
}

data "aws_iam_policy_document" "lambda_worker" {
  statement {
    sid = "ConsumeTickets"

    actions = [
      "sqs:ReceiveMessage",
      "sqs:DeleteMessage",
      "sqs:GetQueueAttributes"
    ]

    resources = [
      "arn:aws:sqs:eu-central-1:549035589261:insurance-ai-demo-tickets"
    ]
  }

  statement {
    sid = "ProcessTickets"

    actions = [
      "dynamodb:GetItem",
      "dynamodb:UpdateItem"
    ]

    resources = [
      "arn:aws:dynamodb:eu-central-1:549035589261:table/insurance-ai-demo-tickets"
    ]
  }

  statement {
    sid = "WriteFunctionLogs"

    actions = [
      "logs:CreateLogStream",
      "logs:PutLogEvents"
    ]

    resources = [
      "arn:aws:logs:eu-central-1:549035589261:log-group:/aws/lambda/insurance-ai-demo-ticket-worker:*"
    ]
  }
}

resource "aws_iam_role_policy" "lambda_worker" {
  name   = "ticket-processing"
  role   = aws_iam_role.lambda_worker.name
  policy = data.aws_iam_policy_document.lambda_worker.json
}