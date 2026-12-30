
resource "aws_dynamodb_table" "tickets" {
  name         = "insurance-ai-demo-tickets"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "ticketId"

  attribute {
    name = "ticketId"
    type = "S"
  }

  server_side_encryption {
    enabled = false
  }

  point_in_time_recovery {
    enabled = false
  }

  deletion_protection_enabled = false
}
