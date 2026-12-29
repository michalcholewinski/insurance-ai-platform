resource "terraform_data" "deployment_test" {
  input = {
    project     = "insurance-ai-platform"
    environment = "demo"
  }
}