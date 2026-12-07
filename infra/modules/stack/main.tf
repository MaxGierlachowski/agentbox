# One environment of the hosted offer: network, database, control plane, DNS and mail, website, and
# the shared Hetzner settings for boxes. envs/staging and envs/prod call this with their own inputs.

terraform {
  required_providers {
    aws = {
      source                = "hashicorp/aws"
      configuration_aliases = [aws.us_east_1]
    }
    hcloud = {
      source = "hetznercloud/hcloud"
    }
  }
}

variable "env" {
  description = "staging or prod"
  type        = string
}

variable "domain" {
  description = "Zone apex of this environment, e.g. agentbox.example or staging.agentbox.example."
  type        = string
}

variable "image_tag" {
  description = "Tag of the apps/cloud image in ECR."
  type        = string
  default     = "unset"
}

variable "desired_count" {
  type    = map(number)
  default = { api = 0, worker = 0, edge = 0 }
}

variable "db_instance_class" {
  type    = string
  default = "db.t4g.micro"
}

variable "deletion_protection" {
  type    = bool
  default = true
}

variable "alarm_email" {
  type    = string
  default = ""
}

variable "github_client_id" {
  description = "Client id of the GitHub OAuth app for sign-in (its secret is an SSM parameter)."
  type        = string
  default     = ""
}

variable "admin_emails" {
  description = "Operators who see the admin view (comma separated)."
  type        = string
  default     = ""
}

variable "agentbox_release" {
  description = "agentbox release new boxes start from (its baked snapshot); empty: plain image and installer."
  type        = string
  default     = ""
}

variable "stripe_price_standard" {
  description = "Stripe price id of the standard box (per box and month)."
  type        = string
  default     = ""
}

variable "trial_box_cap" {
  description = "Most trial boxes running at once across all customers."
  type        = number
  default     = 50
}

variable "edge_endpoint_id" {
  description = "iroh endpoint id of the edge (public half of the edge-iroh-key secret)."
  type        = string
  default     = ""
}

locals {
  name = "agentbox-${var.env}"
}

module "network" {
  source = "../network"
  name   = local.name
}

module "dns" {
  source       = "../dns"
  domain       = var.domain
  alb_dns_name = module.control_plane.alb_dns_name
  alb_zone_id  = module.control_plane.alb_zone_id
}

module "database" {
  source                   = "../database"
  name                     = local.name
  vpc_id                   = module.network.vpc_id
  subnet_ids               = module.network.private_subnet_ids
  client_security_group_id = module.control_plane.task_security_group_id
  instance_class           = var.db_instance_class
  deletion_protection      = var.deletion_protection
}

module "hetzner" {
  source = "../hetzner"
  name   = local.name
}

module "control_plane" {
  source          = "../control-plane"
  name            = local.name
  env             = var.env
  vpc_id          = module.network.vpc_id
  subnet_ids      = module.network.public_subnet_ids
  certificate_arn = module.dns.certificate_arn
  app_host        = module.dns.app_host
  box_domain      = module.dns.box_domain
  image_tag       = var.image_tag
  desired_count   = var.desired_count
  alarm_email     = var.alarm_email
  database = {
    host                = module.database.host
    port                = module.database.port
    name                = module.database.name
    username            = module.database.username
    password_secret_arn = module.database.password_secret_arn
  }
  environment = {
    MAIL_FROM             = "Agentbox <no-reply@${var.domain}>"
    HCLOUD_FIREWALL_ID    = tostring(module.hetzner.firewall_id)
    HCLOUD_BOX_LABELS     = jsonencode(module.hetzner.box_labels)
    HCLOUD_DEFAULT_SIZES  = "cx33,cpx32"
    GITHUB_CLIENT_ID      = var.github_client_id
    EDGE_ENDPOINT_ID      = var.edge_endpoint_id
    STRIPE_PRICE_STANDARD = var.stripe_price_standard
    AGENTBOX_RELEASE      = var.agentbox_release
    ADMIN_EMAILS          = var.admin_emails
    TRIAL_BOX_CAP         = tostring(var.trial_box_cap)
  }
}

module "site" {
  source  = "../site"
  name    = local.name
  domain  = var.domain
  zone_id = module.dns.zone_id
  providers = {
    aws           = aws
    aws.us_east_1 = aws.us_east_1
  }
}

output "name_servers" {
  description = "Set these as NS records at the registrar (or in the parent zone)."
  value       = module.dns.name_servers
}

output "app_url" {
  value = "https://${module.dns.app_host}"
}

output "ecr_repository_url" {
  value = module.control_plane.ecr_repository_url
}

output "cluster_name" {
  value = module.control_plane.cluster_name
}

output "ssm_prefix" {
  value = module.control_plane.ssm_prefix
}

output "site_bucket" {
  value = module.site.bucket
}

output "site_distribution_id" {
  value = module.site.distribution_id
}
