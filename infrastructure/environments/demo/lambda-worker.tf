locals {
  worker_zip = "${path.module}/../../../apps/ticket-worker/dist/worker.zip"
}

resource "aws_cloudwatch_log_group" "ticket_worker" {
  name              = "/aws/lambda/insurance-ai-demo-ticket-worker"
  retention_in_days = 7
}

resource "aws_lambda_function" "ticket_worker" {
  function_name = "insurance-ai-demo-ticket-worker"

  role    = "arn:aws:iam::549035589261:role/insurance-ai-demo-worker"
  runtime = "nodejs22.x"
  handler = "index.handler"

  filename         = local.worker_zip
  source_code_hash = filebase64sha256(local.worker_zip)

  timeout     = 30
  memory_size = 256

  environment {
    variables = {
      TABLE_NAME = aws_dynamodb_table.tickets.name
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.ticket_worker
  ]
}

resource "aws_lambda_event_source_mapping" "tickets" {
  event_source_arn = aws_sqs_queue.tickets.arn
  function_name    = aws_lambda_function.ticket_worker.arn

  enabled    = true
  batch_size = 1

  function_response_types = [
    "ReportBatchItemFailures"
  ]

  scaling_config {
    maximum_concurrency = 2
  }

  tags = {
    Project     = "insurance-ai-platform"
    Environment = "demo"
  }
}