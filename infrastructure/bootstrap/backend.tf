terraform {
  backend "s3" {
    bucket       = "insurance-ai-terraform-state-549035589261"
    key          = "bootstrap/terraform.tfstate"
    region       = "eu-central-1"
    encrypt      = true
    use_lockfile = true
  }
}