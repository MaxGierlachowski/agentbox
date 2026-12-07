# Plans a whole environment against mocked providers: no AWS or Hetzner account needed.
#   cd infra/modules/stack && tofu init && tofu test

mock_provider "aws" {
  mock_data "aws_iam_policy_document" {
    defaults = { json = "{}" }
  }
  mock_resource "aws_lb" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:loadbalancer/app/test/1" }
  }
  mock_resource "aws_acm_certificate" {
    defaults = { arn = "arn:aws:acm:eu-central-1:123456789012:certificate/test" }
  }
  mock_resource "aws_lb_listener" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:listener/app/test/1/1" }
  }
  mock_resource "aws_lb_target_group" {
    defaults = { arn = "arn:aws:elasticloadbalancing:eu-central-1:123456789012:targetgroup/test/1" }
  }
  mock_resource "aws_sns_topic" {
    defaults = { arn = "arn:aws:sns:eu-central-1:123456789012:alarms" }
  }
  mock_resource "aws_iam_role" {
    defaults = { arn = "arn:aws:iam::123456789012:role/test" }
  }
  mock_resource "aws_ses_domain_dkim" {
    defaults = { dkim_tokens = ["a", "b", "c"] }
  }
  override_data {
    target = module.network.data.aws_availability_zones.this
    values = { names = ["eu-central-1a", "eu-central-1b", "eu-central-1c"] }
  }
  override_data {
    target = module.control_plane.data.aws_region.current
    values = { region = "eu-central-1" }
  }
  override_resource {
    target = module.control_plane.aws_ssm_parameter.secret
    values = { arn = "arn:aws:ssm:eu-central-1:123456789012:parameter/agentbox/test/secret" }
  }
  override_resource {
    target = module.database.aws_db_instance.this
    values = { master_user_secret = [{ secret_arn = "arn:aws:secretsmanager:eu-central-1:123456789012:secret:db", kms_key_id = "", secret_status = "active" }] }
  }
}

mock_provider "aws" {
  alias = "us_east_1"
  mock_resource "aws_acm_certificate" {
    defaults = { arn = "arn:aws:acm:us-east-1:123456789012:certificate/test" }
  }
}

mock_provider "hcloud" {}

variables {
  env    = "test"
  domain = "agentbox.example"
}

run "plan" {
  command = plan

  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
    hcloud        = hcloud
  }

  assert {
    condition     = output.app_url == "https://app.agentbox.example"
    error_message = "the panel lives on app.<domain>"
  }

  assert {
    condition     = module.control_plane.ssm_prefix == "/agentbox/test"
    error_message = "secrets live under /agentbox/<env>"
  }

  assert {
    condition     = length(module.network.private_subnet_ids) == 2
    error_message = "the database gets two private subnets"
  }
}
