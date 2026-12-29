data "aws_iam_policy_document" "github_terraform_state" {

  statement {
    sid     = "ListDemoState"
    effect  = "Allow"
    actions = ["s3:ListBucket"]

    resources = [
      aws_s3_bucket.terraform_state.arn
    ]

    condition {
      test     = "StringLike"
      variable = "s3:prefix"
      values   = ["demo/*"]
    }
  }

  statement {
    sid    = "ReadWriteDemoState"
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:PutObject"
    ]

    resources = [
      "${aws_s3_bucket.terraform_state.arn}/demo/terraform.tfstate"
    ]
  }

  statement {
    sid    = "ManageDemoStateLock"
    effect = "Allow"

    actions = [
      "s3:GetObject",
      "s3:PutObject",
      "s3:DeleteObject"
    ]

    resources = [
      "${aws_s3_bucket.terraform_state.arn}/demo/terraform.tfstate.tflock"
    ]
  }
}

resource "aws_iam_role_policy" "github_terraform_state" {
  name = "terraform-demo-state-access"
  role = aws_iam_role.github_deployment.name

  policy = data.aws_iam_policy_document.github_terraform_state.json
}