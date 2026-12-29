provider "aws" {
  region              = "eu-central-1"
  allowed_account_ids = ["549035589261"]

  default_tags {
    tags = {
      Project     = "insurance-ai-platform"
      Environment = "demo"
      ManagedBy   = "Terraform"
    }
  }
}