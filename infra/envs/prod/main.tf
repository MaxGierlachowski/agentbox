terraform {
  required_version = ">= 1.10"
  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
    hcloud = {
      source  = "hetznercloud/hcloud"
      version = "~> 1.71"
    }
  }
  # The bucket comes from infra/bootstrap: tofu init -backend-config="bucket=<state_bucket>"
  backend "s3" {
    key          = "prod/terraform.tfstate"
    region       = "eu-central-1"
    encrypt      = true
    use_lockfile = true
  }
}

variable "domain" {
  type = string
}

variable "image_tag" {
  type    = string
  default = "unset"
}

variable "desired_count" {
  type    = map(number)
  default = { api = 0, worker = 0, edge = 0 }
}

variable "alarm_email" {
  type    = string
  default = ""
}

variable "github_client_id" {
  type    = string
  default = ""
}

variable "admin_emails" {
  type    = string
  default = ""
}

variable "agentbox_release" {
  type    = string
  default = ""
}

variable "stripe_price_standard" {
  type    = string
  default = ""
}

variable "edge_endpoint_id" {
  type    = string
  default = ""
}

provider "aws" {
  region = "eu-central-1"
  default_tags {
    tags = { project = "agentbox", env = "prod", managed-by = "opentofu" }
  }
}

provider "aws" {
  alias  = "us_east_1"
  region = "us-east-1"
  default_tags {
    tags = { project = "agentbox", env = "prod", managed-by = "opentofu" }
  }
}

# Token from HCLOUD_TOKEN (a separate Hetzner project per environment).
provider "hcloud" {}

module "stack" {
  source                = "../../modules/stack"
  env                   = "prod"
  domain                = var.domain
  image_tag             = var.image_tag
  desired_count         = var.desired_count
  alarm_email           = var.alarm_email
  github_client_id      = var.github_client_id
  edge_endpoint_id      = var.edge_endpoint_id
  stripe_price_standard = var.stripe_price_standard
  agentbox_release      = var.agentbox_release
  admin_emails          = var.admin_emails
  db_instance_class     = "db.t4g.small"
  deletion_protection   = true
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
    hcloud        = hcloud
  }
}

output "stack" {
  value = module.stack
}
