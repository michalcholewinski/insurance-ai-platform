output "tickets_queue_url" {
  value = aws_sqs_queue.tickets.url
}

output "tickets_queue_arn" {
  value = aws_sqs_queue.tickets.arn
}

output "tickets_dlq_url" {
  value = aws_sqs_queue.tickets_dlq.url
}

output "tickets_dlq_arn" {
  value = aws_sqs_queue.tickets_dlq.arn
}